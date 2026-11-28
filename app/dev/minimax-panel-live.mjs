// MiniMax-H3-Image live test of the Identity Edit panel path (words alone, many
// references, edit, strength, painted area). Based on qwen-panel-live.mjs. SPENDS
// MONEY: run only with approval (GPU 48 GB, about $0.50-0.90/hr; the defaults cap
// the price at $0.90/hr and the run at 80 minutes, so about $1.20 at most).
// Drives the debug app with this checkout's catalog.json. Provisioning clones the
// pinned ComfyUI for H3 (provision.sh), so the debug build needs
// SLOPTWEAK_DEV_ASSETS_URL pointing at a bundle with the pinned ASSETS_SHA256.
//
// Usage (from app/):  REF1=a.png REF2=b.png REF3=c.png OUT=<scratch dir> node dev/minimax-panel-live.mjs
//   MAX_DPH=0.90 MAX_SESSION_MINUTES=70 READY_TIMEOUT=30 HARD_CAP_MINUTES=80
// Safety: the instance this creates is destroyed on every exit path (Stop, then the
// hard cap and the safety net in `finally`). Ids are printed as seen. Keys come from
// HKCU\Environment and are never printed. OUT must be outside the repo.

import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { servesThisCheckout } from "./vite-check.mjs";

const APP = resolve(import.meta.dirname, "..");
const EXE = join(APP, "src-tauri", "target", "debug", "sloptweak.exe");
const OUT = process.env.OUT;
const REF1 = process.env.REF1;
const REF2 = process.env.REF2;
const REF3 = process.env.REF3;
if (!OUT || !REF1 || !REF2 || !REF3) throw new Error("set OUT, REF1, REF2 and REF3");
if (resolve(OUT).startsWith(resolve(APP, ".."))) throw new Error("OUT must be outside the repo");
const MAIN_PORT = 9334;
const REMOTE_PORT = 9333;
const CATALOG_PORT = 18558;
const VAST = "https://console.vast.ai/api/v0";
const CONFIG_DIR = join(process.env.APPDATA ?? "", "com.sloptweak.launcher");
const DATA_DIR = join(process.env.LOCALAPPDATA ?? "", "com.sloptweak.launcher");
const MAX_DPH = Number(process.env.MAX_DPH ?? 0.9);
const MAX_SESSION_MINUTES = Number(process.env.MAX_SESSION_MINUTES ?? 70);
const READY_TIMEOUT = Number(process.env.READY_TIMEOUT ?? 30);
const HARD_CAP_MINUTES = Number(process.env.HARD_CAP_MINUTES ?? 80);
const MODEL_ID = "minimax-h3-image";

mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, "spike.log");
const t0 = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function say(msg) {
  const line = `+${Math.round((Date.now() - t0) / 1000)}s ${msg}`;
  console.log(line);
  appendFileSync(LOG, line + "\n");
}
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  say(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

// ----- Vast (verification and the safety net only) -----------------------------

function userEnv(name) {
  if (process.env[name]) return process.env[name].trim();
  const out = execSync(`reg query HKCU\\Environment /v ${name}`, { encoding: "utf8" });
  const m = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(\\S+)`));
  if (!m) throw new Error(`${name} not set`);
  return m[1].trim();
}
const VAST_KEY = userEnv("VAST_API_KEY");
async function vast(method, path) {
  const r = await fetch(VAST + path, { method, headers: { Authorization: `Bearer ${VAST_KEY}` } });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
async function ourInstances() {
  const { body } = await vast("GET", "/instances/");
  return (body?.instances ?? []).filter((i) => (i.label ?? "").startsWith("sloptweak"));
}
const credit = async () => (await vast("GET", "/users/current")).body?.credit;
async function instanceGone(id) {
  const { status, body } = await vast("GET", `/instances/${id}/`);
  return status === 404 || !body?.instances;
}

// ----- app + CDP --------------------------------------------------------------

let app = null;
let vite = null;
function launch() {
  const logFile = join(OUT, "app.log");
  const p = spawn(EXE, [], {
    env: {
      ...process.env,
      SLOPTWEAK_DEV_IMPORT_KEYS: "1",
      // main's catalog may not list Identity Edit yet: serve this checkout's.
      SLOPTWEAK_CATALOG_URL: `http://127.0.0.1:${CATALOG_PORT}/catalog.json`,
      SLOPTWEAK_MAIN_DEBUG_PORT: String(MAIN_PORT),
      SLOPTWEAK_REMOTE_DEBUG_PORT: String(REMOTE_PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  p.stdout.on("data", (d) => appendFileSync(logFile, d));
  p.stderr.on("data", (d) => appendFileSync(logFile, d));
  app = p;
  say(`app launched, log ${logFile}`);
}
function killApp() {
  if (!app) return;
  try {
    execSync(`taskkill /T /F /PID ${app.pid}`, { stdio: "ignore" });
  } catch {
    /* gone */
  }
  app = null;
}
async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ""}`);
}
async function cdp(port, match, ms = 60000) {
  const t = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${port}/json/list`);
    return (await r.json()).find((t) => t.type === "page" && match(t.url));
  }, ms, `CDP target on ${port}`);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  };
  const send = (method, params = {}) =>
    new Promise((res) => {
      pending.set(++id, res);
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    ws,
    eval: async (expression) => {
      const r = (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result;
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "page exception");
      return r?.result?.value;
    },
    shot: async (name) => {
      const r = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(OUT, `${name}.png`), Buffer.from(r.result.data, "base64"));
      say(`screenshot ${name}.png`);
    },
  };
}
const snapshot = (m) => m.eval("window.__TAURI_INTERNALS__.invoke('get_snapshot').then(s => s.state)");
async function follow(m, pred, ms, what) {
  let last = "";
  const seen = new Set();
  return waitFor(async () => {
    const s = await snapshot(m);
    if (!s) return false;
    const line =
      `${s.kind}` +
      (s.attempt ? ` try ${s.attempt}/${s.max_attempts}` : "") +
      (s.instance_id ? ` instance ${s.instance_id}` : "") +
      (s.offer ? ` offer ${s.offer.offer_id} ${s.offer.gpu_name} $${s.offer.hourly.toFixed(4)}/hr` : "") +
      (s.stage ? ` stage ${s.stage}` : "") +
      (s.progress != null ? ` ${Math.floor(s.progress)}%` : "") +
      (s.reason ? ` reason: ${s.reason}` : "");
    if (s.instance_id && !seen.has(s.instance_id)) {
      seen.add(s.instance_id);
      say(`INSTANCE ${s.instance_id} created`);
    }
    if (line !== last) {
      say(`state: ${line}`);
      last = line;
    }
    if (s.kind === "failed") throw new Error(`session failed: ${s.reason}`);
    return pred(s) ? s : false;
  }, ms, what);
}

// ----- the test ---------------------------------------------------------------

/** PNG width and height from its header. */
function pngSize(file) {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

const P_WORDS = "A lighthouse on a sea cliff at dusk, warm light in its windows, waves breaking below, painterly illustration.";
const P_TEAM = "<Picture 1>, <Picture 2> and <Picture 3> pose together as a team in a sunlit forest clearing, full body group illustration. Keep each character's face, fur colors and outfit exactly as in their picture.";
const P_MANY = "The characters from <Picture 1> to <Picture 6> stand in a row on a stage, full body, each keeping their own face, fur colors and outfit.";
const P_HOODIE = "Change <Picture 1>'s armor into a plain red hoodie. Keep the character, pose, background and everything else exactly the same.";
const P_PAIR_EDIT = "<Picture 2> stands next to the character in <Picture 1> in the same scene. Keep <Picture 1> unchanged and keep <Picture 2>'s face, fur colors and outfit.";

async function spike() {
  say("=== MiniMax-H3-Image panel live test ===");
  launch();
  const m = await cdp(MAIN_PORT, (u) => u.includes("localhost:1420"));
  await waitFor(async () => (await m.eval("document.getElementById('model').options.length")) > 0, 120000, "UI");
  const picked = await m.eval(`(() => { const s = document.getElementById('model');
    if (![...s.options].some(o => o.value === '${MODEL_ID}')) return false;
    s.value = '${MODEL_ID}'; s.dispatchEvent(new Event('change')); return true; })()`);
  if (!picked) throw new Error(`${MODEL_ID} is not in the catalog`);
  await sleep(3000);
  const startState = await m.eval(`JSON.stringify({ disabled: document.getElementById('start').disabled, text: document.body.innerText.slice(0, 1800) })`);
  say(`start button before click: ${startState.slice(0, 200)}`);
  if (JSON.parse(startState).disabled) throw new Error("Start is disabled; not spending anything");
  await m.eval("document.getElementById('start').click()");
  const tStart = Date.now();
  await sleep(45000);
  const afterClick = await snapshot(m);
  say(`state 45 s after Start: ${afterClick?.kind}`);
  if (afterClick?.kind === "idle") {
    await m.shot("start-did-nothing");
    throw new Error("Start left the app idle (refused?)");
  }
  const s = await follow(m, (x) => x.kind === "ready", (READY_TIMEOUT * 3 + 10) * 60000, "ready");
  const id = s.instance_id;
  say(`READY instance ${id} (${s.offer.gpu_name}, $${s.offer.hourly.toFixed(4)}/hr) after ${Math.round((Date.now() - tStart) / 60000)} min`);
  const inst = (await vast("GET", `/instances/${id}/`)).body?.instances ?? {};
  say(`host: machine ${inst.machine_id}, ${inst.geolocation}, ${inst.gpu_name}, ${inst.gpu_ram} MB, ram ${inst.cpu_ram} MB`);

  await waitFor(() => m.eval("!document.getElementById('identity').hidden"), 60000, "identity panel");
  check("the Identity Edit panel opens for MiniMax-H3-Image", true);
  check("no Krea pull dial", await m.eval("document.getElementById('id-pull-box').hidden"));
  const refs = { fox: REF1, tiger: REF2, wolf: REF3 };
  const [fw, fh] = pngSize(REF1);
  say(`base/fox size ${fw}x${fh}`);

  const invoke = (cmd, args = {}) =>
    m.eval(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}).then(() => 'ok').catch((e) => 'ERR ' + String(e))`);
  const setRef = (slot, key) => invoke("identity_set_ref_path", { slot, path: refs[key] });
  const clearAll = async () => {
    for (let slot = 0; slot <= 16; slot++) await invoke("identity_clear_ref", { slot });
  };
  const view = () => m.eval("window.__TAURI_INTERNALS__.invoke('identity_state').then((v) => JSON.stringify({ phase: v.phase, message: v.message, n: v.results.length, first: v.results[0]?.id ?? null, refs: v.refs.map((r) => !!r) }))").then(JSON.parse);
  const summary = [];

  const settle = async () => {
    let v;
    for (let i = 0; i < 400; i++) {
      await sleep(1500);
      v = await view();
      if (v.phase !== "uploading" && v.phase !== "running") break;
    }
    return v;
  };
  async function save(label, note, before, t, v) {
    const secs = Math.round((Date.now() - t) / 1000);
    // The panel keeps the last 6 results, so a new one shows as a new first id.
    const ok = v.phase === "done" && v.first !== before;
    if (ok) {
      const png = await m.eval("window.__TAURI_INTERNALS__.invoke('identity_state').then((v) => v.results[0].data_url)");
      const ext = png.startsWith("data:image/png") ? "png" : png.startsWith("data:image/webp") ? "webp" : "jpg";
      const file = join(OUT, `${label}.${ext}`);
      writeFileSync(file, Buffer.from(png.split(",")[1], "base64"));
      const size = ext === "png" ? pngSize(file).join("x") : "?";
      say(`  -> ${label}.${ext} (${size}) in ${secs}s`);
      summary.push({ label, note, seconds: secs, size });
    } else {
      say(`  -> FAILED (${v.phase}): ${v.message}`);
      summary.push({ label, note, error: `${v.phase}: ${v.message}` });
    }
    check(`${label}: ${note}`, ok, `${secs}s`);
  }
  async function viaPanel(label, note, prompt, aspect) {
    say(`run ${label}: ${note}`);
    await m.eval(`(() => { const md = document.getElementById('id-mode'); md.value = 'new'; md.dispatchEvent(new Event('change'));
      const p = document.getElementById('id-prompt'); p.value = ${JSON.stringify(prompt)}; p.dispatchEvent(new Event('input'));
      const a = document.getElementById('id-aspect'); a.value = '${aspect}'; a.dispatchEvent(new Event('change')); })()`);
    await sleep(500);
    const before = (await view()).first;
    const t = Date.now();
    await m.eval("document.getElementById('id-go').click()");
    await save(label, note, before, t, await settle());
  }
  async function run(label, note, args, setup) {
    say(`run ${label}: ${note}`);
    await clearAll();
    await setup();
    const before = (await view()).first;
    const t = Date.now();
    const req = { aspect: "square", mode: "new", strength: null, pull: 1, mask: null, focus: [], ...args };
    const r = await invoke("identity_generate", req);
    if (r !== "ok") {
      say(`  -> REFUSED: ${r}`);
      summary.push({ label, note, error: r });
      check(`${label}: ${note}`, false, r);
      return;
    }
    await save(label, note, before, t, await settle());
  }

  // R0 and R1 go through the panel's own controls (Make image).
  await clearAll();
  await sleep(500);
  await m.eval(`(() => { const p = document.getElementById('id-prompt'); p.value = 'x'; p.dispatchEvent(new Event('input')); })()`);
  await sleep(300);
  check("Make image is enabled with no pictures", !(await m.eval("document.getElementById('id-go').disabled")));
  await viaPanel("R0-words-only-via-panel", "text to image, portrait", P_WORDS, "portrait");

  await clearAll();
  await setRef(0, "fox");
  await setRef(3, "tiger");
  await setRef(4, "wolf");
  await sleep(500);
  const tags = await m.eval("JSON.stringify([0, 3, 4].map((s) => document.getElementById('ref-tag-' + s).textContent))");
  say(`tags: ${tags}`);
  check("the panel numbers the three pictures <Picture 1>..<Picture 3>", tags === JSON.stringify(["Call it <Picture 1> in your words", "Call it <Picture 2> in your words", "Call it <Picture 3> in your words"]));
  check("the next empty box is on show", await m.eval("!document.getElementById('ref-box-5').hidden && document.getElementById('ref-box-6').hidden"));
  await m.shot("panel-three-refs");
  await viaPanel("R1-three-refs-via-panel", "3 refs in slots 0, 3, 4, landscape", P_TEAM, "landscape");

  await run("R2-six-refs", "new, six references (slots 0, 1, 3, 4, 9, 16)", { prompt: P_MANY }, async () => {
    const keys = ["fox", "tiger", "wolf", "fox", "tiger", "wolf"];
    for (const [i, slot] of [0, 1, 3, 4, 9, 16].entries()) await setRef(slot, keys[i]);
  });
  await run("R3-edit-plain", "edit, picture only, full strength", { prompt: P_HOODIE, mode: "edit" }, async () => setRef(2, "fox"));
  await run("R4-edit-with-reference", "edit, picture plus a second reference", { prompt: P_PAIR_EDIT, mode: "edit" }, async () => {
    await setRef(2, "fox");
    await setRef(0, "tiger");
  });
  await run("R5-edit-strength-70", "edit at 70% strength", { prompt: P_HOODIE, mode: "edit", strength: 70 }, async () => setRef(2, "fox"));

  // The painted area: a rectangle over the torso, made in the page as the editor would.
  const bbox = { x: Math.round(fw * 0.3), y: Math.round(fh * 0.24), w: Math.round(fw * 0.42), h: Math.round(fh * 0.3) };
  const maskPng = await m.eval(`(async () => { const c = document.createElement('canvas'); c.width = ${fw}; c.height = ${fh};
    const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#fff';
    g.fillRect(${bbox.x}, ${bbox.y}, ${bbox.w}, ${bbox.h});
    const blob = await new Promise((r) => c.toBlob(r, 'image/png')); const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000)); return btoa(s); })()`);
  await run("R6-edit-masked", "edit with a painted area, no zoom", {
    prompt: P_HOODIE, mode: "edit", mask: { png: maskPng, width: fw, height: fh, bbox, zoom: false },
  }, async () => setRef(2, "fox"));

  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));
  const stats = await m.eval("'n/a'");
  say(`summary: ${JSON.stringify(summary.map((x) => [x.label, x.seconds ?? x.error]))} ${stats}`);
  await m.eval("document.getElementById('stop').click()");
  await follow(m, (x) => x.kind === "idle", 5 * 60000, "idle");
  check("Stop destroys the instance", await instanceGone(id), `instance ${id}`);
  m.ws.close();
}

// ----- main -------------------------------------------------------------------

const before = new Set((await ourInstances()).map((i) => i.id));
if (before.size) {
  say(`refusing to run: sloptweak instances already exist: ${[...before].join(", ")}`);
  process.exit(2);
}
if (existsSync(join(DATA_DIR, "active_instance.json"))) {
  say("refusing to run: an active_instance.json record exists");
  process.exit(2);
}
const creditBefore = await credit();
say(`credit before: $${creditBefore?.toFixed(4)}`);

const catalogServer = createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(readFileSync(join(APP, "..", "catalog", "catalog.json"), "utf8"));
}).listen(CATALOG_PORT, "127.0.0.1");

vite = spawn("npx", ["vite", "--port", "1420", "--strictPort"], { cwd: APP, shell: true, windowsHide: true, stdio: "ignore" });
await waitFor(() => servesThisCheckout(APP), 120000, "vite");

mkdirSync(CONFIG_DIR, { recursive: true });
const settingsFile = join(CONFIG_DIR, "settings.json");
const backupFile = settingsFile + ".acceptance-backup";
if (!existsSync(backupFile)) writeFileSync(backupFile, existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : "");
// Not the user's Pictures: results go to OUT.
writeFileSync(
  settingsFile,
  JSON.stringify({ heartbeat_minutes: 3, max_session_minutes: MAX_SESSION_MINUTES, max_dph: MAX_DPH, ready_timeout_minutes: READY_TIMEOUT, output_dir: join(OUT, "app-out") }, null, 2),
);
const restoreSettings = () => {
  const backup = readFileSync(backupFile, "utf8");
  if (backup) writeFileSync(settingsFile, backup);
  else rmSync(settingsFile, { force: true });
  rmSync(backupFile, { force: true });
};

const hardCap = setTimeout(async () => {
  say(`HARD CAP (${HARD_CAP_MINUTES} min): destroying what this run created and stopping`);
  try {
    for (const i of await ourInstances()) {
      if (!before.has(i.id)) {
        say(`HARD CAP: destroying instance ${i.id}`);
        await vast("DELETE", `/instances/${i.id}/`);
      }
    }
  } finally {
    restoreSettings();
    process.exit(3);
  }
}, HARD_CAP_MINUTES * 60000);

try {
  await spike();
} catch (e) {
  check("spike completed", false, String(e));
} finally {
  clearTimeout(hardCap);
  catalogServer.close();
  killApp();
  try {
    execSync(`taskkill /T /F /PID ${vite.pid}`, { stdio: "ignore" });
  } catch {
    /* gone */
  }
  for (const i of await ourInstances()) {
    if (!before.has(i.id)) {
      say(`SAFETY NET: destroying leftover instance ${i.id}`);
      await vast("DELETE", `/instances/${i.id}/`);
    }
  }
  restoreSettings();
  await sleep(10000);
  const left = (await ourInstances()).filter((i) => !before.has(i.id));
  say(`instances left: ${left.length ? left.map((i) => i.id).join(", ") : "none"}`);
  const creditAfter = await credit();
  say(`credit after: $${creditAfter?.toFixed(4)} (spent ~$${(creditBefore - creditAfter).toFixed(4)}; late charges may post)`);
  const failed = results.filter((x) => !x.ok).length;
  say(`${results.length - failed}/${results.length} checks passed`);
}

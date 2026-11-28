# Phase 0 Findings

Status: **complete (2026-09-24).** Docs pass plus a live Vast rental.
Items 1–5 are verified live. Item 6 (Tauri) was verified locally at the
start of Phase 2.

Markers:
- ✅ confirmed (docs/source, or **Live** = observed on a real rental)
- ⚠️ differs from docs or PLAN.md assumptions; PLAN.md itself not edited
- 🧪 still unverified

Versions: Vast REST API v0, InvokeAI **v6.14.1** (2026-09-06), cloudflared
**2026.9.3**, tauri **2.11.6**.

---

## 1. Vast REST API ✅

| Need | Call |
| --- | --- |
| Base URL | `https://console.vast.ai/api/v0` |
| Auth | `Authorization: Bearer <key>`. Account keys are 64 hex chars. A 32-char value fails with `auth_error: Invalid user key`. |
| Offer search | `POST /bundles/`, JSON filters with `eq/neq/gt/gte/lt/lte/in/notin`. Fields used live: `verified`, `rentable`, `rented`, `reliability`, `inet_down` (Mbps), `gpu_ram` (**MB**), `num_gpus`, `disk_space`, `direct_port_count`, `cuda_max_good`, `type:"ondemand"`. Sort `order: [["dph_total","asc"]]`, `limit`. Offer id = `id`. ⚠️ **Live:** filtering by `{"id":{"eq":N}}` returned no offers for an offer that *was* available. Don't use it to re-check one offer; re-run the full search, or just attempt the create. |
| Create | `PUT /asks/{offer_id}/`. Body: `image`, `disk` (GB), `runtype`, `env` (**one Docker-flag string**: `"-e K=V -p 8080:8080"`), `onstart` (**≤ 4048 chars**), `label`, `cancel_unavail`. ✅ **Live response: `{success, new_contract, instance_api_key}`** (`new_contract` = instance id; `instance_api_key` is 64 chars and missing from the reference page). |
| Status | `GET /instances/{id}/` → object under `instances`: `actual_status` (`null` → `loading` → `running`), `cur_state`, `status_msg`, `public_ipaddr`, `ports` (`{"8080/tcp":[{"HostPort":"40268"}]}`), `ssh_host/ssh_port`, `label`. |
| $/hr | `dph_total` on the instance. **Live:** it includes storage, so it runs slightly above the offer's price ($0.1068 vs $0.095). |
| Destroy | `DELETE /instances/{id}/` → `{"success": true}`. **Live:** gone from `GET /instances/` within ≤ 7 s. |
| Balance | `GET /users/current`. ⚠️ **Live: `balance` was `0`; the prepaid amount was in `credit` ($11.79).** Wizard/cost bar must read `credit` (🧪 what `balance` means when owed). |
| Label | `PUT /instances/{id}/` `{"label": ...}` → `{"success": true}` (live, including from the instance's own key). |
| Container logs | `PUT /instances/request_logs/{id}/` `{"tail":"200"}` → `temp_download_url` (S3), readable a few seconds later. Works without SSH, so it's good for diagnostics. |

⚠️ **Bad image = silent hang.** With a nonexistent tag, `status_msg` showed
`Error response from daemon: manifest unknown` while `actual_status` stayed
`loading` for 10+ min (and `cur_state` flipped to `stopped`). Phase 2 must
treat `status_msg` matching `Error response from daemon` as an immediate
failure and destroy.

⚠️ **Dead-host hang (Phase 1, instance 52513014, offer 37862807):**
`actual_status` stayed `loading` for 21 min with an empty `status_msg`, while
`intended_status` and `cur_state` were `stopped` and the logs said
`No such container`. The host stopped it before the image ran. It cost
~$0.035 before we destroyed it. → Phase 2: treat
`actual_status=loading` + `intended_status=stopped` as failed and move to
the next offer, and cap `loading` at ~8 min regardless. (Superseded in
Phase 2 by the stall-aware check; see "Startup policy".)

## 2. Instance self-identity and scoped keys ✅ Live

- `CONTAINER_ID` and `CONTAINER_API_KEY` exist in **PID 1's environment**
  (so onstart and its children see them). They are **not** in SSH sessions.
  The same key is also written to `/root/.vast_api_key`, and
  `/root/.vast_containerlabel` = `C.<id>`.
- The instance key equals the create response's `instance_api_key`.
- **Scope, tested from inside instance 52510101:**

  | Action | Result |
  | --- | --- |
  | `GET /instances/<self>/` | 200 |
  | `PUT /instances/<self>/` label | 200 |
  | `DELETE /instances/<self>/` | **200, instance gone in ≤ 7 s** |
  | `GET /users/current/`, `GET /auth/apikeys/` | 401 "lacks the user_read permission group" |
  | `DELETE` / `PUT` on another instance id | 401 "lacks proper privileges … due to a constraint on id" |
  | `PUT /asks/0/` (create) | 401 "lacks the api.ask route access" |
  | `POST /auth/apikeys/` | 401 "lacks the user_write permission group" |
  | `GET /instances/`, `POST /bundles/` | 200. Harmless: the list was filtered or only this instance existed (🧪 which, since only one instance was running); offer search is public data. |

  → A host that reads this key can at most stop, destroy, or relabel **that
  one instance**. It can't see the account, spend money, or mint keys.
- Scoped user keys also exist (`POST /auth/apikeys`, permissions with
  `constraints: {"id": {"eq": N}}`), but that fallback **is no longer
  needed** and wasn't tested live.

## 3. Official InvokeAI image ✅ Live

- ⚠️ **Tags are `vX.Y.Z-cuda|-rocm|-cpu`**, not the docs' `vX.Y.Z`. Pin:
  `ghcr.io/invoke-ai/invokeai:v6.14.1-cuda@sha256:39a7e3b182c4646634d62cf3ebdefd2082573ae20cdba773f9703fee29e600dd`.
  Never pin below 6.13.8 (security fixes). `latest` = `main-cuda`.
- Layout: venv `/opt/venv` (Python 3.12, `invokeai-web` on PATH), source
  `/opt/invokeai`, `INVOKEAI_ROOT=/invokeai`, `gosu` present, and **`uv` at
  `/usr/bin/uv`**. No `ss`/`netstat`.
- ⚠️ The image defaults to `INVOKEAI_HOST=0.0.0.0`. ✅ **Live:** exporting
  `INVOKEAI_HOST=127.0.0.1` in onstart gives
  `Invoke running on http://127.0.0.1:9090`. The raw public port
  (`-p 8080`) only ever reaches the sidecar.
- ✅ **Live: onstart in `ssh_direct` can start Invoke itself.** Vast replaces
  the image entrypoint in `ssh*` runtypes, so onstart must replicate it:
  `export INVOKEAI_ROOT=/invokeai INVOKEAI_HOST=127.0.0.1 INVOKEAI_PORT=9090 HF_HOME=/invokeai/.cache/huggingface; mkdir -p /invokeai; chown -R ubuntu /invokeai; cd /invokeai; nohup gosu ubuntu invokeai-web &`.
  Invoke is ready ~18 s after onstart begins (first boot, empty DB).
- **Timing (RTX A4000 host, 6.5 Gbps):** cold create → `running` **245 s**
  (~120 s pull, then ~60 s while Vast builds its SSH wrapper layer). A warm
  host with the image cached took **41 s**. Budget 4–5 min on a cold host
  before provisioning starts; favour offers where the image is cached if
  the API exposes that (🧪).
- ⚠️ **SSH into this image fails by default** (`bad ownership or modes for
  file /root/.ssh/authorized_keys`). Fixed live by running
  `chown root:root /root /root/.ssh /root/.ssh/authorized_keys; chmod 700 /root/.ssh; chmod 600 /root/.ssh/authorized_keys`
  at the top of onstart (repeated for ~2 min in the background). The
  product doesn't need SSH; keep the fix only in dev/spike scripts.
- **Model install:** `POST /api/v2/models/install?source=<url-encoded URL>`
  (JSON body `{}`) → job `{id, status:"waiting"}`. Poll
  `GET /api/v2/models/install` for `status` (`completed`/`error` +
  `error_reason`, `bytes`/`total_bytes`). **Live:** the 4.27 GB SD 1.5
  single-file checkpoint downloaded and registered in **28 s** (~150 MB/s)
  and was auto-selected in the UI. A 404 source fails fast with
  `error_reason: HTTPError`. Letting Invoke download directly (with
  `access_token` for CivitAI) looks simpler than downloading in
  provision.sh. Phase 1 can pick either; the install API reports
  progress, which `/__status` needs anyway.
- `multiuser` mode exists (6.12+) and is off by default. Keep it off; the
  sidecar is the auth boundary.

## 4. Invoke API through a proxy ✅ Live

- List newest-first:
  `GET /api/v1/images/?order_dir=DESC&starred_first=false&is_intermediate=false&limit=N`
  → `{items, total}`, each with `image_name`, `width`, `height`
  (`starred_first` defaults to true, so always pass false).
- Full-res: `GET /api/v1/images/i/{image_name}/full` → `200 image/png`.
  **Live:** a 512×512 image was 392 KB.
- Socket.io at `/ws/socket.io/`. ✅ **Live: websocket upgrade works through
  aiohttp proxy + quick tunnel** (proxy logged `WS OPEN /ws/socket.io/`;
  live progress previews streamed in the UI during generation).
- Spike proxy (aiohttp, ~50 lines: one-time token → HttpOnly Secure cookie
  → HTTP streaming + WS pump) was enough for the full UI: load, generate,
  gallery. The token/cookie gate returned **401** for: no cookie via the
  tunnel, a bad token, and the raw public port.
- ⚠️ **aiohttp is not in the Invoke image.** Available in `/opt/venv`:
  starlette, uvicorn, httpx, websockets, fastapi. **Live:**
  `uv venv /opt/sidecar-venv && uv pip install aiohttp` took **0.8 s**.
  → Sidecar gets its own uv venv with pinned deps, decoupled from Invoke's
  venv.

## 5. cloudflared quick tunnel ✅ Live

- Binary: `https://github.com/cloudflare/cloudflared/releases/download/2026.9.3/cloudflared-linux-amd64`
  (pin version + SHA-256 in Phase 1).
- Run:
  `cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:20241 --url http://127.0.0.1:8080`.
- ✅ **Live URL discovery:** `GET http://127.0.0.1:20241/quicktunnel` →
  `{"hostname":"thunder-west-textile-brothers.trycloudflare.com"}` within
  ~5 s. The log confirmed the metrics server bound to `127.0.0.1`.
  (Without `--metrics`, containers bind `0.0.0.0`, exposing `/debug/pprof`.)
- ⚠️ **DNS lag:** the first request to the new hostname, a few seconds after
  it appeared, got no response (curl `000`). Retrying ~10 s later worked.
  The launcher must retry/poll the tunnel URL before opening the webview.
- Websockets ✅ live. Limits per docs: 200 in-flight requests, no SSE (Invoke
  doesn't use SSE).
- Quick tunnels fail if `~/.cloudflared/config.yaml` exists.
- ToS: "testing and development only", no SLA. **User accepted this risk
  (2026-09-24).** Fallback idea if it ever breaks: direct `-p` port + a
  self-signed cert pinned via WebView2
  `--ignore-certificate-errors-spki-list` (🧪).
- Publishing the URL: the instance can `PUT` its own `label` with the
  hostname (✅ label write works with the instance key), and the launcher
  reads it via `GET /instances/{id}/`. No extra port needed.

## 6. Tauri 2 remote webview ✅ Local (Phase 2)

- `WebviewWindowBuilder::new(app, "remote-N", WebviewUrl::External(url))`
  with `.data_directory(<app_local_data>/remote-webview)`,
  `.on_navigation(|u| u.origin() == tunnel_origin)`, and
  `.on_new_window(|_, _| NewWindowResponse::Deny)` (all in tauri 2.11.6).
- App commands are declared in `build.rs` via `AppManifest::commands`, so
  each one needs an `allow-*` permission. Only `capabilities/main.json`
  (windows: `["main"]`) grants them. Remote windows match no capability.
- ✅ **Verified locally** by `app/dev/webview-check.mjs` (21/21). The check
  runs the real `sidecar.py` on 127.0.0.1 and inspects the remote window
  over a dev-only CDP port:
  - `__TAURI_INTERNALS__` is injected, but every call is denied, both app
    commands (`get_snapshot not allowed on window "remote-0" … allowed on:
    [windows: "main"]`) and core ones (`window.close not allowed`).
  - Ticket login → HttpOnly cookie; the ticket is single-use; the cookie
    survives reload and isn't visible to page JS. Chromium accepts the
    `Secure` cookie on `http://127.0.0.1`.
  - `location.href = 'https://example.com/'` is blocked; `window.open` makes
    no new target.
  - Separate WebView2 user-data dirs: `%LOCALAPPDATA%\com.sloptweak.launcher\EBWebView`
    (main) vs `…\remote-webview\EBWebView`.
- ⚠️ `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` applies to every WebView2
  environment in the process, so two windows can't each get a debug port
  that way. Use per-window `additional_browser_args` instead. That's why
  `main` is created in `setup()` (`"create": false` in the config), with
  debug-only `SLOPTWEAK_MAIN_DEBUG_PORT` / `SLOPTWEAK_REMOTE_DEBUG_PORT`.
- PowerShell P/Invoke gotcha (dev scripts only): `$null` passed to a `string`
  parameter becomes `""`. Use `[NullString]::Value` for `FindWindow`.

---

## Phase 1 acceptance (2026-09-24, instance 52519537) ✅

Bundle `instance-v0.1.0` (SHA-256 `2ff1ecf6…3811`); model Banana Splitz XXL
1.2.1 via CivitAI; RTX A4000 in Delaware, image cached on the host.

| Step | Result |
| --- | --- |
| Create → tunnel label published | **+50 s** (onstart → verify bundle → provision.sh → sidecar → cloudflared → `PUT label`) |
| 6.94 GB CivitAI download + SHA-256 | done by +131 s; token via header file, redirect followed |
| Register via install API (`inplace=true`) | +152 s → +172 s |
| **Ready** | **+172 s** |
| No cookie (`/`, `/api/v1/images/`), `/__ticket`/`/__status` without bearer | 401 |
| Fresh ticket → cookie → Invoke UI | ✅ model auto-selected (SDXL, 1024²) |
| Generate | ✅ 1024×1024 |
| Inpaint (canvas mask + prompt) | ✅ graph used `create_gradient_mask`/`apply_mask_to_image`; queue 2 completed / 0 failed |
| Launcher-style bearer: list + `/full` | ✅ 200, 1.8 MB PNG |
| Ticket 65 s old | 401 |
| **Heartbeat killed → self-destroy** | **gone 182 s after the kill** (heartbeat timeout 3 min + ≤15 s tick) |

Notes for later phases:
- ⚠️ **Bandwidth is billed per GB and varies ~15× between hosts.** Offer
  `inet_down_cost` ranged $0–$0.039/GB in one search. On an expensive host,
  a 6.9 GB model costs ~$0.27 per session to download, more than an hour of
  a cheap GPU. This run's credit drop ($11.757 → $11.553, $0.20) was mostly
  bandwidth, plus late-posted charges from the dead-host instance.
  → Phase 2 offer ranking must use
  `dph_total × expected_hours + model_GB × inet_down_cost`, and the cost bar
  must include the one-off download cost.
- Canvas results stay **staged** (not in the gallery or the images list)
  until the user accepts them. → Phase 4 sync needs to decide whether to
  also pull staged/intermediate canvas outputs, or rely on acceptance.
  ⚠️ **Corrected in Phase 4:** accepting doesn't put them in the gallery
  either. See "Phase 4 findings".
- Idle timeout was verified by unit tests only (20 min live would have
  cost more for little new information).
- Invoke's `/api/v1/queue/default/status` returns
  `{queue: {pending, in_progress, completed, failed, …}}` as expected.

## Rental log (all destroyed; none running)

| Instance | Offer | Outcome | Cost |
| --- | --- | --- | --- |
| 52507388 | 44306809 (RTX 3060, UK) | Bad tag `v6.14.1` → `manifest unknown`; destroyed from PC | ~$0.002 |
| 52509466 | 48328449 (RTX A4000, US) | Ran; SSH refused (authorized_keys perms); destroyed from PC | ~$0.006 |
| 52510101 | 48328449 | Full test sequence passed; **self-destroyed via instance key** | ~$0.013 |

Total: **~$0.02** (credit $11.787 → $11.766). No API keys were created on
the account.

Phase 1:

| Instance | Offer | Outcome | Cost |
| --- | --- | --- | --- |
| 52513014 | 37862807 (RTX A4000, JP) | Dead host: stuck `loading`, container never created; destroyed from PC | ~$0.01–0.04 |
| 52519537 | 48328454 (RTX A4000, US) | Full acceptance passed; **self-destroyed on heartbeat loss** | ~$0.17–0.20 incl. bandwidth |

Phase 1 total ~$0.21 (credit $11.766 → $11.553).

## Phase 2 acceptance (2026-09-25) ✅

Driven by `app/dev/vast-acceptance.mjs` (debug build, real Vast, CDP on
both windows; heartbeat timeout 3 min and max session 60 min for the run).
**15/15 checks passed.**

| Run | Result |
| --- | --- |
| R1 Start → Invoke → Stop | Instance 52531231 (RTX 3060, Connecticut, 2.4 Gbps). Cold host: create → `running` 355 s (image pull + SSH layer), then 159 s to Ready (download 6.94 GB + verify + register): **514 s total**. Invoke (v6.14.1, model registered) visible in the app window; IPC denied from the remote page; **Stop → gone in 5 s**, record cleared. |
| R2 crash → relaunch | Instance 52532104, **Ready in 130 s** (same machine, image cached: `running` after 15 s). App killed; relaunch showed "A GPU from an earlier session is still running… Reconnect / Shut it down". **Reconnect** reattached (the stored launch secret worked, Invoke visible again). Killed again; relaunch → **Shut it down** → gone, banner cleared. |
| R3 crash, no relaunch | Instance 52532417. App killed at Ready; **watchdog destroyed it 194 s after the kill** (3 min heartbeat + ≤15 s tick). Relaunch: no orphan, stale record cleared silently. |

Findings from the run:
- ⚠️ **Slow hosts miss the 8-minute `loading` cap because of the image
  pull, not because they're dead.** First attempt (min 500 Mbps): three
  hosts (two on the same KR machine, 560 Mbps; one VN, 868 Mbps) all hit
  the cap. `status_msg` showed Docker pull progress
  (`…: Download complete`), not an error. The app destroyed each one and
  failed cleanly after 3 tries (~$0.007). Fixes (the first fix, a 2 Gbps
  floor, was reverted per the decision below):
  - **Stall-aware loading check** (see "Startup policy" below).
  - A failed attempt now excludes the whole `machine_id`, not only the
    offer id (one machine lists several offers).
  - Provisioning logs `actual_status`/`status_msg` changes, so the pull,
    the SSH layer build, and `running` are visible in the log.
- The provisioning `status_msg` sequence on a cold host is: layer pulls →
  apt output from Vast's SSH wrapper build (`#7 DONE 31.8s`) →
  `Successfully loaded <image>` → `success, running …/ssh`.
- The offer's `dph_total` excludes storage. The app adds
  `storage_cost × disk / 730`, and the result matched the instance's
  `dph_total` to within ~$0.002.
- Offers carry `machine_id` and `host_id`. There's still no field for
  "image cached on this host" (🧪 unverified whether one exists).

## Phase 2 rental log (all destroyed; none running)

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52527438 | 41437596 (RTX 3060, KR, 560 Mbps) | Loading cap (slow image pull); destroyed by the app |
| 52528249 | 41678963 (same KR machine) | Loading cap; destroyed by the app |
| 52529084 | 52063421 (RTX 2060, VN, 868 Mbps) | Loading cap; destroyed by the app → session Failed after 3 tries |
| 52531231 | 47594081 (RTX 3060, US-CT, 2.4 Gbps) | R1 passed; destroyed by Stop |
| 52532104 | 47594081 | R2 passed; destroyed via orphan "Shut it down" |
| 52532417 | 47594090 (same machine) | R3 passed; self-destroyed by the watchdog |
| 52590528 | 51832512 (GTX TITAN X, 500 Mbps floor) | Startup-policy re-test: 634 s loading (past the old 8-min cap, progressing), Ready at **896 s**; R1 checks passed; destroyed by Stop |

Phase 2 total **~$0.124** (credit $11.5389 → $11.4149; late charges may
post).

## Startup policy (user decision, 2026-09-25)

The user prefers cheap to fast: **up to 15 minutes to start is fine**, and
the app shouldn't over-filter on link speed.
- `min_inet_down_mbps` is back to **500**.
- The fixed 8-minute `loading` cap is replaced by:
  - **stall**: fail if `actual_status`/`status_msg` hasn't changed for
    **5 min**. Dead hosts are silent, while pulling hosts update every few
    seconds. This still catches the Phase 1 dead-host case.
  - **hard cap**: 12 min of `loading`. This leaves about 3 min of the
    15-minute per-attempt budget for download, verify, and register (159 s
    on a 2.4 Gbps host, 262 s on the slow host).
  - Unchanged: `Error response from daemon`, and loading with
    `intended_status=stopped`, fail immediately.
- Re-tested live on the cheapest pick, a GTX TITAN X at $0.0626/hr: Ready
  at 14.9 min, which is inside the budget but only just. On a similar host,
  a retry would push the total past 15 min.
- **GPU architecture floor** `min_compute_cap = 750` (Turing / RTX 20-series
  and newer, Vast units). Without it, the cheapest pick was Maxwell
  (compute 5.2). The pinned image uses **torch 2.7.1+cu128** (Invoke
  v6.14.1 `pyproject.toml`). That probably still runs sm_5x, but SDXL is
  slow there, and torch 2.8+ drops Maxwell/Pascal. With the floor, 54
  offers still qualify; the cheapest was an RTX 2060 at $0.062/hr.
  (🧪 Unverified: whether generation works on sm_52 with this image.
  Invoke logs to a file, not the container log, so `request_logs` didn't
  show the device.)
- Faster startup, if we want it later: hosts with the image cached reach
  `running` in ~15 s instead of 6–10 min. There's no known offer field for
  that; a per-machine "was fast before" memory is one option.
- Dev harness note: `webview-check.mjs` flaked twice, right after a
  rebuild or the mock-UI run (cold WebView2 start), then passed 6 runs in a
  row.

## Decisions (user, 2026-09-24)

- **§9.1 watchdog credential → `CONTAINER_API_KEY`** (condition met: proven
  instance-scoped and able to self-destroy). The sidecar reads it from its
  own environment (inherited from PID 1 via onstart). Launcher-minted keys
  are not needed.
- **§9.2 transport → cloudflared quick tunnel**, accepting the ToS risk.
  Tunnel URL published via the instance label.

- **§9.3 content policy → link the rules, no in-app policy text.** Wizard
  links: Vast ToS `https://vast.ai/terms`, CivitAI ToS
  `https://civitai.com/content/tos` (both checked live, 200).
- **§9.4 starting model → Banana Splitz XXL 1.2.1** (CivitAI model 1261882,
  version 3114420, Illustrious/SDXL, 6.94 GB fp16, SHA-256 in
  `catalog/catalog.json`). Downloading without a token returns **401**, so the
  user's CivitAI key is required. It is flagged NSFW on CivitAI. License
  allows use on rented GPUs. The user's link was on civitai.red, which
  serves the same model data as civitai.com; the catalog uses civitai.com
  URLs.
- **§9.5 app name → SlopTweak.** Repo `ljohnsoncpu/SlopTweak`; catalog URL
  decided 2026-09-25 (see Phase 3).
- **§9.6 signing → deferred to Phase 5.** It doesn't block anything
  earlier. **Decided 2026-09-25:** free signing only, via the **SignPath
  Foundation** open-source program (the certificate is issued to SignPath
  Foundation, which Windows shows as the publisher; the user accepted
  that). No paid options (Azure Artifact Signing is $9.99/month; the user
  has no Azure credit). The Microsoft Store (free for individuals since Sept
  2025, Store-signed MSIX) is the fallback, at the cost of the GitHub
  updater and a Store content review. SignPath needs an OSI licence (done:
  MIT, below), a published release, a download page describing the app,
  and 2FA on GitHub; the user applies at signpath.org/apply. Risk: an OV
  certificate still builds SmartScreen reputation over downloads, so early
  installs may warn.
- **Licence → MIT (user decision, 2026-09-25).** Copyright holder "The
  SlopTweak contributors" (the user preferred it to their GitHub handle).
  `LICENSE` at the repo root; `license = "MIT"` in `app/package.json`,
  `app/src-tauri/Cargo.toml`, and `instance/pyproject.toml`.

## Phase 3 findings (2026-09-25)

- **Catalog URL (user decision):** raw `main` of this repo,
  `https://raw.githubusercontent.com/ljohnsoncpu/SlopTweak/main/catalog/catalog.json`
  (200 live). Fetched on launch (10 s timeout, 1 MB cap), validated, cached
  in `%LOCALAPPDATA%\com.sloptweak.launcher\catalog-cache.json`; falls back
  to the cache, then to the bundled copy. GitHub's CDN caches raw files for
  ~5 min, so an upstream edit can take that long to show up.
- ⚠️ **Divergence from PLAN §4 schema:** `files[].sha256` and `size_bytes`
  are **required**, not optional. provision.sh verifies both, and CivitAI
  supplies them. The app also skips (and reports) entries that point the
  CivitAI key at a non-civitai.com URL, have unsafe file names, lack a
  `main` file, or need a newer Invoke (`invoke_min_version` > 6.14.1).
- **CivitAI key check ✅ Live:** `GET https://civitai.com/api/v1/me` with
  `Authorization: Bearer` → 200 `{id, username, email, tokenScope, …}`; bad
  or missing key → 401 `{"error":"Unauthorized"}`. The app keeps only
  `username` (the reply includes the email).
- **LoRA metadata ✅ Live:** `GET /api/v1/model-versions/{id}` is public and
  has `model.type` (`LORA`), `baseModel` ("SDXL 1.0", "Illustrious", …),
  `trainedWords`, and `files[]` with `hashes.SHA256`, `sizeKB`,
  `downloadUrl`, `primary`, `metadata.format`. **`sizeKB × 1024` is the
  exact byte count** (Detail Tweaker XL: 223097.9921875 → 228,452,344,
  matching a ranged GET's `Content-Range`). So LoRAs go through the
  existing download + size + SHA-256 path in provision.sh unchanged, and
  the instance asset bundle didn't need a new release.
  `GET /api/v1/models/{id}` → `modelVersions[0]` is the newest version.
  Downloads 307-redirect to a presigned R2 URL (HEAD on it → 403, so use a
  ranged GET to probe sizes). Only `.safetensors` LoRAs are accepted.
- A LoRA that fails to download, verify, or register ends the session
  instead of retrying on another GPU (it would fail the same way and cost
  money); the message tells the user to turn it off in Settings.
- **Vast deep links:** `https://cloud.vast.ai/` (sign up),
  `https://cloud.vast.ai/billing/` (Add Credit), and
  `https://cloud.vast.ai/manage-keys/` (API keys, from the Vast quickstart
  docs). Logged out, all of them redirect to `/create/`. Vast's minimum
  deposit is **$5**, and email verification is required before renting.
  CivitAI: `https://civitai.com/login` and `https://civitai.com/user/account`
  (API Keys section).
- Low-balance gate: default floor **$1.00** (Settings). Start is refused
  below it (checked in Rust, not only the UI). The home screen warns when
  credit − download < 1 h at the cheapest offer's price. The cost bar
  counts from instance **creation** (billing starts then, not at Ready),
  refreshes credit every 3 min, and also shows in the Invoke window's
  title, since that window can't show app UI.
- **Mock mode is isolated:** Credential Manager service `SlopTweak-mock`
  and `…\mock` folders, so mock checks never touch real keys or settings.
  (Before this, a mock-mode key check would have overwritten the real
  CivitAI key.)
- Dev harness: launching the app before vite is serving leaves the main
  window blank (main.ts never runs); the scripts wait for vite first.

- **Reliability floor → 99% (user decision, 2026-09-25)**, up from 98%.
  Live that day: 53 offers passed at 0.99 vs 58 at 0.98. The cheapest
  stayed at ~$0.061/hr (RTX 3060, PL, 0.999), so it costs almost nothing.

## Phase 3 acceptance (2026-09-25) ✅

`app/dev/fresh-profile-acceptance.mjs`, debug build, real Vast.
**Approximation of "fresh Windows user profile":** the app's Credential
Manager entries (`*.SlopTweak`) and its whole `%APPDATA%` and
`%LOCALAPPDATA%` folders (settings, catalog cache, both WebView2 profiles)
were deleted. The user's Windows profile itself wasn't new, and "install"
was the debug exe, not the NSIS installer.

| Step | Result |
| --- | --- |
| Wiped profile → launch | wizard shown, no keys stored ✅ |
| User pasted both keys in the wizard (checked on paste) | both stored ✅; catalog fetched from GitHub (`online`) ✅ |
| Add LoRA from a CivitAI link (Detail Tweaker XL) | real metadata, 228,452,344 B ✅ |
| Start (run 1, old build) | 3 attempts all dropped by the 5-min stall rule (see below); run stopped, all destroyed |
| Start (run 2, `--keep-profile`, 99% floor + pull-aware stall) | TH RTX 3060 and NV RTX 2080 Ti hit the 12-min loading cap; KR RTX 2060 (image cached from run 1) `running` in 26 s, **Ready 642 s after create (10.7 min)** ✅ |
| Invoke registered model **and LoRA** | `main:bananaSplitzXXL_121`, `lora:add-detail-xl` ✅ |
| First image (user prompt "A potted plant on a desk") | ✅ 1024² |
| Cost bar | `$0.063/hr · 24 min · ≈$0.05 so far · $11.35 left` ✅ |
| Stop | instance destroyed ✅ |
| App restart | keys still there, no wizard ✅; the stale record from the killed run 1 was cleared on launch ✅ |

Run 2: 9/9 checks. Both runs: credit $11.4149 → $11.3444 (~$0.07).

Findings from the run:
- ⚠️ **Cold image pulls are the startup bottleneck, and `status_msg`
  goes silent while they unpack.** On four cold hosts (KR 2060 ×2, KR
  3060, TH 3060, NV 2080 Ti) `status_msg` froze for 5–10+ min after the
  last `…: Download complete`/`Pull complete`. The 5-min stall rule killed
  working hosts, so it now allows 10 min once Docker pull output has been
  seen (dead hosts show an empty `status_msg` and keep 5 min). The 12-min
  cap still applies.
- **A host with the image cached starts in ~30 s.** Failed attempts leave
  the image cached on the host.
- **Host floor raised (user decision, 2026-09-25):** `inet_down ≥ 2000`
  Mbps (was 500) and a new `disk_bw ≥ 2000` MB/s (Vast `disk_bw` is in the
  offer). Price barely predicts speed. Live median `disk_bw` was 1,754 MB/s
  under $0.10/hr vs ~2,200–3,000 above, and median `inet_down` was ~900
  Mbps in every price band. So filter on specs, not price. 25 of 150
  offers passed both; the cheapest was ~$0.083/hr (+$0.02 over the
  cheapest overall). Live estimate after the change: RTX 3060,
  $0.107/hr incl. storage.
- **Machine memory (user decision):** `machines.json` in app data. Skip a
  machine for 7 days after it fails (unless it has worked since). Prefer a
  machine that reached Ready before when its expected session cost is
  within $0.05 of the cheapest. Stops, bad LoRAs, and key errors aren't
  counted against the machine.
- ⚠️ **Phase 2 bug fixed:** provision.sh reports `progress` as a fraction
  (0–1); the app treated it as percent, so the download bar showed 0% on
  real Vast. The sidecar client now converts it.
- The 7 GB CivitAI download on the 589 Mbps KR host took ~6 min (vs ~1 min
  on 2+ Gbps hosts), which is another reason for the link floor.
- Dev harness: killing the app mid-run left the old script retrying
  instead of cleaning up; it now aborts when the app exits. Instance
  52605435 was destroyed by hand via the API.

## Phase 3 rental log (all destroyed; none running)

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52603419 | 35050679 (RTX 2060, KR) | Run 1: stall rule after `Pull complete`; destroyed by the app |
| 52604442 | 49698940 (RTX 2060, KR) | Run 1: same; destroyed by the app |
| 52605435 | 41437590 (RTX 3060, KR) | Run 1: stopped for the rebuild; destroyed via API |
| 52606728 | 51708220 (RTX 3060, TH) | Run 2: 12-min loading cap; destroyed by the app |
| 52607839 | 49623260 (RTX 2080 Ti, NV) | Run 2: 12-min loading cap; destroyed by the app |
| 52609457 | 35050679 (RTX 2060, KR, image cached) | Run 2: **acceptance passed**; destroyed by Stop |

Phase 3 total **~$0.07** (credit $11.4149 → $11.3444; late charges may post).

## Phase 3 follow-up: live filter check (2026-09-25) ✅

`vast-acceptance.mjs r1`, with the 99% / 2 Gbps / 2000 MB/s filters and
machine memory. It now backs up and restores the user's `settings.json`.

| Check | Result |
| --- | --- |
| Pick | offer 44022327, RTX 3060, New Jersey, $0.1066/hr + $0.018 download; instance 52614236 |
| Host | disk_bw 3755 MB/s ✅, reliability 0.997 ✅, inet_down **1969** Mbps on the instance (the offer passed the ≥2000 filter; Vast re-measures, so the check allows 5% drift) |
| Cold start → Ready | **336 s (5.6 min)**, vs 10.7 min or failures on sub-2 Gbps hosts earlier |
| Invoke visible, remote IPC denied, model registered | ✅ |
| Invoke window title | ✅ `SlopTweak — Invoke · $0.107/hr · 6 min · ≈$0.03 so far · $11.33 left` (read via EnumWindows; PowerShell must output UTF-8 or "—"/"·" get mangled) |
| Stop → destroyed, record cleared, `machines.json` marks the machine good | ✅ |

Spend ~$0.018 (credit $11.3423 → $11.3247). The title check is also in
`mock-ui-check.mjs` now (45/45).

## Phase 3 rental log, follow-up

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52614236 | 44022327 (RTX 3060, NJ, 3755 MB/s) | Filter check passed; destroyed by Stop |

## Catalog: Anima (user decision, 2026-09-25) ✅ Live

- **§9.4 model set extended:** Anima Aesthetic v1.1 and Anima Turbo v1.1
  (`circlestone-labs/Anima`, 2B, Cosmos-Predict2 based, anime-focused), both
  added at the user's request. **Chroma** (lodestones) was skipped: Invoke
  6.14.1 has no loader for it. The **Krea** models (FLUX.1 Krea dev, Krea-2)
  were skipped for now: gated on Hugging Face (the instance would need an HF
  token), much bigger, and need 16–24 GB+ GPUs.
- License: **CircleStone Labs Non-Commercial License v1.2**. Personal and
  hobby use is fine; commercial or production use isn't. Renting your own GPU
  isn't "Distribution" (that means hosting it for third parties).
- **Invoke 6.14.1 support is native:** `BaseModelType.Anima`, and it needs 3
  files, all installable via the install API: the main transformer
  (`anima/main`, 4.18 GB), the Qwen3 0.6B text encoder (`any/qwen3_encoder`,
  1.19 GB, variant `qwen3_06b`), and the Qwen-Image VAE (`anima/vae`,
  0.25 GB). The Anima loader is present from 6.13.8; the catalog says 6.14.1
  (the verified version).
- Files come from Hugging Face, pinned to revision
  `f973fc41ec7545364ac9776c2440285f43ff2a30`, with SHA-256 from the HF API
  (LFS oid). Sizes were confirmed by ranged GET. No token is needed.
- Invoke runs Anima in **bf16 when the GPU allows it**
  (`choose_bfloat16_safe_dtype`); Turing only emulates bf16. So the catalog
  gained an optional per-model **`min_compute_cap`**. Anima sets 800
  (RTX 30-series+), which raises the app-wide 750 floor for that model only
  (it can't lower it). The model selector names the GPU class.
- **Live (instance 52617607, offer 49992718, RTX 3060, Utah, 7.6 Gbps /
  6.6 GB/s, $0.1012/hr):** Ready in 324 s; all 3 files registered; with
  Invoke's defaults (1024², Anima encoder and VAE auto-selected) a prompt
  typed into the UI made an image in **64 s**; cost-bar title, Stop, and
  machine memory ✅. 11/11 checks, ~$0.028 (credit $11.3235 → $11.2956).
  Anima Turbo wasn't run live (same pipeline, different main file); it needs
  CFG 1 and 8–12 steps, which its description tells the user.
- Follow-up: per-model `default_settings`. Built; see "Model default
  settings" below.
- CivitAI's `baseModel` "Anima" maps to the `anima` family for LoRAs.

## Catalog research: Krea-2 and Kroma (2026-09-26, source only, not live)

This supersedes the "Krea-2 is gated" note above.

- **Invoke 6.14.0+ supports Krea-2 natively** (`BaseModelType.Krea2`,
  variants `krea2_turbo` / `krea2_base`). The pinned 6.14.1 has it. It
  accepts a diffusers folder, a single-file `.safetensors` (bf16 or ComfyUI
  "scaled fp8"), or GGUF. Single-file and GGUF need a separate Qwen3-VL-4B
  encoder and the Qwen-Image VAE.
- **Kroma** (`lodestones/Kroma`, rev `b921d45c…`) is **not gated**. Its v0.3
  files are `kroma-v0.3-turbo.safetensors` (25.64 GB, bf16, 430 tensors) and
  `kroma-v0.3-base.safetensors` (51.3 GB). The keys are in the native/ComfyUI
  layout (`blocks.*`, `txtfusion.*`, `first.*`, `tproj.*`). Invoke's
  `_has_krea2_keys` matches `txtfusion` together with `first`/`tproj`, and
  `Krea2CheckpointModel` converts native keys to diffusers keys. The variant
  comes from the filename ("turbo" → Turbo, "base"/"raw" token → Base), so the
  filenames must be kept.
- **Krea's own repos** (`krea/Krea-2-Turbo`, `-Raw`) are `gated: auto`, so
  they need an HF token. **`Comfy-Org/Krea-2` is not gated** and has single
  files: `text_encoders/qwen3vl_4b_bf16.safetensors` (8.88 GB),
  `qwen3vl_4b_fp8_scaled.safetensors` (5.24 GB), `vae/qwen_image_vae.safetensors`
  (253.8 MB), plus Krea-2 Turbo/Raw bf16, fp8_scaled (13.1 GB), and nvfp4
  transformers.
- **VAE:** `krea2/vae_compat.py` accepts the Anima-classified Qwen-Image VAE.
  The Anima catalog entry's `qwen_image_vae.safetensors` already works.
- **Encoder caveat:** the single-file Qwen3-VL loader fetches config and
  tokenizer from `Qwen/Qwen3-VL-4B-Instruct` (ungated, Apache-2.0) **at load
  time**, which is unpinned. The alternative is to install that repo as a
  folder (8.88 GB, pinnable to rev `ebb281ec…`).
- **VRAM:** the bf16 Kroma/Krea-2 transformer (25.6 GB) doesn't fit on 24 GB
  without Invoke's per-model FP8-storage setting (≈12.8 GB), which also needs
  GPU support (`_device_supports_fp8_storage`). Kroma ships no fp8 file.
- **License:** HF lists Kroma as `krea-2-community-license` (base weights);
  the fine-tune delta is MIT. The Krea-2 license terms haven't been reviewed.

### Krea 2 and Kroma live (2026-09-26) ✅ both work

`TEST_MODEL=<id> GENERATE=1 LOCAL_CATALOG=1 node dev/vast-acceptance.mjs r1`,
11/11 each. Total spend ~$0.58 across all runs below (credit $10.3671 → $9.7833).

- **Registration:** all 3 files per model install through the API as
  `krea-2/main` (variant `krea2_turbo` for both; Kroma's is read from the
  filename), `any/qwen3_vl_encoder`, `anima/vae`. The Qwen3-VL config fetch at
  load time worked.
- **Krea 2 Turbo** (fp8_scaled) on an RTX 3090 (24 GB, $0.199/hr): Ready in
  447 s; first image 187 s including the model load.
- **Kroma Turbo** (bf16, 25.6 GB) on an RTX 3090 ($0.315/hr, 8.8 Gbps): Ready
  in 541 s; first image 164 s including the load. It runs on 24 GB, but
  only because Invoke offloads part of it, and the user reports slow gens.
  **Catalog now asks for 32 GB** (tier $$$; 5090 ≈ $0.59–0.65/hr, A6000
  $0.48–0.57/hr on 2026-09-26).
- **Kroma on 48 GB** (RTX A6000, $0.569/hr, 2.4 Gbps): Ready in 905 s (the
  download alone ~12 min, so a flat 15 min is too tight). First image 99 s
  including the load (vs 164 s on the 3090); **warm image 12 s at 8 steps /
  CFG 1**, clean. ~$0.22.
- ⚠️ **Ready timeout:** Kroma's first try (RTX 3090, 2.3 Gbps listed) took
  ~14 min to download 31 GB (~36 MB/s) and was dropped at the flat 15 min.
  The timeout is now `max(setting, 8 + 0.6 min/GB)` (`config::ready_timeout_minutes`;
  Kroma ≈ 27 min, Krea 2 ≈ 20). The 5-min reattach deadline is unchanged.
- ⚠️ **Invoke never applies a model's default settings by itself.** Both
  models were registered with `default_settings` `steps 8, cfg_scale 1`, but
  the first image used 30 / 7.5 (Krea 2's came out oversaturated with hatching
  artefacts). In 6.14.1 only `UseDefaultSettingsButton` (the sparkle icon next
  to the model picker) dispatches `setDefaultSettings`. `modelsLoaded` →
  `modelSelected` doesn't. Its `aria-label` key `modelManager.useDefaultSettings`
  is missing from `en.json`.
- **Fix (as built): `defaults.js`**, injected after `tutorial.js`. Once per
  origin (a new GPU is a new tunnel origin), when Invoke's UI is up, it reads
  the main model's `default_settings` and posts `steps`/`cfg_scale` to
  `POST /api/v1/recall/default`. Invoke stores them as `recall_*` client state
  and emits `recall_parameters_updated` to connected pages
  (`setEventListeners.tsx` dispatches `setSteps`/`setCfgScale`). The event is
  live-only, so the script sends it twice (2 s and 7 s after the UI is up).
  ✅ **Live:** the POST returned 200 and the open page's Steps/CFG fields
  changed to 8/1; the next image used 8/1. ⚠️ Invoke's **Invoke button has
  no aria-label** in 6.14.1, only the text "Invoke" (the first live try
  waited on the aria-label and never fired). ✅ **End to end** (Krea 2,
  RTX 3090, 12/12): the script set 8/1 by itself ~8 s after the UI was up,
  the image used 8/1 and came out clean (55 s including the load). ~$0.07.

### Wulver Turbo (2026-09-30) ✅ live, 14/14

- CivitAI model 2881657 ("Wulver (Krea - 2)", by Vaelico) is a full fine-tune
  of Krea 2 Raw. Its CivitAI page returns 403 to scripted fetches; the API
  (`/api/v1/models/2881657`) works. The files are mirrored, ungated, on
  `Vaelico/Wulver` (rev `c77ac3a1…`), so the catalog uses Hugging Face (no
  CivitAI key, pinned revision).
- **v0.5 "Turbo" files have the official Krea 2 Turbo LoRA merged in**
  (8 steps, CFG 1, euler/simple). `non_turbo_*` is the undistilled base
  (52 steps, CFG 3.5). Catalog uses `Wulver_v0.5_bf16.safetensors`
  (25.64 GB, same 430-tensor native layout as Kroma), saved as
  `wulver-v0.5-turbo.safetensors` so Invoke reads the Turbo variant.
- ⚠️ **fp8 not used.** `Wulver_v0.5_fp8_e4m3fn.safetensors` (12.8 GB) is a
  plain cast: 265 `F8_E4M3` tensors and no `*.weight_scale`. Invoke 6.14.1's
  Krea 2 loader only dequantizes ComfyUI scaled fp8 (`weight_scale`), so it
  would likely load raw float8. A 24 GB entry would need a live test.
  int8/w4a8 are ComfyUI-only. GGUF is only on CivitAI (needs the key).
- ✅ **Live** (`TEST_MODEL=wulver-turbo GENERATE=2 LOCAL_CATALOG=1`, RTX 5090,
  $0.663/hr, Switzerland host at 14.4 Gbps): Ready in 600 s (27 GB download
  ~8 min); registered as `krea-2/main` variant `krea2_turbo`; the page script
  applied 8 / CFG 1 by itself; first image 17 s (including the load), warm
  image 7 s, both clean at 1024. Spend ~$0.07; Stop destroyed instance
  53628849 and Vast showed none left.
- Catalog gap noticed: `krea-2-turbo` and `kroma-turbo` have no
  `default_settings` in `catalog.json`, although the section above says they
  were registered with 8 / CFG 1.

- **SNOFS LoRA bundled with Krea 2 Turbo (2026-10-01) ✅ setup works.**
  CivitAI model 1972981 v1.4 (version 3290120, a LoKR, 1,562,410,296 B) is a
  `lora` file in the `krea-2-turbo` entry; it needs the CivitAI key (401
  without). Live (`launch_dev.py create --model krea-2-turbo`, RTX 3090,
  $0.376/hr, Netherlands): download + SHA-256 + Invoke registration all
  passed and the instance reached Ready in 611 s. Not checked: the LoRA's
  type in Invoke's model list, or a generation with it on. Spend ~$0.07;
  instance 53696073 destroyed, Vast listed none left.

- **⚠️ The SNOFS LoKR can't be used in Invoke 6.14.1/6.14.2 (2026-10-01);
  superseded by the merged model below.** Generating with it fails with
  `ValueError: Unsupported lora format: dict_keys(['alpha'])`, and the model
  list shows its type and base as Unknown. The file is fine: a standard
  LyCORIS LoKR from ai-toolkit (metadata `ss_base_model_version: krea2`, 256
  layers of `alpha` + `lokr_w1` + `lokr_w2` under `diffusion_model.blocks.N…`,
  read from its safetensors header). Invoke's Krea 2 LoRA loader
  (`krea2_lora_conversion_utils.py`) has no `lokr_*` suffixes, so the weights
  are dropped and only `alpha` is left. The fix is
  [invoke-ai/InvokeAI#9424](https://github.com/invoke-ai/InvokeAI/pull/9424),
  open and unreleased (v6.14.2 doesn't have it). The LoKR was removed from
  `krea-2-turbo`, which is keyless and sfw again. Re-add it once a release
  includes #9424.

- **SNOFS Krea 2 (merged) added (2026-10-01).** CivitAI model 2416142 has the
  LoKR merged into the weights. Version 3333068 "Krea 2 Raw v1.4" is the only
  bf16 file (`…krea2RawV14_3219407`, 25,640,191,440 B, same 430-tensor native
  layout as Kroma and Wulver); the Turbo v1.4 version is int8 only
  (ComfyUI-only), so it isn't usable. Catalog id `snofs-krea-2`: saved as
  `snofs-krea-2-raw-v1.4.safetensors` (the `raw` token makes Invoke read the
  Base variant), 52 steps / CFG 3.5, 32 GB GPU like Wulver, needs the CivitAI
  key. Bundles Krea's official Turbo LoRA
  (`loras/krea2_turbo_lora_rank_64_bf16.safetensors`, 469 MB, native
  `lora_down/up` keys) so a user can switch on 8 steps / CFG 1. ⚠️ **That
  LoRA doesn't work in Invoke 6.14.1; see the Turbo LoRA entry below.**
  ✅ **Live** (`TEST_MODEL=snofs-krea-2 GENERATE=2 LOCAL_CATALOG=1`, cap
  $0.70/hr): the app chose an RTX A6000 (48 GB, $0.542/hr, 2.2 Gbps), not a
  5090. Ready in 1256 s (27 GB download ~17 min, then verify + register).
  Registered as `krea-2/main` variant `krea2_base` plus `krea-2/lora`
  `krea2_turbo_lora_rank_64_bf16`; the page script applied 52 / CFG 3.5;
  both 1024 images generated (156 s with the load, 135 s warm). 8/8 PASS.
  Spend ~$0.33; Stop destroyed instance 53718636 and Vast showed none left.
  Not checked then: the Turbo LoRA in a generation (done below).

- **Turbo LoRA for SNOFS Krea 2 (2026-10-02): Krea's official one fails, a
  CivitAI one works.** Generating with Comfy-Org's
  `krea2_turbo_lora_rank_64_bf16.safetensors` fails with `ValueError:
  Unsupported lora format: dict_keys(['img_in.diff_b', 'time_mod_proj.diff_b'])`.
  The file has 528 `lora_down/up` weights plus 7 `diff_b` bias deltas
  (`first`, `last.linear`, `tmlp.0/2`, `tproj.1`, `txtmlp.1/3`), which Invoke
  6.14.1's Krea 2 loader can't parse. It registers fine and only fails at
  generation. (An earlier note here called the file plain `lora_down/up`;
  that came from reading only its first keys.)
  CivitAI model 2746698 "Krea-2 Turbo 8-Step Distillation LoRA (SVD
  Extract)", V2026.1 rank 64 (version 3089600, file 2969147, 469,312,122 B)
  has 265 `lora_A` + 265 `lora_B` and nothing else; rentals allowed. The
  catalog now bundles it (`krea2_8step_turbo_distill_r64.safetensors`, needs
  the CivitAI key, which this entry already did).
  ✅ **Live** (`phase6-session.mjs` + `phase6-turbo-lora.mjs`, recall API sets
  the LoRA at weight 1, 8 steps, CFG 1; RTX A6000, $0.542/hr, Quebec): Ready
  in 1196 s; three 1024 images, each with the LoRA in its metadata:
  **36.3 s (cold, includes loading the LoRA), 13.9 s, 13.6 s**, against 156 s
  and 135 s at 52 steps on the same GPU type. The image was clean. Spend
  ~$0.28; instance 53871973 destroyed.
  Two earlier attempts: a background task hit its time limit and killed the
  session script mid-download (instance 53863719 destroyed by hand, ~$0.07)
  and the script left its test `settings.json` behind. `phase6-session.mjs`
  now keeps its settings backup on disk. The recall API's `loras` field takes
  `{model_name, weight, is_enabled}`.

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52841256 | 30086286, RTX 3090, $0.199/hr | Krea 2 run; destroyed by Stop |
| 52842700 | 30086286, RTX 3090, $0.201/hr | Kroma; not ready in 15 min, destroyed by the app |
| 52844373 | 52493301, RTX PRO 4000, $0.306/hr | Kroma retry; run stopped, destroyed via API |
| 52844585 | 52741273, RTX 3090, $0.315/hr | Kroma run; destroyed by Stop |
| 52847960 | 52313037, RTX A6000, $0.569/hr | Kroma 48 GB speed run; destroyed by Stop |
| 52850783 | 52741273, RTX 3090, $0.312/hr | Krea 2 automatic-defaults run; destroyed by Stop |

## Phase 4 findings (2026-09-25)

### Canvas results and the gallery (Invoke 6.14.1, source + live)

- ⚠️ **Canvas "Accept" never saves to the gallery.** `onAccept` in
  `StagingArea/context.tsx` only adds the result as a raster layer and resets
  the staging session. A canvas result reaches the gallery only via the
  staging toolbar's **Save To Gallery** (floppy; it re-uploads a copy as
  `general`, non-intermediate), the canvas right-click **Save To Gallery →
  Save Canvas To Gallery / Save Bbox To Gallery**, or the **Send To Gallery**
  mode (`saveAllImagesToGallery`: outputs are non-intermediate and skip
  staging).
- Staged canvas outputs are `general` + `is_intermediate=true`
  (`selectCanvasOutputFields`), made by a node whose *source* id is
  `canvas_output:<id>`.
- ⚠️ **An image record's `node_id` is the prepared node id (a uuid), not
  the source id**, so `canvas_output` can't be found in the image list.
  (The first live run synced 0 Canvas files because of this.) The
  session queue has the mapping: `GET /api/v1/queue/default/i/{id}` →
  `session.prepared_source_mapping` (prepared → source) and
  `session.results[prepared].image.image_name`. ✅ **Live** (instance
  52630531): a canvas inpaint item had 16 nodes, one `canvas_output` source
  with a uuid prepared id, and its image was `is_intermediate: true`,
  `general`. `GET /api/v1/queue/default/item_ids?order_dir=DESC` →
  `{item_ids, total_count}` is a cheap way to see new items.
- **User decision:** save gallery images to the output folder and *every*
  Canvas try (accepted or not) to its `Canvas` subfolder. A canvas result
  that's already non-intermediate (Send To Gallery mode) is left to the
  gallery sync.
- Images list API: without `board_id` it lists all boards; `categories=general`
  leaves out uploads (`user`) and masks; `limit` ≤ 1000 (`MAX_PAGE_SIZE`);
  `created_at` is SQLite UTC (`YYYY-MM-DD HH:MM:SS.fff`).
- Invoke has no URL or deep link for "open this image in Canvas"
  (`main.tsx` takes no parameters), so the tutorial gives instructions
  instead of scripting it.

### Output sync (as built)

- Rust, through the sidecar with the launch secret (bearer); never through
  the remote webview. Polls every 10 s while Ready: the gallery (newest
  first, stops at the first page with nothing new), then queue item ids
  (stops at the first item already handled; only finished items are read).
- Bearer requests don't count as activity in the sidecar's idle timer, so
  polling never keeps an idle GPU alive.
- Files: `<output>\YYYY-MM-DD_HH-MM-SS_<invoke name>.png` (local time) and
  `<output>\Canvas\…`. Names are validated (`[A-Za-z0-9._-]`, image
  extension); bytes must look like PNG/JPEG/WebP; writes are temp file +
  rename. The per-instance ledger `%LOCALAPPDATA%\com.sloptweak.launcher\synced\<id>.json`
  survives a restart/reattach and is deleted with the instance.
- **Stop / close / shutting down a leftover GPU:** one last full pass,
  bounded at 60 s (15 s when the GPU is already shutting itself down), then
  destroy regardless. Close waits up to final sync + destroy confirm + 60 s.
  Unit test: a download that hangs for an hour still destroys after 60 s.
- Mock mode saves its 1-pixel fakes to `…\mock\output`, not Pictures.

### Tutorial (as built)

(v1, replaced in Phase 6: see "Tutorial v2 (as built)" below.)

- An overlay injected into the Invoke window as a Tauri initialization
  script (`remote.rs`, `tutorial.js`). It's plain page JS in a shadow DOM:
  the window still has no capability (webview-check 21/21 with it
  injected). It uploads the bundled sample (a room with a vase, drawn by
  `dev/make-tutorial-sample.py`) with Invoke's own upload API as a `user`
  asset, then reloads once. ✅ **Live:** Invoke's gallery doesn't show
  uploads made outside its UI until a reload; after it, the sample is in
  Assets.
- Steps: Assets → right-click → **New Canvas from Image → As Raster Layer
  (Resize)** → select **Inpaint Mask** (new canvases have an empty one) →
  **B** → paint → prompt → **Invoke** (the card moves on by itself when
  `queue.completed` goes up) → **✓ Accept**, with a pointer to Save To
  Gallery. All labels were checked against 6.14.1's `en.json` and live.
- Skip/Done reach the app only as a navigation to
  `/__sloptweak/tutorial/<done|skipped>`, which `on_navigation` intercepts
  and blocks. A page could fake it, but all it does is set
  `tutorial_done`. The overlay auto-shows until then; **Show tutorial**
  reopens it (Rust `eval` into the page if the window is open, else it
  opens with the tutorial forced once). Its per-page state is in the remote
  profile's `localStorage`, which is per tunnel origin, so it's fresh on
  every new GPU.
- ✅ **Live:** Invoke 6.14.1 registers one `beforeunload` listener, but the
  blocked signal navigation raised no "leave site?" prompt; the page stayed.
- Tutorial feedback round (2026-09-26): the welcome card opens centered over
  a dimmed page (the Invoke window covers the app, and a corner card was easy
  to miss). The step cards start bottom-right and can be dragged by their
  title line; the position is kept on screen and saved with the tutorial
  state. A highlight ring marks the next thing to click. It finds the target
  only by visible text or `aria-label` (Assets, New Canvas from Image, As
  Raster Layer (Resize), Inpaint Mask, Invoke, Accept), so a UI change just
  means no ring. It's off while the page is hidden. Checked on a stand-in
  page, **not yet against live Invoke**.
- A last step links to Invoke's docs. Links reach the app as
  `/__sloptweak/docs/<key>`; `remote::invoke_docs` maps each key to a fixed
  URL (the page never sends a URL), and the app opens it in the default
  browser, at most once a second. The docs moved: `invoke-ai.github.io/InvokeAI`
  now 301s to `https://invoke.ai/`, and `support.invoke.ai` no longer
  resolves (2026-09-26). Pages used: `/`, `/features/canvas/layers-and-drops/`,
  `/features/canvas/bounding-box/`, `/concepts/prompting-guide/`,
  `/features/hotkeys/`, `/troubleshooting/videos/` (all 200).

### Templates and workflows (as built, 2026-09-26)

- Invoke keeps prompt templates ("style presets") and workflows in the
  instance's database, so they die with the GPU. Invoke 6.14.1 API (source
  at the tag): `GET /api/v1/style_presets/` lists all (Invoke's own are
  `type: "default"`); `POST /api/v1/style_presets/` is multipart, a `data`
  JSON field (`name`, `positive_prompt`, `negative_prompt`, `type`,
  `is_public`) plus an optional `image` (a 256 px thumbnail; ✅ live, `GET
  …/i/{id}/image` served it back as `image/png`). Non-admins can't create `default` ones; CSV
  `export`/`import` are admin-only, so they aren't used. Workflows:
  `GET /api/v1/workflows/?categories=user&page=&per_page=` (items carry
  `workflow_id`, `name`, `updated_at`), `GET …/i/{id}` → `{workflow: …}`,
  `POST /api/v1/workflows/` with `{"workflow": …}` minus its `id`. Creates
  answer 200. Collection routes need the trailing slash (FastAPI would 307).
- A template's positive prompt holds `{prompt}` where the user's prompt goes;
  without it Invoke appends the user's prompt (`buildPresetModifiedPrompt`).
- `library.rs`, through the sidecar with the bearer secret (the proxy passes
  any method). On Ready, before the Invoke window opens (≤ 30 s), it puts
  back `library.json` (config dir) plus the running model's catalog
  templates, skipping names Invoke already has. Every 60 s and in the final
  pass after the images it saves what changed: new/edited/renamed templates
  (with their image) and workflows (re-read only when `updated_at` moves).
  Only ids seen this session count as deleted, so a failed restore never
  empties the library. A deleted built-in goes to `hidden_builtins`; an
  edited one is saved as the user's under the same name.
- Built-in templates live in the catalog (`models[].templates`: name,
  positive with one `{prompt}`, negative, a ≤ 64 KB base64 JPEG thumbnail of
  the example image, and `image_source`). A bad template is dropped, not the
  model. They reach users only once `catalog.json` is on `main`, since the
  app prefers the online catalog.
- Sources (user decision 2026-09-26): Banana Splitz XXL and Anima Aesthetic
  get one "Showcase tags" template each: the tags common to *every*
  showcase prompt on the CivitAI version (Banana: 10 images → `masterpiece,
  best quality` + 8 shared negatives; Anima Aesthetic: 7 → `masterpiece,
  best quality, safe` + the card's 6 negatives). Thumbnails are safe-rated
  showcase images. Anima Turbo has none: its 9 showcase prompts share no
  positive tag, and at CFG 1 Invoke ignores negatives. Krea 2 Turbo: 7 styles
  from the captioned samples on `krea/Krea-2-Turbo` (no negatives, CFG 1).
  Kroma (no examples on its page) reuses Krea 2's set.
- ✅ **Live (2026-09-26), `dev/library-acceptance.mjs`, 19/19**, Anima
  Aesthetic, two RTX 3070 rentals (Quebec, $0.0973/hr, ready in ~2 min):
  the built-in template and its picture were in Invoke 6.14.1 when the
  window opened; a template and a copied 17-node default workflow made
  through Invoke's API were in `library.json` after Stop (workflow without
  `id`); the second GPU had both back, nothing doubled, and the workflow
  opened with its graph. Tutorial on real Invoke: welcome centered, step
  card bottom-right (16 px), the ring found the Assets tab and the Invoke
  button, the docs link reached the app and the page stayed. Spent ~$0.03.

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52837260 | RTX 3070, Quebec, $0.0973/hr | GPU 1 of the library run; destroyed by Stop |
| 52837502 | RTX 3070, Quebec, $0.0973/hr | GPU 2 of the library run; destroyed by Stop |

### Phase 4 acceptance (2026-09-25) ✅

`app/dev/phase4-acceptance.mjs`, debug build, real Vast, Banana Splitz XXL.
"Clean install" means a clean tutorial state (`tutorial_done=false`, a new
tunnel origin); the keys stayed, as in Phase 3.

| Run | Result |
| --- | --- |
| 1 (instance 52627339) | Ready in 124 s. The tutorial showed by itself and the sample uploaded. The script's submenu click missed, so it stopped; the agent finished the tutorial through CDP (right-click → New Canvas from Image → As Raster Layer (Resize), mask, typed prompt, Invoke → the card moved on in 15 s → Accept → Done → app recorded it). 10 images → Stop → **10/10 on disk** (9 synced while running, the last by the final pass; Stop took 3 s). ❌ The Canvas try wasn't saved (the `node_id` finding above). |
| 2 (instance 52630531) | Fixed sync + script. **Fully automated, 13/13:** tutorial shown, sample uploaded, mask painted, moved on 23 s after Invoke, completed and recorded; the Canvas try saved to `Canvas\`; **10/10 images on disk after Stop** (1.09–1.24 MB PNGs; 9 while running + 1 in the final pass; Stop took 3 s); report `done`, nothing missing; instance destroyed; record cleared. |

$0 checks: `cargo test` 117 passed; clippy -D warnings clean; `sync-check.mjs`
18/18 (real app + real sidecar.py + `fake_invoke.py`); `mock-ui-check.mjs`
50/50; `webview-check.mjs` 21/21.

Dev harness notes:
- A vite left running from another worktree kept :1420 despite
  `--strictPort`, so the dev scripts silently loaded that checkout's UI. The
  scripts now check that :1420 serves this checkout's `index.html`.
- `sync-check` flaked once right after a rebuild (the mock session didn't
  reach Ready in 2 min), then passed. Same cold-WebView2 pattern as
  webview-check in Phase 2.
- ⚠️ The Vast billing page shows **auto top-up enabled** ($10 when credit
  drops below $5). Test spend never got near that; noted because the money
  rule is "existing credit only".

## Phase 4 rental log (all destroyed; none running)

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52627339 | 49992718 (RTX 3060, Utah, $0.1012/hr) | Run 1: 10/10 synced; Canvas sync bug found; destroyed by Stop |
| 52630531 | 49992718 (same machine) | Run 2: 13/13; destroyed by Stop |

Phase 4 total **~$0.084** (credit $11.2925 → $11.2089; late charges may post).

## Phase 5 findings (2026-09-25)

### Decisions (user, 2026-09-25)

- **Updater key → GitHub Actions secrets** `TAURI_SIGNING_PRIVATE_KEY` /
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, plus the user's offline backup. Generated
  locally (never printed), outside the repo; only the public key is committed
  (`tauri.conf.json` → `plugins.updater.pubkey`, key id `36F5919E71F882FB`).
- **Wizard screenshots of Vast/CivitAI → ship without them** (the wizard keeps
  its text steps; the slots in `app/src/wizard/` stay optional). The user guide
  uses screenshots of SlopTweak itself from the mock run.
- **First release → v0.2.0**, unsigned. Asked again before any tag or publish.
- Code signing, per the Phase 5 brief: SignPath Foundation only (see
  Decisions §9.6); the application is the user's to submit.

### Verified

- ✅ **Local updater end to end (0.2.0 → 0.2.1, release builds, $0).** Both
  built like CI (`tauri build --no-bundle` then `tauri bundle --bundles nsis`),
  with only the endpoint overridden (`--config`) to `http://127.0.0.1:8765` +
  `dangerousInsecureTransportProtocol`. 0.2.1's installer was signed with the
  real updater key; `latest.json` came from `.github/scripts/release_files.py`.
  Installed 0.2.0 silently, launched it, and clicked **Update now** via UI
  Automation: the banner said "SlopTweak 0.2.1 is available (you have 0.2.0)",
  the installer downloaded, 0.2.0 exited 0, the passive NSIS installer ran with
  no prompts (a progress window only), and **0.2.1 was installed and relaunched
  within ~9 s** (it re-checked `latest.json` at +9 s and offered nothing).
  Registry `DisplayVersion` 0.2.1. Test install removed afterwards. What's
  **not** verified yet: the real GitHub endpoint (needs two published releases)
  and SmartScreen on a signed build.
- ✅ `tauri bundle` does **not** rebuild the exe (hash unchanged across the
  bundle step), so a SignPath-signed exe can be swapped in between
  `build --no-bundle` and `bundle`. release.yml asserts this on every run.
- The release exe's version resource: `ProductName SlopTweak`,
  `FileDescription SlopTweak`; `CompanyName` was the crate name (`sloptweak`),
  now `bundle.publisher` = "The SlopTweak contributors" (also the uninstall
  entry's Publisher). Installer 3.9 MB, per-user install to
  `%LOCALAPPDATA%\SlopTweak`, no UAC.
- ✅ The updater's `latest/download` URL skips drafts **and pre-releases**, so
  releases meant for auto-update must be published as normal releases.
- The instance asset bundle is reproducible (rebuild = pinned
  `2ff1ecf6…3811`). The app now pins
  `releases/download/v<app version>/instance-assets.tar.gz`; release.yml
  rebuilds it and fails unless the hash equals `ASSETS_SHA256`
  (`build_assets.py --check-pin`, also in CI). Debug builds default to the
  `instance-v0.1.1` pre-release (same bytes), since `vX.Y.Z` doesn't exist
  until it's published. ⚠️ Consequence: a draft release's files aren't public,
  so a release build can only start a GPU after its release is published. The
  runbook does one ~$0.05 real session right after publishing.
- Git Bash rewrites `/S` into a path (`S:/`), so the NSIS silent switch must be
  passed from PowerShell or cmd.
- `navigator.clipboard.writeText` failed in the WebView2 main window when it
  wasn't focused (CDP-driven). Copy diagnostics writes the clipboard from Rust
  (`tauri-plugin-clipboard-manager`) instead; the UI falls back to selecting
  the text.
- The updater and clipboard plugins add JS commands, but no capability grants
  them: webview-check now asserts `plugin:updater|check` and
  `plugin:clipboard-manager|read_text/write_text` are denied from the Invoke
  window, as are `copy_diagnostics` and `install_update` (26/26).
- SignPath: action `signpath/github-action-submit-signing-request@v3`
  (`f6d0478…`); input `github-artifact-id` comes from
  `actions/upload-artifact`'s `artifact-id`. Artifacts are zips, so the artifact
  configurations use `<zip-file>` roots (`.signpath/`). The Foundation's terms
  require a "Code signing policy" on the homepage with the exact line "Free code
  signing provided by SignPath.io, certificate by SignPath Foundation", team
  roles, a privacy statement, MFA, manual approval per release, and "already
  released in signed form" (🧪 probably means "released"; ask SignPath).
  signpath.org/apply renders its form with JS; field list not seen.

### As built

- **Copy diagnostics** (`diagnostics.rs`): app version, mode, OS, WebView2
  version, pinned image/asset hashes (shortened), key presence (stored/missing
  only), credit, state, the active-instance record, sync report, settings
  summary, catalog status, the state-machine **history** (new: every state-kind
  change and setup-stage change, stamped, max 200), and the log (max 300).
  The whole text goes through `redact` with every secret the app holds (Vast
  key, CivitAI key, current and recorded launch secrets) plus the shape
  patterns, and the home folder becomes `%USERPROFILE%` (case-insensitive,
  either slash, Unicode-safe). Unit tests cover known and unknown secrets, the
  user-name masking, and that useful facts survive. It's on the clipboard, and
  never sent anywhere.
- **Updates:** check 3 s after launch (Vast mode); a banner on the home screen
  (Update now / What's new / Later); **Settings → About and help** shows the
  version and has Check for updates. Install is refused while a session is
  active (in Rust and the UI), because the NSIS installer kills the process
  and would skip the last image sync and the destroy.
- **CI** (`.github/workflows/ci.yml`, $0): Rust fmt/clippy/test and TS build on
  Windows; ruff/mypy/pytest, shellcheck, and the asset-pin check on Ubuntu.
- **Release** (`release.yml`): tag `vX.Y.Z` → draft release; manual dispatch =
  dry run with artifacts only. Version fields must match the tag. Actions are
  pinned by SHA.

### Review fixes (Codex review of PR #7, 2026-09-25)

Verified locally, $0:
- **Tauri updater version binding.** `tauri-plugin-updater` 2.12 has
  `requireSignedVersion`: after checking the minisign signature it requires
  the signature's trusted comment to carry `version:<v>` equal to the version
  `latest.json` announces. CLI 2.11.5 writes it with
  `tauri signer sign --app-version <v>` (checked: trusted comment
  `timestamp:…\tfile:SlopTweak_0.2.0_x64-setup.exe\tversion:0.2.0`). Both on;
  `release_files.py latest-json` refuses an unbound signature.
- **PE version resources.** Both `sloptweak.exe` and the NSIS installer carry
  ProductName `SlopTweak` and ProductVersion `X.Y.Z` (e.g. `0.2.1`), so the
  SignPath configs restrict both to `SlopTweak` / `${version}`. The pinned
  submit action takes `parameters:` as `<name>: "<json string>"` lines.
  ⏳ Whether SignPath accepts the configs is only known once the project is
  approved.
- **curl `-H @-`** reads headers from stdin (checked against a local echo
  server), so provision.sh passes the CivitAI header that way. No header
  file, so nothing to clean up on failure.
- **Deadman** (onstart.sh): a detached loop destroys the instance with
  `CONTAINER_API_KEY` once the sidecar has been unreachable on
  `127.0.0.1:8080` for max(HEARTBEAT_MINUTES, 10) minutes. It covers a failed
  asset fetch or venv setup and a dead sidecar. Simulated against a fake API
  (DELETE sent, key on stdin only); ⏳ not yet seen on a live instance.
- **Asset pin moved** to `ea4bd0bc…` (provision.sh changed). The Phase 1
  pre-release (`instance-v0.1.0`) no longer matches, so the rebuilt bundle is
  published as pre-release `instance-v0.1.1` (2026-09-26; download checked,
  SHA-256 matches the pin) and is the debug builds' default. Whenever the
  bundle changes again, publish a new `instance-v0.1.N` and move
  `DEV_ASSETS_URL`.

Also changed: each create call uses a unique `sloptweak-<nonce>` label, and
an ambiguous create failure (network, parse, 5xx) is checked against the
instance list before giving up. An image that fails to download 5 times stays
missing (quick passes skip it, the final pass retries it) instead of being
dropped. Starting or reattaching a session and installing an update exclude
each other until the installer runs. The session log redacts the stored Vast
and CivitAI keys too, and every known secret is also masked JSON-escaped and
percent-encoded. Mock mode is debug-only.

### Acceptance status (PLAN §4 Phase 5)

| Criterion | Status |
| --- | --- |
| Signed installer installs without a SmartScreen block | ⏳ Blocked on SignPath approval. ⚠️ Known risk: even signed, a new OV certificate builds SmartScreen reputation over downloads, so early installs may still warn. |
| Auto-update works from vN to vN+1 | ✅ locally with release builds (above); ⏳ the real GitHub path needs two published releases |
| Beta users complete a session unassisted | ⏳ the user runs it; kit in `docs/beta.md` |

$0 checks at this point: `cargo test` 127 passed (117 + 10 new); clippy -D warnings clean
(debug and release); mock-ui-check 65/65; webview-check 26/26; sync-check
18/18; instance pytest 25 + release-script tests 4; ruff/mypy clean. No Vast
spend in Phase 5 so far.

## First release build on real Vast (2026-09-26)

The user installed the `v0.2.0` installer from the **draft** release and
pressed Start. A draft's files aren't public:
`releases/download/v0.2.0/instance-assets.tar.gz` returned **404**. So
`onstart.sh` failed at the `curl`, the sidecar never started, no tunnel was
published, and the onstart deadman destroyed each instance ~10 min after
it started (13 min from create). The app retried 3 times (RTX 3070 CA,
RTX 3090 US, RTX 3090 BG; ~$0.10 total, all destroyed) and blamed the host
("the GPU host removed the machine"). Its diagnostics showed `stage: null`
throughout and nothing pointing at the bundle.

Fixed in 0.2.1:
- **Pre-rent asset check** (`assets.rs`): in Vast mode, `start_session`
  downloads the bundle the way `onstart.sh` does and checks
  `ASSETS_SHA256` before renting. It was checked live: the draft URL gives
  "HTTP 404 … release may not be published yet. No GPU was rented.",
  `instance-v0.1.1` passes, and `instance-v0.1.0` fails the hash.
- An instance that the host reported `running` but whose sidecar never
  answered, and which then vanished, is reported as "SlopTweak's setup never
  started on it", not as a host removal.
- A log line (so it shows in diagnostics) once the host has said `running`
  for 4 min with no sidecar answer, saying whether a tunnel was published.
- Mock behaviour `nosidecar` and session tests for both paths.

Lesson for releasing: don't press Start on a draft build (already in
`docs/releasing.md` step 6); the app now refuses at $0 instead.

## Model default settings (Invoke 6.14.1 source, 2026-09-26)

Checked against the `v6.14.1` tag (commit `027be7e2`), then live (below).

- ⚠️ **Invoke doesn't apply a model's `default_settings` when you select
  it.** Only the ✨ **Use default settings** button (`PiSparkleFill`, by the
  main model picker, `UseDefaultSettingsButton.tsx`) dispatches
  `setDefaultSettings`. Its tooltip lists the settings that don't match, and
  it's disabled when everything already matches. `modelSelected`,
  `modelsLoaded` and `appStarted` never read `default_settings`. That's why
  the Phase 6 sessions showed the UI's own 7.5 / 30 for every model.
- Invoke already sets defaults at registration
  (`MainModelDefaultSettings.from_base`, called from
  `ModelConfigFactory`): SDXL gets only 1024×1024, and **Anima gets 35
  steps, CFG 4.5, 1024×1024, the same for Turbo** (Invoke has no Anima Turbo
  variant). So without our override, the button would put Turbo on 35 / 4.5.
- Update: `PATCH /api/v2/models/i/{key}`, body `ModelRecordChanges`
  (`{"default_settings": {...}}`). It **replaces `default_settings` as a
  whole** (`model_records_sql.update_model` copies each field that is set),
  so read the record first and merge. `MainModelDefaultSettings` has
  `extra="forbid"`: `vae, vae_precision, scheduler, steps (>0),
  cfg_scale (≥1), cfg_rescale_multiplier, width, height, guidance,
  cpu_only, fp8_storage`. The body field is a union with the LoRA,
  control-adapter and external-API settings types, and `{width, height}`
  alone would also match the external one, so always send a main-only key
  (cfg/steps/scheduler).
- Find the key with `GET /api/v2/models/?model_type=main` → `{models:
  [...]}`. An in-place install records the absolute path as `path` and
  `source`.
- `scheduler` is Invoke's SD scheduler list (`euler_a` = Euler Ancestral).
  **Anima has its own `animaScheduler` parameter** (default `euler`), so
  `default_settings.scheduler` does nothing for Anima; the catalog rejects
  it there.
- Catalog values: **Banana Splitz** `euler_a` / CFG 5 / 30 steps. The card
  says v3.0+ is "for Euler a sampler only" and gives no CFG or steps. The
  CFG and steps come from its v1.2.1 CivitAI gallery: of 174 images with
  metadata, CFG 3.5–5 and 30 steps are the most common (20 and 14 steps
  also common). **Anima Aesthetic** CFG 4.5 / 35 (card: 30–50 steps,
  CFG 4–5; same as Invoke's own). **Anima Turbo** CFG 1 / 10 (card: CFG 1,
  8–12 steps; 10 is what Phase 6 tuning used).
- As built: the catalog carries `default_settings` (validated in
  `catalog.rs`); `launch_spec` puts it on the main file's `MODELS_B64` entry;
  `instance/model_defaults.py` (stdlib only) merges and PATCHes after
  registration, and a failure is only logged (`model-defaults.log`). Asset pin
  → `16e68e06…`; debug builds point at pre-release `instance-v0.1.2`
  (published 2026-09-26; downloaded back, SHA-256 matches the pin). Older apps ignore the new catalog field, and older
  bundles ignore the new MODELS_B64 key.
- ✅ **Live (2026-09-26, instance 52802661, offer 48529478, RTX 3060 12 GB,
  New Brunswick, $0.0838/hr incl. storage, $0.0039/GB down):** all three
  models on one instance (`launch_dev.py create --model …` ×3; 5 files,
  16.7 GB, shared Anima files once). Image was cached: downloading after
  93 s, Ready at **532 s** (downloads ~50–110 MB/s). `GET /api/v2/models/`
  via the sidecar with the bearer showed, for each main model, the catalog
  values plus Invoke's own 1024×1024 kept: Banana Splitz `euler_a` / 30 /
  CFG 5.0; Anima Aesthetic 35 / 4.5; Anima Turbo 10 / 1.0. ⏳ The ✨ click in
  the UI wasn't done (the agent's permission check blocked reading the login
  ticket); what the button does is from source only. Spend **$0.079**
  (credit $10.7214 → $10.6420). An earlier attempt (52802144) was stopped
  while loading and cost $0.0002.

## Rental log, model default settings

| Instance | Offer | Outcome |
| --- | --- | --- |
| 52802144 | 48529478 (RTX 3060, NB) | Stopped while loading; gone on check |
| 52802661 | 48529478 (RTX 3060, NB) | 3/3 PASS; destroyed by the runner |

## Tutorial v2 groundwork (Invoke 6.14.1 source, 2026-09-26)

Read from `en.json`, `useHotkeyData.ts`, and `useAutoFitBBoxToMasks.ts`
at tag `v6.14.1`. Not yet checked in a live instance.

- **Fit Bbox To Masks**: a canvas toolbar button, hotkey **Shift+B**
  (**Fit Bbox To Layers** is Shift+N). One-time action, not a mode. It fits
  the union of visible inpaint masks, pads by `maskBlur + 8` px, and snaps
  to the bbox grid. For a small mask (eyes) that leaves almost no context,
  so enlarge the bbox by hand afterward.
- **Scale Before Processing**: *Auto* scales the bbox area to the model's
  best size before generating; *Manual* sets Scaled W/H. This is Invoke's
  version of "inpaint only masked at full resolution".
- Denoise controls: **Denoising Strength**; per-mask **Denoise Limit** and
  **Image Noise**; **Optimized Image-to-Image** (Flux only, beta).
  Blending: **Mask Blur**, **Coherence Pass** (Mode, Edge Size, Min
  Denoise).
- **Prompt Templates** (code calls them "style presets"): positive and
  negative prompts with a `{prompt}` placeholder; **Create Prompt
  Template**, **Flatten selected template into current prompt**, import
  from CSV/JSON (columns `name`, `prompt`/`positive_prompt`,
  `negative_prompt`). Not tied to a model. **Trigger Phrases** (Model
  Manager) is a separate insert-by-hand picker.
- Gallery → canvas: **New Canvas from Image → As Raster Layer (Resize)**
  (already used by v1); **Send To Canvas** also exists.

### Label check for the v2 copy (source, tag `v6.14.1` = commit `027be7e`)

Every label and hotkey the Phase 6 copy names, read from `en.json` and the
components at the tag. Still to confirm live during tuning.

| Copy says | Source | Where it is |
| --- | --- | --- |
| **Generate** tab | `ui.tabs.generate` | left tab bar |
| **Width** / **Height** | `parameters.width/height` (`Dimensions*.tsx`) | **Image** accordion (Generate tab); 832×1216 are multiples of 64, so no snapping |
| **Add Negative Prompt** | `common.addNegativePrompt`, `NegativePromptToggleButton.tsx` | ⚠️ the negative box is **hidden by default** (`negativePrompt: null`); a ± icon button on the positive prompt box shows it |
| **Seed**, **Random** | `parameters.seed`, `common.random` | **Image** accordion; Random is a switch |
| Prompt templates | `StylePresetMenuTrigger.tsx`: a bar above the prompt showing **Choose Prompt Template** (`stylePresets.choosePromptTemplate`) with a caret (**View Template List**) | menu has **My Templates** / **Default Templates**, and a **+** button **Create Prompt Template** |
| Template form | **Name**, **Positive Prompt**, **Negative Prompt**, **Insert placeholder**, **Save** | placeholder is literally `{prompt}` (`PRESET_PLACEHOLDER`); without it the template is appended to the end |
| **New Canvas from Image → As Raster Layer (Resize)** | `ContextMenuItemNewCanvasFromImageSubMenu.tsx` | gallery right-click. `withInpaintMask: true`: it resets the canvas, adds the image as a raster layer, then adds an empty **Inpaint Mask** and selects it. "(Resize)" re-uploads the image at the model's optimal area (`calculateNewSize`), as an intermediate |
| **Brush** **B**, **Bbox** **C**, **Eraser** **E**, **Move** **V**, **Undo** Ctrl+Z | `useHotkeyData.ts` | canvas hotkeys |
| **Fit Bbox To Masks** **Shift+B** | `CanvasToolbarFitBboxToMasksButton.tsx` (tooltip `controlLayers.fitBboxToMasks`) | canvas toolbar |
| **Reset Layer** **Shift+C** | `hotkeys.canvas.resetSelected` | clears the selected Inpaint Mask / Regional Guidance |
| **Scale Before Processing**: None / **Auto** / Manual | `BboxScaleMethod.tsx` | Canvas tab → **Image** accordion → **Advanced Options** expander. **Default is Auto** (`scaleMethod: 'auto'`), so stage 4 only has to point at it |
| **Denoising Strength** | `ParamDenoisingStrength.tsx` | top of the canvas **Layers** panel; disabled with a badge when there's no raster content |
| **Opacity** | `EntityListSelectedEntityActionBarOpacity.tsx` | the bar above the layer list; applies to the **selected** layer; 0–100 % number box with a slider dropdown |
| **Add Layer** (+) → **Raster Layer** | `EntityListGlobalActionBarAddLayerMenu.tsx` | bar under the layer list (groups **Regional** / **Layers**) |
| Brush colour | `ToolFillColorPicker.tsx`: **Foreground Color** / **Background Color** swatch (aria **Fill Color**); **D** resets, **X** swaps | canvas toolbar |
| **Accept (Enter)**, **Save To Gallery** | `StagingAreaToolbarAcceptButton.tsx` (Enter hotkey), `…SaveSelectedToGalleryButton.tsx` | staging toolbar under the canvas |

- **Accept doesn't touch the mask** (`StagingArea/context.tsx`): the result
  becomes a new raster layer, the staging session resets, and the Inpaint
  Mask keeps what was painted. Stage 5 therefore tells the user to clear it
  (**Shift+C** with the mask selected) before masking the visor.
- Upload API (`routers/images.py`): any `image/*` content type that PIL
  opens is accepted (415 otherwise), so the fallback can stay **WebP**.

### Tutorial v2 (as built, before live tuning)

- Replaces the v1 vase tour (`tutorial-sample.jpg` and
  `dev/make-tutorial-sample.py` are gone). Same injection and isolation as
  v1 ("Tutorial (as built)" above): plain page JS in an open shadow root,
  no capability, requests only to its own origin.
- A home card (Start / **Continue stage N**, and a list to jump to any
  stage), then stages 1–5 with 3, 3, 2, 6, and 5 cards. Stages 4 and 5
  entered from the home card get one extra first card ("Get the picture on
  the canvas": paste the prompt, **Use ours instead**, open it on the
  canvas), because a new GPU has an empty gallery and canvas.
- **Resume across GPUs:** localStorage is per tunnel origin, so the app keeps
  the stage. New signals, both same-origin navigations that `on_navigation`
  blocks: `/__sloptweak/tutorial/stage/<1-5>` (strict: one digit, nothing
  after it) saves `tutorial_stage` in settings.json, and `…/model-page`
  opens the current model's catalog page in the browser. The page could
  fake either; the worst it can do is set a stage number or open that one
  validated page (https, `civitai.com` / `huggingface.co`, no port or
  userinfo; `Model::page_url`), at most once per 5 s. Skip keeps the stage
  (sets `tutorial_done`); Done sets `tutorial_done` and resets the stage to 1.
- Auto-advance (queue `completed` above a per-card baseline) on the cards
  that end with **Invoke**: 1.2, 4.4, 4.5, 5.4 (numbered from 1).
- Tuned numbers, seeds, and tags are in one `TUNE` object at the top of
  `tutorial.js` (values: "Phase 6 tuning" below).
- `fake_invoke.py --overlay` serves the overlay on every page load and
  answers the signal URLs with 204 (the page stays, as in the app), listing
  them in `/__fake/state`. It also rejects non-`image/*` uploads with 415,
  like Invoke. Checked in the browser pane: all five stages, auto-advance on
  fake generations, the WebP upload (decodes at 832×1216), stage signals
  `stage/2`…`stage/5` then `done`, and a new-GPU resume at stage 5. The
  tallest card is 338 px (fits a 720 px window).

### Tutorial v2 + the v1 feedback round (merge, 2026-09-26)

The Krea 2 branch's v1 tutorial changes were ported into v2 when merging
main (user decision): the home card opens centered over a dimmed page; step
cards and the minimized pill start bottom-right (16 px) and drag by their
title line (position kept on screen, saved in the v2 state); a highlight
ring on steps whose click target is one of the checked 6.14.1 labels
(Generate, Add Negative Prompt, Create/Choose Prompt Template, Invoke, the
canvas menu labels, Inpaint Mask, Scale Before Processing / Advanced
Options, Denoising Strength, Accept, Add Layer, Opacity); and a last
stage-5 card, "Where to go next", with the Invoke docs links
(`/__sloptweak/docs/<key>` → `remote::invoke_docs`). Stage 1 no longer
asks for ✨ since `defaults.js` applies steps/CFG, except for models whose
catalog settings set a scheduler (Banana Splitz): 6.14.1's recall handler
has no scheduler case, so there the card still says to click ✨.
sync-check covers the docs step, the placement, and the centered home card;
⏳ the ring targets and dragging in v2 aren't checked against live Invoke yet.

### Tutorial v2 copy round (user feedback, 2026-09-26)

- Audience: not assumed technical. The copy keeps Invoke's own UI terms
  (bbox, Scaled Bbox, Denoising Strength) so the UI makes sense, but drops
  internals (scheduler, CFG, Scale Before Processing). No talking down:
  "NSFW content", not "adult pictures".
- Prompting advice: match the captions the model was trained on. Templates
  are framed as automating the repeated part (quality tags, standard
  negative), not a second lesson on reading the model page.
- "Use ours instead" is always optional; nothing says the GPU starts empty.
- Regenerating is mentioned twice (stage 1 end, "Keep the best one"), with
  the note that Random must be on or the same seed gives the same picture.
- Eye recolor first try is **0.2** (0.3 turned Banana Splitz's eyes too
  green for the "too weak" demo); the follow-up says the eyes barely change.
- The visor text goes at the **start** of the prompt (earlier words weigh
  more). 0.7 was tuned with it at the end; the user judged it fine without a
  re-tune.
- Stage 5 moves the card to the bottom left (it covered the layer list); any
  other stage drops that position, so a replay starts bottom-right again.
- Checked: all cards in the browser pane via `fake_invoke.py --overlay`;
  sync-check 60/60, mock-ui 65/65, webview 26/26; cargo test 158, clippy clean.

### Closing the Invoke window asks to stop (2026-09-27)

- Closing the Invoke window while a session is active shows a native
  "Stop renting the GPU?" prompt (`ask_stop_on_invoke_close`, lib.rs). The
  remote window has no capabilities, so it's a Rust-side dialog.
- tauri-plugin-dialog 2.7.3 → rfd 0.16 with `common-controls-v6`: a
  **TaskDialog** with Yes/No common buttons and `nDefaultButton: 0`, so the
  first button (**Yes**) is the default (Windows docs). It also allows
  cancellation (Esc, its own X) → `Cancel`; we treat that as "never mind"
  and leave Invoke open. Yes → close + `request_stop`; No → close only.
- `dev/win-dialog.mjs` drives it by window message (WM_CLOSE on the Invoke
  window, `TDM_CLICK_BUTTON` on the dialog). sync-check 64/64 covers Cancel,
  No, and Yes (state `ready`/`ready`/`idle`).

### Codex beta-risk review of v0.2.3 (2026-09-27)

Four points; verdicts after checking the code:

1. **Missing `CONTAINER_ID`/`CONTAINER_API_KEY` → no self-destroy.** Not a
   live risk. The tunnel host reaches the app only through the instance
   label, and `provision.sh` publishes that label with the same credential.
   Without it the app never connects, the attempt fails at the ready
   timeout, and the app destroys it with the user's key. Vast has always
   set both (§2). Not changed (it would need a new asset bundle and a paid
   run).
2. **Ambiguous create found late → untracked until restart.** Valid. After
   `find_created` gives up (~15 s), `destroy_late_create` keeps polling for
   the attempt's unique label for 10 min and destroys the instance if it
   appears. It matches only that label, so a friend's session on a shared
   account is never touched. Test: `late_create_is_destroyed_in_the_background`
   (mock `LateCreate`).
3. **Output folder changed mid-session → earlier images look missing.**
   Valid (UX). The folder is now locked while a session is active:
   `pick_output_folder`/`reset_output_folder` refuse, and Settings disables
   the buttons with a note. sync-check covers it.
4. **Unsigned installer.** Known; SignPath is pending. Until then, send the
   release link and the SHA-256 from the release notes through a trusted
   channel.

### Phase 6 tuning (live, 2026-09-26) ✅

Three held sessions (`dev/phase6-session.mjs`), one per catalog model; all
on an **RTX 5060 Ti 16 GB** (Blackwell, cc 12.0, Connecticut, $0.1559/hr),
which the app picked as the cheapest offer. **Blackwell works** with the
pinned Invoke 6.14.1 image (first time on this GPU generation). Each stage
was done once through the real UI over CDP (label check + graph capture),
then varied by replaying the captured graph through
`POST /api/v1/queue/default/enqueue_batch` with edited seed / denoise /
crop / mask (`dev/phase6-lib.mjs`). Outputs in `.dev/phase6/` (not
committed).

**Live UI checks** (Banana Splitz and Anima Aesthetic): every label the copy
names is on screen: Generate, Width, Height, Seed, Random, Add Negative
Prompt (± on the prompt box; the negative box then appears), Choose Prompt
Template, View Template List, Assets, New Canvas from Image → As Raster
Layer (Resize) (`[role=menuitem]`), Inpaint Mask, Raster Layer, Denoising
Strength, Opacity, Advanced Options, Scale Before Processing (**Auto** by
default), Fit Bbox To Masks, Add Layer, Fill Color, Accept (Enter), Save To
Gallery, Discard All, CFG Scale, Steps. **Shift+B** fits both eye masks
(Bbox 264×144 → Scaled Bbox 1392×760); **Shift+C** clears the selected
mask. New live facts:

- The canvas's top-left corner shows **Bbox: W×H px / Scaled Bbox: W×H px**,
  the visible proof of Scale Before Processing. Stage 4 points at it.
- **While tries are staged, the canvas can't be painted** (brush, Shift+C do
  nothing) and Invoke re-runs the old bbox. Stage 5 says to Accept first.
- A bbox with no raster content under it makes a plain txt2img graph and
  disables Denoising Strength.
- Tight bbox on one eye at the default 0.75: the model drew a whole tiny
  woman inside the eye. The "the bbox is what the model sees" lesson, live.
- "(Resize)" on Anima makes the layer 848×1240 (its optimal area), not
  832×1216.
- Invoke's defaults are **CFG 7.5, 30 steps** for every model: Anima
  Aesthetic comes out oversaturated (its card says CFG 4–5), and Turbo
  looks burned (card: CFG 1, 8–12 steps).

**Results** (seeds 1/2/3 for the inpaints; our portrait unless noted):

| | Banana Splitz XXL | Anima Aesthetic | Anima Turbo (CFG 1, 10 steps) |
| --- | --- | --- | --- |
| Stage 1, 8 seeds at 832×1216 | all usable, SFW; **42** clean front view | all usable, SFW (flat, oversaturated at CFG 7.5); **42** | defaults burned; at CFG 1 three of four seeds carry a watermark/signature; **123** clean |
| Eyes at 0.3 | muddy olive, broken pupils stay (own seed-42 image: still red) | still red | still red |
| Eyes at 0.55 | clean green, artifacts fixed | green | olive; **0.65** green (0.7: one seed winks) |
| Visor, 50 % blue band painted | clear see-through blue visor at 0.6–0.75, cleanest **0.7** | blue visor at all; flat at 0.6, glassier 0.7–0.75 | visor at 0.7–0.75 |
| Visor, no paint, 0.7 | thin clear glasses / face lines, no blue visor | nothing / small cyan strip | nothing / faint gray strip |
| Template (page tags) | not tried live | visibly better: less oversaturated, real shading | — |

- At **CFG 1 the negative prompt does nothing** (no negative guidance), so
  `nsfw` can't keep Turbo safe. The Turbo copy adds `safe,` to the prompt
  (Anima's own safety tag); all Turbo tests were SFW.
- Chosen: seed 42 / 42 / 123; eye denoise 0.3 then 0.55 (Turbo 0.65);
  visor band layer at 50 % opacity, denoise 0.7 (0.6–0.75). The plan's
  alternative (lower the accepted result's opacity) isn't needed.
- Harness notes: model keys are per install (a graph's `vae_model` /
  `qwen3_encoder_model` keys from one instance fail with
  `UnknownModelException` on another); the queue helper must count
  `failed` too or it waits forever.

### Phase 6 rental log (all destroyed; none running)

| Instance | Model | Ready in | Held | Cost |
| --- | --- | --- | --- | --- |
| 52786625 | Banana Splitz XXL | 356 s (cold) | 23.5 min | ~$0.069 |
| 52790099 | Anima Aesthetic | 163 s | 20 min | ~$0.063 |
| 52793084 | Anima Turbo | 218 s | 21.7 min | ~$0.079 |

Phase 6 total **~$0.21** (credit $10.9484 → $10.7341; late charges may post).

### Tutorial v2 fallback asset

`app/src-tauri/assets/tutorial-portrait.webp` (832×1216, lossy VP8). The
user's file carried only an sRGB ICC chunk (Google 2016, no EXIF/XMP); it
was rewritten as a plain `RIFF/WEBP/VP8 ` container with the same bitstream
(pixels identical, 49,480 bytes). Uploaded as `image/webp`.

### Re-tune at the catalog settings (live, 2026-09-26) ✅

The Phase 6 numbers for Banana Splitz and Anima Aesthetic were tuned at
Invoke's generic CFG 7.5 / 30 steps. Stage 1 now has the user click ✨, so
they were re-checked at the catalog settings: Banana Splitz Euler a / CFG 5
/ 30, Aesthetic CFG 4.5 / 35 (Anima scheduler unchanged, `euler`). Turbo
was already tuned at CFG 1 / 10.

- **How:** one instance with both models (`launch_dev.py create --model`
  ×2), then the saved Phase 6 graphs (`graph-generate.json`,
  `graph-inpaint.json`) replayed through the sidecar with the bearer:
  model keys and hashes remapped to the new instance, the saved eye and
  visor crops and masks re-uploaded, settings, seed, prompt and denoise
  edited, then `POST /api/v1/queue/default/enqueue_batch` with
  `{"batch": {"graph", "runs": 1}, "prepend": false}`, polling
  `GET /api/v1/queue/default/i/{id}`. 44 images, no UI. The script was a
  one-off in the agent's scratchpad (not committed).
- **Instance 52807964**, offer 43619154, RTX 5060 Ti 16 GB, British
  Columbia, $0.1543/hr incl. storage, $0.0026/GB down. The first choice
  (offer 48529478) was gone at create time, and nothing was rented then.
  Ready in **609 s** (cold). Banana Splitz ~13 s per 832×1216 image; Anima
  Aesthetic ~35 s per image. Spend **$0.086** (credit $10.6420 →
  $10.5557).

| | Banana Splitz (Euler a, CFG 5, 30) | Anima Aesthetic (CFG 4.5, 35) |
| --- | --- | --- |
| Stage 1, 8 seeds at 832×1216 | all usable, SFW; **42** still a clean front view | all usable, SFW, less flat and oversaturated than at 7.5; **42** clean front view |
| Eyes at 0.3 | **changed:** yellowish green, broken pupils fixed (at 7.5: muddy olive, pupils broken) | still red |
| Eyes at 0.45 | green | red to brownish |
| Eyes at 0.55 | clean green | green (seed 1 clean) |
| Eyes at 0.65 | green | green |
| Visor, 50 % band | see-through visor at 0.6–0.75, **0.7** clean on both seeds | flat at 0.6, glassier at **0.7**–0.75 |

Kept: seeds 42 / 42 / 123, eyes 0.3 → 0.55 (Turbo 0.65), visor 0.7. The
only copy change is what 0.3 does, now per model (`TUNE.eyeLowResult`).

### Re-tune rental log (all destroyed; none running)

| Instance | Offer | Outcome |
| --- | --- | --- |
| — | 48529478 (RTX 3060, NB) | Create refused (offer gone); nothing rented |
| 52807964 | 43619154 (RTX 5060 Ti, BC) | 44/44 images; destroyed by the runner |

## Release 0.2.2 check (2026-09-26) ✅

`releasing.md` step 2 with the 0.2.2 debug build (bundle `instance-v0.1.2`,
pin `16e68e06…`): `TEST_MODEL=banana-splitz-xxl GENERATE=1 MAX_DPH=0.25
MAX_SESSION_MINUTES=30 node dev/vast-acceptance.mjs r1` (the two caps are
new env overrides). The app picked offer 38666258, RTX 3090, Bulgaria,
$0.2106/hr + $0.018 download, instance 52819603. Ready in **162 s** (image
cached); one image in 15 s; Invoke in the app window, remote IPC denied,
model registered, cost title, Stop destroys, record cleared, machine
remembered as good: **11/11**. Spend ~$0.025 (credit $10.5524 → $10.5273).
$0 checks at the same commit: cargo test 144, clippy, `npm run build`,
mock-ui-check 65/65, webview-check 26/26, sync-check 50/50, instance
pytest 33, ruff/mypy, `build_assets.py --check-pin`.

## Release 0.2.3 check (2026-09-26) ✅

Krea 2 / Kroma catalog, automatic model defaults, saved templates and
workflows, and the tutorial copy round (PR #12). `instance/` is unchanged
(bundle pin `16e68e06…`, `--check-pin` matches), so `releasing.md` step 2's
real-Vast run was not repeated; PR #12's live runs cover the app changes.
$0 checks: cargo test 158, clippy, `npm run build`, mock-ui-check 65/65,
webview-check 26/26, sync-check 60/60, instance pytest 33, ruff/mypy.

## Release 0.2.4 check (2026-09-27) ✅

The close-Invoke prompt and the beta-risk review fixes (PR #14).
`instance/` is unchanged (pin `16e68e06…`, `--check-pin` matches), so no
real-Vast run. $0 checks at PR #14's head (the code on `main`): cargo test
159, clippy, typecheck, sync-check 65/65, mock-ui-check 65/65,
webview-check 26/26.

## Still open

- ~~Live upstream catalog edit~~ **done (2026-09-25).** Merging PR #3
  (Anima) changed `catalog.json` on `main`. The next launch logged
  `catalog: 3 models from https://raw.githubusercontent.com/…/main/…` and
  showed all three models ("updated just now"); earlier the same fetch
  returned 1. The "no rebuild needed" part is covered by mock-ui-check (an
  upstream edit shows up in a running app without a rebuild), because the
  live build also bundles the new catalog.
- ~~Wizard screenshots~~ **shipping without them (user decision,
  2026-09-25).** Still possible later: Wizard screenshots of the logged-in
  Vast/CivitAI pages. The Chrome profile
  is signed in now (2026-09-25), but Claude in Chrome's screenshots here only
  come back to the agent; `save_to_disk` wrote no file anywhere findable, so
  nothing could be cropped/blurred into the repo. Drop PNGs into
  `app/src/wizard/` (`vast-signup`, `vast-billing`, `vast-keys`,
  `civitai-signup`, `civitai-keys`) by hand. Blur the credit, card digits,
  email, and any key.
- Tutorial copy was checked against Invoke 6.14.1. A future image bump must
  re-check the labels (`tutorial.js` header) and the queue/image API shapes
  (`sync.rs`).
- Phase 6: tuned and label-checked live (above). Not done: a full
  click-through of all five stages by a person on a clean install (PLAN
  acceptance), and the Banana Splitz template live. Dev scripts that use the
  main window's CDP port need the installed SlopTweak closed (same WebView2
  profile, so the debug port is ignored).
- ~~Invoke's per-model defaults don't match the models~~ **done
  (2026-09-26, PR #9):** the catalog's `default_settings` are in each
  model's Invoke config, and stage 1 has the user click ✨ to load them. The
  tutorial numbers were re-tuned at those settings (below).

## Release 0.2.5 check (2026-10-01) ✅

Krea 2 Turbo now installs the SNOFS LoRA (PR #17) and Wulver Turbo is in the
catalog (PR #16). `instance/` is unchanged (pin `16e68e06…`, `--check-pin`
matches), so no new real-Vast run beyond the SNOFS one above. $0 checks:
cargo fmt, clippy, cargo test 159, typecheck. Existing installs get the
catalog changes from `main` without updating; 0.2.5 refreshes the bundled
fallback copy.

## Krea 2 edit spike — Phase A (2026-10-02, research only, no spend)

Spend: **$0.00**. No Vast call was made, so credit before/after wasn't read.
Prompt: `docs/spikes/krea2-edit-spike.md`. Everything below is from public
pages and APIs read today; nothing was run.

### Pinned versions

| Piece | Pin | Notes |
| --- | --- | --- |
| ComfyUI | tag `v0.38.0` (2026-09-29), tag ref `6b747c04…` | Native Krea 2 is `2a610155…` (#14589, 2026-06-22). Ostris/identity reference-latent support is `c9602625…` (#14843, 2026-07-19). First tag with both: **v0.29.0** (2026-07-29). v0.28.0 has neither edit support. |
| ComfyUI-Krea2-Ostris-Edit | `7756566160c4a1b24bb1bd9f0ff3ced1a83d7547` (2026-07-17) | MIT, 9 files, no dependencies. Ships `workflow/Krea2_Ostris_Edit.json`. |
| ai-toolkit | `ecee894ed2b1f3716d9d7326693061ec1a3105bb` (2026-09-27) | Krea 2 code in `extensions_built_in/diffusion_models/krea2/`. |
| comfyui-krea2edit (benchmark) | `86f886dac23013d88996e3a2e99093ba44d322fb` (2026-07-29) | The prior-art kit pins `bdfa8b26…` instead. Pick one in the run sheet. |
| conradlocke/krea2-identity-edit (HF) | rev `89e9e7a0…` | v1.2 is 1,828,256,432 B, rank 256, fp16. `_r64` is 457 MB, `_r128` is 914 MB. |
| Comfy-Org/Krea-2 (HF) | rev `eb1eddd3…` (2026-09-23) | The kit pins `952f49d4…`. |
| lodestones/Kroma (HF) | rev `b921d45c…` | v0.3 turbo/base present. |
| Vaelico/Wulver (HF) | rev `c77ac3a1…` (earlier findings) | |
| ostris/krea2_turbo_training_adapter (HF) | rev `64ba06d2…` | `krea2_turbo_training_adapter_v1.safetensors`; `license:other`. |

### Verified

- ✅ **The text encoders have the vision weights.** Safetensors headers of
  both `qwen3vl_4b_bf16` and `qwen3vl_4b_fp8_scaled` in `Comfy-Org/Krea-2`
  contain 315 `model.visual.*` tensors. The fp8_scaled file (5.2 GB) is
  enough.
- ✅ **How the Ostris path injects references** (from `nodes.py`, the node
  README and `krea2.py` in ai-toolkit):
  - *Qwen3-VL tokens.* Each reference is downscaled (never upscaled) to fit
    **384×384 total pixels**. The prompt becomes
    `Picture 1: <|vision_start|><|image_pad|><|vision_end|>` … then the user
    text, through Krea's conditioning template. At most **3** references.
  - *Reference latents.* With a VAE connected, each reference is resized to
    fit **1 MP**, keeps its own aspect ratio, is snapped to 16 px, and is
    VAE-encoded. They ride on the conditioning as `reference_latents`.
  - *Model patch.* Reference tokens are appended to the image token sequence.
    Reference *i* gets RoPE axis-0 index `i+1` (the target is 0) and its own
    y/x grid. They are modulated at **timestep 0**, while the noisy tokens use
    the real t. An optional `kv_cache` caches their K/V, but only works for
    LoRAs trained with ai-toolkit's `kv_cache` model kwarg.
  - *Training match.* ai-toolkit with `arch: krea2`, `model_kwargs.edit: true`
    sets `encode_control_in_text_embeddings`, `has_multiple_control_images`
    and `use_raw_control_images`. Controls keep their own size, capped at
    1 MP (`control_image_max_pixels`). The VLM budget is `vlm_max_pixels`
    (384²). Dataset keys are `control_path`, or `control_path_1..3`
    (`toolkit/config_modules.py`).
  - *What a dataset must look like:* a target image plus caption per sample,
    and 1–3 reference images per sample in parallel folders. The exact
    file-matching rule (same filename vs. folder order) was not read; check
    `toolkit/data_loader.py` before writing a dataset. ~1,750 steps per
    concept is the reported figure. Training uses
    `ostris/krea2_turbo_training_adapter`.
- ✅ **Public Ostris-format edit LoRAs exist** (all `ss_base_model_version:
  krea2`, ai-toolkit-trained, Krea 2 Community License):

  | LoRA | Rank / size | What it does | Fit for us |
  | --- | --- | --- | --- |
  | `ostris/krea2_turbo_style_reference` (rev `269e1e42…`) | 64 / 457 MB | Style from 1–2 references, "thousands of curated pairs". | Tests the nodes and transfer. Not an identity LoRA. |
  | `reverentelusarca/krea2-detail-enhancer-edit-lora` (rev `5f905aa5…`) | 32 / 229 MB | Trigger "enhance this image", 3,000 steps. Author calls it "highly experimental". | Best single-image edit smoke test. |
  | CivitAI 2758883 "Droste effect [Krea2-Edit]" | not read | Concept. | Skip. |

  **None is an identity-preserving or two-character LoRA.** Ostris's
  `Krea2OstrisEdit` HF repo is a diffusers pipeline, not a LoRA. The custom
  edit LoRA the plan wants would have to be trained (Phase C).
- ✅ **Case 6 prior art.** The kit's `krea-2` stack (verified 2026-08-09)
  pairs Identity Edit v1.2 with **Kroma v0.2 turbo**, and its workflow
  `kroma_reference_edit.json` uses `Krea2EditModelPatch` +
  `Krea2EditGroundedEncode`. So the benchmark can run on Kroma directly, not
  only on stock Turbo.

### Differs from assumptions

- ⚠️ **ComfyUI's own `krea2` code has reference-image support built in**
  (#14843, "regular and timestep zero reference images … for ostris and
  identity edit ref loras"). The Ostris nodes may be thinner than assumed;
  confirm in Phase B that case 1 needs no other custom code.
- ⚠️ A fetch of the Kroma card said v0.2 / MIT while the HF repo lists v0.3.
  Re-read the card before citing it.
- ⚠️ Rank 32 and 64 LoRAs are not comparable to the rank-256 identity LoRA
  for VRAM or transfer.

### Licenses (Krea 2 Community License, PDF read in full)

- Commercial use only if company-wide trailing-12-month revenue is **< $1M**
  (§2.3); above that needs an Enterprise License. "Commercial Use" is broad
  (any revenue, direct or indirect).
- Derivatives explicitly include fine-tuned, distilled and **merged** models
  (§1). You own your derivative, subject to Krea's rights (§5.2). Outputs are
  yours (§5.3).
- Distributing a model, or a service containing one, requires: a copy of the
  license for recipients, "Krea" at the **start of the model's name**, a
  NOTICE file with the attribution line, and a statement that you modified it
  (§3.1, 3.2). Terms you add must not conflict.
- **§4.2 requires reasonable content filters** on any deployment (examples:
  Falconsai/nsfw_image_detection, NudeNet). Plus the Acceptable Use Policy
  (a separate document, not read) and an indemnity from you to Krea (§8).
- Nothing in the text addresses **renting a GPU** or running on third-party
  hardware. It reads as allowed: that is use, not distribution. 🧪 Not legal
  advice.
- Kroma: HF tag says Krea-2 license on the base weights, delta MIT. Wulver:
  Krea 2 Community License, "not affiliated with Krea". Neither states more
  about redistributing merged weights.
- ⚠️ **§4.2 collides with PLAN §9.3** (content policy). Unresolved; the
  user's call.

### Prior art: `manage-creative-vast` (kit at `~/.codex/skills/manage-creative-vast/assets/vastai-creative-kit`)

Checked against our rules:

| Rule | Kit | Verdict |
| --- | --- | --- |
| Binds 127.0.0.1 | `--listen 127.0.0.1`; nginx and gateway on 127.0.0.1; SSH forwards | ✅ |
| Keys in env only | Vast key in WSL `~/.config/vastai/` files | ⚠️ different, not env |
| Destroy on every exit path | `destroy` is manual only; the watchdog **stops, never destroys**; policy `stop_destroys_instance: false` | ❌ a stopped instance still bills storage |
| Instance id printed first | recorded in a state file; no print-first guarantee found | ⚠️ unverified |
| Cost policy | 48 GB min, 220 GB disk, ≥500 Mbps, ≤$1/hr, compute capability ≥ 8.0, 6 h hard stop | ⚠️ a persistent-runtime design, tighter than we want |

Reusable as **data**, not as a runner: pinned manifests (`krea-2.json`, the
Wulver stack), `kroma_reference_edit.json`, and the Wulver workflows. For
Phase B, use a throwaway script outside the repo that wraps the creation call
in try/finally destroy.

### Phase B run sheet (proposal, not approved)

- **GPU:** one 48 GB card (RTX A6000 class). Kroma/Wulver bf16 are 25.6 GB
  and ComfyUI also needs room for the 4B encoder, VAE and activations. Our
  2026-09-26 run had a clean 12 s warm image on an A6000 at 8 steps / CFG 1.
- **Price:** about **$0.55/hr** (A6000 listed $0.48–0.57 on 2026-09-26 and
  10-01). Not re-queried today; re-run the offer search and quote the exact
  offer before asking approval. Prefer a host with ≥ 2 Gbps down.
- **Duration:** ~3 h expected (~35 min downloads, 5 min setup, ~2 h tests,
  teardown). **Hard cap $2.50 total and a 4 h wall clock**, whichever first.
  Expected spend ≈ $1.65.
- **Downloads (≈ 75 GB):** Krea 2 Turbo fp8_scaled 13.1 GB; Kroma v0.3 turbo
  25.6 GB; Wulver v0.5 turbo 25.6 GB (drop it if time-boxed → ≈ 49 GB);
  qwen3vl_4b_fp8_scaled 5.2 GB; VAE 0.25 GB; LoRAs: style_reference 0.46,
  detail-enhancer 0.23, Identity Edit v1.2 r64 0.46 GB (the rank-256 file is
  1.8 GB). Plus ComfyUI and two node packs (small). Disk ≥ 120 GB.
- **Steps:**
  1. Offer search, show the exact offer, get approval.
  2. Create the instance (id printed first, then try/finally destroy) from an
     image with ComfyUI ≥ v0.29.0 (the kit's
     `vastai/comfy:v0.30.0-cuda-13.2-py312` is an option; check the tag
     exists first).
  3. `git clone` the node packs at the pinned SHAs; download models by pinned
     revision and verify SHA-256 where HF gives one.
  4. Start ComfyUI with `--listen 127.0.0.1` and reach it over an SSH forward
     only.
  5. Run the matrix below; log timings and peak VRAM (`nvidia-smi` sampler).
  6. Copy outputs to the scratchpad, destroy, confirm with the Vast list that
     the instance is gone, record spend and credit.
- **Test cases** (SFW, adult characters, turbo at 8 steps / CFG 1, fixed seeds):

  | # | Case | Models | Pass |
  | --- | --- | --- | --- |
  | 1 | Ostris nodes load; one text-only run | Krea 2 Turbo | Image generated; no node errors; encoder accepts images |
  | 2 | Single-image edit: detail-enhancer ("enhance this image"), then style_reference with 1–2 refs | Krea 2 Turbo | Output differs from the text-only run as intended; reference composition kept |
  | 3 | Same LoRA, prompt, seed | Kroma v0.3 turbo | Same behaviour as case 2 at similar strength |
  | 4 | Same | Wulver v0.5 turbo (if time) | Same |
  | 5 | Two characters from two sheets into one scene, 2 refs through the Ostris encoder, no LoRA trained for it (a negative control) | best of 2–4 | Report what happens; not expected to pass |
  | 6 | Identity Edit v1.2 on its own pack | Kroma and Krea 2 Turbo | Identity holds on a single character |

  Record per case: load time, peak VRAM, s/image, identity, instruction
  followed, failure modes.
- **What this run can settle:** whether Ostris LoRAs transfer to Kroma and
  Wulver; whether 2 references work without a LoRA trained for it; whether
  `kv_cache` helps.

### Phase B result (2026-10-02, one rental, ✅ ran end to end)

**Rental:** Vast instance 53955855, RTX 6000 Ada 48 GB, California, offer
50163305, **$0.63/hr** as billed (the $0.539 offer price plus the 130 GB
disk). Image `vastai/comfy:v0.38.0-cuda-12.9-py312` (ComfyUI **0.38.0**,
torch 2.10+cu128). Up for ~32 min (ready after 6.6 min; ~25 min of that spent
downloading and testing). Run by a throwaway driver (outside the repo) that
printed the id first and destroyed in `finally`; the Vast list showed no
instance afterwards. ComfyUI ran with `--listen 127.0.0.1`; all access was
over SSH. No keys were sent to the instance; every model is ungated.
**Spend: credit $7.4562 → $6.4544 = $1.00**, of which ~$0.33 is compute at
the billed rate. The other ~$0.67 is unexplained; likely Vast's bandwidth
charge for ~75 GB (not verified).

**Pins used:** Ostris nodes `77565661…`, krea2edit `86f886da…`; models at the
revisions above (Kroma v0.3 turbo 25,640,191,096 B, Wulver v0.5 bf16
25,640,191,128 B, Krea 2 Turbo fp8_scaled, qwen3vl_4b_fp8_scaled, Qwen-Image
VAE); LoRAs style_reference, detail-enhancer, identity v1.2 (rank 256).
Turbo settings: 8 steps / CFG 1 for the Ostris graphs, 10 steps for the
Identity Edit graph (as in the kit's workflow), euler/simple, 1024².

**Method:** reference images were generated on the instance with Krea 2
Turbo (adult anthro fox woman "A", adult anthro wolf man "B", both front+back
character sheets). Every case then used the same refs. One seed per case;
identity and instruction-following were judged by eye from contact sheets, so
treat them as a first look. Outputs are in the session scratchpad
(`spike/out/`), not the repo.

| Case | Model | Seconds / image | Peak VRAM* | Result |
| --- | --- | --- | --- | --- |
| 1 stock t2i | Krea 2 Turbo fp8 | 16.3 cold (incl. load), 8.0 warm | 19.2 GB | ✅ clean |
| 1 Ostris nodes, refs, **no LoRA** | Turbo / Kroma / Wulver | 18 / 30 / 33 first | 19.9 / 31.9 / 31.9 GB | ✅ runs, ❌ output is mosaic noise on all three. Expected: the patch needs a trained LoRA. |
| 2 detail-enhancer, 1 ref | Turbo | 17–20 | 19.9–21.7 GB | ✅ identity holds; sharpened |
| 3 detail-enhancer | Kroma v0.3 | 21 | 32.1 GB | ⚠️ runs, but the look drifts more (softer, pose shifts) than Turbo |
| 4 detail-enhancer | Wulver v0.5 | 21–22 | 32.0 GB | ✅ identity holds, closest to the ref |
| 2–4 style_reference, 1 ref | all three | 20–22 | 21.7–32.1 GB | style transfer, not identity: a fox in a jacket, but a new design each time |
| 5 two refs + style_reference | Turbo | 29.6 | 22.2 GB | ⚠️ both characters appear but drift (fox becomes humanoid) |
| 5 same | Kroma / Wulver | 33.8 / 33.6 | 32.7 GB | ⚠️ same: right species and palette, wrong details |
| 6 Identity Edit, 1 ref | Turbo | 43.6 cold, 27.7 warm | 30.9 / 20.0 GB | ✅ identity holds; instruction followed (seated) |
| 6 same | Kroma v0.3 | 55.3 cold, 32.3 warm | 32.1 GB | ⚠️ identity holds; "sitting" not followed in either seed (only the background changed) |
| 6 same | Wulver v0.5 | 53.4 cold, 32.1 warm | 32.1 GB | ✅ identity holds; seated in both seeds |
| 6 Identity Edit, 2 refs | Turbo / Wulver / Kroma | 50.7 / 57.5 / 57.7 | 21.0 / 32.8 / 32.8 GB | ✅ both characters recognisable; Turbo best (both faces). On Kroma and Wulver the wolf is seen from behind. |

\*`nvidia-smi` memory.used while the run was live: an upper bound
that includes ComfyUI's caching. bf16 Kroma/Wulver peaked ~32 GB, so a 24 GB
card would need offloading or fp8 weights (Wulver's fp8 file is a plain cast).

**What this settles**
- ✅ The Ostris nodes load and run on ComfyUI 0.38.0 with no extra
  dependencies, and both node packs coexist.
- ✅ Ostris-format LoRAs **do transfer mechanically** to Kroma v0.3 and Wulver
  v0.5 (no errors, coherent output). Quality transfers well on Wulver and
  less well on Kroma for the one edit LoRA tested (detail-enhancer).
- ⚠️ The only public Ostris-format LoRAs are style/detail. Case 5 shows a
  style LoRA can place two characters in a scene, but identity drifts. There is
  no public Ostris identity or multi-character LoRA, so that LoRA must be
  trained (Phase C) or we use the Identity Edit pack.
- ✅ **Identity Edit is the working option today:** on its own nodes it
  preserves identity for both characters on all three models (best on Turbo
  and Wulver). It was trained SFW; furry fidelity looked fine on these SFW
  tests, but the user should judge content quality with their own sheets.
- 🧪 Not tested: `kv_cache` (needs a LoRA trained with it), 3 references,
  non-SFW content, 24 GB cards, Kroma v0.2, Wulver non-turbo, strengths other
  than 1.0, more than one seed per case, Identity Edit ref_boost values.
- 🧪 Not tested: prompts that put the two characters in different poses from
  their sheets. Several outputs copied the reference's front+back layout
  instead of following "sitting"; a single-view reference may behave better.

### Recommendation (Krea 2 edit spike)

1. **Does the Ostris path work on Kroma/Wulver?** Mechanically yes. Whether a
   custom LoRA trained on Turbo works well on them can't be known until one
   exists; the detail LoRA suggests Wulver is fine and Kroma is looser.
2. **Cheapest route to the user's goal:** adopt the Identity Edit pack
   (`comfyui-krea2edit` + `krea2_identity_edit_v1_2`) on Wulver. It already
   gives identity plus two-character scenes. Train a custom Ostris edit LoRA
   only if its limits matter (SFW training data, layout copying, rank 256
   size, instruction following on Kroma).
3. **ComfyUI backend sketch for the launcher** (no code written):
   - *image:* `vastai/comfy:v0.38.0-cuda-12.9-py312` pinned by digest; it
     already contains ComfyUI and venv `/venv/main` (`ssh` runtype does not
     start its supervisor, so the provisioner starts ComfyUI itself);
   - *upstream port:* ComfyUI on `127.0.0.1:8188` behind the sidecar
     (as with Invoke); never expose 8188;
   - *provisioner:* `provision.sh` clones the node packs at pinned SHAs and
     downloads pinned revisions (all ungated, ~12 min for 75 GB here);
   - *output adapter:* ComfyUI's `/history` + `/view` instead of Invoke's
     gallery; the runner in the scratchpad (`runner.py`) is a working
     prototype of the API calls and of UI→API workflow conversion;
   - *catalog:* a `backend: "comfyui"` field plus a workflow id per model.
4. **Training LoRA (Phase C estimate):** paired dataset of target image +
   caption + 1–3 references per sample (a front-view sheet makes a better
   reference than the front+back pair used here); reported ~1,750 steps per
   concept, on `krea2_turbo_training_adapter`, `arch: krea2`,
   `model_kwargs.edit: true`. The Phase B card (48 GB) is enough. Rough cost:
   a few dollars of GPU for a proof run, plus the dataset effort, which is
   the real cost. Not started.
5. **Open licensing questions:** (a) §4.2 content filters vs PLAN §9.3;
   (b) the Acceptable Use Policy text was not read; (c) whether the launcher
   counts as "distributing" a Derivative if it downloads merged weights to the
   user's rented GPU (it does not host them, but the bundled LoRA/notice
   requirements in §3 apply if we ever redistribute); (d) the $1M revenue
   threshold if SlopTweak is ever monetised.
6. **Cost note:** Vast billed ~$1.00 for a 32-minute 75 GB run. Download
   bandwidth appears to cost more than compute; check `dph_total` against
   per-GB charges before the next rental.

## Identity Edit on ComfyUI: Step 0, the real image (2026-10-03)

Goal: check the unverified assumptions behind the ComfyUI backend on the real
`vastai/comfy` image before building further. RTX 3090 24 GB, Quebec,
$0.23/hr (offer 51156488), `ssh_direct` runtype like the app's.
**Spend: credit $6.4355 → $6.2972 = $0.14** over five short rentals (about
$0.01–0.05 each). Four were thrown away while I worked out how to reach the box
(below); the last, instance 54028798, ran the checks and was destroyed, and
the Vast list showed none left. No Wulver download: the only model fetched was
the 254 MB VAE.

**Image pin:** `vastai/comfy:v0.38.0-cuda-12.9-py312@sha256:5375f2d8…`
(tag digest read from Docker Hub 2026-10-03, last updated 2026-09-30). ComfyUI
0.38.0, torch from the image's `/venv/main`.

### Verified

- ✅ **Boot:** `running` and SSH-reachable 80 s after create (image cached on the
  host; a cold pull will take longer).
- ✅ **Tools present:** `uv` (`/usr/local/bin/uv`), `curl`, `git`, `python3`
  3.12.3 with `venv`+`ensurepip`, `pip3`, `tar`, `sha256sum`, `base64`. `gosu`
  is missing (Invoke-only, not needed).
- ✅ **Self-destroy credentials:** `CONTAINER_ID` and `CONTAINER_API_KEY` are in
  PID 1's environment; `/root/.vast_api_key` exists. Same as the Invoke image,
  so the watchdog and deadman work unchanged. 🧪 The actual DELETE from the
  instance wasn't exercised on this image.
- ✅ **Nothing starts by itself:** with the SSH runtype no ComfyUI runs until we
  start it. Vast maps ports 22 and 3000 to public host ports (the image
  `EXPOSE`s 3000), but nothing listens on 3000. After provisioning the only
  listeners were `127.0.0.1:8188` (ComfyUI), `127.0.0.1:8080` (sidecar),
  `127.0.0.1:20241` (cloudflared metrics) and Vast's own sshd on `:22`.
- ✅ **The real `provision.sh` with `BACKEND=comfyui`** (bundle files copied by
  hand, env as the app would set it, one model with `dest: vae`) reached
  `ready` in **27 s** after the VAE: tunnel up and label published, download +
  size + SHA-256 check, symlink into `models/vae`, `comfyui-krea2edit` cloned
  and verified at `86f886da…`, ComfyUI-Manager moved to
  `/opt/sloptweak/disabled-nodes`, ComfyUI started, `Krea2EditModelPatch`
  registered. The sidecar venv was built with `uv` (it picked Python 3.11.16, and
  the sidecar runs fine on it).
- ✅ **Through the tunnel from the PC, with the launch secret and no `Origin`
  (what the app's Rust client sends):** `/__status` and `/__heartbeat` 200;
  `/queue` 200 (`queue_running`/`queue_pending`); `/system_stats` 200;
  `/object_info/Krea2EditModelPatch` 200; the VAE shows up in `VAELoader`'s
  choices; `POST /prompt` with an empty graph reaches ComfyUI (400
  `prompt_no_outputs`, not 401/403). A wrong secret gets 401.

### Differs from assumptions

- ⚠️ **ComfyUI rejects any request with an `Origin` header, 403, even one equal
  to the tunnel host.** The sidecar forwards `Origin`, so a browser talking to
  ComfyUI through the tunnel can't work. That confirms the design: the Identity
  Edit panel is in the local window and Rust makes the calls (no `Origin`).
  The sidecar needs no Origin handling for this.
- ⚠️ **SSH to the instance (test harness only; the app never uses SSH):** with
  `ssh_direct` the account key was *associated* with the instance but sshd
  rejected it until `/root`, `/root/.ssh` and `authorized_keys` were
  `chown`ed to root, the same breakage `instance/dev/launch_dev.py` fixes on the
  Invoke image. Direct SSH is `public_ipaddr` plus `ports["22/tcp"]`, not the
  `ssh_host`/`ssh_port` the API also reports. My onstart added the fix and a
  fresh key; the app's own onstart wasn't run in this test.

### Not tested
`onstart.sh` itself on this image (bundle fetch + hash check; Step 4), the full
Wulver/LoRA download and a generation through the panel (Step 4), the
deadman and idle/heartbeat destroy on this image, a cold image pull time.

## Identity Edit: live acceptance in the real app (2026-10-03) ✅ 11/11

`node dev/vast-acceptance.mjs r4` (debug build, real Vast, `TEST_MODEL=wulver-identity-edit`,
price limit $0.75/hr, 90-min session cap, 75-min hard stop). The instance
fetched its bundle from the dev pre-release
[`instance-v0.1.3`](https://github.com/ljohnsoncpu/SlopTweak/releases/tag/instance-v0.1.3)
(only `instance-assets.tar.gz`, SHA-256 `25966582…`, the app's pin).
**Spend: credit $6.2876 → $6.0856 = $0.20.** One instance, 54038563, an RTX 4080S
32 GB at $0.60/hr (offer 53490446, 7.4 Gbps down); Stop destroyed it and
Vast showed none left. The harness restored the user's `settings.json` and
the sheets/results lived in `.dev/acceptance/`, not Pictures.

| Step | Result |
| --- | --- |
| Start → Ready | ✅ **692 s** (about 11.5 min). The cold host spent most of it building the image and downloading ~33 GB; the app's computed timeout for this model is ~28 min per attempt. |
| Panel instead of Invoke | ✅ `active_backend` = `comfyui`; the Identity Edit panel showed, Open Invoke and the tutorial were hidden. |
| 1 sheet + prompt, square | ✅ **64 s** including the first model load. Identity held (same fox, jacket and jeans), seated at a cafe table with a coffee. It repeated the sheet's front-and-back layout. |
| 2 sheets, tall | ✅ **60 s.** Fox and wolf both recognisable (jacket, scarf, vest), seated together. |
| Crash the app, relaunch | ✅ The orphan banner found the GPU, **Reconnect** reattached, and the panel came back. |
| 1 sheet after Reconnect, wide | ✅ **36 s** (model already loaded). |
| Output folder | ✅ All three images saved while running, none twice (the sync ledger survived the restart). |
| Stop | ✅ Destroyed, record cleared. |

Also confirmed live: the whole path works with no `Origin` header (the Rust
client), the new `BACKEND=comfyui` provisioning from the published bundle, the
`vastai/comfy` image by digest, and the sidecar's `/queue` idle check
(no idle shutdown during generations).

### Notes and caveats
- ⚠️ **Time to ready is the weak spot:** ~11.5 min here on a fast host; a slower
  one will take up to ~28 min (`ready_timeout_minutes`). The catalog text says
  "15+ minutes".
- ⚠️ **Layout copying:** with a front-and-back sheet as the reference, outputs
  often repeat both views (also in the spike). A single-view sheet is better;
  the user guide says a clean full-body picture on a plain background.
- ⚠️ **GPU class:** the app chose an RTX 4080S with 32 GB, the cheapest offer that
  met the model's floors. 60 s per 2-sheet image there, versus 32-57 s on the
  48 GB RTX 6000 Ada in the spike.
- 🧪 Not run: a longer session, 3 generations back to back, Cancel against the
  real GPU (unit-tested against the mock), a cold-pull of a never-seen host,
  and the idle shutdown (only the queue probe was exercised).
- Debug-build hook: `SLOPTWEAK_DEV_PICK_REF=a.png;b.png` answers the file dialog;
  it doesn't exist in release builds.

## Open ComfyUI (raw UI) — built, not yet live (2026-10-03)
Built and unit-tested; **not run against a real GPU** (no rental). Spend: $0.

- **Origin handling** (`sidecar.py::_rewrite_browser_origin`, `BACKEND=comfyui`
  only): an `Origin` whose host isn't the tunnel host gets 403 from the sidecar;
  a same-host `Origin` and `Referer` are rewritten to `http://127.0.0.1:8188`
  (HTTP and `/ws`); a foreign `Referer` is dropped; requests with no `Origin`
  (the app's Rust client, bearer calls) pass unchanged. ComfyUI's own CSRF check
  is thus replaced by the sidecar's, with the `SameSite=Lax` cookie behind it.
  Assumes cloudflared forwards the tunnel host as `Host`. 🧪 Verify live.
- **Workflow preload:** `provision.sh` copies `workflows/krea2_identity_edit.json`
  (exists at the pinned `comfyui-krea2edit` SHA, 24180 bytes) into
  `ComfyUI/user/default/workflows/SlopTweak Identity Edit.json`. 🧪 Whether the
  sidebar lists it and the graph loads cleanly is untested.
- **Window:** `RemoteApp::ComfyUi` skips the Invoke tutorial and defaults scripts
  and titles the window "SlopTweak — ComfyUI"; still no Tauri capability and the
  same `remote-webview` data dir. The close prompt is backend-neutral.
- **Output sync of raw-UI results:** any `SaveImage` prefix and nested plain
  subfolders are synced (flat file name, subfolder dropped); `PreviewImage`
  (`temp`) is ignored (unit-tested). ⚠️ Subfolders with spaces, non-ASCII or over
  64 characters, and video/animated outputs, are skipped on purpose (hostile-name
  hardening). The user guide says to use plain folder names.
- **Idle limits:** raw-UI jobs POST `/prompt` (counts as activity) and show in the
  `/queue` probe, so idle behaves as for the panel. 🧪 Not exercised live.
- **Bundle:** `instance/` changed, so `ASSETS_SHA256` is now `efe17444…54c5`.
  The dev pre-release is **not published yet**; a live run needs a new one.
- ⚠️ `app/dev/identity-ui-check.mjs` timed out waiting for the page ("ui") on
  repeated runs in this session, also with the frontend edits stashed, after a
  single 18/19 pass (the 19th was the new "Open ComfyUI" check, expected to fail
  before the HTML existed). Cause not found; not caused by the button.

## Edit spike, first live run: Open ComfyUI ✅, spike runs ❌ on Blackwell (2026-10-03)
Instance 54051515, RTX PRO 4500 **Blackwell** 32 GB, Belgium, $0.3689/hr (offer
44160786), bundle `instance-v0.1.4`. Ready in 616 s. **Spend: credit $6.0495 →
$5.9114 = $0.14.** Stop destroyed it; Vast showed none left. Script:
`app/dev/edit-spike.mjs` (scratch outputs outside the repo).

**Open ComfyUI, live (all passed):** the button was offered; ComfyUI's own UI
loaded in the remote window; the window's IPC was denied; `SlopTweak Identity
Edit.json` appeared in `/userdata?dir=workflows`; the ComfyUI websocket
connected through the tunnel (so the Origin rewrite works with the real
cloudflared `Host`); same-origin `/upload/image`, `/prompt`, `/history`,
`/view` worked from the page. 🧪 Still untested: loading that workflow in the UI
and running it by hand, and a foreign-Origin rejection through the tunnel
(browsers won't let a page set `Origin`).

**Spike: every run failed at the KSampler** with xformers'
`No operator found for memory_efficient_attention_forward ... requires device
with capability < ...` (bf16, 8-11k tokens), the same for all 11 graphs. The
image's xformers has no kernel for compute capability 12.0 (Blackwell). The
earlier acceptance ran on an RTX 4080S (Ada, 8.9) and a 6000 Ada, which work.
- ⚠️ **This is an app bug, not a spike artefact:** the catalog's
  `min_compute_cap: 800` lets the offer filter pick Blackwell cards, and the
  Identity Edit panel would fail the same way on one. Fix candidates: start
  ComfyUI with `--use-pytorch-cross-attention` (skips xformers; 🧪 untested on
  this stack, needs a bundle change), and/or exclude `compute_cap >= 1200` for
  `backend: comfyui` offers. Not done yet.
- No image from routes 1-3 yet, so nothing is known about edit quality.

**Fixes applied (2026-10-03):** (1) `provision.sh` starts ComfyUI with
`--use-pytorch-cross-attention` (no xformers); (2) `OfferQuery.max_compute_cap`
(Vast `compute_cap.lte`), set to 1199 for `backend: comfyui` models so Blackwell
offers are never chosen (`config.rs::COMFY_MAX_COMPUTE_CAP`, unit-tested). New
bundle SHA-256 `3751a40c…3625`, published as dev pre-release
[`instance-v0.1.5`](https://github.com/ljohnsoncpu/SlopTweak/releases/tag/instance-v0.1.5).
🧪 Not yet run on a real GPU; the second spike run will confirm the flag.

## Edit spike, second live run: base-image editing works (2026-10-03) ✅
`--use-pytorch-cross-attention` fixed the Blackwell failure (🧪 the filter and flag
weren't separated: the cap kept Blackwell away, so the flag itself was only proven
on Ada). `instance-v0.1.5`, run through the app's own Open ComfyUI window
(`app/dev/edit-spike.mjs`; Open ComfyUI checks 7/7 again). Test set: a fox+wolf
café image as the **base** (896×1152) and the fox's turnaround sheet as the
**reference**; prompts P1 "change the fox's green jacket into a red hoodie, keep
everything else" and P2 "night time with rain on the window, keep the characters
and layout". Same seed (424242) everywhere. Images are in the session scratch
folder, not the repo.

**Spend:** credit $5.9038 → $5.2462 = **$0.66** (the spike total with the failed
Blackwell run is about $0.80). More than the $0.20-0.40 estimate: the first
offer (A100 PCIe, $0.49/hr) spent 29 min downloading and was abandoned at its
timeout, then the app retried on an RTX 4080S ($0.60/hr, Minnesota), ready 640 s
later. Two instances, both destroyed; Vast showed none left.

| Route | Result |
| --- | --- |
| **1. Base as reference 1, sheet as reference 2, no new nodes** (empty latent at the base's size) | ✅ **Works.** P1: the red hoodie is drawn, layout, characters, wolf, café and framing kept. P2: night + rain through the window, characters unchanged. With the base alone as the only reference it works as well, even slightly cleaner. Outside the jacket the mean pixel change vs the base is 3.4 (base alone) and 4.5 (base + sheet) on a 0-255 scale (VAE round-trip noise). 50 s (36 s with one reference). |
| **1b. Canvas not the base's size** (1024×1024 for a 896×1152 base) | ⚠️ Re-frames the scene: it keeps the content and the edit but changes the crop/zoom. Use the base's own size. |
| **2. True img2img** (`VAEEncode(base)` → `KSampler` denoise < 1, same patch) | ✅ for local edits, ⚠️ for global ones. Denoise 0.5 barely changes the jacket (green with red trim), **0.7** gives a red zip jacket (not the asked hoodie), 0.85 similar. Outside the jacket 4.1 (0.7). P2 at 0.7 only adds rain streaks and stays daytime (10.5). Closest to the base's pixels, but weaker at following the prompt than route 1. |
| **3. Masked edit** (`LoadImageMask` + `SetLatentNoiseMask`, jacket polygon) | ✅ **Best for pinning the change.** Denoise 1.0: red hoodie inside the mask; **outside it changes 0.8**, i.e. practically untouched. 0.85: red jacket. Needs a user-drawn mask. |

**Takeaways**
- Route 1 already delivers "edit this image per the prompt" with the existing
  nodes and no mask/strength UI: base image first, character sheets after.
  It is the simplest Edit mode. It re-renders the whole image (small drift
  everywhere, e.g. 3-5 levels), and big global edits (night) change the lighting a lot.
- Add img2img only if the user wants "stay closer to the original"; a denoise
  slider (0.5-0.85) is the control, but it follows prompts less well.
- Add masking only if exact preservation of the rest matters. It needs a brush
  or mask-upload UI.
- **Resolution:** output size follows the canvas we give the latent; set it to
  the base's size (rounded to multiples of 64 near 1 MP, as `Aspect::size` does).
  References are capped at about 1 MP by the node; the 1152×896 sheet worked.
- **Timing/VRAM:** about 49-52 s per image with two references, 36 s with one,
  on a 4080S 32 GB. After the 11 runs `vram_free` was 4.4 GB of 33.8 GB (the
  model plus patch use most of the card; no OOM).
- **Identity vs. prompt:** P1 asked for a red hoodie while the sheet shows a
  green jacket, and the prompt won in every route, so the sheet doesn't pin clothing.
- 🧪 Not tested: the Ostris-format LoRAs (route 4, not needed), several base
  images, faces/anatomy edits, bigger masks, a base that isn't the model's own
  output (the base here was an Identity Edit result).
- Content policy (PLAN §9.3) and the Krea license §4.2: this spike used SFW images;
  base-image editing lets users alter images they bring in, which is worth
  deciding on explicitly before shipping it.

## Edit mode built: route 1 only (2026-10-03)
The panel has **I want to: Make a new image / Edit a picture**. Edit mode sends
the picture as reference 1 and the optional character sheet (slot 0) as reference
2, with the canvas at the picture's own shape: `identity::fit_size` (about 1 MP,
multiples of 64, 512-1536) from `identity::image_size` (PNG/JPEG/WebP headers;
unreadable falls back to square). Slots: 0 and 1 are sheets, 2 is the picture
(`BASE_SLOT`). No img2img or mask yet (routes 2 and 3 of the spike). Unit tests:
header sizes, canvas rounding, reference order, a mock end-to-end edit; the mock
UI check covers the mode switch and a mock edit (26/26). 🧪 Not run on a real GPU
since the spike (the graph is the spike's route 1, except `fit_size` rounds to
the base's shape instead of passing its exact size). Content policy (PLAN §9.3)
and Krea license §4.2 are still undecided; editing user-supplied images touches both.

### Edit mode, live (2026-10-03) ✅
`node dev/vast-acceptance.mjs r5` (new run: debug file dialog answers slot 2 =
the café picture, slot 0 = the fox sheet; `instance-v0.1.5`; price limit
$0.75/hr, 60-min caps). Instance 54067728, RTX A6000 48 GB at $0.5422/hr, ready
in 580 s. Edit mode made the edit in **71 s** (first image, includes the model
load): the fox's green jacket became a red hoodie, the wolf, café, layout and
framing were kept, and the output was 896×1152, the picture's own size. Stop
destroyed the instance; Vast showed none left. **Spend: credit $5.2462 →
$5.0851 = $0.16.** 2/2 checks. 🧪 Still not tried: JPEG/WebP bases, non-square
and non-Wulver-made pictures, and prompts with faces or anatomy edits.

## "Open ComfyUI" showed an empty workflow: sidecar decoded `%2F` (2026-10-04)
User report: the preloaded `SlopTweak Identity Edit` workflow is listed but opens
as an empty canvas. **Cause found by reading, not on a GPU:** the sidecar built the
upstream URL from `request.rel_url.path_qs`, which is *decoded*. The frontend opens
a saved workflow at `/api/userdata/workflows%2FSlopTweak%20Identity%20Edit.json`
(one encoded segment); decoded, that became `/userdata/workflows/SlopTweak Identity
Edit.json`, which ComfyUI's single-segment `/userdata/{file}` route doesn't match
(404), so the listing worked and the load didn't. The JSON itself is fine (valid
v0.4 graph, 24 nodes, all in view).
- **Fix:** the sidecar forwards `request.raw_path` and sends it as
  `yarl.URL(..., encoded=True)` (HTTP and `/ws`). Test
  `test_comfy_encoded_slash_and_spaces_reach_comfy_unchanged` fails before and
  passes after. Affects both backends.
- 🧪 Needs a new instance bundle (new `ASSETS_SHA256`, release) and a live check:
  click the workflow and see the graph. Not published yet.
- Still untested live: that every node in that graph is available (it uses
  `ResolutionSelector`, which should be core) and that the file names inside it
  match our model files (its `Krea2/krea2_identity_edit_v1_2.safetensors` LoRA
  path may differ from what `provision.sh` installs), so a first run from that
  workflow may still need its loaders picked by hand.

## Edit strength, painted-area edits, zoomed redraw (2026-10-04)
Built and unit-tested (198 Rust tests, 41 sidecar tests); live results are in the
next section.
Spend while building: $0. All node classes used are ComfyUI core: `ImageScale`, `ImageCrop`,
`VAEEncode`, `ImageToMask`, `GrowMask`, `SetLatentNoiseMask`, `MaskToImage`,
`ImageBlur`, `ImageCompositeMasked`.
- **Strength slider (50-100, default 100):** 100 with no painted area is the
  unchanged route 1 graph (test: byte-equal to the plain graph). Lower values use
  route 2 (`VAEEncode` of the picture scaled to the canvas, KSampler `denoise` =
  value/100). The patch's `target_latent` stays the empty canvas latent.
- **Painted area:** the window sends a PNG at the picture's own size (white = change)
  plus the painted bounding box. The graph is route 3 (`SetLatentNoiseMask` on the
  encoded picture, mask grown 8 px) and then pastes the redrawn area back into the
  **original** picture through a blurred copy of the mask (`ImageCompositeMasked`),
  so pixels outside the area are untouched and the result has the picture's own size.
  Sampling uses `denoise` = the slider (default 1.0, the best setting in the spike).
- **Zoomed redraw:** `plan_crop` cuts the painted box plus a quarter of its size
  (at least 64 px) as context, grows the short side to the canvas's shape, and uses
  a ~1 MP canvas (`fit_size`); the model sees the crop as its picture (reference 1),
  the result is scaled back to the crop's size and pasted at the crop's place. It is
  skipped (whole picture) when the crop would already be the size of the canvas or
  more than 60 % of the picture.
- 🧪 To confirm live: the seam quality, that `ImageBlur`/`GrowMask` inputs match the
  pinned ComfyUI v0.38.0 (the graph is validated by ComfyUI at queue time, a wrong
  input fails with HTTP 400 "The GPU didn't accept the request"), whether `ref_boost`
  4.0 is too strong on a zoomed crop, and EXIF-rotated JPEGs (the window sizes the
  mask from the browser's decoded size; ComfyUI also applies the EXIF rotation).
- **Preloaded workflow:** `provision.sh` now rewrites the four loader widgets of the
  pack's workflow to the files we installed (the pack's own names differ), so its
  model pickers don't show missing files. Bundle `instance-v0.1.6`
  (SHA-256 `f0f7075e...1fa1`), published as a dev pre-release; `config.rs` pinned.
- ⚠️ The mock UI check (`app/dev/identity-ui-check.mjs`) and the live spike script
  launch their own `sloptweak.exe`. **They very likely cannot get a window while another debug
  SlopTweak is open** (e.g. one started by `cargo run` / run-dev): the harness times
  out with "main window" (seen 2026-10-04 with a `cargo run` instance open; probably the earlier unexplained timeout too, not confirmed). Close the other
  window first.

## Edit strength, painted-area edits, zoomed redraw: live run ✅ (2026-10-04)
Instance 54168098, RTX 4080S 32 GB, Minnesota, $0.6022/hr, bundle `instance-v0.1.6`,
ready in 943 s (model download ~14 min). **Spend: credit $14.3315 → $14.0564 =
$0.28.** Stop destroyed it; none left. Script: `app/dev/edit-live.mjs`, which drives
the panel itself (real mouse events paint the mask). Base: the fox+wolf café image
(896x1152) with its sheet as reference 2, seed random per run. 8/8 checks.

- **Open ComfyUI workflow:** `/api/userdata/workflows%2FSlopTweak%20Identity%20Edit.json`
  now returns 200 (24 nodes); `app.loadGraphData` puts all 24 on the canvas; the four
  loader widgets name the installed files (`wulver-v0.5-turbo`, `qwen3vl_4b_fp8_scaled`,
  `qwen_image_vae`, `krea2_identity_edit_v1_2`). This confirms the `%2F` fix.
  ⚠️ What a user sees on opening the window is ComfyUI's own **Templates** dialog
  (first run), covering the canvas, with two "Unsaved Workflow" tabs; the SlopTweak
  workflow is in the Workflows sidebar (`w`), not opened for them. That, plus the
  404, is probably what "empty" looked like. Not changed.
- **S1** strength 100, nothing painted: 76 s, 896x1152. The plain graph still works.
- **S2** strength 70: 53 s. Keeps the green jacket and adds a red hoodie under it
  (less change than S1, which swaps the jacket). Mean pixel change vs the base
  outside the jacket 9.3 (S1: 13.8).
- **S3** jacket painted, zoom off: 58 s, 896x1152. Clean red hoodie over the painted
  area; only 0.21 mean change outside a box slightly larger than the jacket (the
  painted strokes spill a little past it); no visible seam.
- **S4** eyes painted, zoom on (crop with context, ~1 MP canvas, pasted back):
  64 s, 896x1152. Bright green eyes, no visible seam, **0 pixels changed by more
  than 8 outside a box around the crop**. ⚠️ Caveat found later (see the large-picture
  run): the script's S4 may have run with S3's jacket mask still on the picture, so
  the crop was probably bigger than the eyes alone. The preserved-outside claim
  holds for "outside the zoomed crop", not for "outside the eyes".
- All graph nodes were accepted by ComfyUI v0.38.0 (no HTTP 400). The earlier open
  questions on node inputs are closed. Still untried: very large pictures,
  EXIF-rotated JPEGs, very thin masks, and harder content (faces, hands).
- Images are in the session scratch folder, not the repo.

## Large references: scaled down before encoding; live run (2026-10-04)
Report: a job hung after two fairly large reference images. Cause (from the node
README and our graph, not reproduced): `build_graph` VAE-encoded each reference at its
own size (`LoadImage -> VAEEncode`), whatever the node later does with its own copy;
a 20-50 MP picture then needs far more GPU memory than is free next to the 29 GB of
models, ComfyUI offloads weights and the job crawls. The only limit was 15 MB of
*file size*, which a well-compressed 50 MP JPEG passes.
- **Fix:** references over 1.5 MP (or of unreadable size) go through core
  `ImageScaleToTotalPixels` (`area`, 1 MP, steps of 8) before `VAEEncode`, the patch's
  `source_image` and the grounded encode; smaller ones are untouched (never enlarged).
  Pictures over 36 MP (about 6000x6000) are refused when added, with a plain message;
  the painted-area mask has the same cap. Unit-tested (201 Rust tests).
- **Live, A100 SXM4 80 GB, $0.7022/hr** (instance 54181677; a hair over the $0.70 cap
  because Vast's price includes storage), ready in ~17 min, **spend $0.17**
  (credit $13.3713 -> $13.2023). References: a 4480x5760 JPEG (25.8 MP) as the picture
  and a 6144x4778 JPEG (29.4 MP) as the sheet, both about 2 MB. All 7 checks passed:
  S1 (plain edit) 55 s; S3 (jacket painted, no zoom) 49 s with the result saved at the
  picture's full 4480x5760; S4 (zoom) 49 s at 4480x5760. No hang, no OOM.
- ⚠️ **S3/S4 in this run were not clean tests of the painted area.** The script
  re-picked the picture and then opened the editor after a fixed 1.5 s; with three
  26 MP results held in the panel (the window's state sends every result at full
  size, so a refresh takes seconds) the old painted area had not cleared yet, so S4's
  mask was S3's jacket plus the eyes. The edited region was therefore the whole upper
  body, and its edges are slightly softer (re-rendered at 1 MP and scaled back); the
  rest of the picture is the original. `edit-live.mjs` now waits for the old painted
  area to clear. A clean S4 (eyes only) on a big picture has not been run.
- **Open issue:** the panel's `identity_state` sends every kept result and reference
  as a full-size base64 data URL on every refresh (up to 6 results). With 25 MP
  results that is tens of MB per refresh. Fine for 1 MP images, sluggish for big
  ones. Not changed (needs thumbnails; Rust has no image decoder).
- **Mock UI check:** the harness's own cold vite start makes it time out waiting for the
  UI most runs; with a warm `vite --port 1420` already running it passes (38/38 now,
  including "a new picture drops the painted area").

## Focus on a part of a character sheet (2026-10-04, built, not live)
Request: mask a face in a reference so the model concentrates on it. The Krea 2 edit
patch takes whole images only (no region input), so the only lever is which pixels it
is shown. The painted area for edits (above) is output-side and is unchanged.
- **Decision (user, 2026-10-04):** crop to the painted region, character sheets only
  (slots 0 and 1; the picture to edit keeps its own painted-area tool).
- **As built:** the window sends a box per sheet (`identity_generate` `focus`
  `[{slot, bbox}]`, the paint's bounding box in the sheet's own pixels). Rust checks
  it against the kept sheet and adds `focus_crop` context (a quarter of the box's long
  side, at least 32 px). The graph cuts the sheet with `ImageCrop` (node `8N`) before the
  existing scale step, so the VAE encode, the patch's `source_image` and the grounded
  encode all see the cut. A cut under 0.25 MP is enlarged to 0.5 MP (`lanczos`); one over
  1.5 MP is shrunk to 1 MP (`area`); in between it goes in as is. The sheet is still
  uploaded whole (Rust has no image decoder; the cut happens on the GPU).
- **Unit tests** (3 new): crop padding and clamping, graph wiring and the resize
  choices, focus lined up with the right reference in New and Edit modes (and a bad box
  refused). Mock UI check: 46/46 with the new focus steps.
- ⚠️ **Not verified live.** Whether a face crop pulls identity better than the full
  sheet, and whether the 0.5 MP enlargement of small crops helps or just softens, needs
  a rental (A/B: whole sheet vs. face crop, same seed and prompt). `FOCUS_MIN_PAD`,
  `FOCUS_MIN_PIXELS` and `FOCUS_ENLARGED_MEGAPIXELS` in `identity.rs` are the knobs.
- **Harness built (2026-10-05, mock-tested, not live):** `app/dev/focus-live.mjs`
  (run sheet: `docs/spikes/focus-ab-run-sheet.md`), plus a debug-only fixed seed
  (`SLOPTWEAK_DEV_SEED_FILE`) and `[dev-focus]` app-log lines. Run against MockProvider:
  14 images, 14/14 checks; the keep-the-GPU hand-off leaves the app, vite and a catalog
  server running after the script exits. Found and fixed on the way: the Identity Edit
  panel never showed a refused request (the refresh after an error cleared it).
  A direct `identity_clear_ref` doesn't notify the window, so a script has to use the
  panel's Clear button; a refresh already in flight can overwrite a later change.

## Focus A/B, live (2026-10-05): helps on a crowded sheet, not on a clean one
Run: `app/dev/focus-live.mjs`, run sheet `docs/spikes/focus-ab-run-sheet.md`. Instance
54386712, A100 PCIE 40 GB, Idaho, $0.6015/hr, ready in 1013 s (about 17 min), bundle
as before. Credit $13.1452 before; $12.8327 at hand-off ($0.31 for start-up and 14 images);
the GPU was then **kept running at the user's request** (idle shutdown 60 min, session
cap 180 min), so the final spend is not recorded here. 14 images, 14/14 checks, all
about 20 to 40 s each (focus and whole took the same time). Images stay in
`Documents\sloptweak-focus-ab\out-live` (not in the repo).

Setup: 7 blind pairs, same seed, prompt, picture(s) and shape in both arms. Pictures: a
clean single-view fox sheet (1024x1536), a five-view tiger sheet with a small head
(1359x2000), a husky in a suit as the picture to edit. Every focus crop was under 0.25 MP
and so was **enlarged to 0.5 MP** (fox head 407x409 cut, tiger head 308x275), so the
enlargement is part of the "focus" arm and is not tested separately.

| Pair | Case | Focus was | User's pick | Pick was | My blind pick |
| --- | --- | --- | --- | --- | --- |
| 1 | A fox, portrait | y | x | whole | tie on face |
| 2 | A fox, portrait | y | x | whole | tie on face |
| 3 | A fox, portrait | x | y | whole | tie on face |
| 4 | B fox + tiger | y | y | **focus** | y (**focus**) |
| 5 | B fox + tiger | y | y | **focus** | y (**focus**) |
| 6 | C husky + tiger face swap | y | y | **focus** | y (**focus**) |
| 7 | C husky + tiger face swap | x | y | whole ("both pretty rough") | y (whole, narrowly) |

- **A (clean fox sheet):** the face is essentially identical in all six images, so the
  whole sheet already holds identity. The user chose the whole-sheet image all three
  times; what I saw was that the focus images show less of the outfit and body (no sash
  or hands in two of three), consistent with a tighter reference giving a tighter
  picture. No gain, a small loss.
- **B (fox + tiger, portrait):** a clear focus win both times. With the whole tiger sheet
  the tiger's hair comes out almost entirely blue with a whiter muzzle; with the head
  crop it has the sheet's black hair with a blue side lock and grey muzzle. The fox is
  the same either way.
- **C (face swap onto the husky):** pair 6, focus gave a clean single full-body picture
  with the tiger's face; the whole-sheet arm added a stray floating head in the corner
  (it copies the sheet's multi-view layout). Pair 7 went the other way and both were
  rough: the focus arm dropped the suit jacket and changed the arms; the whole-sheet arm
  added the sheet's back view and headshot.
- **Against the run sheet's bar** ("adopt as is" needed focus better or equal on at least
  5 of 7 with 3 clear wins and no regression): by the user's overall picks focus won 3
  of 7 and lost 4, with a small outfit regression on the clean sheet, so **not adopted
  as the default**. It is also not a wash: it is input dependent. **Keep it optional**
  (as built), and use it when the sheet is crowded (several views) or the head is
  small, which is where it helped; a clean single-view sheet doesn't need it.
- **Caveats:** 7 pairs, one seed each, two raters who agreed on 5 of 7 (the two
  disagreements were all in case A, where I called the face a tie). Mode and seed
  effects are not separated. This shows a clear effect on the busy sheet and cannot
  show a small one.
- **Idea, not built:** with one character sheet, send the head crop as a *second*
  reference next to the whole sheet (keeps the outfit and body from the sheet, adds
  detail on the face). New mode has a free reference slot for it; Edit mode already uses
  both. Worth a pair run before building.

## Kroma v0.3.1 OPD and ConvRot (2026-10-07, source only, not live)

- `lodestones/Kroma` rev `c28f8ead…` (updated 2026-10-07) adds
  `kroma-v0.3.1-turbo-opd.safetensors` (26,283,332,880 B, sha256 `3cfb5bc8…7d82`),
  which the card marks as the recommended checkpoint. OPD = on-policy distillation:
  Turbo speed that stays inside the base distribution; LoRAs trained the normal way
  are said to carry over. Same Krea 2 encoder and VAE, same Turbo settings (8-12
  steps, CFG 1-1.5). It is ~0.64 GB larger than v0.3 turbo (25.64 GB).
- Catalog: added `kroma-identity-edit` (ComfyUI backend, same four-file layout as
  `wulver-identity-edit` with the Kroma file in place of Wulver's). `ModelFiles::of`
  is data-driven, so no Rust change beyond a catalog test. **Not run live.** The
  r-series Kroma v0.3 results (see "Ostris LoRA transfer" above) say Kroma followed
  "sitting" less well than Wulver and showed the wolf from behind with 2 refs; the
  OPD build may differ, which only a live pair run can show.
- **ConvRot** is a community INT8 quant of Kroma, not a lodestones release. Repos
  seen: `cicalooo/kroma-v0.3.1-turbo-opd-int8-convrot-learned` (one file, 14.1 GB,
  sha256 `2ecd795c…873e`), `Hiccup1234/Kroma-v0.3-INT8-ConvRot`,
  `thedarkthrust/Krea2-Kroma-v0.3-Turbo-INT8-ConvRot`. The v0.2 card
  (`ahmed22xa/Kroma-v0.2-INT8-ConvRot`) says it loads with ComfyUI's stock Load
  Diffusion Model (0.27.0+; our image has 0.38.0), runs on RTX 30/40/50, and that
  LoRAs lose 10-20% unless the `ComfyUI-INT8-Fast` node is used in Stochastic mode.
  Unverified for v0.3.1 and for the Identity Edit LoRA plus `Krea2EditModelPatch`,
  which is the risk. Would fit 24 GB cards (roughly half the price) if it works.

### Kroma Identity Edit live (2026-10-07) ✅ R4, 11/11
`TEST_MODEL=kroma-identity-edit LOCAL_CATALOG=1 node dev/vast-acceptance.mjs r4` (debug
build, real Vast, price limit $0.70/hr, 60-min session cap). One instance, 54728710,
a "CMP 170HX" that Vast lists with 64 GB, compute cap 8.0, 2.76 Gbps (machine 149879,
Bulgaria) at $0.42/hr; Stop destroyed it and Vast showed none left.
**Spend: credit $11.5377 → $11.3868 ≈ $0.15** (late charges may post).

- **Ready in 627 s** (about 10.5 min) including the ~33 GB download; the file hashes
  were accepted, so the `c28f8ead…` pin and sha256 are right. The app's computed
  timeout for this model is ~27 min.
- **Panel instead of Invoke** ✅. **1 sheet** (fox, square): 48 s with the model load.
  **2 sheets** (fox + husky): 43 s. **After crash and Reconnect**: 23 s warm.
- **Quality (one seed, one prompt per case, my own reading):** identity held in all
  three. Fox: fur, red-tipped ears and tails, kimono and sash. Husky: face, green eyes,
  suit and tie. With 2 references both characters appear, **facing the camera and
  seated** at a cafe table, which is the case the Kroma v0.3 run got wrong (wolf from
  behind). It still copies the sheet's palette swatches and pose into the picture
  (also seen with Wulver), and the fox's kimono read navy in the 2-sheet image.
- **Not shown:** this is not a head-to-head with Wulver on the same prompts and seeds
  and a single seed cannot show a small difference, so v0.3.1 OPD is "works and looks
  good", not "better than Wulver". The ConvRot (INT8) file was not tried by decision.
- A stale `active_instance.json` (Oct 5, Wulver instance 54386712, already gone from
  Vast) made the harness refuse to start; it was moved aside to
  `.dev/kroma-edit/stale-active_instance.json`.

- **`kroma-turbo` (Invoke) bumped to v0.3.1 OPD** on the same day, by the same file and
  hash as the Identity Edit entry. **Not run live through Invoke**: only the ComfyUI path
  above was. Invoke reads the variant from the file name, which still contains
  "turbo". The file is 0.64 GB larger than v0.3 and the card says the tensor layout and
  settings are unchanged, but whether Invoke loads it is unverified until a Kroma Turbo
  run. The Identity Edit description no longer says "experimental".

## "How closely to follow the sheets" slider (2026-10-07, built, not calibrated live)

- **What it sets:** `ref_boost` on `Krea2EditModelPatch`, the node's own dial (README at
  the pinned SHA: "multiplies target->reference attention; 1.0 = off, >1 pulls harder
  toward the reference's appearance, <1 loosens; optimal value is model-specific";
  range 0-1000). We have always run it at the pack's 4.0, so the UI's default (4,
  labelled "Default") changes nothing until the slider is moved. UI range 1-6 in
  steps of 0.5; the backend clamps to the same range.
- **Which reference:** the node applies `ref_boost` to the **last** reference only
  (the subject) and `ref_boost_a` (we keep 1.0) to the first. So with two sheets in
  New mode the second sheet is pulled harder than the first, and in Edit mode the
  dial acts on the character sheet, not on the picture being edited (that one is the
  "How much to change" slider). This asymmetry is how the graph already behaved; the
  new slider does not change it.
- **Not known yet:** what range is actually useful, whether 1.0 loosens enough, whether
  identity falls apart below some value, and whether Kroma and Wulver need different
  ranges. The hint texts under the slider are therefore provisional. Needs a live
  sweep (same sheets, prompt and seed at 1, 2 and 4, ideally with a prompt that asks
  for a different pose than the sheet's).
- Verified at $0: unit tests (default, clamp, only the patch node changes) and the
  mock UI check (51/51), which makes an image with the slider moved.

### Follow-the-sheets sweep, live (2026-10-07) ✅ the dial works
`dev/vast-acceptance.mjs r6` (debug build, real Vast, Kroma v0.3.1 OPD Identity Edit,
CMP 170HX "64 GB" at $0.42/hr, seed 424242 fixed). Instance 54887759, Ready in 633 s,
destroyed by Stop. **Spend: credit $11.0811 → $10.8008 = $0.28**, about $0.10 of it
idle while the harness waited (see the bug below). Images 21-48 s each.

| Case | pull 4 (today's default) | pull 2 | pull 1 | pull 6 |
| --- | --- | --- | --- | --- |
| 1 sheet (fox), "leaps through the air on a beach, arms raised, side view" | stands in the sheet's pose, one raised arm, **sheet's colour swatches copied into the picture**; no leap | **leaps mid-air**, no swatches, identity intact | leaps, arms up, identity intact, slightly looser look | not run |
| 2 sheets (fox + husky), "dance together on a rooftop, mid-motion, low angle" | both keep their sheet poses (fox hand on hip, husky arms crossed); a token raised arm | slightly more dance-like; husky still arms-crossed | **real dance hold**, husky's crossed arms gone, both recognisable | both locked in sheet poses, no dance; identity very precise |

- ✅ **Confirms the complaint:** at the old fixed 4.0 the model repeats the sheet's pose
  and even its swatches. Lower values give the prompt back its say without losing who
  the characters are (one seed per cell, my own reading).
- ✅ **Useful range is 1-2**, not the top of the slider. Values 4-6 only tighten.
  Suggests moving the default to 2 and keeping 4 as "Exact look"; **not changed yet**
  (the default is still 4 so nothing moves unasked).
- 🧪 Not tested: below 1.0 (the node allows it), other seeds and prompts, Wulver, a
  prompt where the sheet's pose is wanted, whether 1 weakens fine details such as the
  fox's face markings over many seeds.
- ⚠️ **Harness bug found and fixed:** the app keeps only the last 6 results
  (`MAX_RESULTS`), so a run that makes a 7th image never saw "one more result" and sat
  15 min waiting before it timed out and stopped normally. `idGenerate` now finds a new
  image by id. Cost of the bug: about $0.10 of idle GPU time.
- ⚠️ The `CATALOG_PORT` is now overridable (a stray `python -m http.server 18557`
  already used the default).

### Follow-the-sheets sweep below 1 (2026-10-08) ✅
`r6` again (Kroma v0.3.1 OPD Identity Edit, same host class, seed 424242, same prompts
and sheets), slider floor lowered to 0 in steps of 0.25. Instance 54892684, Ready in
606 s, destroyed by Stop. **Spend: credit $10.7728 → $10.5777 = $0.20.**

- ✅ **The seed is exactly reproducible:** the pull-1 image from this run is
  byte-identical (same SHA-256) to the one from the earlier run on a different instance,
  so differences between cells are the slider, not noise.
- **One sheet (fox leap):** 0.75, 0.5 and 0.25 give essentially the same leap as 1, with
  identity intact. **At 0 the character drifts:** the face turns more realistic (longer
  snout, lighter muzzle), the chest goes white and the paw pads black; kimono, sash and
  tails survive. So below ~1 buys no more pose freedom and only starts to cost identity
  at the very bottom.
- **Two sheets (fox + husky dance):** 1, 0.75, 0.5, 0.25 and 0 all give the same dance hold
  with both characters recognisable; only small face shifts at 0 (milder than with one
  sheet).
- **So the useful range is about 1-2.** 2 already frees the pose and 1 frees it a bit
  more; anything lower mainly risks drift. Suggests default 2 and a slider that doesn't
  need to go much below 0.5 (still **not changed**: the default is 4).
- ⚠️ **Slider rounding:** the `<input type=range>` snaps to its step (0.25), so the
  run's "0.1" value was sent as 0. It therefore produced the same image as "0" (ComfyUI
  answered the repeat from its cache in 4-7 s, and the files are byte-identical). Read
  the "0.1" cells as 0.
- 🧪 Not tested: other seeds and prompts, Wulver, whether the one-sheet drift at 0 shows
  up with other characters, and prompts where the sheet's pose is wanted.

### Decision after the sweeps: default 1, floor 0.25 (2026-10-08)
- **Correction:** I first read the below-1 results as "nothing gained under ~1, useful
  range 1-2". That was wrong about the hands. Zoomed in, the clasped hands of the
  two-sheet dance (same seed) get steadily cleaner as the value drops: at 1 the fox's
  hand is a clenched mass with unclear fingers, at 0.75 the fingers are tangled, at 0.5
  the claws read but the clasp overlaps, and at **0.25 and 0 the fingers are distinct
  and interlock properly**, glove fingers included. One seed, but the trend is clear.
- **So the app now defaults to 1** (was the pack's 4.0, which copies the sheet's pose
  and swatches) and the slider runs **0.25-6 in steps of 0.25**. 0.25 is the floor:
  lower values (down to 0) were tried and the one-sheet fox's face drifted at 0, with
  nothing gained over 0.25. The old top end is kept for anyone who wants the tight look.
  The backend uses 1.0 when a request has no pull and clamps to the same range.
- Not re-run live after this change (it only moves the default and the floor); the
  `r6` defaults are now 1, 0.5 and 0.25. 🧪 Whether 0.25 draws cleaner hands on other
  seeds, prompts and characters is untested.

## Catalog research: MOSS-Image 8-step DMD (2026-10-17, source only, not live)

Request: add `lodestones/MOSS-Image-Base-8-steps-dmd`.

- **What it is:** a work-in-progress data-space DMD distillation of
  `OpenMOSS-Team/MOSS-Image-Base` (5B, Apache-2.0). 4–8 steps, CFG 1, shift 5,
  flow-matching Euler. Shipped as a rank-128 kohya-style `lora.safetensors`
  plus `time_embedding.safetensors` (fp32 time-embedder replacement), applied
  to the stock base transformer at strength 1. `generator.safetensors` and the
  data-space sampler need fp32 and custom code, so they're not the plan.
- **Base model:** the text encoder, tokenizer and VAE (FLUX.2 small decoder,
  fp32) come from the base repo. Diffusers use needs
  `custom_pipeline="pipeline_moss_image"` with `trust_remote_code=True`.
  ComfyUI has a native "MOSS-Image" plugin (via ComfyUI-Manager; official
  integration still in progress).
- **Invoke 6.14.1 cannot load it.** `BaseModelType` in the v6.14.1 tag has no
  MOSS entry (sd-1/2/3, sdxl, flux, flux2, cogview4, z-image, ernie-image,
  ideogram-4, qwen-image, anima, krea-2, wan). Same outcome as Chroma.
- **Decision (user, 2026-10-17):** no catalog entry yet. Revisit if a later
  Invoke adds MOSS, or if we add a ComfyUI text-to-image panel (the plugin
  would need pinning by commit, and ComfyUI-Manager is moved aside at
  provision time, so it would be installed from source).
- Not checked: file sizes or SHA-256s (the card lists none), and whether the
  LoRA is applied to a bf16 base or an fp32 one for the quality shown.

### MOSS-Image step 0 verification (2026-10-17, free, no rental)

- **ComfyUI core has MOSS-Image natively.** PR 17095 merged 2026-10-16
  (merge commit `e087d8f6cb7c6cdb11b59dc7c9bf17c79f8d877d`: model, text encoder,
  model detection, LoRA key map, `MOSSImageLayoutPrompt` node); PR 17099 merged
  2026-10-17 (`a639f187a9f6abfecbda9673034f2045148b6d85`, fused INT8 path). The
  latest release is v0.41.0 (2026-10-15), which **predates both**, and the
  newest `vastai/comfy` image is v0.41.0 too. The pinned image is v0.38.0. So
  MOSS needs ComfyUI pinned to a master SHA, or a future tagged release.
- **Comfy-Org/MOSS-Image** (rev `f28da8f93449c16cfa7efa07dcd1303a1c0c44d1`,
  ungated): `diffusion_models/moss_image_base_bf16.safetensors` 10,164,655,808 B
  (sha256 `cacd1587…2b41f`), `…_base_int8_convrot` 5.41 GB,
  `text_encoders/qwen3.5_9b_int8_convrot.safetensors` 9,748,121,532 B,
  `…w4a8_gptq` 7.34 GB, `vae/flux2-vae.safetensors` 336,211,292 B. Full hashes
  are in the HF API (LFS oid); copy them when writing the catalog entry.
- **DMD repo** (rev `3929810bf71a6f15b84408c154c86abb1eec5ae6`, ungated):
  `lora.safetensors` 1,189,176,800 B (sha256 `c65190f1…ef37`),
  `time_embedding.safetensors` 41,017,896 B (sha256 `cafcb885…8d77`).
- **LoRA keys match ComfyUI.** The LoRA has 756 tensors, all
  `diffusion_model.layers.N.proj.{q,k,v,o,ffn_up_gate,ffn_down}.{lora_down,lora_up,alpha}`.
  The Comfy base has fused `layers.N.proj.qkv.weight`; PR 17095 adds the
  q/k/v slice mapping in `comfy/lora.py`, so the stock LoRA loader should
  accept it (42 layers).
- ⚠️ **`time_embedding.safetensors` is NOT a LoRA.** It holds full replacement
  weights for `time_embedding.{0,2}.{weight,bias}` plus
  `shared_block_modulation.bias` and `video_head_modulation.bias`, and the card
  says the embedder "only works together with" those biases. The stock LoRA
  loader can't apply them. The card's "LoRA alone is enough" line therefore
  conflicts with its own adapter notes. All those keys exist in the Comfy
  model, so the fix is a small LoRA-format file of `.diff` / `.diff_b` deltas
  (new minus base), computed once from a ranged read of the base tensors
  (~20 MB). Unproven.
- ⚠️ **Precision risk.** The card says the distillation delta is below bf16's
  rounding step. If ComfyUI merges the LoRA into the bf16 weights, most of it
  may be rounded away. Needs a live A/B (merged vs patched-on-the-fly).
- `MOSSImageLayoutPrompt` is only for layout/bbox prompts; v1 doesn't need it.

### MOSS-Image provisioning (2026-10-17, written, not run on an instance)

- `provision.sh` (BACKEND=comfyui) now branches on whether the model list holds
  the MOSS time-embedding file. **MOSS:** clone ComfyUI at the pinned commit
  `a639f187a9f6abfecbda9673034f2045148b6d85` into `/opt/sloptweak/ComfyUI-moss`,
  run it with an **overlay venv** (`/opt/sloptweak/comfy-moss-venv`, a `.pth`
  to `/venv/main`'s site-packages) with ComfyUI's `requirements.txt` installed
  on top (needs comfy-kitchen 0.2.38). The image's ComfyUI and `/venv/main` are
  untouched. Readiness probe: `MOSSImageLayoutPrompt`. **Identity Edit:**
  unchanged (custom nodes, workflow, probe `Krea2EditModelPatch`).
- **Time-embedding patch:** `instance/moss_time_delta.py` writes
  `moss-image-8-step-dmd-time-delta.safetensors` (6 tensors:
  `diffusion_model.time_embedding.{0,2}.set_weight`, and `.diff_b` for those
  two biases plus `shared_block_modulation` and `video_head_modulation`).
  Verified in ComfyUI's `comfy/lora.py` at the pinned commit that `.set_weight`
  and `.diff_b` are read by the stock loader. The graph loads it as a second
  `LoraLoaderModelOnly` after the distillation LoRA.
- ⚠️ **Unverified on a real instance:** that the overlay venv resolves torch via
  the `.pth`; that the clone, pip install and delta build fit the ready
  timeout; the image's python has `safetensors`/`torch` (it must, ComfyUI needs
  them); that the 8-step output is good (the bf16-merge risk above).
- ⚠️ ComfyUI's `requirements.txt` is unhashed (`torch`, `transformers>=…`), so
  the MOSS path is not fully pinned the way the sidecar is. Only
  `comfy-kitchen`, the frontend and a few others are exact.
- Instance bundle now 3d61aee0…bc1e (adds `moss_time_delta.py`). `ASSETS_SHA256`
  in `config.rs` is updated; **not published**: release builds and the
  `instance-v0.1.6` dev default will fail the hash check until a new
  pre-release is published and `DEV_ASSETS_URL` points at it.

### MOSS-Image 8-step live (2026-10-17) ✅ works

`TEST_MODEL=moss-image-dmd LOCAL_CATALOG=1 node dev/vast-acceptance.mjs r7`
(new R7 run; images go through the new `moss_generate` command, no panel yet).
Instance 56486553, RTX 3090 24 GB, Spain, 6.9 Gbps, $0.4269-0.4315/hr
(the app's $0.40 cap applies to the compute price; the instance total ran a
little higher). Bundle `instance-v0.1.7` (3d61aee0…bc1e).

- **Provisioning works first time on the real `vastai/comfy:v0.38.0` image:**
  Ready in **531 s** (about 9 min for 21.5 GB). The pinned ComfyUI clone,
  overlay venv with ComfyUI's requirements, the time-embedding patch build and
  the `MOSSImageLayoutPrompt` probe all passed. The `.pth` overlay found torch.
- **Generation:** 1024² fox, 8 steps, CFG 1: **27 s cold** (includes the model
  load), **3 s warm**. 4 steps: 6 s. 896×1152 portrait, 8 steps: 9 s. The same
  seed twice gave byte-identical PNGs.
- **Quality:** clean and coherent at 4 and 8 steps (fur, lighting, a believable
  café scene). Small text on signs is garbled. The bf16-merge worry did not show
  as noise or washed-out images. Not done: an A/B against the base model at
  50 steps or against an unpatched run, so how much of the distillation survives
  is still unmeasured.
- 6/6 checks passed. Stop destroyed the instance; none left. Spend ~$0.275 (credit $9.1913 → $8.9161; late charges may post).

### MOSS-Image panel live (2026-10-17) ✅ works

`TEST_MODEL=moss-image-dmd LOCAL_CATALOG=1 MAX_DPH=0.45 node dev/vast-acceptance.mjs r7`
(R7 now drives the real panel: prompt, Shape, Steps, Make image). Instance
56493188, A40 48 GB, Belgium, 6.3 Gbps, $0.417-0.419/hr, same bundle
`instance-v0.1.7`.

- Ready in **520 s**. The MOSS panel showed, Identity Edit's stayed hidden.
- 1024² at 8 steps: **29 s cold**, **8 s warm**; 4 steps 7 s; 896×1152 portrait
  at 8 steps 10 s. All four clean (fox, café scene; signage text garbled).
  Seeds are random from the panel, so pictures differ from the first run.
- Stop destroyed the instance; none left. Spend **~$0.126** (credit $8.8925 →
  $8.7663; late charges may post). Two rentals in all for MOSS: ~$0.40.
- Not covered: Cancel mid-run, Save from the big view, the A/B against the
  base model's 50 steps.

- CI follow-up (2026-10-18): shellcheck flagged SC2100 on the unquoted MOSS file
  names in `provision.sh` (names like `moss-image-8-step-…` read as arithmetic).
  Quoting them changes the bundle, now **d2f31597…6c6c**; `ASSETS_SHA256` is
  updated. The published `instance-v0.1.7` holds the earlier bundle (3d61aee0…,
  the one both live runs used), so it no longer matches the pin: a new dev
  pre-release (v0.1.8) must be published and `DEV_ASSETS_URL` pointed at it
  before another live run.
  Published as `instance-v0.1.8` (hash verified after download); `DEV_ASSETS_URL`
  now points at it.

### MOSS-Image quality A/B (2026-10-18)

User report: Fast pictures look fuzzy, fingers garbled, "undercooked"; Open ComfyUI
showed nothing. `vast-acceptance.mjs r7` (new matrix) on instance 56578182, RTX 3090
24 GB, Spain, $0.427-0.432/hr, bundle `instance-v0.1.9` (d081b3b1…58d3). 17/17
checks, spend ~$0.295 (credit $8.5041 → $8.2095). Pictures in `.dev/acceptance-moss3/`.

- Ready in 337 s (a new instance on the same machine as the first run).
- **Fast, 1024², seed 1234:** 8 steps 30 s cold; 4 steps 7 s; 20 steps 21 s. 20 steps
  is a little *softer* than 8, not sharper. Same bytes as the earlier run at the same
  seed and steps: the controls are deterministic.
- **Fast on a hard subject (pianist's hands, 1024², seed 77, 8 steps):** smeared,
  blurry hands and keyboard. This reproduces the complaint.
- **Full quality (base model, 40 steps, CFG 3, layer 22 skipped in the negative),
  same seeds:** the fox is much better (fur, falling snow, depth); the hands are
  coherent photographic hands and arm (keyboard geometry still a bit odd). 67-68 s
  each on the 3090.
- **Fast at 1536² (seed 1234, 8 steps): 28 s and far sharper than Fast at 1024²**
  (detailed fur, crisp branches). Odd stripes in the snow and tangled background
  geometry, but nothing like the 1024² softness. Suggests the distillation wants
  larger pictures (the base card's own examples use 1456²). One sample; not
  proven.
- Not tested: the new Open ComfyUI workflows (written by `moss_workflow.py`; the
  tests check link consistency only, nothing here opened them in ComfyUI), bf16 text
  encoder (the ostris example uses `qwen3.5_9b_bf16`; we use the INT8 ConvRot one),
  an fp32 unet.
- The ostris edit pack (`ostris/ComfyUI-MOSS-Image-Ostris-Edit`, MIT): edit LoRAs
  with up to 3 reference images, kv-cache option; example workflow
  `workflow/MOSS_Image_Ostris_Edit.json` (30 steps, CFG 3, euler/simple,
  SkipLayerGuidanceDiTSimple `22`). Later feature.

- Decision (user, 2026-10-18): Fast mode defaults to **1536×1536** (presets 1344×1728 and
  1728×1344, about the same pixel count); Full quality stays at 1024². Switching mode resets
  size, steps and CFG. The Fast workflow written for Open ComfyUI still defaults its latent
  to 1024; change it with the next `instance/` change.

## LoRA trainer (Phase T, 2026-10-26)

Verified from the Codex Thalia run (2026-10-25) and while building T1/T2:

- **Reference run:** SDXL U-Net LoRA on Banana Splitz XXL V2.0 (Illustrious),
  23 images at 1033x1522 (all bucket to 832x1216), rank/alpha 16, AdamW 1e-4,
  bf16, 920 steps, saves every 230. About 14.5 min of training on a 24 GB
  RTX 3090 (Spain, $0.36/hr all-in); final average loss 0.0773. Peak ingress
  was 10 GB because Codex uploaded a prebuilt environment; T2 builds the locked
  environment on the instance instead.
- **Trainer pin:** kohya `sd-scripts` commit `11d8cedd0c67b93a10f8b2d75f43554f6f12c794`.
  GitHub's `codeload` tarball bytes differ from the tarball Codex stored
  (6,451,624 vs 6,378,644 bytes; 307 vs 308 files), so the pin is the commit
  plus a digest over file contents and relative paths
  (`TRAINER_TREE_SHA256` in `train/job.rs`, `tree_digest` in
  `instance/train_runner.py`): `82c63720...ce6b0`, from codeload on 2026-10-26.
  The one-file difference with Codex's copy was not investigated.
- **Locks:** `instance/train_requirements.lock` (1,103 hashes, Python 3.12,
  torch 2.6.0+cu124) and `train_bootstrap.lock` (uv 0.9.5) are Codex's, copied
  unchanged. `instance/train_tokenizers.json` pins the two CLIP tokenizer repos
  by revision and file SHA-256; the runner downloads them (training runs with
  `HF_HUB_OFFLINE=1`).
- **Image:** `pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime` by digest
  `sha256:77f17f84...b0f563dee`. Pulling it is about 3.3 GB.
- **Bucketing:** kohya builds buckets as, for each width in 512..1536 step 32,
  the tallest height with area <= res^2, plus the transpose, and picks the
  nearest aspect ratio. 1033x1522 -> 832x1216. 1536x1024 -> 1248x832.
- **Blackwell:** the pinned CUDA 12.4 stack excludes it, so train offers are
  limited to compute capability 800-999 and 23+ GB VRAM (`run::offer_query`).
- **Not yet verified on a real instance:** the bootstrap (uv, Python 3.12.12,
  hash-locked install on the pytorch image), the `BACKEND=train` branch of
  `provision.sh`, and the runner under Linux. All were tested with a simulated
  executor only; the first real run (Phase T3) is the check.

### First real training run (2026-10-26)

- **Attempt 1** (instance 57823544, RTX 3090, Quebec, $0.218/hr): Vast reported the
  container `exited` after about 60 s; the app destroyed it (cost about $0.004). Cause
  unknown: the failure message did not keep the host's `status_msg`, now it does. The
  same host, offered again, worked on attempt 2, so this looks like a transient host
  fault rather than a problem with the image, runtype or onstart.
- **Attempt 2** (instance 57824296, same host): the whole pipeline worked up to the
  test images. Setup (pytorch image pull, locked environment, tokenizers, trainer,
  model download and hash check) plus 920 training steps took about 17.5 min;
  training itself was about 0.95 s/step. Final average loss **0.0774** (Codex's run:
  0.0773). All five checkpoints (230/460/690/920/final, 85,426,364 bytes each) were
  downloaded and hash-verified; the instance was destroyed and the app confirmed it.
  Total cost about $0.066.
- **Found and fixed:** the test-image stage (`sdxl_gen_img.py`) exited 1 on its first
  command. The log was not downloadable, so the cause is unconfirmed; the likely cause
  is a missing `--tokenizer_cache_dir` (Codex passed it; the run is offline). The runner
  now passes it and lists `logs/*.log` in the manifest so any failure can be read.
  Also fixed: `loss.csv` repeated each step several times (the progress bar repeats
  lines); it is now one row per step.
- **Not yet confirmed:** the test-image stage with the fix, and the full run end to end.
- **App bug found only by the real app:** new Tauri commands must be listed in
  `build.rs` and granted in `capabilities/main.json`; the browser preview with a
  stubbed backend cannot catch this.
- **Attempt 3** (instance 57827045, same host, bundle `instance-v0.1.11`): **completed end
  to end.** 920 steps, final loss 0.0775, 208 test images (13 sets of 16) including the
  base-model control, all checkpoints and images hash-verified on download, logs
  downloaded, GPU destroyed and confirmed. 50 min wall time and about $0.183 total
  (setup and training about 18 min, the 208 test images the rest). This confirms the
  `--tokenizer_cache_dir` fix. First spot-checked image (920 steps, strength 1.0) shows
  the character (grey tiger, blue-streaked black hair, yellow eyes).
- **Done (user request, 2026-10-26):** the Train tab now has a Quick test-image preset
  (default: 6 prompts, 1 seed, the base plus the final checkpoint at 1.0 = 12 images)
  and a Thorough one (the full grid, 208 images at 8 prompts). The Quick path is covered
  by tests only; it has not run on a GPU yet (needs bundle `instance-v0.1.12`).

## Training setup stalls and bad hosts (2026-10-26)

- **Found:** training runs had no stall check. `Runner::watch` passed a zero
  `stalled` to `health()`, and once Vast said `running` the sidecar's
  bootstrap/prepare stages (all `Progress::Starting`) could take forever, up to
  the user's cap. A user-stopped or limit-hit run recorded nothing against the
  host, so the same machine could be rented again.
- **Now:** while the instance reports `Starting`, the app fails the run if the
  step (`stage`, `detail`) and the total setup-log size are unchanged for
  8 min, or setup takes over 20 min. A good host needs ~8 min (setup plus
  training was ~18 min on the first full run). The failure destroys the GPU and
  records the machine as bad (skipped for 7 days).
- **Also recorded as bad:** a Stop or time-limit that ends a run that never
  reached training after 10+ min. Quicker stops don't count.
- **Sidecar:** `/__train/state` now adds `log_bytes` and `log_tail` (last 1 KiB
  of the newest `bootstrap-*.log`) during waiting/bootstrap/prepare. The Train
  tab shows the step, "no change for N min", and the latest output. An older
  sidecar sends no `log_bytes`; the app then applies only the 20 min cap.
  New instance bundle needed for the stall check to apply.
- 🧪 Unverified on a real GPU: whether `uv pip sync` writes anything to its
  log while downloading torch (non-tty, so probably not). If a healthy host
  trips the 8 min stall, raise `SETUP_STALL_SECS` in `train/run.rs`.

## Training GPUs and closing the app (2026-10-26)

- **Found:** closing the main window, or installing an update, checked only the
  session manager (`session_active`). With a training run going, the app exited
  and the run's task died with it, leaving the GPU billing until the
  instance's own deadman timer fired. The live training GPU also showed up in
  the "GPU from an earlier session" list with a Shut-it-down button, and a
  stale unfinished run record blocked every later run with no way to clear it.
- **Now:** `gpu_active` (session or training) guards the window close and the
  update install. The close dialog names what is running; confirming stops the
  run (it downloads what exists, then destroys the GPU) and waits up to
  5 min for the destroy to be confirmed, else the app stays open to retry.
  The running training GPU is not listed as an orphan. A leftover from a killed
  app is listed as a "Training run" with Shut it down (never destroyed
  unasked); shutting it down, or finding it already gone, closes the run
  record so new runs can start. Matching uses the instance id, or the attempt
  label for a crash during the create call.
- Not done: reconnecting to a leftover training GPU to download its results.
  The launch secret isn't stored, and the instance's deadman timer destroys
  it soon after the app stops sending heartbeats.

## Live setup logs, failure reports, machine list (2026-10-26)

- **Found:** the `machines.json` blacklist already existed for training
  (`ff69405`), but the three or four failed setups the user hit ran before it
  landed (the file's last write was 11:16, before the trainer's first commit),
  so they were never recorded. Nothing in the UI said what was marked or why,
  and nothing fetched Vast's container log, so a failed setup left only the
  short `status_msg` before its instance was destroyed.
- **Now (training runs):**
  - `GpuProvider::logs` calls `PUT /instances/request_logs/{id}/`, then
    downloads the pre-signed link (https only, never sent the API key, up to 4
    tries 2 s apart). The runner refreshes it about every 15 s alongside the
    watch loop, and once more before destroying a failed run.
  - The runner marks when each stage begins (renting, Vast pulling/starting,
    reaching the GPU, installing the environment, preparing, training, test
    images, saving, destroying) and keeps every change of Vast's `status_msg`
    with its time. The Train tab shows "Where the time is going" and a live
    machine log (Vast lines, then the container tail).
  - Anything fetched from the instance is masked against the launch secret and
    the CivitAI token (plus the shape-based patterns) before it is stored.
  - A run that doesn't complete writes `diagnostics.txt` (stages with
    durations, Vast status history, last setup report, container log) into its
    results folder.
  - When a run ends the Train tab says what happened to the machine: marked
    bad (7 days), preferred next time, or not marked and why (for example a
    stop before the 10 min blame threshold).
  - Settings has a "GPU machines" list (skipped first, with GPU, reason and
    date) and an Allow again / Forget button (`machine_list`, `machine_forget`).
    `machines.json` entries now also keep `gpu` and `reason`; old files load.
  - Invoke sessions record the GPU and reason too and log the verdict in the
    details log.
- 🧪 **Unverified on a real GPU:** the response shape of `request_logs` was
  recorded earlier (§1) but the poller hasn't run against a live instance. In
  particular, whether the container log shows anything useful while Vast is
  still `loading` (before the container exists, only `status_msg` carries
  image-pull lines), and whether `uv pip sync` output reaches the container
  log. The sidecar and instance bundle are unchanged, so no new bundle hash.
- Not done: the Invoke (generation) session path has no live log panel; it only
  gained the machine feedback line.

## First real run with the live logs (2026-10-26, evening)

Debug build, Thales dataset (24 images, Quick preset), RTX 3090, ~$0.05 spent.

- **Offers vanish between quote and Start.** Two cheap 3090 offers were gone
  ("that GPU offer is no longer available") 40 s to 10 min after the quote, so
  nothing was created. The first version of the host feedback wrongly marked
  those machines bad for 7 days; no instance means no verdict now, and the note
  says so.
- **Why "can't reach the GPU" / stuck setups:**
  - Debug builds fetched `instance-v0.1.9` against the hash pinned for the
    `v0.3.1` bundle (different bytes: `d081…` vs `c860…`), so every instance
    would reject the bundle and never start. Fixed (debug builds use the version's
    own release), and training now runs the same pre-rent bundle check as Invoke.
  - **The trainer's state says `waiting` for the whole of provisioning,
    including the base-model download.** `/__train/state` returns
    `{"stage":"waiting"}` until `train_runner.py` writes `state.json`, and the
    runner only starts after `provision.sh` has downloaded and verified the model.
    Provisioning progress lives on `/__status` (`downloading <file>` with a 0-1
    `progress`, `verifying`, `starting`, `failed`), which training never read. The
    run sat 8 min in "Waiting for the job to start" with no change and the stall
    watchdog ended it. Whether that host's download was slow, stuck or failed is
    unknown (no sidecar-side log reaches the app), but a slow healthy download
    would have been killed the same way.
  - Fix: while the trainer says `waiting`, the app reads `/__status` and shows
    `downloading <file> NN%` as the step (the percentage keeps the stall watchdog
    honest); `failed` ends the run with the instance's reason.
- **Vast's `actual_status` stayed `loading` for 3 min** while `status_msg` already
  said `success, running pytorch/…`. The stage label now follows the pull text,
  not the word "pulling" for everything.
- Container log (`request_logs`) works live: it returned Vast's own boot output
  (apt, sshd) within 15 s of create. It does **not** include `provision.sh`'s
  `$LOG_DIR` logs or the trainer's, so provisioning detail has to come through
  the sidecar (`/__status`, `/__train/state`).
- Not verified: the fix itself on a GPU (a second run is needed), and the Quick
  preset's first real run (needs the model to finish downloading).
- Ideas not built: expose the tail of `train-runner.log` and `download.log` from
  the sidecar (needs a new bundle and hash) so a dead runner or failing download
  is visible.

### Second real run, after the fix (2026-10-26, 19:21 to 19:42 UTC-4)

RTX 3090 (Quebec, CA), $0.22/hr, machine 32831 (a previously known good host),
same dataset and Quick preset. **Completed**: 960 steps, 4 checkpoints plus the
final LoRA, 12 test images (6 base, 6 trained), logs, all hash-verified and
downloaded (29 files, 421 MB), GPU destroyed and confirmed. Spend about $0.05
(credit $6.83 to $6.78). This is the Quick preset's first real GPU run.

Where the time went (the stage timeline the app now shows):

| Stage | Time |
|---|---|
| Vast starts the machine | 0:56 |
| Reaching the GPU (tunnel, job upload) | 0:11 |
| Downloading the base model (6.5 GB) | 1:35 |
| Checking the downloaded model | 0:21 |
| Installing the training environment | 0:31 |
| Training (960 steps) | 14:24 |
| Test images (12) | 1:55 |
| Saving results | 0:16 |

Setup to the first training step was 3 min 34 s on this host, not 8+. The
earlier stuck run (a different host) never left the model download as far as
the app could tell; the app now reads `/__status`, so a slow download shows as
`downloading <file> NN%` and a failed one ends the run with its reason.
The container log (`request_logs`) only ever showed Vast's own boot output; it is
useful for "did the container start" but not for provisioning detail.


## Kromoss LoRA training speed, 3090 run (2026-10-27) ✅ verified from run logs

Source: Vast instance 58007312 (RTX 3090, ~$0.29/hr, 105.9 min, ~$0.51, destroyed),
KohakuMossTrainer `67f3bb54`, Kromoss int8 ConvRot, rank-32 LoRA, `lora_24g_bf16` recipe.
Full write-up: `docs/spikes/kromoss-lora-training.md` ("Vast run v2").

- Steady state 5.72 s/step, 1463 tok/s, 52 TFLOP/s (MFU 0.73), about 2 samples (8.4k
  tokens) per step at `MAX_TOKENS` 12288. The laptop's 4.6 s/step is 1 sample at 6144, so
  compare tokens/s: 3090 is 1.67x the 4080 laptop.
- Streaming is hidden: copy engine 0.141 s busy per 1.65 s sampler step, compute never
  waited. The `balanced` profile's cost is block checkpointing (about +33 % FLOPs), with
  only 8 GiB of 24 GB used.
- All training ops ran on Triton kernels; no fallback.
- Setup was 35 % of the rental: boot 8.2 min, install and downloads 6.4, caches 8.9,
  first-run kernel tuning 11.7 (stored per card in `~/.cache/kohakumoss_kernels`).
- One 50-step sample is 88 s; exports about 2 s. Negligible next to training.
- Vast: `create` again returned `success: false` with a valid `new_contract`.

### Kromoss LoRA on an RTX 4090 (2026-10-27) ✅ speed measured, run not finished

Quebec 4090, $0.466/hr, machine 151648. Steps 2-10 median: 2.82 s/step control
(2.0x the 3090), 1.91 s/step with `INT8_COMPUTE` (3.0x, about $0.25 per 1000 steps vs $0.46 on
the 3090). `nockpt-ring16` at 6144 x `GRAD_ACC 2` OOMs on 24 GB. Kernel tuning is stored
per card: variant switches in the same instance tuned 0 to 9 s. Twice the host stopped
the container mid-run (`exited`, intended `stopped`) with flat memory; one 16-min boot.
Make checkpoint sync continuous: a host stop loses everything on the instance. See
`docs/spikes/kromoss-lora-training.md`.

### Kromoss `mix` LoRA on an RTX 4090 (2026-10-27) ✅ run complete

Spain 4090, instance 58029400, $0.486/hr, 52.1 min, about $0.42. 800 steps at 1.985 s/step
(4225 tok/s, 150 TFLOP/s, 8.2 GiB), `INT8_COMPUTE`. Kernel tuning 6.1 min on a fresh card;
caches 5.0 min; boot 6.9 min. Vast lessons, all verified in this session:

- A `price` field in the create call makes an interruptible bid; use on-demand only (no
  `price`, check `is_bid`). Likely cause of three mid-run stops.
- Consumer GPUs cannot use CUDA forward-compat libs: a host whose driver CUDA is older than
  the image's (12.6 vs 12.8) fails with Error 804 in torch. Filter `cuda_max_good >= 12.8`
  and probe CUDA right after SSH.
- A dead SSH session can hang a driver for the whole cap; add an output watchdog.
- Sync checkpoints off the instance as they appear (copied within about 30 s).
Details: `docs/spikes/kromoss-lora-training.md`.

## MOSS/Kromoss bounding-box layout + per-region LoRA (2026-10-27, desk research, no rental)

Sources are web write-ups and docs; nothing here was run. Items marked UNVERIFIED need a test.

- **MOSS bbox layout is trained in, not regional prompting.** Boxes go in as a JSON
  text prompt (`summary{meta,canvas,caption}` + `items[{label,caption,bbox,text?}]`,
  `bbox_format: "yxyx"`, `bbox_coord_space: "abs_centralized"` = pixels from canvas
  centre, must match generation W/H). Source: github.com/OpenMOSS/MOSS-Image.
- ComfyUI core (>= 0.42.0) has `Create Bounding Boxes` + `MOSSImageLayoutPrompt`
  (0-1000 normalized boxes -> centred pixels; labels text/character/object; boxes
  in draw order, background first; keep `enable_prompt_enhancer` off).
  Source: docs.comfy.org/tutorials/image/moss-image/moss-image.
- **Kromoss**: card never mentions layout/JSON. It is a full fine-tune of
  MOSS-Image-Base and a drop-in for the SFT weights. `jo-nike/moss-kromoss-eval` lists
  "JSON layout placement" as working on all three models (8 layouts only, one grader).
  Layout adherence on Kromoss is UNVERIFIED beyond that. The 8-step LoRAs "transfer".
- **Per-region LoRA**: ComfyUI core has hook LoRAs (`Create Hook LoRA`, `Cond Set
  Props` with mask). Each conditioning applies its own hooks; masks gate the area.
  Doc says "compatible with all models". UNVERIFIED for MOSS (LoRA key map exists per
  PR 17095, but hook patching on it is untested), and for how it combines with CFG 1.
- No published MOSS/Kromoss work combines boxes with per-box LoRAs.

### Regional-LoRA spike, local results (2026-10-27, RTX 4080 Laptop 12 GB, ComfyUI a639f187)

Scripts and images: `spikes/regional-lora/` (`run.py`, `out/`). Kromoss int8 ConvRot + 8-step DMD2, euler/simple, CFG 1, 1024x1024.

- **E0 ✅ boxes work on Kromoss.** A 3-box JSON layout (background + two characters) put each
  character in its box (head tops at box tops, left/right halves respected). About 19 s/image warm.
  One image only, so this is not a reliability number. The JSON was built in Python to mirror
  `MOSSImageLayoutPrompt`'s math, not through the node itself.
- **Gotcha:** adding `ModelSamplingSD3` (shift 5) to a MOSS graph gives pure noise. The model already
  defaults to shift 5; leave the node out.
- **E1 ❌ hook LoRAs fail on the int8 model.** `CreateHookLora` + `ConditioningSetProperties`
  (no mask) crashes in KSampler: `'Linear' object has no attribute 'weight_scale'`, same with
  `--disable-dynamic-vram`. Cause by reading `comfy/model_patcher.py`: hooks merge the LoRA into the
  weights and swap them per conditioning (`patch_hook_weight_to_device` casts to fp32, applies the patch,
  stochastic-rounds back to the weight dtype, `copy_to_param`), which assumes plain weights. Ordinary
  `LoraLoaderModelOnly` works on the same model because it patches lazily. So stock hook LoRAs
  are out for int8 ConvRot. bf16 is untested.
- Control: a global `km-mix-800` turns the whole scene from photoreal to flat illustration and
  gives both characters the same look. That is the bleed baseline a regional LoRA must beat.
- E2-E4 not run (all hook-based).

### Kromoss on the `BACKEND=train` path, read-through (2026-10-27) ✅ code read, not run on an instance

- `provision.sh` takes the three Kromoss files as flat `MODELS_B64` entries into
  `/opt/sloptweak/models`; `MossRunner` reads them by file name from `TRAIN_MODELS_DIR`.
- The sidecar manifest globs `checkpoints/*.safetensors`, evaluation PNGs, logs and the config
  files, so Kromoss LoRA checkpoints are served; `MAX_RESULT_BYTES` is 8 GiB, so ~200 MB
  checkpoints fit. `onstart` stays under 4048 chars (Rust test).
- The runner change made the pinned asset bundle stale: `config.rs` `ASSETS_SHA256` is now
  `255a25af…` (`build_assets.py --check-pin` passes). A release must ship that exact bundle
  before any real run, or the instance refuses it.

### Regional-LoRA spike on bf16 (2026-10-27, same laptop) ❌ hooks work but don't contain the LoRA

`kromoss_bf16.safetensors` (rev a4fe9744, sha256 verified) added at `C:\ai\ComfyUI\models\diffusion_models`
for this test (10.2 GB on C:). Same graphs, bf16 weights, partial GPU loading on 12 GB.

- **E1/E2 ✅ mechanics.** Hook LoRA (no mask, and full-canvas mask) matches the normally patched LoRA
  (mean abs pixel diff 5.6-5.8, against 53 for the LoRA's own effect). So hooks work on bf16, which
  confirms the E1 crash was the int8 ConvRot weights. No weight leak: a baseline re-run after hooked runs
  is pixel-identical (diff 0.0).
- **E3 ❌ containment and layout.** LoRA hooked in the left box only (feathered or not; `DefaultCombine`
  or explicit inverted masks, same result). The LoRA's illustrated style spreads over the whole scene
  (the right box differs from plain by 30 vs 53 for a global LoRA, so partly contained, not isolated),
  and the layout breaks: two LoRA characters appear inside the one left box. Likely cause (not proven):
  each pass sees the whole latent, so style and composition propagate through attention; mask blending
  only mixes noise predictions.
- **E4 ❌.** Two hooked regions (km-mix-800 left, km-smoke-comfy right; weak test, same character at two
  training stages): four characters instead of two, both LoRAs visible. Layout not honoured.
- **Cost:** 8 steps, 1024x1024: no LoRA 18 s, global LoRA 11 s, one hooked cond 67-72 s, two conds
  (E3) 120-160 s, E4 774 s. Hooks re-merge and swap the weights per conditioning per step.
  On a 24 GB card it would be faster; unmeasured.
- **Verdict:** stock hook LoRAs + masked conds are not a viable regional-LoRA mechanism for MOSS/Kromoss
  (int8 crashes, bf16 leaks style, breaks layout, very slow). Fallbacks in
  `docs/spikes/regional-lora-moss.md`: staged per-box inpaint/img2img with the LoRA (proven nodes),
  or a custom noise-blending / attention-level node.

### Regional-LoRA spike: staged per-box inpaint (2026-10-28, local, int8 Kromoss) ✅ works

Pipeline (`spikes/regional-lora/run.py`, `staged()`): generate the layout image once (E0, int8 +
DMD2, 8 steps, CFG 1), then for each box: VAE-encode the current image, `SetLatentNoiseMask` with a
feathered box mask, KSampler (same layout JSON prompt, DMD2 + that box's LoRA via the ordinary
`LoraLoaderModelOnly`, so int8 works), VAE-decode, `ImageCompositeMasked` back through the same mask.
Seed 12345, 1024x1024, one scene.

- **Containment:** pixels outside the box are bit-identical to the base layout (diff 0.0). By
  construction, not luck. The other character is untouched.
- **Layout:** preserved at denoise 0.5-0.7 (same pose, same placement). At 0.9 the character is
  redrawn (new pose, full LoRA look) and the box background changes too.
- **Denoise is the strength knob** (inside-box diff vs base, 59.5 for a global LoRA): 0.5 -> 18.5
  (face/ears restyled, body unchanged), 0.7 -> 31.2 (clear LoRA look, pose kept), 0.9 -> 54.6 (full look).
- **Seams:** none visible at 0.5-0.7. Pixel step across the box's top edge is 7.8 vs 5.6 in the base
  and 13.5 for normal texture 20 px away, so no seam spike. Feathered (48 px) vs hard-edged masks were
  indistinguishable here (diff 31.23 vs 31.25). **Superseded:** that was not the soft background; the
  feather was a no-op (ComfyUI's `FeatherMask` feathers the mask image's own border, and the spike applied
  it to the full-canvas mask). See "R4 local acceptance".
- **Weakness:** the mask is the whole box rectangle, not the character, so the LoRA also restyles the
  box's background (obvious at 0.9). A silhouette mask (segmentation) would fix that; not tried.
- **Two boxes (S2):** second pass on the right box with `km-smoke-comfy` changed that character
  subtly (ears, face) and nothing else. Weak test: same character, earlier checkpoint.
- **Timing (4080 Laptop, int8, warm):** about 15-16 s per box pass; layout image about 19 s; two boxes
  about 33 s of passes. Total for a 2-box piece about 50 s, against 774 s for the hook approach.
- **Caveats:** one seed, one scene, judged by eye; no second distinct MOSS LoRA available.

### Hash-locked MOSS venv (2026-10-27) ✅ installed on a real instance

`instance/moss_requirements.lock` (88 packages, `torch==2.14.1+cu126`, hashes) is compiled from
the pinned trainer's `pyproject.toml` (`--extra cuda`) plus `torch==2.14.1` with
`uv pip compile --python-platform x86_64-manylinux_2_28 --generate-hashes`, which needs no GPU.
`MossRunner.bootstrap` installs it with `--require-hashes --no-deps`, then the trainer with
`--no-deps`. Checked on Vast instance 58096637 (RTX A5000, $0.23/hr base, on-demand, about 10 min,
destroyed): install 1m25s, `uv pip check` clean, torch 2.14.1+cu126 sees the GPU, the trainer's
imports load, `kohakumoss-doctor` lists triton/tilelang kernels. Training was not run. The offer
originally quoted (42023445) was gone at create time (`no_such_ask`); the next cheapest was used.

### MOSS panel: trained-LoRA evaluation (2026-10-28) ✅ unit and mock tested, not run on a GPU

The panel's "Try a LoRA" section sends a local `.safetensors` to the ComfyUI GPU and applies it on top
of the model, with an optional base control (same seed and prompt, no LoRA, made first).

- Sidecar `PUT /__lora/<name>` (bearer only, `BACKEND=comfyui` only): name regex, SHA-256 header,
  safetensors header check, 1 GiB and 20-file caps, atomic write into `/opt/sloptweak/user-loras`.
  `provision.sh` links that folder into ComfyUI's `loras/` as `user/`, so the node takes `user/<file>`.
  UNVERIFIED on a real instance: that ComfyUI lists a symlinked `loras/user/` folder and picks up a file
  added after start (its folder cache is keyed on directory mtime).
- Graph: `LoraLoaderModelOnly` (node 13) straight on the UNet, under the distillation LoRA (Fast) or
  before layer skipping (Full). Local A/Bs used the int8 Kromoss; the catalog entry is the bf16 file, so a
  LoRA trained on int8 meeting bf16 weights is UNVERIFIED.
- The asset bundle changed again (`sidecar.py`, `provision.sh`); `ASSETS_SHA256` is now `498e79f3…`.

### LoRA key-style probe (2026-10-28, local, free) ✅ real exports fit

`app/src-tauri/src/moss/probe.rs` reads a LoRA's safetensors header and checks tensor names against
ComfyUI's MOSS key map (comfy/lora.py at a639f187). Verified against the real files on this PC (headers
only): every `km-mix-*`, `km-nl-*`, `km-smoke-comfy` (kohya names, fused qkv, 504 tensors = 42 layers x
4 modules x 3, rank 32), `km-smoke-lycoris` (kohya names, split q/k/v, 756 tensors) and lodestones'
`8-steps-dmd2-lora` (`diffusion_model.layers.N.proj.*`, split q/k/v, rank 128, 756 tensors): all "fits".
The real Kromoss base has 379 tensors; every 2-D weight is a module the probe knows (layers.N.proj.{qkv,o,
ffn_down,ffn_up_gate}, text_embedder.*, time_embedding.N, video_embedder, final_linear_video,
shared_block_modulation, video_head_modulation). SDXL-style names (`lora_unet_input_blocks_*`, `lora_te1_*`),
diffusers/PEFT (`transformer.*`, `base_model.model.*`) and bare `layers.N...` names are "foreign": that is
from reading ComfyUI's source, where the MOSS block maps only the two styles above; no such file was loaded
to confirm ComfyUI ignores it.

### Kernel-tuning cache and the results shortcut (2026-10-28) ✅ unit tested, untried on an instance

- `instance/moss_kernel_cache.tgz` (34 JSON files, 37 KB, the 2026-10-27 4090 tables: torch 2.14.1+cu126,
  triton 3.8.0, tilelang 0.1.15, lycoris-lora 4.1.3, which a test checks against the lock) ships in the asset
  bundle. `MossRunner` unpacks it into `~/.cache` after the CUDA probe, never over a file that exists. Tables
  are named by card, CUDA and torch version, so other cards ignore them. Expected saving on a 4090: the
  6.1 min of kernel tuning (UNVERIFIED: the tables are keyed by kernel shapes, so a run with other
  settings than the mix run may still tune some kernels).
- Every Kromoss run now returns its own tables as `kernel-cache.tgz` (a result file, about 40 KB); a card
  not in the bundle is added with `python instance/kernel_cache.py merge instance/moss_kernel_cache.tgz
  <old bundle> <downloaded files>` (later files win), then re-pin `ASSETS_SHA256`.
- The MOSS panel's "Try a LoRA" lists the latest five Kromoss runs found under `<output>/LoRAs/`
  (recognised by `metrics.jsonl`; kohya runs are SDXL and are skipped). The window names a run and a file;
  only listed checkpoints resolve to a path.

- Dev pre-release for the first real runs: `instance-v0.1.12` (`instance-assets.tar.gz`, SHA-256 `30ca3871…`, downloaded back and verified). The debug app needs `SLOPTWEAK_DEV_ASSETS_URL=https://github.com/ljohnsoncpu/SlopTweak/releases/download/instance-v0.1.12/instance-assets.tar.gz`; the instance still checks the pin, so any change to a bundle file needs a new pre-release and a new pin. The Train tab can ask for a 4090 (`gpu_model`).

### R4 local acceptance (2026-10-28, RTX 4080 Laptop 12 GB, int8 Kromoss, ComfyUI a639f187) ✅ passes

Scripts and pictures: `spikes/regional-lora/acceptance/` (`requests/` = the JSON the window sends,
`graphs/` = dumped by `cargo test --lib dump_acceptance_graphs -- --ignored`, `acceptance.py`,
`analyze.py`, `edge_band.py`, `hot_add.py`, `hot_use.py`). 12 pictures, each as a layout-only twin and a
with-LoRA picture: scene A = 3 boxes at 1536x1536 (spike scene, 1 LoRA box, seeds 11/22/33/44); scene B =
6 boxes at 1728x1344 (3 characters, text box "OPEN", an object; two LoRA boxes with two different LoRAs,
km-mix-800 at 0.7 and km-nl-600 at 0.6, seeds 51-54); scene C = busy night-market background at
1344x1728, 1 LoRA box, seeds 61-64. Eight steps, CFG 1, euler/simple, shared seed per picture.

- **Bug found and fixed (R1's graph, and the spike's finding):** ComfyUI's `FeatherMask` softens the borders
  of the mask *image* it is given. The first graph fed it the full-canvas mask, so the feather only touched the
  picture's border and every box edge was hard. The earlier "feathered and hard edges look the same" was this
  no-op. Now the box's own mask is feathered before it is composited, and not on sides on the picture's
  border (`moss/layout.rs`, tests added).
- **Layout holds: 12/12** (by eye): the right number of characters in their boxes, the sign reads "OPEN" in
  all four B pictures (dim but legible in b4), the robot is there, no extra characters. The layout-only twins
  come from the unchanged first pass, so this is the same result with and without the LoRA passes.
- **Nothing outside a box changes: 16/16** (mean abs diff 0.0 outside every LoRA box, incl. the 4 extra).
- **LoRA look clear in its box: 12/12 for the first LoRA box** (km-mix-800, 0.7): eyes, skin, outfit follow
  the LoRA, pose kept (inside diff 13.2-23.3). The second LoRA in B (km-nl-600 at 0.6) is subtle (inside diff
  7.9-10.5): same character, an earlier checkpoint, a gentler change amount.
- **Seams:** measured as the change in the first 4 px inside a box edge, against 48-96 px inside. With
  feather 48: 0.05-0.20 vs 10-25 deep (a soft start); no seam visible at 100 % on corner crops or on the
  difference images (6x), in A, B or C. With feather 0 (c3, c4 and c5): 9-12 at the edge (abrupt) and a
  visible rectangle in the dark market floor and a sign's text cut across the edge. Same seeds, feather
  0 / 48 / 128: step 9.4-11.9 / 0.14-0.20 / 0.02; inside diff 19.5-24.7 / 15.9-20.1 / 10.9-14.2. 128 is
  smoother still but takes about a third of the LoRA's effect in these boxes, so **48 stays the default.**
  Faint banding in smooth skies is in the layout-only pictures too (VAE), not from the pass.
- **Timing (this laptop, 12 GB, warm):** layout 36-43 s at 1344-1728 px sides (about 19 s at 1024), each
  region pass 36-40 s; a 3-box picture with one LoRA about 76-80 s, six boxes with two passes about
  120 s, the market scene about 80 s. 1536x1536 fits in 12 GB (7.5-9 GB used).
- **A LoRA added while ComfyUI runs is usable at once: yes.** `/object_info` listed a file copied into
  `loras/user/` on the next request (0.0 s), and also a file added to the target of a link that was already
  listed empty (Windows junction standing in for the instance's `ln -sfn` into `loras/user`; Linux
  symlinks use the same mtime check but this was not run on Linux). A real layout graph naming such a
  file (hotadd-run, a copy of km-mix-600) ran: outside diff 0.0, inside 15.0. No restart or refresh needed.
- **Not covered:** one scene family and a single character LoRA (the second one is the same character), a
  12 GB int8 card (not the rented 24 GB bf16 one), no Linux instance. The live run (approval needed) and
  `docs/user-guide.md` are R4's remaining parts.

## First real Kromoss runs through the app (2026-10-28) ✅ setup verified, training not yet reached

Three RTX 4090 on-demand rentals with the Thales set (24 images, `mix`, 400 steps, limits 75 min and $0.75),
all destroyed, about $0.38 in total (plus one failed host start at $0.004). What they showed:

- **Slow hosts exist even among 4090s that pass the filter.** Two Poland hosts downloaded the 15.5 GB at about
  5-6 MB/s (24% in 12 min, and 7% in 3 min) although Vast listed 750+ Mbps down. A Spain host finished all three
  files in about 1.5 min. The app cancels cleanly ("Stop and download what exists", GPU destroyed, machine marked
  bad for 7 days). A driver should cancel when the download is under 20% three minutes in (cost about $0.07).
  Not yet tried: parallel or ranged downloads (provision.sh fetches one file at a time with a single curl).
- **Cheap offers vanish between quote and Start** (about 4 of 7 quotes). The app handles it ("offer no longer
  available", nothing created); a script has to re-quote.
- **Setup works on a real instance**: asset bundle pinned and verified, models verified, the hash-locked venv
  installed in 55 s, the CUDA probe and doctor passed, 34 bundled kernel-tuning tables restored.
- **Bug found: `kohakumoss-config check` needs the config's docstring to name `scripts/<...>.py`.** The rendered
  config had none, so the run failed right after "Preparing the model and dataset". Fixed in `render_train_config`;
  the check now passes locally, and the cache_text, cache_latents and a 4-step train run work locally on the Thales
  set with the app's config (exports land at `checkpoints/step_N/export/<name>-comfy.safetensors`).
- **Bug found: tags in the charset pipeline's `.e621.txt` are space-separated**; `parse_tags` only split on commas
  (and `collect` turned the trailing newline into a comma, so the whole line became one tag). Now per line:
  commas if the line has any, else whitespace.
- **Bug found: the failing step's log was not saved**, because the final sync skips files under 3 s old. The runner
  now waits 3.5 s before the failure sync and appends the log's last lines to the error message.
- **Bug found: `train_moss_defaults`/`train_moss_audit` had no permission or capability entry**, so the Train tab
  was blank in the real app. A test now checks every registered command.

### Kromoss training and the MOSS-panel LoRA test, verified on real instances (2026-10-28) ✅

**Training (instance 58132592, RTX 4090 Thailand, $0.43/hr, on-demand, destroyed).** Thales set, 24 images, `mix`,
400 steps, rank 32, `INT8_COMPUTE`. 40 min and about $0.29 in total, with the app's quote at $0.27 and a $0.61 worst case:
- Boot 9.5 min (long), model downloads about 6 min including checks, venv install 6.5 min (the host's
  PyPI path was slow; 55 s on another host), prepare 0.6 min, **training 17 min**, results sync 0.8 min.
- **Bundled kernel tables worked:** `restored 34 tuning table files`, prewarm took about 20 s (the fresh-card run spent
  6.1 min tuning), step 1 at +20 s, then 2.0 s/step for 400 steps (13.2 min). Loss 0.51 at step 1, about 0.31-0.38 afterwards (noisy).
- Results came back hash-verified: `checkpoints/thales_miletus-step00000200|00000400.safetensors` (198,237,688 bytes
  each), the logs and `kernel-cache.tgz` (40 KB). **`metrics.jsonl` did not**: the runner recopied it every tick so its time was
  always fresh and the manifest's mid-write guard skipped it. Fixed (copy only when changed, keep its time), and the
  Train tab's "recent runs" list no longer depends on it. Both fixes need a new bundle and pin (not published yet).

**MOSS-panel LoRA test (instance 58137266, RTX 4500 Ada, $0.486/hr, destroyed).** Catalog entry `kromoss`.
- **Provisioning of the new Kromoss branch worked first time:** ready after 6.3 min (downloads about 1 min, ComfyUI install
  under a minute). ComfyUI saw the uploaded file in the symlinked `loras/user/` folder without a restart.
- Picked the step-400 checkpoint from the "from a training run" list (found by its config-check log), upload 198 MB in about 15 s,
  pair generated (control first) in 26 s at 1024x1024, 8 steps, seed 101.
- **The LoRA works on the bf16 Kromoss file** although it was trained on the int8 one. With it, the portrait matches the dataset
  (grey and white striped tiger, pink nose, yellow eyes, black hair with a blue streak, calm closed mouth, olive sweater); the
  control is the generic look. A new scene (library, trigger word only) kept the character; the control drew a human.
- **Strength 0 equals the base control pixel for pixel**; strength 1 differs. One seed per prompt, judged by eye.
- Session about 10 min, about $0.10. Account credit over the whole day: $12.88 to $11.97 (about $0.91, all rentals and the
  cancelled and failed ones).

## Local SDXL LoRA training on the laptop (2026-10-28)

RTX 4080 Laptop 12 GB, 32 GB RAM, Windows. kohya `sd-scripts` at the Phase T pin
`11d8cedd…` in `D:\ai\sd-scripts` (venv Python 3.12.11, torch 2.6.0+cu124, requirements.txt
unpinned beyond the repo's own), Banana Splitz XXL 1.2.1 (SHA-256 matches the catalog),
the Thales v1 dataset (24 images, plain `.txt` tag captions), and the cloud `train.toml`
settings: rank/alpha 16, AdamW 1e-4, bf16, gradient checkpointing, batch 1, 960 steps.

- **Speed:** 0.88 s/step over the full run (14:09 for 960 steps, 14.7 min wall with startup and
  caching); 0.82 s/step steady in a 30-step run. The cloud 3090 ran 0.95 s/step on the Thalia set
  (23 images, 920 steps), so the laptop was no slower. Different dataset, so close, not exact.
- **VRAM:** peak 7,839 MiB used on the whole GPU (about 450 MiB baseline), well inside 12 GB.
  ComfyUI had to be stopped first: it held 9 GB.
- **Loss:** final average 0.0862 (Thalia cloud: 0.0774). Different data, not comparable.
- **Outputs:** four checkpoints plus the final, 85,426,860 B each, in `D:\ai\thales-sdxl\out`.
  Not yet checked: image quality of the LoRA.
- **Gotchas:** a TOML written with Windows PowerShell 5.1 `Set-Content -Encoding utf8` has a BOM
  that hides the first key (`network_module` was None); write it without a BOM. The clone's
  `git archive` tree digest (`b480e8e2…`, 307 files) does not equal the codeload pin
  (`82c63720…`); cause not investigated, so the local clone is not digest-verified.

### Local training mode in the app (2026-10-28)

The Train tab has a third trainer, "SDXL on this PC" (`train/local.rs`, branch
`feature/local-sdxl-training`, uncommitted). It reuses `TrainSettings`, the dataset audit and
`render_train_toml` (minus `save_state`), and runs the user's own kohya install as a child
process: no quote, no rental, results in the usual `LoRAs/<name>-<ts>/` with a `manifest.json`
of checkpoint SHA-256s. The trainer folder (with `.venv`) and the base checkpoint are set in the
tab and kept in `local-train.json` in the config dir.

- **Verified:** the real trainer through `LocalManager` (ignored test `real_trainer_smoke`): 24
  steps on the Thales set completed in 68 s including startup, checkpoints written.
- **Guard:** it refuses to start with under 9 GB of GPU memory free (peak use was 7.8 GB), so a
  running ComfyUI is caught with a plain message.
- **Not done:** no test images in local mode; the base checkpoint isn't hash-checked; stopping
  the app mid-run does not kill the trainer process; the trainer isn't pinned by digest.

**Tried in the real app (debug build, 2026-10-28):** set the trainer folder and checkpoint in the
Train tab (saved, and still there after a page reload), 48-step run on the Thales set finished in
1 min 50 s with four checkpoints, the final LoRA, `manifest.json` and logs in
`Pictures\SlopTweak\LoRAs\thales_miletus-<ts>`, work folder removed. A run in progress survives a
UI reload (status comes from Rust). Stop at step 25 of 960 ended the run as "Stopped"; both
python processes exited and GPU memory fell to idle (467 MiB). Found and fixed: the "Test
images" setting showed in local mode. Driving gotcha: `request_access "SlopTweak"` grants the
installed app; pass `sloptweak.exe` to get the debug build's window.

**Keep training and Sample (local mode, 2026-10-28):** `LocalManager::keep_training(steps)` starts a
new run `<name>-moreN-<ts>` from the newest checkpoint of the last run (`network_weights` +
`dim_from_weights`, fresh optimizer, `steps_override`), and records `continued_from` with the
source checkpoint's SHA-256 in `manifest.json`. `sample()` runs `sdxl_gen_img.py` (euler_a, 20
steps, CFG 3.5, the same flags as the cloud test images) for one prompt through a chosen
checkpoint or the base model alone, into `samples/<ts>-<n>/`; the page gets it as a data URL.
Verified with the real trainer (ignored test `real_trainer_smoke`): sample in 37 s (model load
included), a 12-step continuation from a 24-step checkpoint completed. Verified in the stubbed
preview: controls, progress, cancel, error text, focus kept while polling. **Not verified in the
real window:** the new buttons and the data-URL image over Tauri IPC (the window couldn't be
brought forward without click access to the taskbar). Also fixed: a long dataset path widened the
Train card (`grid-template-columns: minmax(0, 1fr)` on `main` and `.view`).

### SlopTweak sets up the local trainer itself (2026-10-29)

Local training no longer asks for a trainer folder. `train/trainer_setup.rs` installs everything
under one folder (default `<app local data>/local-trainer`; `SLOPTWEAK_LOCAL_TRAINER_ROOT`
moves it, e.g. to another drive): the pinned kohya source (`job.rs` commit and tree digest), `uv`
0.9.5 from its PyPI Windows wheel (SHA-256 `48a12390…`, one of the pins already in
`instance/train_bootstrap.lock`), Python 3.12.12 through uv, and a venv from
`app/src-tauri/trainer/requirements-windows.lock` (66 packages, hashes, torch 2.6.0+cu124),
compiled with `uv pip compile --python-platform windows` from the same inputs as the cloud
lock (`requirements.in` beside it). Steps are idempotent and a cancelled or failed setup resumes;
`installed.json` records the pins, so an app update that changes them redoes the setup. A trainer
folder from the earlier manual setup (`local-train.json`) is still used when SlopTweak has no
setup of its own. The base checkpoint is chosen with the system file dialog (or a pasted path).

- **Real run, 2026-10-29:** a clean setup into an empty folder took 108 s on this connection
  (trainer 6 MB, uv 21 MB, Python, 66 packages "prepared in 1m 05s"), 5.0 GB on disk afterwards
  (the uv cache and downloads are deleted at the end; allow about 8 GB free while installing).
  PyTorch saw the RTX 4080. The managed install then trained 24 steps, made a sample image (44 s
  with model load) and continued from the checkpoint, via `real_trainer_smoke`.
- **Digest mystery solved:** the Rust `tree_digest` over the real codeload tarball matches
  `TRAINER_TREE_SHA256`, so the earlier mismatch (`b480e8e2…`) came from computing it over
  `git archive`, not from a different trainer. The setup refuses a tarball that doesn't match.
- **Not verified:** the new "Choose file…" button and the setup panel in the real window (only the
  stubbed preview and tests); a machine with no NVIDIA GPU (the check is unit-tested with a fake);
  Windows long-path limits with a very deep data directory; free-disk check before starting.

**Trainer location and free-space check (2026-10-29):** the setup panel shows where the trainer
will go and the free space on that drive, with a "Change…" folder picker. SlopTweak always
creates its own `SlopTweak-trainer` folder inside the picked one, and refuses a folder that
already holds files that aren't its own (setup deletes and replaces things inside it, e.g.
`cache/`). The choice is `trainer_root` in `local-train.json` (config dir); the dev override
`SLOPTWEAK_LOCAL_TRAINER_ROOT` still wins; the default is `<app data>/local-trainer`. The free
space comes from `GetDiskFreeSpaceExW` (free to the current user, nearest existing parent); setup
won't start below 8 GB free and says which drive is short; an unknown amount never blocks.
Changing the place moves nothing: an earlier setup stays where it was. This PC's setting is
`D:\ai\SlopTweak-trainer` (not set up yet; the earlier manual `D:\ai\sd-scripts` is used until then).

## MiniMax-H3-Image (2026-11-28, desk research, no rental yet)

Details are in `docs/spikes/minimax-h3-image.md`. The facts other work may need:

- ✅ ComfyUI added native MiniMax-H3-Image support in **0.45.0**. `MiniMaxH3ImageConditioning`
  takes `images.image_N` (sorted by N, `image_1` is the picture to edit; Autogrow max 100). It
  returns the canvas latent itself. The `CLIPLoader` type is `minimax`. Sampling is 6 steps,
  CFG 1, euler/simple, and the negative is the zeroed positive. The model is tuned for a
  2048x2048 area. (Read from `comfy_extras/nodes_minimax_h3.py` at v0.46.0 `a277b5bf`.)
- ✅ The Vast ComfyUI image this app pins is 0.38.0, too old for H3.
  `vastai/comfy:v0.46.0-cuda-12.9-py312` exists (digest `sha256:4d2d3794…368c`, 2026-11-23).
  The app instead clones v0.46.0 for H3 only, as it does for MOSS.
- ✅ Comfy-Org's INT8 files total about 49 GB (21.0 GB DiT, 27.1 GB Qwen3-VL-32B encoder, and
  1.2 GB VAE). Neither the model card nor ComfyUI's docs give a VRAM figure.
- ⚠️ The license gives no rights in the EU, UK, South Korea or US. It also needs written
  permission above USD 1M yearly revenue or for hosted services.
- ✅ **Live test, 2026-11-28** (instance 63074400, GB10, $0.4269/hr, bundle `instance-v0.1.16`):
  ready in 8 min. ComfyUI v0.46.0 installs over the 0.38 image's torch without trouble. All
  7 panel runs worked: words only, 3 and 6 references, a plain edit, an edit with a reference,
  70% strength, and a painted area. Each 4 MP image took 49-192 s. Spend was $0.82, of which
  about $0.64 was download bandwidth. Vast lists the GB10 with `gpu_ram` 0 (unified memory),
  yet the offer filter still picked it for a 48 GB model, and it worked.

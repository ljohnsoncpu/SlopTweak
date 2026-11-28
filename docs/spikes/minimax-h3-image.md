# MiniMax-H3-Image in Identity Edit

Status: done; unit-tested and **live-tested 2026-11-28** (all 7 panel runs worked).

## What it is (checked 2026-11-28)

- Released 2026-11-10 by MiniMax as open weights (`MiniMaxAI/MiniMax-H3-Image`).
  One checkpoint does text to image, editing, and up to 16 reference pictures,
  which the prompt names `<Picture 1>`, `<Picture 2>`...
- 33.1B diffusion transformer distilled to **6 steps, CFG 1**, Qwen3-VL-32B text
  encoder. ComfyUI's node says the model is "tuned for 2048x2048 pixels of area".
- **License** (MiniMax-H3-Image Community License, 2026-11-10): no rights in the
  EU, UK, South Korea or US ("Excluded Territories", §I.5, §V.4). Written
  permission is needed above USD 1M yearly revenue or for a hosted service
  (§IV.1). A product must show "MiniMax-H3-Image" (§IV.2). Outputs may not
  improve other models (§V.3). The user confirmed on 2026-11-28 that their use
  is outside the excluded territories, or that they have permission.

## ComfyUI

- Native support arrived in **ComfyUI 0.45.0**. The app's `vastai/comfy` image is
  0.38.0, so `provision.sh` clones ComfyUI at the **v0.46.0** tag's commit
  `a277b5bf213e8a44fa34817b7770b54f86ef4cea` into its own folder and venv. This
  is the same arrangement MOSS uses (`setup_pinned_comfy`). Krea and Qwen still
  run on the image's ComfyUI. (`vastai/comfy:v0.46.0-cuda-12.9-py312` exists,
  digest `sha256:4d2d3794…368c`, pushed 2026-11-23. Moving every family to it
  would be a separate, wider change.)
- Node (from `comfy_extras/nodes_minimax_h3.py` at that commit):
  `MiniMaxH3ImageConditioning(clip, vae?, prompt, width, height, images.image_N…)`.
  It returns `positive` and the canvas `LATENT` (`[1, 24, 1, h/16, w/16]`). Images
  are sorted by their number, and `image_1` is the picture to edit. The node's
  Autogrow allows 100 images, and we send at most 16. Width or height 0 means
  "from image_1, or 2048".
- `CLIPLoader` type `minimax`. The negative is `ConditioningZeroOut` of the
  positive. `KSampler`: euler / simple, 6 steps, CFG 1. No ModelSampling node.
- The templates' Qwen3.5 prompt expander is optional (a switch), and it adds
  7 GB. It is left out.

## Files (Comfy-Org mirrors, pinned)

| File | Repo @ revision | Bytes | SHA-256 |
|---|---|---|---|
| `minimax_h3_image_pruned_int8_convrot.safetensors` | Comfy-Org/MiniMax-H3-Image @ `a70325ac` | 20,979,314,802 | `83eb140f…6ee622` |
| `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | Comfy-Org/MiniMax-H3 @ `4b53a351` | 27,141,342,152 | `bc2ced0f…283923` |
| `minimax_h3_image_vae_fp16.safetensors` | Comfy-Org/MiniMax-H3-Image @ `a70325ac` | 1,168,505,312 | `d80e9c2e…721af` |

That is about 49 GB in all. The user chose a **48 GB GPU** (`min_vram_gb: 48`)
over offloading on 24 GB. `min_ram_gb` is 64. Disk and the ready timeout grow
with the download on their own.

## In the app

- `Family::MiniMax` (catalog `base: minimax-h3-image`), `build_graph_minimax`.
- The canvas is **twice each side** of the 1 MP canvases: about 4 MP, for
  example 2048x2048, 1792x2304 or 2304x1792. Edits use 2x `fit_size`.
- New mode works **with no pictures** (text to image). Reference slots are
  0, 1 and 3-16, so a new image takes 16 and an edit takes the picture plus 15.
  Qwen keeps slots 0, 1 and 3-8.
- Strength and painted areas reuse the shared edit nodes (`VAEEncode` →
  `SetLatentNoiseMask`). These work on H3's latent (live test R5 and R6).

## Live test (2026-11-28) ✅

`app/dev/minimax-panel-live.mjs` was run with dev bundle `instance-v0.1.16`
(`ASSETS_SHA256 = 731512226f89…74f8`). The references were `.dev/kroma-edit/fox.png`,
`husky.png` and a snow-leopard design sheet.

- **Host:** instance 63074400, an NVIDIA **GB10** (Ohio, US) at **$0.4269/hr**.
  Vast reports `gpu_ram` 0 MB for it because the GB10 uses unified memory, and
  it has 124 GB of RAM. It was ready in **8 min**: the 49 GB download took
  about 6 min, and ComfyUI v0.46.0 plus its requirements installed over the
  0.38 image in about 1 min.
- **Spend: $0.82** (credit $10.69 → $9.88). The app's quote put the download at
  about $0.64 of that, so bandwidth costs more than GPU time here. Stop
  destroyed the instance, and none were left.

| Run | What | Size | Time | Result |
|---|---|---|---|---|
| R0 | Words only, through the panel (portrait) | 1792x2304 | 49 s | ✅ clean painterly lighthouse |
| R1 | 3 refs in slots 0/3/4 via Make image, landscape | 2304x1792 | 100 s | ✅ all three characters kept (face, markings, outfits, shirt text); tags `<Picture 1>`..`<Picture 3>` right |
| R2 | 6 refs in slots 0/1/3/4/9/16 (each sheet twice) | 2048x2048 | 192 s | ✅ ran; drew 5 figures (the two copies of the leopard merged) |
| R3 | Edit, picture only | 1664x2560 | 61 s | ✅ |
| R4 | Edit plus a second reference | 1664x2560 | 86 s | ✅ husky added beside the unchanged fox |
| R5 | Edit at 70% strength | 1664x2560 | 62 s | ✅ stays close and adds only a hood (weaker change, as intended) |
| R6 | Edit with a painted area (torso) | 1024x1536 (composited) | 62 s | ✅ red hoodie only inside the area. The sleeve outside it stays as it was, so the edge is visible where the mask cuts the kimono |

The script first reported R6 as failed. That was a script bug: the panel keeps
6 results, so the 7th didn't raise the count. It now compares the newest
result's id. The image itself was saved correctly (`app-out`, 7 files).

# Livestream-to-Shorts Editor

A web app that turns multi-hour YouTube gaming livestreams (5–20 GB) into vertical Shorts, Reels and TikToks. It is a static site: all video work happens in the user's browser and recordings never leave their device. Nothing to install, no account, no paid services. The measure of success is how little manual work each Short takes, so design around that workflow and not around being a general video editor.

Workflow: import once → scrub → mark highlight → create sequence → facecam/gameplay layout → effects, captions, audio → preview → export → next Short from the same source.

**Current state (2026-12-24):** https://shorts-editor.pages.dev still runs milestone 1, saving, the timeline and undo. Everything since then (gameplay repositioning, M3–M6 and most of M7) works in this code but **is not deployed yet**. It has only been tested with synthetic footage and computer-made English speech; try it on a real livestream first.

## Status rules

- `[ ]` not started, `[~]` partly working (say what is missing), `[x]` completed.
- Mark `[x]` only when the feature works in the running app, affects **both preview and export**, and has been checked with real media. Once saving and undo exist (M2), it must survive those too. UI without behaviour is not `[x]`.
- If only some items on a line are done, split the line.
- Update this file in the same change that alters a feature's status, and update "Current state" above.

## Milestones

- [x] **M1 Vertical slice** — import, source monitor, in/out, highlight, Create Shorts Layout, facecam crop, program preview, H.264/AAC export
- [x] **M1.5 Go live** — deployed to Cloudflare Pages; the full e2e test passes on the public URL
- [x] **M2 Core editing** — save/reopen, timeline, undo, separate audio, WebCodecs playback, gameplay repositioning, inspector
- [x] **M3 Shorts speed** — layouts, templates, layout changes, highlight manager, batch export
- [x] **M4 Style** — keyframes, effects, combos, quick reactions, transitions, text
- [x] **M5 Audio** — mixer, processing, ducking, sounds
- [~] **M6 Speech** — transcription, captions, transcript search, suggestions. To do: judge Malayalam–English on real clips
- [~] **M7 Finish** — color, LUTs, chroma key, shortcuts, diagnostics, PWA, codecs, project files. Not built: free-form masks, proxies, cloud sync

First-release workflow from the spec: select a large file, navigate, mark, create sequence, duplicate video layer, crop facecam, reposition gameplay and export are done. The site is deployed. All of it is built.

---

# Architecture

## Layout

```
apps/web/             The whole app: React + Vite + Zustand
  src/engine/         Media, workers, playback, export (no React)
  src/ui/             Panels and monitors
  public/_headers     Security and cache headers for the host
packages/core/        Pure TS: data model, time math, edits, scene evaluation, unit tests
packages/renderer/    WebGL2 compositor
tests/                Real-Chrome tests of the production build
```

`packages/core` must not import React, DOM or Node APIs.

## Data flow

```
File on disk (never copied, uploaded or read whole)
  ├─ Mediabunny BlobSource ─► metadata
  ├─ blob: URL ─► <video> ─► source monitor
  ├─ preview worker: Mediabunny + WebCodecs decode, one reader per source run ─► Compositor ─► program monitor
  ├─ AudioPlayer (main thread): decoded audio scheduled 1 s ahead; its clock drives the preview worker
  ├─ strips worker ─► timeline thumbnails and waveforms, visible part only
  └─ export worker: Mediabunny demux ─► WebCodecs decode ─► SAME Compositor
         ─► WebCodecs H.264/AAC ─► MP4 muxer ─► streamed to disk
```

## Key decisions

1. **One compositor for preview and export.** `evaluateFrame()` in core decides what to draw and `Compositor` draws it, for both. It must be deterministic: no wall clock, and seed any randomness from clip ID and frame.
2. **Files are references.** `engine/media.ts` keeps `File` objects outside the store. Project data holds only asset metadata. Clips store asset ID plus source range.
3. **Source runs.** `planSources()` in `core/timeline.ts` groups clips that show the same unbroken stretch of a recording. Each run is decoded once and uploaded as one texture, so linked facecam and gameplay always share a frame. A cut or an offset layer makes a new run with its own decoder. Splitting alone doesn't.
4. **The audio clock is the master in preview.** `ProgramPlayer` tells the worker when a frame is due, and the worker shows the newest due frame of each run and drops late ones. Runs open 2 s before they are needed, and playback starts only when every run in that window is ready; without that, a cut just after pressing play froze on footage with 5 s between keyframes. The source monitor still uses `<video>`.
5. **Exports stream to disk.** With a save dialog we write to the chosen file; otherwise to OPFS, then a normal download. A failed or canceled export is never committed. Never delete a chosen file that has content.
6. **No cross-origin isolation (COOP/COEP) yet.** Nothing here uses `SharedArrayBuffer`. Isolation complicates loading AI models and third-party assets, so add it only when a feature needs wasm threads.
7. **`connect-src` in the CSP** makes the browser itself block sending footage elsewhere. The only other origins are huggingface.co and *.hf.co, for speech models. Add any further one deliberately.

8. **A recording's ID is its content fingerprint** (size plus three 64 KB samples, SHA-256). Renamed, moved or copied files reconnect; a different file is refused even with the same name and size.

## Everything is a clip

- Text, images, sounds, effects and layout changes are ordinary clips with `content`, on tracks of kind `overlay`, `audio`, `effect` or `layout`. So cutting, moving, undo and saving work for all of them. Footage sets the length of a Short; clips with `content` follow it and never block a ripple.
- `evaluateFrame()` returns `layers` → `passes` (whole-picture effects) → `overlays` (text, images, captions). Effects are entries in `core/effects.ts`, layouts in `core/layouts.ts`, sounds are synthesised by `core/sounds.ts`.
- **Captions** are words per recording in source time (`Project.transcripts`) plus `sequence.captions` for the look. `captionCues()` works out the cues, so cuts never break them and a correction applies to every Short.
- **Templates** (layout, crop, captions, color, sound, output) live in localStorage for all projects. The starred one is applied to every new Short.
- **Commands** in `commands.ts` hold every shortcut; users can change the keys.
- Library files (images, sounds, fonts, LUTs) are copied into IndexedDB. Font IDs start with `font-`.

## Sound

- `engine/mix.ts` builds one WebAudio graph for playback and export. Export renders it in 20 s pieces on the main thread and hands the samples to the export worker. Ducking and noise reduction are worklets in `public/worklets/mix.js`.
- "The original is loud" ducking follows volume; "Someone speaks" uses the caption words. Keep the labels different.

## Speech

- Whisper through Transformers.js in `transcribe.worker.ts`, WebGPU with a wasm fallback. `onnxruntime-web` is aliased to its `jspi` build, because the default one is over the host's 25 MiB limit.
- Models (205–760 MB) download from huggingface.co on first use and stay in the browser cache.

## Browser quirks found the hard way

- **Fonts in workers:** a font string used once before its font has loaded shows the fallback for ever. `fontsChanged()` makes the string new; call it after adding fonts.
- **Damaged decoding:** with eight browsers decoding at once, the graphics card once returned broken frames without an error. Export therefore decodes in software where it can (`exactSink`), about 8% slower.

## Timeline editing

- All edits are pure functions in `packages/core/src/timeline.ts`. Clips on a track never overlap, and a randomised test enforces it. Add new edits there, not in the UI.
- Clips with the same `linkId` are selected, split, trimmed, moved and deleted together. "Unlink" is how audio is detached.
- Ripple opens or closes space on **all** tracks, and only where no track is using it, so tracks can't slip out of sync.
- UI changes go through `edit()` in the store, which records undo. Drags use `previewEdit()` while moving and one `commitEdit()` on release. Undo is per Short, 200 steps, and isn't kept after a reload.
- The playhead lives outside React (`playhead` in `ui/transport.tsx`).

## Gameplay framing

- `Clip.framing` (centre and zoom) is optional; missing means centred. `visibleSource()` in `core/framing.ts` turns it into the source area to draw, for preview and export alike. Zoom 1 just fills the region and 4 is the limit, so there is never an empty edge.
- It applies to every gameplay clip unless "This clip only" is on. Splits copy it. It never applies to the facecam, which has its own crop.
- `ProgramPlayer.setSequence` keeps playing when only the look of a sequence changed. Anything that changes which footage or sound plays must be part of `timing()` there.

## Saving

- `src/project.ts` owns the open project: autosave (300 ms after a change, and when the tab is hidden), open, new, delete, reconnect. `src/engine/storage.ts` is the only IndexedDB code: `projects`, and `handles` (file system handles by asset ID).
- Any new state that must survive a reload goes in `Project` (core), `SAVED_FIELDS` and `snapshot()`. If saved data changes shape, raise `SCHEMA_VERSION` and migrate in `parseProject`: live users have saved projects.
- `connected` in the store says which recordings are readable now. Check it before calling `getFile` or `fileUrl`.
- On load, a recording reconnects silently if permission is still granted. Otherwise one click asks for permission, or for the file if it moved or the browser has no handles.
- A Web Lock per project stops two tabs overwriting each other.
- Projects live only in this browser, per site address: `localhost` and the live site don't share them, and clearing site data deletes them. "Backup" in Projects writes a project file, without the recordings.

## Time model

- Timeline positions are **integer frames** at a rational rate (`{num, den}`). Source positions are integer microseconds. Convert only through `packages/core/src/time.ts`.
- When asking a decoder or `<video>` for a frame, aim at its **middle** (`n + 0.5`) so rounding can't pick a neighbour.
- Highlight out points are exclusive; marking out includes the frame on screen.
- `requestVideoFrameCallback` runs after a seek has finished and possibly before `readyState` updates. Don't use it alone as "the current position" (`SourceMonitor.seek` shows the pattern).

## Performance rules

- Never call `arrayBuffer()` on a source file, or put one in wasm memory.
- Close every `VideoFrame`, `VideoSample` and `AudioSample` immediately after use.
- Playback position lives outside React and updates the DOM through refs.
- Await `source.add()` in export; that is the backpressure.
- When preview falls behind, drop frames, never audio.

## Limits to design around

- **Encoders vary.** H.264 and AAC encoding depend on the browser and OS; AAC encoding is generally missing in Chrome on Linux. `support.ts` checks before exporting. WebM (VP9, Opus) is offered instead.
- **The tab must stay open** during export or analysis. Service workers can't take over.
- **Whole-livestream proxies are slow.** Export measured about 155 frames/s on an M3 Pro; at that rate a 4-hour 60 fps stream takes about 1.5 hours. Build proxies per highlight; make whole-stream proxies an explicit choice.
- **Browser storage can be cleared** by the user or, rarely, the browser. We request persistence at import; project files are the backup and the way to move between computers.
- **Hosts limit file size** (Cloudflare Pages: 25 MiB per file). FFmpeg.wasm is not used.
- Gameplay hidden behind an embedded facecam can't be recovered. Offer crop, mask, blur or cover, and never call it reconstruction.
- Mic and game audio in one mixed track can't be separated. Label volume-based and speech-aware ducking differently.
- Highlight detection only suggests. Ship only original or licensed sounds and fonts.

## Planned services (all optional, none needed to edit)

- **Cloud sync (M7):** Supabase or similar, project metadata only, row-level security, never source media by default.

## UI direction

Dark neutral charcoal, a restrained purple accent, compact and dense like DaVinci Resolve or Premiere. Thin borders, small radii, light animation, tooltips and right-click menus. No gradients, oversized cards or SaaS-dashboard styling.

## Commands

```
npm install
npm run dev          Development server
npm run build        Production build in apps/web/dist
npm run preview      Serve that build with the production headers
npm run typecheck
npm test             Unit tests
npm run test:e2e     Build, then test in real Chrome (needs Chrome and ffmpeg on the dev machine only)
node tests/timeline.ts   Timeline tests only: cuts, trims, moves, undo, playback and export across cuts
node tests/framing.ts    Gameplay move and zoom only
node tests/features.ts [part …]   Layouts, effects, text, sound, speed, batch, formats, suggestions, offline. Parts run at the same time
node tests/speech.ts [0-2]   Transcription with the Windows system voice; downloads the model
node tests/projects.ts   Saving tests only: reload, reconnect, wrong file, two tabs, failed save
node tests/e2e.ts <recording> <start seconds>     Same, with a recording made from the test's flash-and-beep pattern
```

With Node 22, set `NODE_OPTIONS="--experimental-strip-types --no-warnings"` to run the tests. Build first.

The e2e test compares preview pixels with the exported file, checks audio sync, cancellation and that no external request is made. Run it after any change to `engine`, `core` or `renderer`. Last results on Windows 11 with an RTX 4060 laptop: all suites pass; export about 190 frames/s, preview and export match at 33–49 dB, sound within 6 ms, English transcription 100% of the words. Earlier results (Chrome on M3 Pro): with the current player, MP4, MKV, VP9 WebM and silent recordings passed, and the timeline test passed on a 5.9 GB MP4 with 5 s between keyframes (no pause over 34 ms at a cut, slowest seek about 0.8 s). Before the player was rebuilt, a 6.5 GB MP4 at 1h07m, 1440p WebM and the save dialog also passed; preview and export matched at about 36–37 dB with under 1% colour difference; export moved audio by 7 ms at most; Chrome peaked near 1.2 GB across all processes. The save dialog, open dialog and the browser's file permission prompt were stubbed, and only synthetic footage has been used.

## Deployment

Static hosting only. Build command `npm run build`, output folder `apps/web/dist`, Node 24 (`.node-version`).

- **Host: Cloudflare Pages**, project `shorts-editor` (`wrangler.jsonc`), live at https://shorts-editor.pages.dev.
  - `npm run deploy` publishes to production. Only run it when the user asks. A new machine needs `npx wrangler login` first.
  - `E2E_URL=https://shorts-editor.pages.dev/ node tests/e2e.ts` tests the live site. Run it after each deploy, and the other `tests/*.ts` suites the same way.
  - The project was created with `--force` to get Pages rather than Workers. Don't pass it again.
- **Netlify:** also works as is; it reads `_headers` too.
- **Vercel:** ignores `_headers`; copy those headers into `vercel.json` first.
- HTTPS is required (hosts provide it): the file and codec APIs only work on secure origins.
- There is one page, so no SPA rewrite is needed. There are no environment variables or secrets.
- After deploying, check that the CSP header is present, then import, export and play a Short on the public URL.

---

# Feature checklist

Section numbers 4–19 follow the original specification; 20 covers the web deployment requirements.

"Not checked" means built, but not yet tried in the running app by a test or a person.

## 4. Editor layout
- [x] Toolbar: project name, new, open, delete, save, autosave indicator, undo/redo, output settings, export
- [x] Tabs: project, layout, effects, text, audio
- [ ] Resizable side panels, context menus (track menus only)
- [~] Media items show duration, resolution, size — no thumbnail or file type
- [x] Source monitor with in/out points, frame stepping, go to time
- [~] Program monitor — single and dual, quality, safe areas: only quality and "without effects" checked; no fullscreen
- [x] Direct manipulation: gameplay, facecam crop, text and images, divider between layers
- [ ] Rotate handle on the picture (rotation is in the inspector)
- [x] Inspector: position, size, scale, rotation, opacity, corners, border, shadow, blend, mirror, speed, color, volume, effect settings, keyframes
- [ ] Per-axis scale, anchor point
- [x] Adjustable-height timeline panel

## 5. Large files
- [x] Import by reference, with editing available immediately (tested to 6.5 GB; 10–20 GB not tested)
- [x] Random-access reading and seeking; fallback file selection; relink missing media
- [x] Progressive thumbnails; chunked waveforms; virtualised timeline
- [ ] Proxy generation and proxy/original switching
- [~] Cache with eviction — thumbnails and waveforms, in memory only
- [~] Background work shows progress and can be stopped — no single task list

## 6. Timeline
- [x] Tracks for facecam, gameplay, audio, text and images, effects, layout changes
- [x] Tracks: hide, mute
- [~] Tracks: add, rename, reorder, duplicate, remove, lock, solo, height — not checked
- [x] Drag to move within a track, with snapping
- [~] Drag between tracks — not checked; adding footage uses the marked range, not dragging from media
- [x] Split, trim, delete; ripple trim and delete; gap removal
- [x] Copy, paste, duplicate; slip (Alt+drag)
- [ ] Slide editing, compound clips, groups separate from links
- [x] Multi-select, link/unlink; zoom, scrolling, frame stepping, scrubbing
- [x] Markers
- [~] Loop playback — not checked
- [x] Bounded undo/redo; thumbnails and waveforms inside clips

## 7. Audio/video separation
- [x] Detach (Unlink) and remove original audio; link again
- [ ] Restore original audio after a reload
- [x] Duplicating for facecam copies video only
- [x] Linked edits: split, trim, move, speed

## 8. Facecam Studio (highest priority)
- [x] One-click Create Shorts Layout; the crop is reused for later Shorts, and across recordings through templates
- [x] Facecam crop: draw, move, resize, exact pixel values
- [ ] Crop aspect lock
- [x] Facecam style: rounded corners, circle, border, shadow, mirror, zoom
- [x] Gameplay framing: fill, whole picture on blur, position and zoom (100–400%), per clip or whole Short, camera keyframes
- [x] Background: blurred or a color
- [x] Hide embedded facecam: move away, blur, pixelate, cover (pixelate checked)
- [x] Eleven layouts: top 25/75, 30/70, 40/60; bottom 25/75, 30/70; equal; fullscreen gameplay and facecam; floating; circular; on blur
- [x] Draggable divider
- [x] Save, apply and star templates

## 9. Dynamic layout switching
- [x] Change layout at the playhead for some seconds, then return; cut, smooth, snap, bounce, elastic (smooth and snap checked)

## 10. Effects
- [x] 34 effects and transitions, applied at the playhead, stacked, moved and removed on the timeline; intensity, target, length, and speed and direction where they apply
- [ ] Animated previews
- [~] Six combos with sounds (Funny checked); saving your own — not checked
- [x] Speed 0.25–4×, freeze frame
- [ ] Reverse, speed curves

## 11. Quick reaction mode
- [x] Keys 1–0 during playback: facecam zoom, hit, shake, freeze, fullscreen facecam, normal layout, dramatic zoom, funny combo, text, marker
- [~] Changing the keys — not checked

## 12. Keyframes
- [x] Move, scale, rotation, opacity, camera, volume, effect strength (scale checked)
- [x] Linear, ease in/out/both, hold, bounce, elastic
- [~] Copy and paste between clips — not checked
- [ ] Custom Bézier; visual curve editor

## 13. Audio
- [x] Mixer: volume, pan, mute, meters with clipping warning, master volume
- [x] Fades, volume keyframes, normalise, noise reduction, cut out silence
- [~] Solo, limiter, bass, clarity, rumble and hiss filters, compressor — not checked by measurement
- [x] Ducking under the original sound
- [~] Speech-aware ducking from captions — not checked
- [x] 22 built-in sounds, search, preview, favourites, your own files

## 14. Captions
- [~] Local transcription: English checked; Malayalam, Tamil, Hindi and mixed speech unproven on real clips
- [x] Edit words, remove captions; timing follows the recording
- [ ] Dragging word timing by hand
- [x] Malayalam, Tamil and Devanagari shaping with suitable fonts
- [x] Six styles, five word modes, animations, colors, outline, box, shadow, height, own fonts, emoji
- [x] Burn-in; SRT and VTT export; SRT and VTT import
- [~] Safe areas shown over the preview — fixed, not adjustable

## 15. Highlight manager
- [x] Named regions with duration
- [~] Color, notes, tags, search, longer or shorter by seconds — not checked
- [x] Suggestions from loud moments
- [~] Suggestions from chat replay and spoken keywords — unit tests only
- [ ] Suggestions from laughter or picture changes
- [~] Searchable transcript, whole recording — not checked on a long one

## 16. Multiple Shorts
- [x] Several Shorts from one recording, each with its own look, cuts, sound, output settings and undo
- [x] Make Shorts from all highlights at once; save all that have no finished file
- [x] Duplicate, rename, remove; finished ones are marked, until edited again

## 17. Standard editing
- [x] Image overlays with transparency, second footage on top, text layers, custom fonts
- [~] Animated GIF — not checked
- [x] Color, filters, LUTs, chroma key, background blur
- [ ] Free-form masks
- [x] Transitions at cuts; fades
- [~] Canvas 9:16; 4:5, 1:1 and 16:9 — only 9:16 checked

## 18. Shortcuts
- [x] Space, arrows, I/O, S, Delete, Shift+Delete, M, F, +/-, Escape; ignored while typing
- [x] Cmd/Ctrl: S, Z, Shift+Z, C, V, X, D
- [~] J/K/L, H, G — not checked
- [~] Shortcut manager; Windows and macOS names — not checked

## 19. Export
- [x] H.264 MP4 with AAC, streamed to disk; H.265, AV1 and WebM where the browser can encode them
- [x] 720p, 1080p, 1440p (1440p not checked); half frame rate; three quality levels
- [x] Encoder check with a clear message; progress, time left, size estimate, cancel
- [x] Batch export into one folder

## 20. Web platform
- [x] Runs entirely in the browser with no server; CSP and security headers
- [~] Deployed to https://shorts-editor.pages.dev — an older version
- [x] Unsupported-browser message; diagnostics (codecs, WebGPU, storage)
- [x] Local project storage, autosave, reopening after a reload or crash
- [x] Project file export and import
- [ ] Proxies at 360p, 480p, 720p
- [x] Opens offline, installable
- [~] Update notice — not checked
- [ ] Optional accounts, project sync, cloud media storage

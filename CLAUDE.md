# Livestream-to-Shorts Editor

A web app that turns multi-hour YouTube gaming livestreams (5–20 GB) into vertical Shorts, Reels and TikToks. It is a static site: all video work happens in the user's browser and recordings never leave their device. Nothing to install, no account, no paid services. The measure of success is how little manual work each Short takes, so design around that workflow and not around being a general video editor.

Workflow: import once → scrub → mark highlight → create sequence → facecam/gameplay layout → effects, captions, audio → preview → export → next Short from the same source.

**Current state (2026-12-24): milestone 1, saving, the timeline and undo are live at https://shorts-editor.pages.dev.** Gameplay repositioning works in this code but **is not deployed yet**.

## Status rules

- `[ ]` not started, `[~]` partly working (say what is missing), `[x]` completed.
- Mark `[x]` only when the feature works in the running app, affects **both preview and export**, and has been checked with real media. Once saving and undo exist (M2), it must survive those too. UI without behaviour is not `[x]`.
- If only some items on a line are done, split the line.
- Update this file in the same change that alters a feature's status, and update "Current state" above.

## Milestones

- [x] **M1 Vertical slice** — import, source monitor, in/out, highlight, Create Shorts Layout, facecam crop, program preview, H.264/AAC export
- [x] **M1.5 Go live** — deployed to Cloudflare Pages; the full e2e test passes on the public URL
- [~] **M2 Core editing** — done: save/reopen with media relinking, timeline editing, undo, separate audio, WebCodecs playback engine, gameplay repositioning. To do: inspector, the timeline items still open in section 6
- [ ] **M3 Shorts speed** — layout presets, templates, layout automation, highlight manager, batch export
- [ ] **M4 Style** — keyframes, effects, combos, quick reaction mode, transitions, text
- [ ] **M5 Audio** — mixer, processing, ducking, sound effects library
- [ ] **M6 Speech** — in-browser transcription, captions, transcript navigation, highlight suggestions
- [ ] **M7 Finish** — color, LUTs, masks, chroma key, shortcut manager, diagnostics panel, PWA, optional cloud sync, other codecs

First-release workflow from the spec: select a large file, navigate, mark, create sequence, duplicate video layer, crop facecam, reposition gameplay and export are done. The site is deployed. Still open: a reaction effect (M4, or bring one forward).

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
tests/e2e.ts          Real-Chrome test of the production build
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
7. **`connect-src 'self'` in the CSP** makes the browser itself block sending footage elsewhere. Any feature that needs another origin (models, cloud sync) must add that one origin deliberately.

8. **A recording's ID is its content fingerprint** (size plus three 64 KB samples, SHA-256). Renamed, moved or copied files reconnect; a different file is refused even with the same name and size.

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
- Projects live only in this browser, per site address: `localhost` and the live site don't share them, and clearing site data deletes them. There is no project file export yet.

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

- **Encoders vary.** H.264 and AAC encoding depend on the browser and OS; AAC encoding is generally missing in Chrome on Linux. `support.ts` checks before exporting. WebM fallback is not built.
- **The tab must stay open** during export or analysis. Service workers can't take over.
- **Whole-livestream proxies are slow.** Export measured about 155 frames/s on an M3 Pro; at that rate a 4-hour 60 fps stream takes about 1.5 hours. Build proxies per highlight; make whole-stream proxies an explicit choice.
- **Browser storage can be cleared** by the user or, rarely, the browser. We request persistence at import; project file export is still needed as a backup and to move between computers.
- **Hosts limit file size** (Cloudflare Pages: 25 MiB per file). FFmpeg.wasm and AI models may need separate hosting. FFmpeg.wasm is not used so far.
- **No native FFmpeg** means noise reduction, loudness and voice detection need AudioWorklet or wasm implementations.
- Gameplay hidden behind an embedded facecam can't be recovered. Offer crop, mask, blur or cover, and never call it reconstruction.
- Mic and game audio in one mixed track can't be separated. Label volume-based and speech-aware ducking differently.
- Highlight detection only suggests. Ship only original or licensed sounds and fonts.

## Planned services (all optional, none needed to edit)

- **AI (M6):** Transformers.js or ONNX Runtime Web in a worker, WebGPU with wasm fallback, model downloaded on first use, selected highlights by default. Malayalam–English quality is unproven: test on real clips before building the caption UI around a model.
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
node tests/projects.ts   Saving tests only: reload, reconnect, wrong file, two tabs, failed save
node tests/e2e.ts <recording> <start seconds>     Same, with a recording made from the test's flash-and-beep pattern
```

The e2e test compares preview pixels with the exported file, checks audio sync, cancellation and that no external request is made. Run it after any change to `engine`, `core` or `renderer`. Last results (Chrome on M3 Pro): with the current player, MP4, MKV, VP9 WebM and silent recordings passed, and the timeline test passed on a 5.9 GB MP4 with 5 s between keyframes (no pause over 34 ms at a cut, slowest seek about 0.8 s). Before the player was rebuilt, a 6.5 GB MP4 at 1h07m, 1440p WebM and the save dialog also passed; preview and export matched at about 36–37 dB with under 1% colour difference; export moved audio by 7 ms at most; Chrome peaked near 1.2 GB across all processes. The save dialog, open dialog and the browser's file permission prompt were stubbed, and only synthetic footage has been used.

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

## 4. Editor layout
- [ ] Resizable panels, collapsible sidebars, context menus, tooltips
- [x] Toolbar: project name, new, open, delete, save, autosave indicator
- [x] Toolbar: undo/redo
- [ ] Toolbar: project settings
- [ ] Toolbar: canvas aspect ratio, preview quality, proxy toggle, export
- [ ] Left tabs: media, highlights, layout presets, video effects, transitions, audio, sound effects, text, captions, stickers/overlays, project assets
- [~] Media items show duration, resolution, size — no thumbnail or file type
- [x] Source monitor with in/out points, frame stepping, go to time
- [~] Program monitor — dual only; no single-monitor mode
- [~] Direct manipulation — drag and zoom gameplay, visual facecam crop; no resize handles or rotate
- [ ] Alignment guides, snapping, safe areas
- [ ] Zoomable canvas, fullscreen preview, before/after
- [ ] Inspector: position, scale (uniform and per-axis), rotation, anchor, opacity, crop
- [ ] Inspector: corner radius, border, shadow, blend mode
- [ ] Inspector: speed, volume, applied effects, keyframe controls
- [x] Adjustable-height timeline panel

## 5. Large files
- [x] Import by reference, with editing available immediately (tested to 6.5 GB; 10–20 GB not tested)
- [x] Random-access reading and seeking
- [x] Fallback file selection
- [x] Relink missing media
- [x] Progressive thumbnails; chunked waveforms
- [ ] Proxy generation and proxy/original switching
- [~] Cache with eviction — thumbnails and waveforms, in memory only
- [x] Virtualised timeline (only visible clips and strips are drawn)
- [ ] Background task list with progress and cancel
- [x] In-browser inspection and accurate frame seeking (replaces the FFmpeg backend)

## 6. Timeline
- [~] Independent tracks — facecam, gameplay and audio; no text or overlay tracks
- [x] Tracks: hide, mute
- [ ] Tracks: create, rename, reorder, duplicate, delete, lock, solo, height
- [x] Drag to move within a track, with snapping
- [ ] Drag between tracks; drag in from media
- [x] Split, trim, delete
- [ ] Duplicate, copy, cut, paste
- [x] Ripple trim, ripple delete, gap removal
- [ ] Slip and slide editing
- [x] Multi-select, link/unlink
- [ ] Group (separate from linking)
- [x] Zoom, scrolling, frame stepping, scrubbing
- [ ] Markers, in/out points, loop playback
- [ ] Compound clips
- [x] Bounded undo/redo
- [x] Thumbnails and waveforms inside clips

## 7. Audio/video separation
- [x] Detach (Unlink) and remove original audio
- [ ] Replace, restore or relink original audio (undo brings it back until the page reloads)
- [x] Link/unlink audio and video
- [ ] Synchronise clips; group
- [x] Duplicating for facecam copies video only by default
- [x] Linked gameplay and facecam edits: split, trim, move
- [ ] Linked speed changes

## 8. Facecam Studio (highest priority)
- [x] One-click Create Shorts Layout: synced duplicate, single audio track, roles assigned, layout applied, crop editor opened if no preset exists
- [x] Facecam crop: draw, move, resize, exact pixel values
- [ ] Facecam crop: aspect lock, mirror, zoom
- [ ] Facecam style: rounded corners, borders, shadows, circle and rounded-rectangle masks
- [~] Source-relative crop, reused for later Shorts from the same recording — not across recordings
- [x] Gameplay framing: fill, manual position and zoom (100–400%), per clip or for the whole Short, aspect preserved
- [ ] Gameplay framing: fit, stretch, custom crop
- [ ] Gameplay background: blurred or solid
- [ ] Gameplay focal-point keyframes
- [ ] Hide embedded facecam: crop out, mask, blur, cover
- [x] Preset, facecam top 30/70
- [ ] Presets, facecam top: 25/75, 40/60
- [ ] Presets, facecam bottom: 25/75, 30/70; equal 50/50
- [ ] Presets, fullscreen gameplay, fullscreen facecam, floating, circular floating
- [ ] Presets, gameplay with blurred background, dynamic reaction
- [ ] Draggable divider that resizes both regions
- [ ] Save, apply and set default templates

## 9. Dynamic layout switching
- [ ] Layout automation track; add a change at the playhead
- [ ] Enlarge, fullscreen or hide facecam, then return to the default layout
- [ ] Transitions: cut, smooth resize, slide, zoom, bounce, elastic, fade

## 10. Effects
- [ ] Effect stack: add, reorder, toggle, remove; drag to clip or apply at playhead
- [ ] Controls: duration, intensity, direction, speed, frequency, easing, motion blur, start/end values
- [ ] Animated preset previews
- [ ] Impact, motion: hit impact, punch zoom, camera shake, screen shake, freeze-frame impact, shockwave
- [ ] Impact, light: white flash, red flash, exposure boost, impact vignette
- [ ] Impact, distortion: radial blur, motion blur, RGB split, chromatic aberration, glitch
- [ ] Facecam, zoom and size: quick zoom, slow dramatic zoom, enlargement, fullscreen reaction
- [ ] Facecam, movement: pop-up, bounce, shake, slide-in, slide-out, squash and stretch, rotation
- [ ] Facecam, mood: dramatic desaturation, meme freeze frame
- [ ] Gameplay, time: speed ramp, slow motion, fast-forward, freeze frame, reverse
- [ ] Gameplay, look: smooth zoom in/out, cinematic crop, highlight glow, pixelation, directional blur, color shift
- [ ] Combos: Funny Reaction, Epic Kill, Awkward Moment, Unexpected Fail, Rage Moment, Suspense
- [ ] Edit and save custom combos

## 11. Quick reaction mode
- [ ] Apply effects live during playback with default duration and intensity
- [ ] Defaults: 1 facecam zoom, 2 hit impact, 3 camera shake, 4 freeze frame, 5 fullscreen facecam, 6 default layout, 7 dramatic zoom, 8 sound effect, 9 caption, 0 highlight marker
- [ ] Customisable keys; disabled while typing

## 12. Keyframes
- [ ] Position, scale, rotation, opacity, crop, volume, effect intensity, blur, layout proportions
- [ ] Linear, ease in/out/in-out, hold, bounce, elastic, custom Bézier
- [ ] Visual keyframe editor; copy/paste between clips

## 13. Audio
- [ ] Mixer: volume, pan, mute, solo, master, peak meters, clipping warnings
- [ ] Fades, volume keyframes, normalisation
- [ ] Noise reduction, EQ, compressor, limiter, high/low-pass, voice enhancement
- [ ] Ducking: trigger/target track, threshold, amount, attack, release, hold, sensitivity
- [ ] Ducking envelope display and manual editing
- [ ] Speech-aware ducking using local voice detection
- [ ] Sound library: Impact, Whoosh, Pop, Bass drop, Comedy, Suspense, Glitch, Transition, Notification, Meme
- [ ] Sound preview, favourites, recents, custom folders, drag-and-drop import

## 14. Captions
- [ ] Local transcription: English, Malayalam, Tamil, Hindi, multilingual
- [ ] Malayalam–English code-switching, evaluated on real clips (particularly important; quality unproven)
- [ ] Caption editor with segment and word timing, manual correction
- [ ] Correct shaping of Malayalam, Tamil and Devanagari, with suitable fonts
- [ ] Styles: word highlight, karaoke, animated, bold gaming, minimal, bounce-in, pop-in
- [ ] Word colors, outlines, background boxes, shadows, custom fonts, emoji, positioning
- [ ] Burn-in; SRT and VTT export
- [ ] Customisable Shorts and Reels safe zones

## 15. Highlight manager
- [x] Named regions with duration
- [ ] Color, notes, tags, thumbnails
- [ ] Search, next/previous, pre-roll and post-roll
- [x] Create a sequence from a highlight, by reference
- [ ] Suggestions, audio: volume spikes, laughter, speaking intensity, silence
- [ ] Suggestions, video: sudden visual changes, gameplay motion
- [ ] Suggestions, text: transcript keywords
- [ ] Chat import and activity spikes
- [ ] Searchable transcript: click to jump, select to create highlight, repeated phrases, silent sections
- [ ] Chunked background analysis of long recordings

## 16. Multiple Shorts
- [~] Several Shorts from one recording, each with its own layout, cuts and undo — effects, captions, mix, export settings and status to come
- [ ] Project overview with thumbnails, durations and status
- [ ] Duplicate sequence; batch export

## 17. Standard editing
- [ ] Video, image and picture-in-picture overlays; PNG transparency; animated GIF
- [ ] Text layers, custom fonts
- [ ] Color: brightness, contrast, saturation, temperature, tint, exposure, highlights, shadows
- [ ] LUTs, masks, chroma key, background blur
- [ ] Speed, speed curves, freeze frames, reverse
- [ ] Video and audio transitions
- [x] Canvas 1080 × 1920
- [ ] Canvas: 16:9, 1:1, 4:5, custom

## 18. Shortcuts
- [x] Space, arrows (1 frame), Shift+arrows (10 frames), I/O in and out; ignored while typing
- [ ] J/K/L
- [x] Editing: S split, Delete, Shift+Delete ripple
- [ ] Editing: M marker
- [x] Cmd/Ctrl+S save
- [x] Cmd/Ctrl: Z undo, Shift+Z redo
- [ ] Cmd/Ctrl: C copy, V paste, D duplicate
- [x] View: F fit timeline, +/- zoom
- [ ] Shortcut manager; Windows and macOS conventions

## 19. Export
- [x] H.264 MP4 with AAC at 1080 × 1920, source frame rate up to 60, streamed to disk
- [x] Encoder check with a clear message when unavailable
- [~] Progress and cancel — no time remaining, queue or size estimate
- [ ] WebM fallback; H.265 and AV1 where the browser can encode them
- [ ] 720 × 1280 and 1440 × 2560; 30/60 fps choice; video and audio bitrate; quality
- [ ] Batch export
- [ ] Platform presets (the first spec was cut off here; assume Shorts, Reels, TikTok)

## 20. Web platform
- [x] Runs entirely in the browser with no server
- [x] Static build with CSP and security headers
- [x] Deployed to a public HTTPS URL: https://shorts-editor.pages.dev
- [~] Unsupported-browser message — no diagnostics panel (codecs, WebGPU, storage quota, isolation)
- [x] Local project storage, autosave, reopening after a reload or crash
- [ ] Project file export and import
- [ ] Proxies at 360p, 480p, 720p; per highlight first
- [ ] Storage quota detection and cleanup (old export temp files are cleaned up already)
- [ ] Installable PWA, offline shell, update notice
- [ ] Optional accounts and project sync
- [ ] Optional cloud media storage

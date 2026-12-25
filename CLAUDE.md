# Livestream-to-Shorts Editor

A web app that turns multi-hour YouTube gaming livestreams (5–20 GB) into vertical Shorts, Reels and TikToks. It is a static site: all video work happens in the user's browser and recordings never leave their device. Nothing to install, no account, no paid services. The measure of success is how little manual work each Short takes, so design around that workflow and not around being a general video editor.

Workflow: import once → scrub → mark highlight → create sequence → facecam/gameplay layout → effects, captions, audio → preview → export → next Short from the same source.

**Current state (2026-12-25):** https://shorts-editor.pages.dev runs everything in this code: M1–M6, M7 without cloud sync, and the second round of editing tools. All browser suites except speech and laughter pass on the live site. It has only been tested with synthetic footage and computer-made English speech, not yet with a real livestream. Finding laughter runs, but nobody has tried it on real laughter yet.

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
- [~] **M7 Finish** — color, LUTs, chroma key, shortcuts, diagnostics, PWA, codecs, project files, masks, light copies. Not built: cloud sync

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
7. **`connect-src` in the CSP** makes the browser itself block sending footage elsewhere. The other origins are huggingface.co and *.hf.co for the speech and laughter models, and api.openverse.org, freesound.org, cdn.freesound.org and upload.wikimedia.org for free sounds. Add any further one deliberately.

8. **A recording's ID is its content fingerprint** (size plus three 64 KB samples, SHA-256). Renamed, moved or copied files reconnect; a different file is refused even with the same name and size.

## Everything is a clip

- Text, images, sounds, effects and layout changes are ordinary clips with `content`, on tracks of kind `overlay`, `audio`, `effect` or `layout`. So cutting, moving, undo and saving work for all of them. Footage sets the length of a Short; clips with `content` follow it and never block a ripple.
- `evaluateFrame()` returns `layers` → `passes` (whole-picture effects) → `overlays` (text, images, captions). A pass changes only the first `after` layers, so a gameplay effect never touches a facecam floating over it. Effects are entries in `core/effects.ts`, layouts in `core/layouts.ts`, moving backdrops in `core/backdrops.ts` (drawn by `BACKDROP_FRAGMENT`), old generated sounds are synthesised by `core/sounds.ts`.
- **Captions** are words per recording in source time (`Project.transcripts`) plus `sequence.captions` for the look. `captionCues()` works out the cues, so cuts never break them and a correction applies to every Short.
- **Playback speed and direction** are `Clip.speed` (negative is backwards) and `Clip.curve`, points along the recording; `core/speed.ts` converts both ways. A decoder only runs forwards, so `BackwardReader` in `decode.ts` decodes a batch and hands it out last frame first. Warped sound is rendered before playing in `mix.ts`.
- **Compound clips** keep their own tracks in `content`. `expandCompounds()` replaces them with their contents before anything is drawn, played or exported, with IDs `<compound>:<clip>`. A change to a whole layer must go through `alsoInside()`. Taking one apart keeps the clip IDs, because the pattern of random effects follows from them.
- **Masks** are polygons in the clip's box (`core/mask.ts`), drawn in the layer shader.
- **Templates** (layout, crop, captions, color, sound, output) live in localStorage for all projects. The starred one is applied to every new Short.
- **Commands** in `commands.ts` hold every shortcut; users can change the keys.
- Library files (images, sounds, fonts, LUTs) are copied into IndexedDB. Font IDs start with `font-`.

## Sound

- `engine/mix.ts` builds one WebAudio graph for playback and export. Export renders it in 20 s pieces on the main thread and hands the samples to the export worker. Ducking and noise reduction are worklets in `public/worklets/mix.js`.
- "The original is loud" ducking follows volume; "Someone speaks" uses the caption words. Keep the labels different.

## Light copies and long work

- Light copies (`engine/lightCopies.ts`) are 360p, 480p or 720p files of parts of a recording, in OPFS. Only the preview worker reads them, and only when one covers the whole run; export never does.
- Anything slow goes through `runTask()` in `tasks.ts`, so the status bar can show and stop it.
- `analyze.worker.ts` finds loud moments and big changes between key frames. `laughter.worker.ts` runs a sound classifier (about 60 MB, from huggingface.co). Both speech and laughter load their runtime through `models.ts`.

## Media library and free sounds

- The Media tab shows the project's recordings, sounds and images. Anything dragged from the side panel uses HTML drag-and-drop with `MEDIA_DRAG` and an ID; `dropItem()` in `project.ts` places it. Everything on the timeline itself uses pointer events.
- `engine/freeSounds.ts` offers only CC0 sounds and checks the licence of every result. Without a key it asks Openverse, which allows 10 searches a day per address. With the user's own Freesound key (localStorage, sent only to freesound.org as a header) it asks Freesound. Files are the 128 kbps previews; originals need a Freesound login.
- **Sound collection** (`collection.ts`): the user's own sounds, for all projects. "Add a folder" copies them into IndexedDB, with the list in localStorage. Each first-level subfolder is its own collection (such as Uppbeat), removable in one go. `sound-names.json` in the folder gives names, groups and collections. Using a sound also puts it in `Project.library`, so it survives removal and backups.
- Never put the user's sounds in this repository or the build: the site is public, and subscription sounds and meme clips may not be passed on.
- `LOCAL_SOUNDS` in `apps/web/.env.local` (not in git) names a folder whose own sounds, not those in subfolders, load by themselves in `npm run dev`. It is a dev-server plugin, so builds never contain them. Pixabay files are not CC0 (only those from before 2019 are) and may not be passed on unchanged.
- The generated sounds in `core/sounds.ts` are no longer offered, but stay because saved Shorts may contain them.
- Myinstants can't be built in: its pages send no CORS header, and we found no API.
- Nothing is sent before the user searches. Uppbeat has no public API, so its files are downloaded by hand and dropped on the timeline.

## Speech

- Whisper through Transformers.js in `transcribe.worker.ts`, WebGPU with a wasm fallback. `onnxruntime-web` is aliased to its `jspi` build, because the default one is over the host's 25 MiB limit.
- Models (205–760 MB) download from huggingface.co on first use and stay in the browser cache.

## Browser quirks found the hard way

- **Fonts in workers:** a font string used once before its font has loaded shows the fallback for ever. `fontsChanged()` makes the string new; call it after adding fonts.
- **Damaged decoding:** with eight browsers decoding at once, the graphics card once returned broken frames without an error. Export therefore decodes in software where it can (`exactSink`), about 8% slower.
- **Blocked cursor while dragging:** if anything is selected, even invisibly, the browser starts its own drag-and-drop and cancels the pointer. `main.tsx` blocks `dragstart` outside text fields, and the picture areas have `user-select: none`.

## Timeline editing

- All edits are pure functions in `packages/core/src/timeline.ts`. Clips on a track never overlap, and a randomised test enforces it. Add new edits there, not in the UI.
- Clips with the same `linkId` are selected, split, trimmed, moved and deleted together. "Unlink" is how audio is detached.
- Ripple opens or closes space on **all** tracks, and only where no track is using it, so tracks can't slip out of sync.
- UI changes go through `edit()` in the store, which records undo. Drags use `previewEdit()` while moving and one `commitEdit()` on release. Undo is per Short, 200 steps, and isn't kept after a reload.
- The playhead lives outside React (`playhead` in `ui/transport.tsx`).
- **Dragging stays off the store.** Every store change restarts the preview's decoders, which made drags stutter. Moved clips follow the pointer through `style.transform`, a trim is a local `draft`, and the store changes once, on release. Only slipping updates the preview live.
- **The volume line** on sound clips is `VolumeLine.tsx`; its scale is `volumeToHeight()` in `core/audio.ts`. It is also a local draft until release. With volume keyframes the whole curve moves. Only the line takes the pointer, so the clip can still be dragged beside it.
- **Edits are shown as movement.** `describeMotion()` in `core/motion.ts` compares the Short before and after any edit (undo too), and `Timeline.tsx` slides the clips and fades out what was removed. A new edit needs no animation code. Tests must wait for `still()` before measuring clips.
- On the timeline, Alt+wheel zooms and Ctrl/Cmd+wheel scrolls sideways. A trackpad pinch arrives as Ctrl+wheel without the key, and zooms.
- Fit doesn't zoom in again when a Short gets shorter, because rescaling after each trim is disorienting. F fits it again.
- Z and C (`uncutRange`, `removeRange`) cut all unlocked footage tracks, and do nothing exactly on a cut. The blade cuts the clicked clip and its links.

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
node tests/features.ts [part …]   Layouts, effects, text, sound, speed, batch, formats, suggestions, offline. Parts run at the same time; if some time out, run those two at a time
node tests/editing.ts [part …]   Backwards, speed curves, masks, compound clips, slide, groups, keyframe graphs, panels, word timing, light copies
node tests/checks.ts [part …]    Tracks, playback keys, own shortcuts, combos, GIFs, sound shaping, highlights, other shapes, updates
node tests/speech.ts [0-2]   Transcription with the Windows system voice. Downloads a model each time: 0 is 590 MB, 1 is 205 MB, 2 is 760 MB
node tests/laughter.ts   Laughter search; downloads 60 MB each time. Set LAUGH to a file with a real laugh to check that it is recognised
node tests/projects.ts   Saving tests only: reload, reconnect, wrong file, two tabs, failed save
node tests/e2e.ts <recording> <start seconds>     Same, with a recording made from the test's flash-and-beep pattern
```

With Node 22, set `NODE_OPTIONS="--experimental-strip-types --no-warnings"` to run the tests. Build first.

The e2e test compares preview pixels with the exported file, checks audio sync, cancellation and that no external request is made. `tests/session.ts` holds what `features`, `editing` and `checks` share. Run at most two suites, or about six parts, at the same time: with twelve pages open, playback falls behind and tests time out. A label that contains another one ("Resize" and "Size") breaks the tests' `getByLabel`. Run it after any change to `engine`, `core` or `renderer`. Last results on Windows 11 with an RTX 4060 laptop: all suites pass; export about 190 frames/s, preview and export match at 33–49 dB, sound within 6 ms, English transcription 100% of the words (205 MB model). Earlier results (Chrome on M3 Pro): with the current player, MP4, MKV, VP9 WebM and silent recordings passed, and the timeline test passed on a 5.9 GB MP4 with 5 s between keyframes (no pause over 34 ms at a cut, slowest seek about 0.8 s). Before the player was rebuilt, a 6.5 GB MP4 at 1h07m, 1440p WebM and the save dialog also passed; preview and export matched at about 36–37 dB with under 1% colour difference; export moved audio by 7 ms at most; Chrome peaked near 1.2 GB across all processes. The save dialog, open dialog and the browser's file permission prompt were stubbed, and only synthetic footage has been used.

## Deployment

Static hosting only. Build command `npm run build`, output folder `apps/web/dist`, Node 24 (`.node-version`).

- **Host: Cloudflare Pages**, project `shorts-editor` (`wrangler.jsonc`), live at https://shorts-editor.pages.dev.
  - `npm run deploy` publishes to production. Only run it when the user asks. A new machine needs `npx wrangler login` first. Wrangler needs Node 22.19 or newer; with an older one, build, then run `npx -y -p node@24 -c "node node_modules/wrangler/bin/wrangler.js pages deploy --branch main"`.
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
- [x] Tabs: project, media, layout, effects, text, audio
- [x] Resizable side panels; right-click menus on clips, tracks, media, highlights and the picture
- [x] Media library: videos, sounds and images with thumbnails, search and filters
- [x] Media items show duration, resolution, size and file type
- [x] Source monitor with in/out points, frame stepping, go to time
- [x] Program monitor: single and dual, quality, "without effects", safe areas, full screen
- [x] Direct manipulation: gameplay, facecam crop, text and images, divider between layers
- [x] Rotate handle on the picture
- [x] Inspector: position, size, scale, rotation, opacity, corners, border, shadow, blend, mirror, speed, color, volume, effect settings, keyframes
- [x] Per-axis scale, anchor point
- [x] Adjustable-height timeline panel; tracks scroll up and down under a fixed ruler
- [x] Status bar: length, output size, clips, selection, recording details, save state. It also keeps the timeline off the bottom edge, where some browsers show things over the page

## 5. Large files
- [x] Import by reference, with editing available immediately (tested to 6.5 GB; 10–20 GB not tested)
- [x] Random-access reading and seeking; fallback file selection; relink missing media
- [x] Progressive thumbnails; chunked waveforms; virtualised timeline
- [x] Light copies (proxies) of the parts in use, and switching between them and the original
- [~] Cache with eviction — thumbnails and waveforms, in memory only
- [x] Background work shows progress and can be stopped, all in the status bar

## 6. Timeline
- [x] Tracks for facecam, gameplay, audio, text and images, effects, layout changes
- [x] Tracks: hide, mute
- [x] Tracks: add, rename, reorder, duplicate, remove, lock, solo, height
- [x] Drag to move within a track, with snapping
- [x] Drag between tracks of the same kind
- [x] Add other videos: "Add to Short" on a media item (marked part or whole, at the playhead), or drop video files on the timeline
- [x] Drag videos, sounds and images from the Media tab, sounds from the Audio tab, or sound and image files from disk, to the timeline
- [x] Move tool (A) and blade tool (B); X cuts at the playhead, Z and C ripple trim to the next or previous cut
- [x] Clips slide and fade when an edit moves or removes them
- [x] Split, trim, delete; ripple trim and delete; gap removal
- [x] Copy, paste, duplicate; slip (Alt+drag)
- [x] Slide editing (U), compound clips, groups separate from links
- [x] Multi-select, link/unlink; zoom, scrolling, frame stepping, scrubbing
- [x] Markers
- [x] Loop playback
- [x] Bounded undo/redo; thumbnails and waveforms inside clips

## 7. Audio/video separation
- [x] Detach (Unlink) and remove original audio; link again
- [x] Restore original audio after a reload
- [x] Duplicating for facecam copies video only
- [x] Linked edits: split, trim, move, speed

## 8. Facecam Studio (highest priority)
- [x] One-click Create Shorts Layout; the crop is reused for later Shorts, and across recordings through templates
- [x] Facecam crop: draw, move, resize, exact pixel values
- [x] Crop aspect lock
- [x] Facecam style: rounded corners, circle, border, shadow, mirror, zoom
- [x] Gameplay framing: fill, whole picture on blur, position and zoom (100–400%), per clip or whole Short, camera keyframes
- [x] Background: blurred, a color, or one of six moving backdrops with own colors and speed
- [x] Gameplay edge that melts into the background (`look.fade`; only edges inside the canvas soften)
- [x] Hide embedded facecam: move away, blur, pixelate, cover (pixelate checked)
- [x] Sixteen layouts: top 25/75, 30/70, 40/60; bottom 25/75, 30/70; equal; fullscreen gameplay and facecam; floating; circular; on blur; five with a floating facecam and lowered gameplay on a backdrop
- [x] Floating facecam: drag it to move, drag its sides or corners to resize (every clip that shares its place changes)
- [x] Draggable divider; with a floating facecam it moves only the edge of the gameplay
- [x] Save, apply and star templates

## 9. Dynamic layout switching
- [x] Change layout at the playhead for some seconds, then return; cut, smooth, snap, bounce, elastic (smooth and snap checked)

## 10. Effects
- [x] 34 effects and transitions, applied at the playhead, stacked, moved and removed on the timeline; intensity, target, length, and speed and direction where they apply
- [x] Choose where effects go: automatic, facecam, gameplay or both; also for quick reactions and combos
- [x] Animated previews when pointing at an effect
- [x] Six combos
- [x] Saving your own combos
- [x] Effects, built-in combos and quick reactions change only the picture; sounds are added from the Audio tab
- [x] Speed 0.25–4×, freeze frame
- [x] Reverse, speed curves

## 11. Quick reaction mode
- [x] Keys 1–0 during playback: facecam zoom, hit, shake, freeze, fullscreen facecam, normal layout, dramatic zoom, funny combo, text, marker
- [x] Changing the keys

## 12. Keyframes
- [x] Move, scale, rotation, opacity, camera, volume, effect strength (scale checked)
- [x] Linear, ease in/out/both, hold, bounce, elastic
- [x] Copy and paste between clips
- [x] Custom Bézier; visual curve editor

## 13. Audio
- [x] Mixer: volume, pan, mute, meters with clipping warning, master volume
- [x] Volume line on sound clips: drag up or down (Shift for small steps), double-click for 100%; selected clips change together
- [x] Fades, volume keyframes, normalise, noise reduction, cut out silence
- [x] Solo, limiter, bass, clarity, rumble and hiss filters, compressor (each measured in the exported file)
- [x] Ducking under the original sound
- [x] Speech-aware ducking from captions
- [x] Your own sound collection in every project, grouped, with subscriptions kept apart; search, preview, favourites (checked with 212 real files)
- [~] CC0 sounds from the internet: Openverse checked against the real service; Freesound only against a stand-in, as it needs a key

## 14. Captions
- [~] Local transcription: English checked; Malayalam, Tamil, Hindi and mixed speech unproven on real clips
- [x] Edit words, remove captions; timing follows the recording
- [x] Dragging word timing by hand
- [x] Malayalam, Tamil and Devanagari shaping with suitable fonts
- [x] Six styles, five word modes, animations, colors, outline, box, shadow, height, own fonts, emoji
- [x] Burn-in; SRT and VTT export; SRT and VTT import
- [x] Safe areas shown over the preview, adjustable

## 15. Highlight manager
- [x] Named regions with duration
- [x] Color, notes, tags, search, longer or shorter by seconds
- [x] Suggestions from loud moments
- [~] Suggestions from chat replay and spoken keywords — unit tests only
- [x] Suggestions from big changes in the picture
- [~] Suggestions from laughter — runs, and talking or a beep is not called laughter; not tried on a real laugh, so the 0.3 threshold in `suggest.ts` is a guess
- [~] Searchable transcript, whole recording — not checked on a long one

## 16. Multiple Shorts
- [x] Several Shorts from one recording, each with its own look, cuts, sound, output settings and undo
- [x] Make Shorts from all highlights at once; save all that have no finished file
- [x] Duplicate, rename, remove; finished ones are marked, until edited again

## 17. Standard editing
- [x] Image overlays with transparency, second footage on top, text layers, custom fonts
- [x] Animated GIF
- [x] Color, filters, LUTs, chroma key, background blur
- [x] Free-form masks: box, oval, diamond or drawn by hand; soft edge, inverted
- [x] Transitions at cuts; fades
- [x] Canvas 9:16, 4:5, 1:1 and 16:9

## 18. Shortcuts
- [x] Space, arrows, I/O, X or S, Z, C, A, B, Delete, Shift+Delete, M, F, +/-, Escape; ignored while typing
- [x] Cmd/Ctrl: S, Z, Shift+Z, C, V, X, D
- [x] J/K/L, H, G
- [x] Shortcut manager
- [~] macOS key names — not checked

## 19. Export
- [x] H.264 MP4 with AAC, streamed to disk; H.265, AV1 and WebM where the browser can encode them
- [x] 720p, 1080p, 1440p; half frame rate; three quality levels
- [x] Encoder check with a clear message; progress, time left, size estimate, cancel
- [x] Batch export into one folder

## 20. Web platform
- [x] Runs entirely in the browser with no server; CSP and security headers
- [x] Deployed to https://shorts-editor.pages.dev
- [x] Unsupported-browser message; diagnostics (codecs, WebGPU, storage)
- [x] Local project storage, autosave, reopening after a reload or crash
- [x] Project file export and import
- [x] Light copies at 360p, 480p, 720p (360p checked)
- [x] Opens offline, installable
- [x] Update notice
- [ ] Optional accounts, project sync, cloud media storage

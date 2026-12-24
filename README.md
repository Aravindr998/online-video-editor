# Shorts Editor

Turns long gaming livestreams into vertical Shorts, Reels and TikToks, entirely in the browser. Recordings are read straight from your disk and never uploaded.

Live at https://shorts-editor.pages.dev (a recent desktop version of Chrome is recommended; it is the only browser tested).

## What it does

- Opens multi-gigabyte recordings without copying them
- Marks highlights and turns each into a 1080 × 1920 Short
- Facecam on top, gameplay below, with adjustable crop, position and zoom
- Timeline with split, trim, move, ripple delete, separate audio and undo
- Exports H.264/AAC MP4, and saves projects in the browser

## Development

Needs Node 24 or newer.

```
npm install
npm run dev
npm test
npm run test:e2e
```

`test:e2e` also needs Google Chrome and ffmpeg.

Architecture, conventions, deployment and the feature checklist are in [CLAUDE.md](CLAUDE.md).

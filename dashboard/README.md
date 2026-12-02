# Social AI Team dashboard

A local video studio page for HyperFrames: your videos on the left, the HyperFrames library (457 ready-made pieces) on the right.

## Run it

From the repo folder:

```bash
npm run dashboard
```

Then open http://localhost:4600/dashboard in Chrome. Stop it with Ctrl + C.

## What it does

- **My videos** lists every HyperFrames project in `videos/`. Each shows Draft, Rendering or Ready to watch.
- **+ New video** creates a project in `videos/<name>` (vertical, square or wide).
- **Open in studio** starts the HyperFrames studio for that video.
- **Render MP4** renders a draft MP4 into `videos/<name>/renders/` and plays it on the page.
- **Library** lets you browse, filter and preview pieces, then add one to a video. Ask Claude Code to place it on the timeline.

No extra packages: it uses Node 22+ and runs `npx hyperframes` for each action.
Library previews load from HeyGen's servers, so they need an internet connection.
`dashboard/public/catalog.json` is a snapshot of the HyperFrames registry.

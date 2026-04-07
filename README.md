# skribbl

A multiplayer drawing & guessing game built on **Cloudflare Workers** + **Durable Objects** with WebSocket Hibernation.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ericclemmons/skribbl)

## How it works

- **Durable Objects** manage game rooms with persistent WebSocket connections
- **WebSocket Hibernation API** keeps connections alive while sleeping when idle (cost-efficient)
- **Static assets** served from the Worker for the full single-page client
- Real-time drawing canvas synced across all players via WebSocket messages

## Features

- Create or join rooms with shareable room codes
- Real-time drawing canvas with colors, brush sizes, eraser, fill, and undo
- Automatic word hints revealed over time
- Close-guess detection (Levenshtein distance)
- Scoring based on guess speed
- Responsive design with a dark theme

## Development

```bash
npm install
npm run dev
```

Open [http://localhost:8787](http://localhost:8787) and share the `?room=` URL with another browser tab to test multiplayer.

## Deploy

```bash
npm run deploy
```

Or click the **Deploy to Cloudflare** button above.

## Stack

- [Cloudflare Workers](https://developers.cloudflare.com/workers/)
- [Durable Objects](https://developers.cloudflare.com/durable-objects/) (SQLite-backed, WebSocket Hibernation)
- Vanilla TypeScript + HTML Canvas

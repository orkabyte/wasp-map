# AGENTS.md

Guidance for coding agents working in this repository.

## Project Overview

WaspScripts Web Map: an interactive Old School RuneScape (OSRS) map built on Leaflet.js with a minimal Hono/Bun dev server and Cloudflare Workers Static Assets + R2 hosting. Forked from mejrs/mejrs.github.io. Hosted at map.orkascripts.com.

## Commands

```bash
# Install dependencies
bun install

# Development server (localhost:3000, hot-reload; loads data from map-data.orkascripts.com)
# Open http://localhost:3000/?data=local to read local static/tiles/ and static/data_osrs/graphs/
bun dev

# Build the frontend app shell into dist/ for Cloudflare Workers Static Assets
bun run build:web

# Deploy the frontend app shell to Cloudflare Workers
bunx wrangler deploy

# Rebuild map zoom tiles locally (only needed for ?data=local testing)
bun run tiles

# Rebuild object pins locally (after object data in static/data_osrs changes)
bun scripts/generate-object-pins.ts

# Formatting: only the files you changed, never generated data
bunx prettier --write <files>
```

There are no tests.

## Architecture

**Backend (`src/main.ts`):** A single Hono app that serves everything from `./static/` as static files. All logic lives on the frontend.

**Frontend (`static/`):** Leaflet.js-based map application with no build step. The browser loads the ES6 modules directly.

- **Entry point:** `static/index.html` loads `static/js/main/main.js`, which creates the map, its controls and the layer toggles
- **Core map engine:** `static/js/layers.js` (about 2,400 lines) extends Leaflet with `L.GameMap`, `L.TileLayer.Main`, `L.Grid`, `L.Heatmap`, `L.DynamicIcons`, `L.Teleports`, `L.CrowdSourceMovement`, `L.Varbit`. `static/js/leaflet.js` is the Leaflet library itself
- **Plugins:** `static/js/plugins/`, each a self-contained ES6 module extending Leaflet (fullscreen, zoom, plane switching, position display, NPC/object search, URL state sync, rectangle tool, walker graph, etc.)
- **Game data:** bulk tiles (`tiles/map/`, `tiles/collision/`, `tiles/version.json`), painted object tiles (`layers-osrs/locations/`), and game data (`data_osrs/`) are hosted in Cloudflare R2 behind `https://map-data.orkascripts.com/`

**Layers:** the toggles at the bottom right are `objects`, `npcs`, `grid` (on by default), `collision` and `WaspWeb Graph`. The same names are the values of the `layer` URL parameter.

**Map tiles & graphs:** tile URLs follow `https://map-data.orkascripts.com/tiles/<layer>/{zoom}/{plane}/{x}-{y}.png?v=<cache>` and walker graphs follow `https://map-data.orkascripts.com/data_osrs/graphs/<plane>/<x>-<y>.json?v=<cache>`, where the cache id comes from `tiles/version.json`. Pass `?data=local` on localhost to read `tiles/` and `data_osrs/graphs/` from `./static/` instead.

**Map data** (tiles, `data_osrs/graphs/` and `tiles/version.json`) is generated and published outside this repo as an atomic set. Do not edit it by hand. The file formats are in the README under "Map data".

## Deploy

GitHub Actions (`.github/workflows/deploy.yml`) builds `dist/` (`bun run build:web`, ~69 files) and deploys it to **Cloudflare Workers Static Assets** (`wrangler.jsonc`, custom domain `map.orkascripts.com`) on every push to `main` touching frontend files.

Tile and graph URLs carry `?v=<cache>` from `tiles/version.json` (which bypasses edge cache), so updates take effect immediately on reload.

## Key Concepts

- **Planes:** OSRS has 4 vertical levels (0-3), controlled by `L.Control.Plane`
- **Coordinates:** Game uses a grid system. Map bounds are 0-12800. Chunks are 64x64 tiles, and a chunk picture is 256 px, 4 px per tile
- **Walker coordinates** (what a click on the map copies): `x = tileX * 4 - 4096`, plus 13056 per plane, and `y = 50428 - tileY * 4`
- **URL state:** Zoom, plane, x, y, map ID and the active layers are encoded in query parameters for shareable links
- **External APIs:** Google Sheets (teleport data), Chisel/weirdgloop.org (varbit data), RuneScape Wiki (sprite icons via MD5 hash URLs)

## Code Style

- Prettier: tabs, double quotes, no semicolons, no trailing commas, 100 char width
- ESLint configured for ES2020 browser environment
- `L` (Leaflet) is a global. Plugins extend it via `L.extend()` or class inheritance
- Frontend JS uses UMD-compatible module pattern (AMD/CommonJS/global fallback)

## Commits

- Conventional Commits in English, without a scope: `feat: ...`, `fix: ...`, `docs: ...`
- No trailers of any kind
- A commit, a comment and a doc speak about this repo only. Apart from the credits, they name no other repository and no tool used to write the change

# AGENTS.md

Guidance for coding agents working in this repository.

## Project Overview

WaspScripts Web Map: an interactive Old School RuneScape (OSRS) map built on Leaflet.js with a minimal Hono/Bun backend. Forked from mejrs/mejrs.github.io. Hosted at map.orkabase.com.

## Commands

```bash
# First-time setup: dependencies and map tiles
git submodule update --init --recursive
bun install
bun run tiles

# Development server (localhost:3000, hot-reload)
bun dev

# Production server
bun start

# Rebuild the map tiles (after the chunk pictures in static/tiles/*/2 change)
bun run tiles

# Rebuild the object pins (after the object data in static/data_osrs changes)
bun scripts/generate-object-pins.ts

# Bundle the server into build/ (not needed for the deploy)
bun run build

# Formatting: only the files you changed, never the generated data
bunx prettier --write <files>
```

There are no tests. The submodule is large and only holds the painted object tiles of the objects layer.

## Architecture

**Backend (`src/main.ts`):** A single Hono app that serves everything from `./static/` as static files. All logic lives on the frontend.

**Frontend (`static/`):** Leaflet.js-based map application with no build step. The browser loads the ES6 modules directly.

- **Entry point:** `static/index.html` loads `static/js/main/main.js`, which creates the map, its controls and the layer toggles
- **Core map engine:** `static/js/layers.js` (about 2,400 lines) extends Leaflet with `L.GameMap`, `L.TileLayer.Main`, `L.Grid`, `L.Heatmap`, `L.DynamicIcons`, `L.Teleports`, `L.CrowdSourceMovement`, `L.Varbit`. `static/js/leaflet.js` is the Leaflet library itself
- **Plugins:** `static/js/plugins/`, each a self-contained ES6 module extending Leaflet (fullscreen, zoom, plane switching, position display, NPC/object search, URL state sync, rectangle tool, walker graph, etc.)
- **Game data:** `static/data_osrs/` holds large JSON files (NPCs, teleports, transports, locations) plus about 100k individual data files in subdirectories

**Layers:** the toggles at the bottom right are `objects`, `npcs`, `grid` (on by default), `collision` and `WaspWeb Graph`. The same names are the values of the `layer` URL parameter.

**Map tiles** are built by `scripts/build-tiles.ts` from the chunk pictures in `static/tiles/<layer>/2/` (layers `map` and `collision`, zoom level 2, committed). The other zoom levels are generated and ignored by git. Tile URL pattern: `tiles/<layer>/{zoom}/{plane}/{x}-{y}.png?v=<cache>`, where the cache id comes from `static/tiles/version.json`. The `static/layers-osrs` submodule only provides the painted object tiles (`layers-osrs/locations/`).

**Map data** (chunk pictures, `static/data_osrs/graphs/` and `static/tiles/version.json`) is generated outside this repo and replaced as a set. Do not edit it by hand. The file formats are in the README under "Map data".

## Deploy

Netlify deploys the site from `main`. `netlify.toml` publishes `static/` and builds the map tiles on every deploy.

Browsers keep the scripts and stylesheets for up to four hours, so a visitor can run old scripts against new files for a while. Tile URLs carry the cache id and refresh at once. When a look must change together with a script, set it in that script.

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

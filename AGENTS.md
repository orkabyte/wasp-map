# AGENTS.md

Guidance for coding agents working in this repository.

## Project Overview

WaspScripts Web Map: an interactive Old School RuneScape (OSRS) 2D & 3D web map and Simba developer workbench built on Leaflet.js and WebGL2, with a minimal Hono/Bun dev server and Cloudflare Workers Static Assets + R2 hosting. Hosted at `map.orkascripts.com`.

## Commands

```bash
# Install dependencies
bun install

# Development server (localhost:3000, hot-reload)
# Uses local static/tiles/ automatically when static/tiles/version.json exists;
# pass ?data=cdn to force map-data.orkascripts.com or ?data=local explicitly.
bun dev

# Build the lazy-loaded 3D engine & Simba workbench bundle into static/js/viewer3d/
bun run build:3d

# Build 3D bundle + copy the lightweight frontend app shell into dist/
bun run build:web

# Typecheck TypeScript sources
bunx tsc --noEmit

# Run unit tests
bun test

# Deploy the frontend app shell to Cloudflare Workers
bunx wrangler deploy

# Rebuild map zoom tiles locally (only needed for ?data=local testing)
bun run tiles

# Rebuild object pins locally (after object data in static/data_osrs changes)
bun scripts/generate-object-pins.ts

# Formatting: only the files you changed, never generated data or vendored engine files
bunx prettier --write <files>
```

## Architecture

**Dev server (`src/main.ts`):** Minimal Hono app serving `./static/` as static files for local development. All application logic runs in the browser.

**2D Frontend (`static/`):** Leaflet.js map application loaded directly as ES6 modules from `static/index.html` → `static/js/main/main.js`.

- **Core map engine:** `static/js/layers.js` extends Leaflet with `L.GameMap`, `L.TileLayer.Main`, `L.Grid`, `L.Heatmap`, `L.DynamicIcons`, `L.Teleports`, `L.CrowdSourceMovement`, `L.Varbit`. `static/js/leaflet.js` is Leaflet itself.
- **Plugins (`static/js/plugins/`):** Self-contained ES6 modules extending Leaflet:
  - `leaflet.sync3d.js`: `2D | Split | 3D` app shell, persistent top-left bar (with global Simba `1.4 | 2.0` toggle), bottom-left GitHub + Share modal, bidirectional 2D↔3D camera/area/layer/transport sync, and lazy loader for `static/js/viewer3d/`.
  - `leaflet.rect.js`: Unified Area Selection (`Box`, `Polygon`, `Circle`) with collision awareness, `Walkable only` filtering, hover-scroll parameter editing, and live 2D↔3D sync.
  - `leaflet.transports.js`: 2D transport pins, hover destination connectors, hub destination picker, and travel history navigation.
  - `leaflet.graph.js`, `leaflet.displays.js`, `leaflet.objectIcons.js`, `leaflet.locationSearch.js`, `leaflet.clickcopy.js`, `leaflet.plane.js`, `leaflet.position.js`, `leaflet.fullscreen.js`, `leaflet.zoom.js`, `leaflet.urllayers.js`.

**3D Viewer & Simba Workbench (`viewer3d/`):** TypeScript + GLSL bundled by `scripts/build-3d.ts` into `static/js/viewer3d/` (gitignored; rebuilt automatically by `bun run build:web`).

- `viewer3d/index.ts`: Mount entry point, 2D↔3D bridge, share snapshot serialization, and lifecycle management.
- `viewer3d/cache/openrs2-adapter.ts`: On-demand OpenRS2 archive fetcher (`archive.openrs2.org`) pinned to `tiles/version.json` with browser `Cache Storage` persistence.
- `viewer3d/engine/`: Vendored core OSRS WebGL2/PicoGL engine (`rs/`, `mapviewer/`, `LICENSE.rs-map-viewer`) plus `facade.ts` (`Osrs3DViewer`), `color-debug-pass.ts` (60 FPS GPU ACA highlight pass), and background map builder worker (`map-worker*.ts`).
- `viewer3d/simba/`: Pure TypeScript domain modules (unit-tested with `bun test`):
  - `coords.ts`: Simba 1.4 (`SRL-T`) and Simba 2.0 (`WaspLib-2000`) ↔ OSRS game tile conversions.
  - `objectv2.ts`: `TRSObjectV2` / `TRSNPCV2` / `TEntity` code generation and cuboid geometry.
  - `aca.ts` & `cts2.ts`: Exact Simba CTS2 color math, multi-slot ACA session state, dump color clustering, Magic Wand, and Finder classification.
  - `area.ts`, `collision.ts`, `walker.ts`, `transports.ts`: 3D/2D area geometry, collision sampling, cross-chunk walker pathing, and transport index/history.
- `viewer3d/overlays.ts`: WebGL2 overlays (entity cuboids, area selection boxes/polygons/circles + blocked tiles, walker graph, transport beacons, arrival tile marker).
- `viewer3d/ui/`: `workbench.ts` (HUD, Entity Inspector, right-click menu, transport picker, travel history) and `aca-panel.ts` (ACA Color & Finder tabs).
- `viewer3d/share-state.ts`, `viewer3d/presets.ts`, `viewer3d/preloader.ts`: Compressed `#wb=` URL state codec, Vanilla/Enhanced camera & render presets, and chunk preloading.

**Layers & Game Data:**
- Bottom-right layer toggles: `objects`, `npcs`, `grid` (default ON), `collision` (shared 2D/3D), `WaspWeb Graph` (shared 2D/3D), and `transports` (shared 2D/3D).
- Bulk map tiles (`tiles/map/`, `tiles/collision/`, `tiles/version.json`), painted object tiles (`layers-osrs/locations/`), and game data (`data_osrs/graphs/`, `data_osrs/simba_objects/`, `data_osrs/simba_npcs/`, `data_osrs/object_pins/`, `data_osrs/transports.json`, etc.) are served from Cloudflare R2 at `https://map-data.orkascripts.com/`.
- Map data and `tiles/version.json` are generated and published outside this repo as an atomic set. Do not edit generated map data by hand.

## Deploy

GitHub Actions (`.github/workflows/deploy.yml`) builds and tests in a secret-less `build` job (`bun install --frozen-lockfile`, `bunx --no-install tsc --noEmit`, `bun test`, `bun run build:web`), then deploys the `dist/` artifact in a separate `deploy` job using pinned `wrangler` (`wrangler.jsonc`, custom domain `map.orkascripts.com`, security headers in `static/_headers`).

## Key Concepts

- **Planes:** OSRS has 4 vertical levels (`0–3`), controlled by the shared plane switcher.
- **Tile grid:** World bounds are `0–12800`; chunks are `64×64` tiles; zoom level `2` tiles are `256×256 px` (`4 px` per tile).
- **Simba 1.4 (`SRL-T`) coordinates:** `x = tileX * 4 - 4096 + plane * 13056`, `y = 50430 - tileY * 4`.
- **Simba 2.0 (`WaspLib-2000`) coordinates:** `x = tileX * 4 + plane * 25600`, `y = 50430 - tileY * 4`.
- **URL state:** Query parameters encode `view`, `layer`, `x`, `y`, `p`, `z`, `m`, and active searches; `#wb=` encodes compressed workbench & area state for shareable links.

## Code Style

- Prettier (`.prettierrc`): tabs, double quotes, no semicolons, no trailing commas, 100 char width.
- ESLint configured for ES2020 browser environment.
- `L` (Leaflet) is a global. Plugins extend it via `L.extend()` or class inheritance.
- Always run `bunx tsc --noEmit`, `bun test`, and `bun run build:web` after modifying `viewer3d/` or `scripts/`.

## Commits

- Conventional Commits in English, without a scope: `feat: ...`, `fix: ...`, `docs: ...`
- No trailers of any kind
- A commit, a comment and a doc speak about this repo only. Apart from the credits, they name no other repository and no tool used to write the change

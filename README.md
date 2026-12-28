# WaspScripts Web Map

An interactive Old School RuneScape (OSRS) 2D & 3D map and Simba developer workbench, built on Leaflet.js and WebGL2. Hosted at **[map.orkascripts.com](https://map.orkascripts.com/)**.

## Features

### 2D Map & Navigation
- **Location, NPC & Object search:** search locations with autocomplete (auto-switching planes for dungeons), or inspect every spawn location of any NPC or game object with sprite previews and multi-plane dimming.
- **2D / Split / 3D views:** switch seamlessly between classic 2D, synchronized Split View, and full-screen 3D. The 3D engine loads lazily only when you open Split or 3D view, keeping 2D startup instant.
- **Global Simba 1.4 / 2.0 switch:** toggle between **Simba 1.4 (SRL-T)** and **Simba 2.0 (WaspLib-2000)** coordinate spaces from the top bar; hover readouts, `Ctrl+Click` copy, area selection outputs, and 3D code snippets all stay in sync.
- **Live coordinate display & click-to-copy:** hover anywhere to read real-time chunk and tile coordinates; `Ctrl+Click` in 2D or 3D to copy `[x, y]` coordinates directly to the clipboard, or click the coordinate readout to jump to any tile.
- **Multi-plane & shared map layers:** switch planes `0–3` and toggle **Collision**, **WaspWeb Graph**, and **Transports** in sync across both 2D and 3D.
- **Interactive world transports:** click or double-click caves, dungeons, stairs, ladders, portals, agility shortcuts, NPC transports (boats, charters, gliders, Quetzals), and hub networks (Fairy Rings, Spirit Trees, Mushtrees, Obelisks, Balloons, Minecarts) to jump directly to their destination with a back/forward travel history bar (`Alt+←` / `Alt+→`).

### Area Selection (2D & 3D)
- **Box, Polygon & Circle modes:** draw and edit regions directly on either the 2D map or the 3D terrain (`Ctrl+Drag` for Box, `Shift+Ctrl+Click` for Polygon), drag edges/vertices/centers live, and scroll over numeric inputs (`±4 px`, or `Ctrl+Scroll` for `±1 px` precision).
- **Collision awareness:** blocked tiles inside a selection are highlighted in both 2D and 3D, with a **Walkable only** filter (on by default) for clean tile array / box / polygon exports in Simba 1.4 and 2.0 formats.

### 3D World Viewer & Simba Workbench
- **Vanilla-first 3D renderer:** matches unmodded OSRS lighting, brightness levels, and orbit camera by default for reliable color picking and cuboid checks, with a 1-click toggle for enhanced free-fly exploration and live NPC animation/behavior controls.
- **Entity Inspector:** click any 3D object or NPC (or `Shift+Click` multiple instances) to inspect its ID, actions, coordinates, and dump colors, tune cuboid dimensions/offsets visually, and copy ready-to-paste `TRSObjectV2` / `TRSNPCV2` / `TEntity` Pascal snippets.
- **ACA (Auto Color Aid) & Finder:** pick pixels directly on the 3D canvas or load per-entity dump color clusters, manage multi-color slots (`Ctrl+Click` multi-highlight, expandable dump clusters, undoable Clear All), preview GPU-highlighted matches in real time (with background dim and colorblind-safe palettes), and test cluster Finder bounds live.
- **Shareable links:** open the Share modal (bottom-left) to copy a URL containing the current view (`2d`/`split`/`3d`), camera position, active layers, area selection, and compressed `#wb=` workbench state.

## Development

Install [bun](https://bun.sh/docs/installation) if you don't have it yet.

Clone the repo, install dependencies, and start the dev server:

```bash
bun install
bun dev
```

Visit `http://localhost:3000/`. By default, the app loads map tiles and game data from `https://map-data.orkascripts.com/` (or automatically uses local files if `static/tiles/version.json` is present; pass `?data=cdn` or `?data=local` to override).

Useful scripts:

```bash
bun run build:3d    # Build the lazy-loaded 3D engine & workbench bundle into static/js/viewer3d/
bun run build:web   # Build 3D bundle + copy lightweight app shell into dist/
bun test            # Run unit tests
bunx tsc --noEmit   # Typecheck TypeScript sources
bun run tiles       # Rebuild map zoom levels locally for ?data=local testing
```

## Hosting & Architecture

- **Frontend app shell:** built into `dist/` via `bun run build:web` (`index.html`, `js/`, `css/`, `images/`, `layers/`, `sprites/`) and deployed to **Cloudflare Workers Static Assets** (`wrangler.jsonc`) on `map.orkascripts.com` via `.github/workflows/deploy.yml` on pushes to `main`.
- **Map & entity data CDN:** bulk tiles and JSON datasets live in a public read-only Cloudflare R2 bucket behind `https://map-data.orkascripts.com/`.
- **3D cache assets:** 3D terrain geometry, models, animations, and textures are **not** stored in R2; the browser streams them on demand directly from the public **OpenRS2 Archive** (`archive.openrs2.org`) pinned to the cache ID in `tiles/version.json`, cached locally in browser `Cache Storage`.

## Map Data (`map-data.orkascripts.com`)

The R2 bucket serves the following datasets. Cache-versioned assets append `?v=<cache>` from `tiles/version.json`, so browsers pick up game map updates immediately after a refresh:

| Path | What it is |
| --- | --- |
| `tiles/version.json` | `{"cache": "<openrs2_id>"}` (no-cache). Pins 2D tiles, graphs, entity chunks, and the 3D OpenRS2 cache to the same game build. |
| `tiles/map/<zoom>/<plane>/<x>-<y>.png` | 2D world map tiles (zoom `-4` to `4`; level `2` is one `256 px` image per `64×64` tile chunk). |
| `tiles/collision/<zoom>/<plane>/<x>-<y>.png` | 2D collision tiles (zoom `-4` to `2`): white = walkable, black = blocked, grey = object, red = door. |
| `layers-osrs/locations/<zoom>/<plane>_<x>_<y>.png` | Painted object map layer tiles. |
| `data_osrs/graphs/<plane>/<x>-<y>.json` + `index.json` | WaspLib walker graph nodes, edges, cross-chunk links, and doors. |
| `data_osrs/simba_objects/<plane>/<x>-<y>.json` & `simba_npcs/<plane>/<x>-<y>.json` | Per-chunk object and NPC definitions, spawn coordinates, cuboids, and dump colors for the 3D Workbench & ACA. |
| `data_osrs/object_pins/<plane>/<x>-<y>.json` | Compact per-chunk interactable object pins for 2D area selection. |
| `data_osrs/transports.json` | Compiled world-anchored transports, agility shortcuts, NPC transports, and hub networks. |
| `data_osrs/NPCList_OSRS.json`, `location_names.json`, `explv_map_labels.json`, `waspweb-graph.json`, `*_collection.json` | Search indices, map labels, and fallback NPC spawn lists. |

### Tiles

Zoom level `2` holds the native `256×256` chunk images. `bun run tiles` (`scripts/build-tiles.ts`) builds the remaining zoom levels locally (`3` and `4` for the map by doubling; `1` down to `-4` for both layers by shrinking) when testing with `?data=local`.

### Graph files

Each chunk file holds the walker nodes that lie in it:

```json
{ "nodes": [[x, y]], "edges": [[a, b]], "links": [[a, x, y]], "doors": [[x, y]] }
```

- `nodes` are map pixels (`4` per tile): `x = chunkX * 256 - 4096 + px`, `y = 50176 - chunkY * 256 + py` (plus `13056` per plane on planes `1–3`).
- `edges` join two nodes in the same file by index.
- `links` join node `a` to the node at `[x, y]` in a neighboring chunk (listed in both chunks).
- `doors` mark the centers of doors separating two walkable areas. `links` and `doors` are omitted when empty.

## Forking & Self-Hosting

`https://map-data.orkascripts.com/` restricts CORS to `map.orkascripts.com` and `http://localhost:3000`, so forks deployed to another origin should host their own map data bucket (or run locally):

1. **Local development:** Clone/fork, run `bun install && bun dev`, and visit `http://localhost:3000/` (or place your own `tiles/` and `data_osrs/` under `static/` and open `http://localhost:3000/?data=local`).
2. **Self-hosting on your own domain:**
   - Host the directory structure from the **Map Data** table above on any CORS-enabled static host or R2/S3 bucket, and update `CDN_BASE` in `static/js/main/main.js` to your bucket URL.
   - Update `name` and `routes` in `wrangler.jsonc` for Cloudflare Workers Static Assets (or deploy `dist/` to Cloudflare Pages, Netlify, or GitHub Pages), and update the `img-src` / `connect-src` origins in `static/_headers` to match your bucket URL.
   - 3D rendering automatically fetches terrain/model archives from the public OpenRS2 Archive matching the cache ID in your `tiles/version.json`.

## Credits & Licenses

- **2D Map Foundation:** Originally created by [mejrs](https://github.com/mejrs/mejrs.github.io) as part of the [RuneScape Wiki](https://runescape.wiki/) maps project, and forked/extended by [Torwent](https://github.com/Torwent/wasp-map) for [WaspScripts](https://waspscripts.com/).
- **3D WebGL2 Engine (`viewer3d/engine/`):** Core OSRS cache/scene/model/WebGL2 renderer adapted from [dennisdev/rs-map-viewer](https://github.com/dennisdev/rs-map-viewer) under the **BSD-2-Clause License** (see [`viewer3d/engine/LICENSE.rs-map-viewer`](viewer3d/engine/LICENSE.rs-map-viewer)).
- **World Transports Dataset (`data_osrs/transports.json`):** Compiled from [Skretzo/shortest-path](https://github.com/Skretzo/shortest-path) under the **BSD-2-Clause License** (see [`viewer3d/simba/LICENSE.shortest-path`](viewer3d/simba/LICENSE.shortest-path)).
- **3D Game Cache Archive:** Served on demand from [OpenRS2](https://archive.openrs2.org/).
- **Maintainer:** Further features, 3D Simba Workbench, and hosting by [Orka](https://github.com/orkabyte/wasp-map).

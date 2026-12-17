# 3D World Viewer & Simba Developer Workbench Design

Date: 2026-12-17
Status: Approved

## Goal

Add a lazy-loaded, vanilla-first **3D World Viewer & Simba Developer Workbench** to the web map (developed and verified locally first, with zero impact on the 2D Leaflet map's load time), tightly integrated with the 2D area selection, walker graph, and per-chunk Simba object/NPC data.

## Core Design Principles

1. **Zero cost to 2D:** the existing 2D Leaflet app stays instant and unmodified in load path; the 3D engine and workbench load dynamically only when the user opens **3D** or **Split View**.
2. **Vanilla OSRS first, Enhanced 3D optional:** default 3D rendering matches an unmodded OSRS / RSPS client (Gouraud vertex shading, cache sun lighting, 4 OSRS brightness levels, ~25-tile fog, roofs hidden by default, OSRS orbit camera + zoom `0–100`) for reliable color picking and cuboid checks, with a 1-click toggle to an enhanced long-draw-distance free-fly view.
3. **Simba 1.4 primary, Simba 2.0 export toggle:** all workbench inspectors and live code previews center on Simba 1.4 (`TRSObjectV2`, `TRSNPCV2`, `CTS2`, walker coordinates), with a 1-click toggle for Simba 2.0 coordinates and setup snippets.

---

## Architecture

### 1. 3D Engine & On-Demand Cache Loader (`viewer3d/`)
- **Core renderer:** vendor the non-React core (`src/rs/` cache/scene/model/collision/pathfinder + `src/mapviewer/webgl/` PicoGL WebGL2 renderer + background worker) from `dennisdev/rs-map-viewer` (BSD-2-Clause) into `viewer3d/engine/`.
- **Build:** `bun run build:3d` compiles `viewer3d/index.ts` and `viewer3d/worker.ts` into static browser bundles under `static/js/viewer3d/`, included automatically by `scripts/build-web.ts`.
- **Cache adapter (`viewer3d/cache/openrs2-adapter.ts`):**
  - Reads the active cache ID from `tiles/version.json` so 2D and 3D stay locked to the same game cache.
  - Fetches individual cache groups on demand (`https://archive.openrs2.org/caches/runescape/<id>/archives/<index>/groups/<group>.dat`) plus `keys.json` (XTEAs), persisted in browser `Cache Storage` (`orka-3d-cache-v1`).
  - Supports an optional local `./caches/<id>/` folder during `bun dev` for instant offline reloads.
  - Streams only the local ~5×5 regions around the active camera.

### 2. Render Presets & Camera Modes (`viewer3d/camera.ts`, `viewer3d/presets.ts`)
- **Vanilla OSRS (default):**
  - Authentic Gouraud shading + cache lighting, 4-step OSRS brightness/gamma selector (`0.6 / 0.7 / 0.8 / 0.9`).
  - Offscreen un-annotated scene framebuffer for pixel-accurate `readPixels` color sampling before overlays draw.
  - ~25-tile draw distance with vanilla dark/fog cutoff; **roofs hidden by default** (toggleable).
  - OSRS orbit camera with vanilla pitch limits, `Options.GetZoomLevel()` slider (`0–100`), and optional **Fixed Classic (`765×503`)** / **Resizable** viewport guide overlay.
- **Enhanced 3D (1-click toggle):**
  - Long draw distance, skybox + smooth distance fog, smooth presentation, and free-fly camera.
- **Navigation:** click-to-walk on 3D tiles (respecting collision), `WASD` movement, middle/right-drag orbit, and synced plane selector (`0–3`).

### 3. Layout & Live 2D↔3D Synchronization (`static/js/plugins/leaflet.sync3d.js`, `viewer3d/sync.ts`)
- **View modes:** toolbar toggle between **2D**, **Split View** (resizable split pane: 2D left, 3D right), and **3D Fullscreen**, encoded in `?view=2d|split|3d`.
- **Shared `MapSyncBus`:**
  - 3D player position + yaw updates a live player dot + FOV cone marker on the 2D map.
  - Clicking/double-clicking 2D teleports the 3D camera/player to that tile and plane.
  - Dragging 2D Box or Polygon handles updates translucent glowing 3D terrain walls and interior/border tile highlights in real time.

### 4. Simba 3D Workbench (`viewer3d/simba/` + `viewer3d/ui/`)

Collapsible right-hand **Simba Workbench** drawer with a **Simba 1.4 / Simba 2.0** switch:

1. **Walker Graph & A\* Route / Door Tester (`viewer3d/simba/walker.ts`):**
   - Loads visible `data_osrs/graphs/<plane>/<cx>-<cy>.json` chunks and renders nodes, intra-chunk edges, cross-chunk links, and red door pillars draped over 3D terrain heights.
   - Click Start → End to run A\* pathfinding across chunks, highlight traversed doors and unreachable breaks, animate "Walk Route", and copy `TPointArray` coordinates.
2. **Interactive `TRSObjectV2` / `TRSNPCV2` Cuboid & Code Workbench (`viewer3d/simba/objectv2.ts`, `viewer3d/simba/cuboid.ts`):**
   - Click any object or NPC spawn in 3D to auto-populate a live definition from `data_osrs/simba_objects/<p>/<cx>-<cy>.json` / `data_osrs/simba_npcs/<p>/<cx>-<cy>.json` (name, ID, actions, walker coords, `size: [sx, sy, height]`, `rotations`, lit `colors`), with an option to group matching instances inside the active 2D selection.
   - Live bidirectional Pascal code editor ↔ slider controls (`SizeX/Y`, `Height`, `OffsetX/Y/Z`, `Rotation`, `Coordinates`).
   - Renders exact 3D wireframes + translucent cuboids on terrain plus an optional 2D projected MainScreen convex hull (`MM2MS`) at the active OSRS zoom/pitch.
   - Exports ready-to-paste Simba 1.4 (`TRSObjectV2`/`TRSNPCV2`) or Simba 2.0 (`TRSObject`/`TRSEntity`) snippets.
3. **ACA-Style `CTS2` Color Picker & Live Finder Preview (`viewer3d/simba/cts2.ts`):**
   - Eyedropper and drag-brush sampling from the clean pre-overlay 3D framebuffer.
   - Exact Simba `CTS2(BGR, tol, hueMod, satMod)` HSL distance matching and ACA auto-fit solver, plus 1-click "Load Dump Lit Colors".
   - Real-time Finder overlay: **green** pixels inside the active cuboid's projected bounds (true hits), **red** pixels outside (false positives), live hit count & precision %, and a 4-brightness sweep summary (`0.6 / 0.7 / 0.8 / 0.9`).
4. **Collision & Safespot / Projectile LOS Debugger (`viewer3d/simba/los.ts`):**
   - Drapes client collision bitflags (blocked tiles, directional walls, closed doors, low projectile-passable obstacles) over 3D terrain.
   - Click Player + Target tiles to draw the exact OSRS Bresenham projectile ray (green = clear, red = blocked at exact wall) and highlight melee-safe tiles around an NPC spawn.

---

## Testing Strategy

All pure Simba logic lives in headless TypeScript modules under `viewer3d/simba/` and is unit-tested via `bun test`:
- Coordinate transforms (game tile ↔ Leaflet ↔ 3D world ↔ Simba 1.4 walker coords ↔ Simba 2.0 coords)
- Exact Simba `CTS2` HSL matcher & ACA auto-fit solver
- `TRSObjectV2` / `TRSNPCV2` Pascal parser & serializer round-trips
- Cross-chunk A\* walker pathfinder
- OSRS Bresenham projectile LOS & collision flag evaluator

Visual/interactive verification runs locally via `bun dev` at `http://localhost:3000/?data=local`.

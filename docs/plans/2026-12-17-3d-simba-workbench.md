# 3D World Viewer & Simba Developer Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a lazy-loaded, vanilla-first 3D World Viewer & Simba Developer Workbench (`2D / Split / 3D`, live 2D↔3D region sync, 3D walker graph & A\* route tester, `TRSObjectV2`/`TRSNPCV2` live cuboid & Pascal code workbench, ACA `CTS2` color picker with green/red false-positive Finder preview, and 3D collision/LOS debugger) running locally first with zero impact on 2D load times.

**Architecture:** All pure Simba domain logic (`coords`, `cts2`, `objectv2`, `walker`, `los`) is built first as headless TypeScript modules under `viewer3d/simba/` with full `bun test` coverage. Next, the BSD-2-Clause non-React WebGL2 core (`src/rs` + `src/mapviewer/webgl` + worker) is vendored into `viewer3d/engine/` behind an on-demand `OpenRS2CacheAdapter` (locked to `tiles/version.json`, cached in `Cache Storage`, with optional local `./caches/<id>/` dev fallback) and bundled via `bun build` into lazy-loaded `static/js/viewer3d/`. Finally, a thin `MapSyncBus` links Leaflet (`static/js/plugins/leaflet.sync3d.js`) to the 3D scene and collapsible Simba Workbench drawer.

**Tech Stack:** Bun (runtime, bundler, `bun test`), TypeScript, WebGL2 (PicoGL), Leaflet.js, OpenRS2 Archive API + Browser `Cache Storage`.

---

## File Structure

| Action | File | Responsibility |
| --- | --- | --- |
| Create | `viewer3d/simba/coords.ts` | Exact conversions between game tile `(gx, gy, p)`, Leaflet `(lat, lng)`, 3D world `(x, y, z)`, Simba 1.4 walker coords, and Simba 2.0 coords |
| Create | `viewer3d/simba/cts2.ts` | Exact Simba `CTS2(bgr, tol, hueMod, satMod)` HSL matcher, RGB↔BGR helpers, ACA auto-fit solver, and frame pixel classifier (in-cuboid green vs out-of-cuboid red) |
| Create | `viewer3d/simba/objectv2.ts` | `TRSObjectV2`/`TRSNPCV2` data model, Pascal snippet parser, Simba 1.4 & Simba 2.0 code generator, and 3D cuboid corner/screen-hull builder |
| Create | `viewer3d/simba/walker.ts` | Cross-chunk walker graph loader & A\* pathfinder (nodes, intra-chunk edges, cross-chunk links, door flags) |
| Create | `viewer3d/simba/los.ts` | OSRS collision flag bitmasks & Bresenham projectile Line-of-Sight vs melee reachability evaluator |
| Create | `viewer3d/simba/*.test.ts` | Unit tests for all 5 pure Simba modules (`bun test`) |
| Create | `viewer3d/cache/openrs2-adapter.ts` | On-demand OpenRS2 cache group fetcher + `Cache Storage` (`orka-3d-cache-v1`) + optional local `/caches/<id>/` dev source |
| Create | `viewer3d/engine/` | Vendored non-React WebGL2 renderer & OSRS cache/scene modules (BSD-2-Clause) |
| Create | `viewer3d/presets.ts` | Vanilla OSRS default preset (Gouraud, 4 brightness levels, ~25-tile fog, roofs off, OSRS orbit + zoom `0–100`, Fixed/Resizable guide) vs Enhanced 3D toggle |
| Create | `viewer3d/overlays.ts` | WebGL line/quad/cuboid overlay renderer (2D selection walls, walker graph & doors, A\* path ribbon, cuboids, collision & LOS rays) + pre-overlay framebuffer `readPixels` hook |
| Create | `viewer3d/ui/workbench.ts` | Collapsible right-hand Simba Workbench drawer (Walker, ObjectV2/NPCV2 Pascal editor, ACA `CTS2` picker & Finder controls, Collision/LOS) |
| Create | `viewer3d/index.ts` | Lazy-loaded entry point mounting 3D canvas, camera, `MapSyncBus` bindings, and workbench UI |
| Create | `static/js/plugins/leaflet.sync3d.js` | 2D toolbar (`2D | Split | 3D`), resizable split container, live 2D player/FOV cone marker, teleport click, and live Box/Poly selection emitter |
| Create | `static/css/viewer3d.css` | Styles for split pane, viewport guide, and Simba Workbench drawer |
| Modify | `static/index.html` | Include `css/viewer3d.css` and wrap `#map` inside `#app-shell` for Split View |
| Modify | `static/js/main/main.js` | Wire `L.control.sync3d(...)` and pass `tileStamp` to `object_pins` / `simba_objects` / `simba_npcs` |
| Modify | `scripts/build-3d.ts` & `package.json` | Add `bun run build:3d` bundling `viewer3d/index.ts` + worker into `static/js/viewer3d/` |

---

### Task 1: Coordinate System Math (`viewer3d/simba/coords.ts`)

**Files:**
- Create: `viewer3d/simba/coords.ts`
- Test: `viewer3d/simba/coords.test.ts`

- [ ] **Step 1: Write failing tests in `viewer3d/simba/coords.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import {
	PLANE_X_OFFSET,
	gameTileToWalker1400,
	walker1400ToGameTile,
	objectWalkerToGameTile,
	gameTileToSimba2000,
	leafletToGameTile,
	gameTileToLeaflet
} from "./coords"

describe("coords", () => {
	test("plane 0 tile <-> Simba 1.4 walker coordinate round-trip", () => {
		const w = gameTileToWalker1400(3200, 3238, 0)
		expect(w).toEqual({ x: 8704, y: 37476, plane: 0 })
		expect(walker1400ToGameTile(w.x, w.y)).toEqual({ gx: 3200, gy: 3238, plane: 0 })
	})

	test("upper plane adds 13056 per plane to walker X and decodes back", () => {
		const w = gameTileToWalker1400(3205, 3220, 2)
		expect(w.x).toBe(3205 * 4 - 4096 + 2 * PLANE_X_OFFSET)
		expect(walker1400ToGameTile(w.x, w.y)).toEqual({ gx: 3205, gy: 3220, plane: 2 })
	})

	test("objects1400 half-tile center decodes accurately", () => {
		expect(objectWalkerToGameTile(8704, 37562)).toEqual({ gx: 3200, gy: 3217 })
		expect(objectWalkerToGameTile(8722, 37600)).toEqual({ gx: 3204.5, gy: 3207.5 })
	})

	test("Simba 2.0 uses direct OSRS tile coordinates", () => {
		expect(gameTileToSimba2000(3222, 3218, 1)).toEqual({ x: 3222, y: 3218, plane: 1 })
	})

	test("Leaflet lat/lng maps 1:1 to OSRS tile center", () => {
		const ll = gameTileToLeaflet(3222, 3218)
		expect(ll).toEqual({ lat: 3218.5, lng: 3222.5 })
		expect(leafletToGameTile(ll.lat, ll.lng)).toEqual({ gx: 3222, gy: 3218 })
	})
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test viewer3d/simba/coords.test.ts`
Expected: FAIL (`Cannot find module './coords'`)

- [ ] **Step 3: Implement `viewer3d/simba/coords.ts`**

```ts
export const PLANE_X_OFFSET = 13056
export const WALKER_ORIGIN_X = 4096
export const WALKER_ORIGIN_Y = 50428
export const OBJECT_ORIGIN_Y = 50430

export function gameTileToWalker1400(gx: number, gy: number, plane = 0) {
	return {
		x: Math.round(gx * 4 - WALKER_ORIGIN_X + plane * PLANE_X_OFFSET),
		y: Math.round(WALKER_ORIGIN_Y - gy * 4),
		plane
	}
}

export function walker1400ToGameTile(wx: number, wy: number) {
	const plane = Math.max(0, Math.min(3, Math.floor(wx / PLANE_X_OFFSET)))
	const localX = wx - plane * PLANE_X_OFFSET
	return {
		gx: (localX + WALKER_ORIGIN_X) / 4,
		gy: (WALKER_ORIGIN_Y - wy) / 4,
		plane
	}
}

export function objectWalkerToGameTile(centerX: number, centerY: number) {
	return {
		gx: (centerX + WALKER_ORIGIN_X) / 4,
		gy: (OBJECT_ORIGIN_Y - centerY) / 4
	}
}

export function gameTileToSimba2000(gx: number, gy: number, plane = 0) {
	return { x: Math.floor(gx), y: Math.floor(gy), plane }
}

export function gameTileToLeaflet(gx: number, gy: number) {
	return { lat: gy + 0.5, lng: gx + 0.5 }
}

export function leafletToGameTile(lat: number, lng: number) {
	return { gx: Math.floor(lng), gy: Math.floor(lat) }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test viewer3d/simba/coords.test.ts`
Expected: PASS (5/5 tests pass)

- [ ] **Step 5: Commit**

```bash
git add viewer3d/simba/coords.ts viewer3d/simba/coords.test.ts
git commit -m "feat: add 3D workbench coordinate conversion module"
```

---

### Task 2: Exact Simba `CTS2` Color Matcher & ACA Auto-Fit Solver (`viewer3d/simba/cts2.ts`)

**Files:**
- Create: `viewer3d/simba/cts2.ts`
- Test: `viewer3d/simba/cts2.test.ts`

- [ ] **Step 1: Write failing tests in `viewer3d/simba/cts2.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import {
	rgbToBgr,
	bgrToRgb,
	rgbToSimbaHsl,
	matchesCts2,
	fitCts2FromSamples,
	classifyFinderFrame
} from "./cts2"

describe("cts2", () => {
	test("rgbToBgr and bgrToRgb round-trip", () => {
		const bgr = rgbToBgr(0x3a, 0x7b, 0xc2)
		expect(bgr).toBe(0xc27b3a)
		expect(bgrToRgb(bgr)).toEqual([0x3a, 0x7b, 0xc2])
	})

	test("exact color matches with tol=0 and rejects distant color", () => {
		const target = rgbToBgr(120, 80, 40)
		expect(matchesCts2(120, 80, 40, { color: target, tol: 0, hueMod: 0.2, satMod: 0.2 })).toBe(true)
		expect(matchesCts2(20, 220, 220, { color: target, tol: 5, hueMod: 0.2, satMod: 0.2 })).toBe(false)
	})

	test("fitCts2FromSamples produces a CTS2 color matching every sample", () => {
		const samples: [number, number, number][] = [
			[140, 95, 50],
			[152, 104, 56],
			[128, 86, 44],
			[146, 98, 52]
		]
		const fitted = fitCts2FromSamples(samples)
		for (const [r, g, b] of samples) {
			expect(matchesCts2(r, g, b, fitted)).toBe(true)
		}
		expect(fitted.tol).toBeGreaterThanOrEqual(1)
	})

	test("classifyFinderFrame separates in-cuboid green hits from out-of-cuboid red false positives", () => {
		// 2x1 RGBA image: pixel 0 inside cuboid, pixel 1 outside cuboid, both same matching color
		const rgba = new Uint8ClampedArray([140, 95, 50, 255, 140, 95, 50, 255])
		const insideMask = new Uint8Array([1, 0])
		const cts = { color: rgbToBgr(140, 95, 50), tol: 5, hueMod: 0.2, satMod: 0.2 }
		const out = classifyFinderFrame(rgba, 2, 1, [cts], insideMask)
		expect(out.trueHits).toBe(1)
		expect(out.falsePositives).toBe(1)
		expect(out.precision).toBeCloseTo(0.5)
		// Pixel 0 green, Pixel 1 red
		expect([out.overlay[0], out.overlay[1], out.overlay[2]]).toEqual([0, 255, 80])
		expect([out.overlay[4], out.overlay[5], out.overlay[6]]).toEqual([255, 40, 40])
	})
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test viewer3d/simba/cts2.test.ts`
Expected: FAIL (`Cannot find module './cts2'`)

- [ ] **Step 3: Implement `viewer3d/simba/cts2.ts`**

```ts
export interface Cts2Color {
	color: number // BGR integer ($BBGGRR)
	tol: number
	hueMod: number
	satMod: number
}

export function rgbToBgr(r: number, g: number, b: number): number {
	return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)
}

export function bgrToRgb(bgr: number): [number, number, number] {
	return [bgr & 0xff, (bgr >> 8) & 0xff, (bgr >> 16) & 0xff]
}

/** Simba's RGB -> HSL (0..100 scale for H, S, L matching Simba CTS2). */
export function rgbToSimbaHsl(r: number, g: number, b: number): [number, number, number] {
	const rf = r / 255
	const gf = g / 255
	const bf = b / 255
	const max = Math.max(rf, gf, bf)
	const min = Math.min(rf, gf, bf)
	const d = max - min
	const l = ((max + min) * 0.5) * 100
	if (d === 0) return [0, 0, l]
	const s = (d / (1 - Math.abs(max + min - 1))) * 100
	let h = 0
	if (max === rf) h = ((gf - bf) / d) % 6
	else if (max === gf) h = (bf - rf) / d + 2
	else h = (rf - gf) / d + 4
	h = (h * 60 + 360) % 360
	return [(h / 360) * 100, s, l]
}

export function matchesCts2(r: number, g: number, b: number, c: Cts2Color): boolean {
	const [tr, tg, tb] = bgrToRgb(c.color)
	const [h1, s1, l1] = rgbToSimbaHsl(tr, tg, tb)
	const [h2, s2, l2] = rgbToSimbaHsl(r, g, b)

	const tol = Math.max(0, c.tol)
	const dl = Math.abs(l2 - l1)
	if (dl > tol) return false
	const ds = Math.abs(s2 - s1)
	if (ds > tol * c.satMod) return false
	let dh = Math.abs(h2 - h1)
	if (dh > 50) dh = 100 - dh
	return dh <= tol * c.hueMod
}

/** ACA-style best-fit CTS2(color, tol, hueMod, satMod) enclosing all sampled RGB pixels. */
export function fitCts2FromSamples(samples: [number, number, number][]): Cts2Color {
	if (samples.length === 0) return { color: 0, tol: 10, hueMod: 0.2, satMod: 0.2 }
	const hsls = samples.map(([r, g, b]) => rgbToSimbaHsl(r, g, b))

	// Circular mean for hue on [0, 100)
	let sinSum = 0
	let cosSum = 0
	let minS = Infinity,
		maxS = -Infinity,
		minL = Infinity,
		maxL = -Infinity
	let rSum = 0,
		gSum = 0,
		bSum = 0

	for (let i = 0; i < samples.length; i++) {
		const [h, s, l] = hsls[i]
		const rad = (h / 100) * Math.PI * 2
		sinSum += Math.sin(rad)
		cosSum += Math.cos(rad)
		if (s < minS) minS = s
		if (s > maxS) maxS = s
		if (l < minL) minL = l
		if (l > maxL) maxL = l
		rSum += samples[i][0]
		gSum += samples[i][1]
		bSum += samples[i][2]
	}

	const meanR = Math.round(rSum / samples.length)
	const meanG = Math.round(gSum / samples.length)
	const meanB = Math.round(bSum / samples.length)
	const centerBgr = rgbToBgr(meanR, meanG, meanB)
	const [ch, cs, cl] = rgbToSimbaHsl(meanR, meanG, meanB)

	let maxDh = 0
	let maxDs = 0
	let maxDl = 0
	for (const [h, s, l] of hsls) {
		let dh = Math.abs(h - ch)
		if (dh > 50) dh = 100 - dh
		if (dh > maxDh) maxDh = dh
		const ds = Math.abs(s - cs)
		if (ds > maxDs) maxDs = ds
		const dl = Math.abs(l - cl)
		if (dl > maxDl) maxDl = dl
	}

	const tol = Math.max(1, Math.ceil(maxDl + 0.5))
	const hueMod = Math.max(0.05, Math.round(((maxDh + 0.25) / tol) * 100) / 100)
	const satMod = Math.max(0.05, Math.round(((maxDs + 0.25) / tol) * 100) / 100)
	return { color: centerBgr, tol, hueMod, satMod }
}

export function classifyFinderFrame(
	rgba: Uint8ClampedArray,
	width: number,
	height: number,
	colors: Cts2Color[],
	insideMask: Uint8Array
) {
	const overlay = new Uint8ClampedArray(width * height * 4)
	let trueHits = 0
	let falsePositives = 0

	for (let i = 0; i < width * height; i++) {
		const o = i * 4
		const r = rgba[o]
		const g = rgba[o + 1]
		const b = rgba[o + 2]
		let matched = false
		for (let c = 0; c < colors.length; c++) {
			if (matchesCts2(r, g, b, colors[c])) {
				matched = true
				break
			}
		}
		if (!matched) continue
		if (insideMask[i]) {
			trueHits++
			overlay[o] = 0
			overlay[o + 1] = 255
			overlay[o + 2] = 80
			overlay[o + 3] = 210
		} else {
			falsePositives++
			overlay[o] = 255
			overlay[o + 1] = 40
			overlay[o + 2] = 40
			overlay[o + 3] = 210
		}
	}

	const total = trueHits + falsePositives
	return {
		overlay,
		trueHits,
		falsePositives,
		precision: total === 0 ? 1 : trueHits / total
	}
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test viewer3d/simba/cts2.test.ts`
Expected: PASS (4/4 tests pass)

- [ ] **Step 5: Commit**

```bash
git add viewer3d/simba/cts2.ts viewer3d/simba/cts2.test.ts
git commit -m "feat: add exact Simba CTS2 matcher, ACA auto-fit, and Finder classifier"
```

---

### Task 3: `TRSObjectV2` / `TRSNPCV2` Pascal Parser, Code Generator & Cuboid Builder (`viewer3d/simba/objectv2.ts`)

**Files:**
- Create: `viewer3d/simba/objectv2.ts`
- Test: `viewer3d/simba/objectv2.test.ts`

- [ ] **Step 1: Write failing tests in `viewer3d/simba/objectv2.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import { parseSimbaEntitySnippet, formatSimba1400, formatSimba2000, cuboidCornersWorld } from "./objectv2"

describe("objectv2", () => {
	test("parses TRSObjectV2 setup snippet with coordinates, size, rotations, offset, and CTS2 colors", () => {
		const snippet = `
		BankBooth.SetupEx([1, 1, 5.5], [[8704, 37562], [8708, 37562]]);
		BankBooth.Rotations := [2, 2];
		BankBooth.Offset := [0, 0, 0.5];
		BankBooth.Finder.Colors += CTS2(4418654, 12, 0.20, 0.35);
		BankBooth.UpText := ['Bank booth'];
		`
		const parsed = parseSimbaEntitySnippet(snippet)
		expect(parsed.varName).toBe("BankBooth")
		expect(parsed.size).toEqual([1, 1, 5.5])
		expect(parsed.coordinates).toEqual([
			[8704, 37562],
			[8708, 37562]
		])
		expect(parsed.rotations).toEqual([2, 2])
		expect(parsed.offset).toEqual([0, 0, 0.5])
		expect(parsed.colors).toEqual([{ color: 4418654, tol: 12, hueMod: 0.2, satMod: 0.35 }])
		expect(parsed.upText).toEqual(["Bank booth"])
	})

	test("formatSimba1400 round-trips through parseSimbaEntitySnippet", () => {
		const def = {
			kind: "object" as const,
			varName: "OakTree",
			size: [2, 2, 7] as [number, number, number],
			coordinates: [[8720, 37402]] as [number, number][],
			rotations: [0],
			offset: [0, 0, 0] as [number, number, number],
			colors: [{ color: 6330758, tol: 10, hueMod: 0.15, satMod: 0.25 }],
			upText: ["Oak"]
		}
		const code = formatSimba1400(def)
		const reparsed = parseSimbaEntitySnippet(code)
		expect(reparsed.size).toEqual(def.size)
		expect(reparsed.coordinates).toEqual(def.coordinates)
		expect(reparsed.colors).toEqual(def.colors)
	})

	test("formatSimba2000 outputs OSRS tile coordinates", () => {
		const code = formatSimba2000({
			kind: "object",
			varName: "BankBooth",
			size: [1, 1, 5],
			coordinates: [[8704, 37562]],
			rotations: [0],
			offset: [0, 0, 0],
			colors: [],
			upText: ["Bank booth"]
		})
		expect(code).toContain("[3200, 3217]")
	})

	test("cuboidCornersWorld returns 8 corners rotated by orientation", () => {
		const corners = cuboidCornersWorld(3200, 3217, 0, [2, 1, 4], 1, [0, 0, 0])
		expect(corners.length).toBe(8)
		// Rotation 1 swaps sizeX(2) and sizeY(1)
		const xs = corners.map((c) => c[0])
		const zs = corners.map((c) => c[2])
		expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(1)
		expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2)
	})
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test viewer3d/simba/objectv2.test.ts`
Expected: FAIL (`Cannot find module './objectv2'`)

- [ ] **Step 3: Implement `viewer3d/simba/objectv2.ts`**

```ts
import { objectWalkerToGameTile, walker1400ToGameTile } from "./coords"
import type { Cts2Color } from "./cts2"

export interface SimbaEntityDef {
	kind: "object" | "npc"
	varName: string
	size: [number, number, number] // [sizeX, sizeY, height in tiles]
	coordinates: [number, number][] // Simba 1.4 walker coords
	rotations: number[]
	offset: [number, number, number]
	colors: Cts2Color[]
	upText: string[]
}

export function parseSimbaEntitySnippet(code: string): SimbaEntityDef {
	const nameMatch = code.match(/(\w+)\.(?:SetupEx|Setup|Coordinates|Size|Finder)/i)
	const varName = nameMatch ? nameMatch[1] : "Obj"
	const kind: "object" | "npc" = /npc/i.test(varName) ? "npc" : "object"

	let size: [number, number, number] = [1, 1, 4]
	const setupEx = code.match(/SetupEx\s*\(\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]\s*,\s*\[([\s\S]*?)\]\s*\)/i)
	if (setupEx) {
		size = [Number(setupEx[1]), Number(setupEx[2]), Number(setupEx[3])]
	} else {
		const sizeAssign = code.match(/\.Size\s*:=\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/i)
		if (sizeAssign) size = [Number(sizeAssign[1]), Number(sizeAssign[2]), Number(sizeAssign[3])]
	}

	const coordsSource = setupEx ? setupEx[4] : (code.match(/\.Coordinates\s*:=\s*\[([\s\S]*?)\]\s*;/i)?.[1] ?? "")
	const coordinates: [number, number][] = []
	for (const m of coordsSource.matchAll(/\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/g)) {
		coordinates.push([Number(m[1]), Number(m[2])])
	}

	const rotations: number[] = []
	const rotMatch = code.match(/\.Rotations\s*:=\s*\[([^\]]*)\]/i)
	if (rotMatch) {
		for (const n of rotMatch[1].matchAll(/[-\d.]+/g)) rotations.push(Number(n[0]))
	}

	let offset: [number, number, number] = [0, 0, 0]
	const offMatch = code.match(/\.Offset\s*:=\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/i)
	if (offMatch) offset = [Number(offMatch[1]), Number(offMatch[2]), Number(offMatch[3])]

	const colors: Cts2Color[] = []
	for (const m of code.matchAll(/CTS2\s*\(\s*(\$?[0-9a-fA-F]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/gi)) {
		const raw = m[1]
		const color = raw.startsWith("$") ? parseInt(raw.slice(1), 16) : Number(raw)
		colors.push({ color, tol: Number(m[2]), hueMod: Number(m[3]), satMod: Number(m[4]) })
	}

	const upText: string[] = []
	const utMatch = code.match(/\.UpText\s*:=\s*\[([^\]]*)\]/i)
	if (utMatch) {
		for (const s of utMatch[1].matchAll(/'([^']*)'/g)) upText.push(s[1])
	}

	return { kind, varName, size, coordinates, rotations, offset, colors, upText }
}

export function formatSimba1400(def: SimbaEntityDef): string {
	const coords = def.coordinates.map(([x, y]) => `[${x}, ${y}]`).join(", ")
	const lines = [
		`${def.varName}.SetupEx([${def.size[0]}, ${def.size[1]}, ${def.size[2]}], [${coords}]);`
	]
	if (def.rotations.some((r) => r !== 0)) {
		lines.push(`${def.varName}.Rotations := [${def.rotations.join(", ")}];`)
	}
	if (def.offset.some((o) => o !== 0)) {
		lines.push(`${def.varName}.Offset := [${def.offset[0]}, ${def.offset[1]}, ${def.offset[2]}];`)
	}
	if (def.upText.length > 0) {
		lines.push(`${def.varName}.UpText := [${def.upText.map((t) => `'${t.replace(/'/g, "''")}'`).join(", ")}];`)
	}
	for (const c of def.colors) {
		lines.push(`${def.varName}.Finder.Colors += CTS2(${c.color}, ${c.tol}, ${c.hueMod.toFixed(2)}, ${c.satMod.toFixed(2)});`)
	}
	return lines.join("\n")
}

export function formatSimba2000(def: SimbaEntityDef): string {
	const tiles = def.coordinates.map(([x, y]) => {
		const t = def.kind === "object" ? objectWalkerToGameTile(x, y) : walker1400ToGameTile(x, y)
		return `[${Math.round(t.gx)}, ${Math.round(t.gy)}]`
	})
	const lines = [
		`// Simba 2.0 coordinates (tile space)`,
		`${def.varName}.Setup([${def.size[0]}, ${def.size[1]}, ${def.size[2]}], [${tiles.join(", ")}]);`
	]
	if (def.upText.length > 0) {
		lines.push(`${def.varName}.UpText := [${def.upText.map((t) => `'${t.replace(/'/g, "''")}'`).join(", ")}];`)
	}
	for (const c of def.colors) {
		lines.push(`${def.varName}.Finder.Colors += [${c.color}, ${c.tol}, EColorSpace.HSL, [${c.hueMod.toFixed(2)}, ${c.satMod.toFixed(2)}]];`)
	}
	return lines.join("\n")
}

/** Returns 8 [x, yHeight, z] world corners for a Simba cuboid anchored at terrain height `baseY`. */
export function cuboidCornersWorld(
	centerTileX: number,
	centerTileZ: number,
	baseY: number,
	size: [number, number, number],
	rotation: number,
	offset: [number, number, number]
): [number, number, number][] {
	const swapped = rotation === 1 || rotation === 3
	const halfX = (swapped ? size[1] : size[0]) / 2
	const halfZ = (swapped ? size[0] : size[1]) / 2
	const cx = centerTileX + offset[0]
	const cz = centerTileZ + offset[1]
	const y0 = baseY + offset[2]
	const y1 = y0 + size[2]

	return [
		[cx - halfX, y0, cz - halfZ],
		[cx + halfX, y0, cz - halfZ],
		[cx + halfX, y0, cz + halfZ],
		[cx - halfX, y0, cz + halfZ],
		[cx - halfX, y1, cz - halfZ],
		[cx + halfX, y1, cz - halfZ],
		[cx + halfX, y1, cz + halfZ],
		[cx - halfX, y1, cz + halfZ]
	]
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test viewer3d/simba/objectv2.test.ts`
Expected: PASS (4/4 tests pass)

- [ ] **Step 5: Commit**

```bash
git add viewer3d/simba/objectv2.ts viewer3d/simba/objectv2.test.ts
git commit -m "feat: add TRSObjectV2/TRSNPCV2 parser, code generator, and cuboid geometry"
```

---

### Task 4: Cross-Chunk A\* Walker Pathfinder (`viewer3d/simba/walker.ts`)

**Files:**
- Create: `viewer3d/simba/walker.ts`
- Test: `viewer3d/simba/walker.test.ts`

- [ ] **Step 1: Write failing tests in `viewer3d/simba/walker.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import { WalkerGraphIndex } from "./walker"

describe("WalkerGraphIndex", () => {
	test("finds shortest path across chunk border links and reports traversed doors", () => {
		const graph = new WalkerGraphIndex()
		graph.addChunk(0, "50-50", {
			nodes: [
				[8700, 37500],
				[8740, 37500]
			],
			edges: [[0, 1]],
			links: [[1, 8780, 37500]],
			doors: [[8740, 37500]]
		})
		graph.addChunk(0, "51-50", {
			nodes: [
				[8780, 37500],
				[8820, 37500]
			],
			edges: [[0, 1]],
			links: [[0, 8740, 37500]]
		})

		const route = graph.findPath(0, [8702, 37501], [8818, 37499])
		expect(route.found).toBe(true)
		expect(route.points).toEqual([
			[8700, 37500],
			[8740, 37500],
			[8780, 37500],
			[8820, 37500]
		])
		expect(route.doors).toEqual([[8740, 37500]])
	})

	test("returns found=false for disconnected islands", () => {
		const graph = new WalkerGraphIndex()
		graph.addChunk(0, "50-50", {
			nodes: [
				[8700, 37500],
				[8900, 37500]
			],
			edges: []
		})
		const route = graph.findPath(0, [8700, 37500], [8900, 37500])
		expect(route.found).toBe(false)
		expect(route.points).toEqual([])
	})
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test viewer3d/simba/walker.test.ts`
Expected: FAIL (`Cannot find module './walker'`)

- [ ] **Step 3: Implement `viewer3d/simba/walker.ts`**

```ts
export interface GraphChunkJson {
	nodes: [number, number][]
	edges: [number, number][]
	links?: [number, number, number][]
	doors?: [number, number][]
}

export interface WalkerRouteResult {
	found: boolean
	points: [number, number][]
	doors: [number, number][]
	distance: number
}

const keyOf = (plane: number, x: number, y: number) => `${plane}:${x},${y}`

export class WalkerGraphIndex {
	private nodes = new Map<string, { plane: number; x: number; y: number }>()
	private adj = new Map<string, Set<string>>()
	private doors = new Set<string>()
	private loadedChunks = new Set<string>()

	hasChunk(plane: number, chunkName: string): boolean {
		return this.loadedChunks.has(`${plane}/${chunkName}`)
	}

	addChunk(plane: number, chunkName: string, data: GraphChunkJson): void {
		const tag = `${plane}/${chunkName}`
		if (this.loadedChunks.has(tag)) return
		this.loadedChunks.add(tag)

		const keys = data.nodes.map(([x, y]) => {
			const k = keyOf(plane, x, y)
			this.nodes.set(k, { plane, x, y })
			if (!this.adj.has(k)) this.adj.set(k, new Set())
			return k
		})

		for (const [a, b] of data.edges ?? []) {
			const ka = keys[a]
			const kb = keys[b]
			if (!ka || !kb) continue
			this.adj.get(ka)!.add(kb)
			this.adj.get(kb)!.add(ka)
		}

		for (const [a, tx, ty] of data.links ?? []) {
			const ka = keys[a]
			if (!ka) continue
			const kb = keyOf(plane, tx, ty)
			if (!this.nodes.has(kb)) this.nodes.set(kb, { plane, x: tx, y: ty })
			if (!this.adj.has(kb)) this.adj.set(kb, new Set())
			this.adj.get(ka)!.add(kb)
			this.adj.get(kb)!.add(ka)
		}

		for (const [dx, dy] of data.doors ?? []) {
			this.doors.add(keyOf(plane, dx, dy))
		}
	}

	nearestNode(plane: number, x: number, y: number): string | null {
		let bestKey: string | null = null
		let bestDist = Infinity
		for (const [k, n] of this.nodes) {
			if (n.plane !== plane) continue
			const d = Math.hypot(n.x - x, n.y - y)
			if (d < bestDist) {
				bestDist = d
				bestKey = k
			}
		}
		return bestKey
	}

	findPath(plane: number, start: [number, number], goal: [number, number]): WalkerRouteResult {
		const startKey = this.nearestNode(plane, start[0], start[1])
		const goalKey = this.nearestNode(plane, goal[0], goal[1])
		if (!startKey || !goalKey) return { found: false, points: [], doors: [], distance: 0 }

		const goalNode = this.nodes.get(goalKey)!
		const gScore = new Map<string, number>([[startKey, 0]])
		const fScore = new Map<string, number>([
			[startKey, Math.hypot(this.nodes.get(startKey)!.x - goalNode.x, this.nodes.get(startKey)!.y - goalNode.y)]
		])
		const cameFrom = new Map<string, string>()
		const open = new Set<string>([startKey])
		const closed = new Set<string>()

		while (open.size > 0) {
			let current: string | null = null
			let bestF = Infinity
			for (const k of open) {
				const f = fScore.get(k) ?? Infinity
				if (f < bestF) {
					bestF = f
					current = k
				}
			}
			if (!current) break
			if (current === goalKey) {
				const points: [number, number][] = []
				const doors: [number, number][] = []
				let cur: string | undefined = current
				while (cur) {
					const n = this.nodes.get(cur)!
					points.push([n.x, n.y])
					if (this.doors.has(cur)) doors.push([n.x, n.y])
					cur = cameFrom.get(cur)
				}
				points.reverse()
				doors.reverse()
				return { found: true, points, doors, distance: gScore.get(goalKey) ?? 0 }
			}

			open.delete(current)
			closed.add(current)
			const cn = this.nodes.get(current)!
			const cg = gScore.get(current) ?? Infinity

			for (const nb of this.adj.get(current) ?? []) {
				if (closed.has(nb)) continue
				const nn = this.nodes.get(nb)
				if (!nn) continue
				const tentative = cg + Math.hypot(nn.x - cn.x, nn.y - cn.y)
				if (tentative < (gScore.get(nb) ?? Infinity)) {
					cameFrom.set(nb, current)
					gScore.set(nb, tentative)
					fScore.set(nb, tentative + Math.hypot(nn.x - goalNode.x, nn.y - goalNode.y))
					open.add(nb)
				}
			}
		}

		return { found: false, points: [], doors: [], distance: 0 }
	}
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test viewer3d/simba/walker.test.ts`
Expected: PASS (2/2 tests pass)

- [ ] **Step 5: Commit**

```bash
git add viewer3d/simba/walker.ts viewer3d/simba/walker.test.ts
git commit -m "feat: add cross-chunk A* walker pathfinder for 3D route testing"
```

---

### Task 5: OSRS Collision Flags & Projectile Line-of-Sight Debugger (`viewer3d/simba/los.ts`)

**Files:**
- Create: `viewer3d/simba/los.ts`
- Test: `viewer3d/simba/los.test.ts`

- [ ] **Step 1: Write failing tests in `viewer3d/simba/los.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import { CollisionFlag, checkProjectileLos } from "./los"

describe("los", () => {
	test("clear line across empty tiles succeeds", () => {
		const flags = () => 0
		const res = checkProjectileLos(3200, 3200, 3205, 3202, flags)
		expect(res.clear).toBe(true)
		expect(res.blockedAt).toBeNull()
	})

	test("low obstacle blocks movement but allows projectile LOS", () => {
		const flags = (x: number, y: number) => (x === 3202 && y === 3200 ? CollisionFlag.OBJECT : 0)
		const res = checkProjectileLos(3200, 3200, 3204, 3200, flags)
		expect(res.clear).toBe(true)
	})

	test("full wall/pillar blocks projectile LOS at exact tile", () => {
		const flags = (x: number, y: number) => (x === 3202 && y === 3200 ? CollisionFlag.OBJECT_PROJECTILE_BLOCKER : 0)
		const res = checkProjectileLos(3200, 3200, 3204, 3200, flags)
		expect(res.clear).toBe(false)
		expect(res.blockedAt).toEqual([3202, 3200])
	})
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test viewer3d/simba/los.test.ts`
Expected: FAIL (`Cannot find module './los'`)

- [ ] **Step 3: Implement `viewer3d/simba/los.ts`**

```ts
/** Standard OSRS collision bitflags (matching the game client & RuneLite). */
export const CollisionFlag = {
	WALL_NORTH: 0x2,
	WALL_EAST: 0x8,
	WALL_SOUTH: 0x20,
	WALL_WEST: 0x80,
	OBJECT: 0x100,
	WALL_NORTH_PROJECTILE: 0x400,
	WALL_EAST_PROJECTILE: 0x1000,
	WALL_SOUTH_PROJECTILE: 0x4000,
	WALL_WEST_PROJECTILE: 0x10000,
	OBJECT_PROJECTILE_BLOCKER: 0x20000,
	FLOOR_DECORATION: 0x40000,
	FLOOR: 0x200000
} as const

export interface LosResult {
	clear: boolean
	tiles: [number, number][]
	blockedAt: [number, number] | null
}

/** OSRS fixed-point raycast checking projectile-blocking walls and full objects. */
export function checkProjectileLos(
	x0: number,
	y0: number,
	x1: number,
	y1: number,
	getFlags: (x: number, y: number) => number
): LosResult {
	const tiles: [number, number][] = [[x0, y0]]
	if (x0 === x1 && y0 === y1) return { clear: true, tiles, blockedAt: null }

	const dx = x1 - x0
	const dy = y1 - y0
	const steps = Math.max(Math.abs(dx), Math.abs(dy))
	let prevX = x0
	let prevY = y0

	for (let s = 1; s <= steps; s++) {
		const nx = Math.round(x0 + (dx * s) / steps)
		const ny = Math.round(y0 + (dy * s) / steps)
		const stepX = Math.sign(nx - prevX)
		const stepY = Math.sign(ny - prevY)

		const prevF = getFlags(prevX, prevY)
		const nextF = getFlags(nx, ny)

		const wallBlocked =
			(stepX > 0 && ((prevF & CollisionFlag.WALL_EAST_PROJECTILE) !== 0 || (nextF & CollisionFlag.WALL_WEST_PROJECTILE) !== 0)) ||
			(stepX < 0 && ((prevF & CollisionFlag.WALL_WEST_PROJECTILE) !== 0 || (nextF & CollisionFlag.WALL_EAST_PROJECTILE) !== 0)) ||
			(stepY > 0 && ((prevF & CollisionFlag.WALL_NORTH_PROJECTILE) !== 0 || (nextF & CollisionFlag.WALL_SOUTH_PROJECTILE) !== 0)) ||
			(stepY < 0 && ((prevF & CollisionFlag.WALL_SOUTH_PROJECTILE) !== 0 || (nextF & CollisionFlag.WALL_NORTH_PROJECTILE) !== 0))

		const objBlocked = s < steps && (nextF & CollisionFlag.OBJECT_PROJECTILE_BLOCKER) !== 0

		tiles.push([nx, ny])
		if (wallBlocked || objBlocked) {
			return { clear: false, tiles, blockedAt: [nx, ny] }
		}
		prevX = nx
		prevY = ny
	}

	return { clear: true, tiles, blockedAt: null }
}
```

- [ ] **Step 4: Run all Simba unit tests**

Run: `bun test viewer3d/simba/`
Expected: PASS (all 18 tests across 5 files pass)

- [ ] **Step 5: Commit**

```bash
git add viewer3d/simba/los.ts viewer3d/simba/los.test.ts
git commit -m "feat: add OSRS collision flag definitions and projectile LOS evaluator"
```

---

### Task 6: Vendor `rs-map-viewer` WebGL2 Core & On-Demand `OpenRS2CacheAdapter`

**Files:**
- Create: `viewer3d/engine/` (vendored BSD-2-Clause `src/rs/` + `src/mapviewer/webgl/` + `src/mapviewer/Camera.ts`, `Frustum.ts`, `MapManager.ts`, `worker/`, plus `LICENSE.rs-map-viewer`)
- Create: `viewer3d/cache/openrs2-adapter.ts`
- Create: `viewer3d/cache/openrs2-adapter.test.ts`
- Create: `scripts/build-3d.ts`
- Modify: `package.json`

- [ ] **Step 1: Add engine runtime dependencies (`picogl`, `gl-matrix`, `pako`, `bzip2`, `denque`, `java-random`) to `package.json` and vendor the non-React core into `viewer3d/engine/`**

Run:
```bash
bun add picogl gl-matrix pako denque java-random
```
Copy `LICENSE` as `viewer3d/engine/LICENSE.rs-map-viewer` and vendor only `src/rs/`, `src/mapviewer/{Camera,Frustum,InputManager,MapManager,MapViewer,MapViewerRenderer}.ts`, `src/mapviewer/buffer/`, `src/mapviewer/webgl/`, and `src/mapviewer/worker/` (omitting all React/JSX/leva/router files).

- [ ] **Step 2: Write failing test for `OpenRS2CacheAdapter` URL & Cache Storage lookup in `viewer3d/cache/openrs2-adapter.test.ts`**

```ts
import { describe, expect, test } from "bun:test"
import { openrs2GroupUrl, openrs2KeysUrl } from "./openrs2-adapter"

describe("openrs2-adapter", () => {
	test("formats OpenRS2 group and XTEA key URLs for a cache id", () => {
		expect(openrs2GroupUrl("2807", 5, 1234)).toBe(
			"https://archive.openrs2.org/caches/runescape/2807/archives/5/groups/1234.dat"
		)
		expect(openrs2KeysUrl("2807")).toBe("https://archive.openrs2.org/caches/runescape/2807/keys.json")
	})
})
```

- [ ] **Step 3: Implement `viewer3d/cache/openrs2-adapter.ts` and `scripts/build-3d.ts`**

`viewer3d/cache/openrs2-adapter.ts`:
```ts
export const ARCHIVE_BASE = "https://archive.openrs2.org"
export const CACHE_STORAGE_NAME = "orka-3d-cache-v1"

export function openrs2GroupUrl(cacheId: string | number, index: number, group: number): string {
	return `${ARCHIVE_BASE}/caches/runescape/${cacheId}/archives/${index}/groups/${group}.dat`
}

export function openrs2KeysUrl(cacheId: string | number): string {
	return `${ARCHIVE_BASE}/caches/runescape/${cacheId}/keys.json`
}

export class OpenRS2CacheAdapter {
	private inflight = new Map<string, Promise<Uint8Array | null>>()
	private storagePromise: Promise<Cache | null>

	constructor(
		public readonly cacheId: string,
		private readonly localBaseUrl: string | null = null
	) {
		this.storagePromise = typeof caches !== "undefined" ? caches.open(CACHE_STORAGE_NAME).catch(() => null) : Promise.resolve(null)
	}

	async fetchXteas(): Promise<Map<number, number[]>> {
		const url = this.localBaseUrl ? `${this.localBaseUrl}/keys.json` : openrs2KeysUrl(this.cacheId)
		const res = await fetch(url)
		if (!res.ok) return new Map()
		const entries: { mapsquare: number; key: number[] }[] = await res.json()
		const map = new Map<number, number[]>()
		for (const e of entries) map.set(e.mapsquare, e.key)
		return map
	}

	async fetchGroup(index: number, group: number): Promise<Uint8Array | null> {
		const url = this.localBaseUrl
			? `${this.localBaseUrl}/archives/${index}/groups/${group}.dat`
			: openrs2GroupUrl(this.cacheId, index, group)

		const pending = this.inflight.get(url)
		if (pending) return pending

		const task = (async () => {
			const storage = await this.storagePromise
			if (storage) {
				const cached = await storage.match(url)
				if (cached) return new Uint8Array(await cached.arrayBuffer())
			}
			const res = await fetch(url)
			if (res.status === 404) return null
			if (!res.ok) throw new Error(`Cache fetch failed (${res.status}): ${url}`)
			const clone = res.clone()
			const bytes = new Uint8Array(await res.arrayBuffer())
			if (storage) storage.put(url, clone).catch(() => {})
			return bytes
		})().finally(() => this.inflight.delete(url))

		this.inflight.set(url, task)
		return task
	}
}
```

`scripts/build-3d.ts`:
```ts
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

const OUT = join(import.meta.dir, "..", "static", "js", "viewer3d")
await mkdir(OUT, { recursive: true })

const result = await Bun.build({
	entrypoints: [join(import.meta.dir, "..", "viewer3d", "index.ts")],
	outdir: OUT,
	target: "browser",
	format: "esm",
	splitting: true,
	minify: process.env.NODE_ENV === "production"
})

if (!result.success) {
	for (const log of result.logs) console.error(log)
	process.exit(1)
}
console.log(`Built 3D viewer bundle in ${OUT} (${result.outputs.length} files)`)
```

Add `"build:3d": "bun scripts/build-3d.ts"` to `package.json` and run `build:3d` before copying inside `scripts/build-web.ts`.

- [ ] **Step 4: Run tests and verify `bun run build:3d` succeeds**

Run: `bun test viewer3d/ && bun run build:3d`
Expected: PASS and `Built 3D viewer bundle in .../static/js/viewer3d`

- [ ] **Step 5: Commit**

```bash
git add package.json bun.lock scripts/build-3d.ts viewer3d/engine/ viewer3d/cache/
git commit -m "feat: add vendored WebGL2 OSRS engine core and on-demand OpenRS2 adapter"
```

---

### Task 7: Vanilla OSRS vs Enhanced 3D Presets, Split/Fullscreen Layout & Live 2D↔3D Sync

**Files:**
- Create: `viewer3d/presets.ts`
- Create: `viewer3d/overlays.ts`
- Create: `viewer3d/index.ts`
- Create: `static/js/plugins/leaflet.sync3d.js`
- Create: `static/css/viewer3d.css`
- Modify: `static/index.html`
- Modify: `static/js/main/main.js`

- [ ] **Step 1: Create `viewer3d/presets.ts` defining Vanilla OSRS (default) and Enhanced 3D presets**

```ts
export type RenderPresetId = "vanilla" | "enhanced"
export type ViewportGuide = "none" | "fixed-classic" | "resizable"

export interface RenderPreset {
	id: RenderPresetId
	label: string
	drawDistance: number
	skybox: boolean
	fogColor: [number, number, number]
	hideRoofs: boolean
	brightness: 0.6 | 0.7 | 0.8 | 0.9
	cameraMode: "orbit" | "freecam"
	osrsZoom: number // 0..100 matching Options.GetZoomLevel()
	viewportGuide: ViewportGuide
}

export const PRESETS: Record<RenderPresetId, RenderPreset> = {
	vanilla: {
		id: "vanilla",
		label: "Vanilla OSRS",
		drawDistance: 25,
		skybox: false,
		fogColor: [0, 0, 0],
		hideRoofs: true,
		brightness: 0.8,
		cameraMode: "orbit",
		osrsZoom: 50,
		viewportGuide: "none"
	},
	enhanced: {
		id: "enhanced",
		label: "Enhanced 3D",
		drawDistance: 90,
		skybox: true,
		fogColor: [0.58, 0.72, 0.86],
		hideRoofs: false,
		brightness: 0.8,
		cameraMode: "freecam",
		osrsZoom: 50,
		viewportGuide: "none"
	}
}

/** Converts OSRS Options.GetZoomLevel() (0..100) to camera orbit radius in tiles. */
export function osrsZoomToOrbitDistance(zoom: number): number {
	const clamped = Math.max(0, Math.min(100, zoom))
	return 24 - (clamped / 100) * 18
}
```

- [ ] **Step 2: Create `static/js/plugins/leaflet.sync3d.js` and `static/css/viewer3d.css`**

Implement:
- Top-bar `2D | Split | 3D` segmented toggle persisted to `?view=2d|split|3d`.
- Resizable split container (`#app-shell` hosting `#map` on left, drag handle, `#viewer3d-pane` on right) calling `map.invalidateSize()` during drag.
- Lazy dynamic `import("../viewer3d/index.js")` only on first entry into `split` or `3d` mode.
- Shared `MapSyncBus` (`EventTarget`) emitting:
  - `player-move`: updates a 2D player circle + directional FOV wedge marker on Leaflet.
  - `teleport-3d`: double-click on 2D teleports 3D camera/player to `(gx, gy, plane)`.
  - `area-selection`: forwards live `map._areaSelection` Box/Polygon vertices & interior/border tiles to `viewer3d/overlays.ts`.
  - `plane-change`: bidirectional plane (`0..3`) sync.

- [ ] **Step 3: Wire `viewer3d/overlays.ts` and `viewer3d/index.ts` for live terrain-draped Box/Poly walls, click-to-walk, WASD, orbit/free-fly, and clean pre-overlay FBO `readPixels`**

- [ ] **Step 4: Build & smoke-test locally with `bun run build:3d && bun dev`**

Run: `bun run build:3d`
Open `http://localhost:3000/?data=local&view=split` and verify:
- 2D loads immediately with zero 3D fetch when `?view=2d`.
- Switching to `Split` streams the ~5×5 Lumbridge regions in Vanilla OSRS mode (roofs hidden, orbit camera, zoom slider).
- Toggling `Enhanced 3D` enables skybox, long draw distance, and free-fly.
- Dragging the 2D `MAP` Box/Poly updates glowing 3D terrain walls live; walking in 3D moves the 2D player cone.

- [ ] **Step 5: Commit**

```bash
git add viewer3d/presets.ts viewer3d/overlays.ts viewer3d/index.ts static/js/plugins/leaflet.sync3d.js static/css/viewer3d.css static/index.html static/js/main/main.js
git commit -m "feat: add lazy-loaded 3D viewer, Vanilla/Enhanced presets, and live 2D-3D sync"
```

---

### Task 8: Simba 3D Workbench UI & Live Overlays (Walker/A\*, ObjectV2/NPCV2, ACA `CTS2`, Collision/LOS)

**Files:**
- Create: `viewer3d/ui/workbench.ts`
- Modify: `viewer3d/overlays.ts`
- Modify: `viewer3d/index.ts`
- Modify: `static/css/viewer3d.css`

- [ ] **Step 1: Build the collapsible right-hand Simba Workbench drawer (`viewer3d/ui/workbench.ts`) with 4 tabs + `Simba 1.4 / 2.0` switch**

Tabs:
1. **Walker & Routes:** toggle 3D walker nodes/edges/doors (fetching visible `data_osrs/graphs/<p>/<cx>-<cy>.json?v=<cache>` into `WalkerGraphIndex`), `Pick Start` / `Pick End` A\* route tester, `Walk Route` animation, and 1-click copy `TPointArray`.
2. **ObjectV2 / NPCV2:** click any object or NPC in 3D (picking + fetching `data_osrs/simba_objects/<p>/<cx>-<cy>.json` / `simba_npcs/...`) to auto-populate; live bidirectional Pascal `<textarea>` ↔ `SizeX/Y`, `Height`, `OffsetX/Y/Z`, `Rotation` sliders; toggle 3D cuboids + 2D MainScreen projected convex hull (`MM2MS`); 1-click copy Simba 1.4 or Simba 2.0 code.
3. **ACA `CTS2` Color Finder:** eyedropper/brush sampling on clean pre-overlay 3D framebuffer → `fitCts2FromSamples()`, `Load Dump Lit Colors` button, multi-color list with tol/hueMod/satMod sliders, live green (in-cuboid) vs red (out-of-cuboid) overlay canvas + hit count & precision %, and 4-brightness sweep (`0.6 / 0.7 / 0.8 / 0.9`).
4. **Collision & LOS:** toggle 3D collision walls/doors/low obstacles, click Player + Target to draw Bresenham projectile LOS ray (`checkProjectileLos`) in green/red and highlight melee-safe tiles around selected NPCs.

- [ ] **Step 2: Wire all 4 overlay render passes into `viewer3d/overlays.ts` and `viewer3d/index.ts`**

Ensure `readPixels` for ACA `CTS2` sampling and Finder classification ALWAYS reads the clean WebGL scene buffer *before* `overlays.ts` renders cuboids, walker nodes, or selection walls, then composites the green/red Finder overlay cleanly on top.

- [ ] **Step 3: Run full test suite & production shell build check**

Run:
```bash
bun test
bun run build:3d
bun run build:web
```
Expected:
- All `bun test` suites pass.
- `dist/` builds cleanly with lazy-loaded `dist/js/viewer3d/` well under Cloudflare Workers' 25 MB per-file limit.

- [ ] **Step 4: Local end-to-end visual verification at `http://localhost:3000/?data=local&view=split`**

Verify at Lumbridge Bank, Varrock West Bank, and GE:
- Walker nodes, cross-chunk links, red doors, and A\* route render cleanly on terrain.
- Clicking a Bank booth fills `TRSObjectV2`, draws its cuboid, and projects `MM2MS`.
- Sampling pixels computes `CTS2(...)` and shows live green/red Finder hits across all 4 brightness levels.
- LOS ray passes over fences/counters and blocks on solid walls.

- [ ] **Step 5: Commit**

```bash
git add viewer3d/ui/workbench.ts viewer3d/overlays.ts viewer3d/index.ts static/css/viewer3d.css
git commit -m "feat: add 3D Simba workbench for walker routes, ObjectV2 cuboids, CTS2 picker, and LOS"
```

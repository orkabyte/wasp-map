import type { AreaSelectionPayload, Vec2 } from "../overlays"
import {
	OBJECT_ORIGIN_Y,
	PLANE_X_OFFSET,
	SIMBA2_PLANE_X_OFFSET,
	WALKER_ORIGIN_X
} from "./coords"
import {
	formatOsrsBox,
	formatOsrsCircle,
	formatOsrsRegionSummary,
	formatOsrsTile,
	formatOsrsTileList,
	type CoordMode,
	type OsrsExportFormat
} from "./osrs-format"

export interface ComputedAreaTiles {
	/** Integer OSRS tiles `[gx, gy]` completely inside the selection (included in Simba `Coords`). */
	included: Vec2[]
	/** Integer OSRS tiles `[gx, gy]` partially intersected by polygon edges (excluded from `Coords`). */
	excluded: Vec2[]
	/** True if the selection exceeded `maxTiles` and tile enumeration was skipped. */
	truncated: boolean
}

export interface FormattedAreaSnippets {
	chunk14: string
	chunk20: string
	box?: string
	circle?: string
	center: string
	radiusPx?: number
	radiusTiles?: number
	vertices: string
	coords: string
	includedCount: number
	excludedCount: number
	truncated: boolean
}

/** Generates ordered perimeter vertices approximating a circle in tile coordinates. */
export function circlePerimeterVertices(
	cx: number,
	cy: number,
	radiusTiles: number,
	segments = 48
): Vec2[] {
	const r = Math.max(0.25, radiusTiles)
	const n = Math.max(12, segments)
	const out: Vec2[] = []
	for (let i = 0; i < n; i++) {
		const angle = (i / n) * Math.PI * 2
		out.push([cx + Math.cos(angle) * r, cy + Math.sin(angle) * r])
	}
	return out
}

export function pointInPolygon2D(x: number, y: number, vertices: Vec2[]): boolean {
	let inside = false
	for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
		const xi = vertices[i][0]
		const yi = vertices[i][1]
		const xj = vertices[j][0]
		const yj = vertices[j][1]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
			inside = !inside
		}
	}
	return inside
}

/**
 * Computes the exact included & excluded partial-border tiles for a Box or Polygon selection,
 * matching 2D `leaflet.rect.js` (`computeTilesInPolygon`: all 16 `4x4` sub-pixels inside = included,
 * `1..15` sub-pixels inside = excluded border tile).
 */
export function computeAreaTiles(
	sel: Pick<AreaSelectionPayload, "mode" | "vertices" | "bounds" | "center" | "radiusTiles">,
	maxTiles = 2500
): ComputedAreaTiles {
	const included: Vec2[] = []
	const excluded: Vec2[] = []

	if (sel.mode === "box") {
		const bMinX = Math.min(sel.bounds.minX, sel.bounds.maxX)
		const bMaxX = Math.max(sel.bounds.minX, sel.bounds.maxX)
		const bMinY = Math.min(sel.bounds.minY, sel.bounds.maxY)
		const bMaxY = Math.max(sel.bounds.minY, sel.bounds.maxY)
		const startX = Math.floor(bMinX)
		const endX = Math.ceil(bMaxX)
		const startY = Math.floor(bMinY)
		const endY = Math.ceil(bMaxY)
		const spanX = Math.max(0, endX - startX)
		const spanY = Math.max(0, endY - startY)
		if (spanX * spanY > maxTiles) {
			return { included, excluded, truncated: true }
		}
		const isExactTiles =
			bMinX === startX && bMaxX === endX && bMinY === startY && bMaxY === endY
		for (let gy = startY; gy < endY; gy++) {
			for (let gx = startX; gx < endX; gx++) {
				if (isExactTiles) {
					included.push([gx, gy])
					continue
				}
				let count = 0
				for (let sy = 0; sy < 4; sy++) {
					const py = gy + (sy + 0.5) / 4
					if (py < bMinY || py > bMaxY) continue
					for (let sx = 0; sx < 4; sx++) {
						const px = gx + (sx + 0.5) / 4
						if (px >= bMinX && px <= bMaxX) {
							count++
						}
					}
				}
				if (count === 16) {
					included.push([gx, gy])
				} else if (count > 0) {
					excluded.push([gx, gy])
				}
			}
		}
		return { included, excluded, truncated: false }
	}

	if (sel.mode === "circle") {
		const cx = sel.center ? sel.center[0] : (sel.bounds.minX + sel.bounds.maxX) * 0.5
		const cy = sel.center ? sel.center[1] : (sel.bounds.minY + sel.bounds.maxY) * 0.5
		const r =
			typeof sel.radiusTiles === "number"
				? sel.radiusTiles
				: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
		if (r <= 0) return { included, excluded, truncated: false }

		const startX = Math.floor(cx - r)
		const endX = Math.ceil(cx + r)
		const startY = Math.floor(cy - r)
		const endY = Math.ceil(cy + r)
		const total = Math.max(0, endX - startX) * Math.max(0, endY - startY)
		if (total > maxTiles) {
			return { included, excluded, truncated: true }
		}

		const r2 = r * r
		for (let gy = startY; gy < endY; gy++) {
			for (let gx = startX; gx < endX; gx++) {
				let count = 0
				for (let sy = 0; sy < 4; sy++) {
					const dy = gy + (sy + 0.5) / 4 - cy
					const dy2 = dy * dy
					for (let sx = 0; sx < 4; sx++) {
						const dx = gx + (sx + 0.5) / 4 - cx
						if (dx * dx + dy2 <= r2) {
							count++
						}
					}
				}
				if (count === 16) {
					included.push([gx, gy])
				} else if (count > 0) {
					excluded.push([gx, gy])
				}
			}
		}
		return { included, excluded, truncated: false }
	}

	const verts = sel.vertices
	if (verts.length < 3) {
		return { included, excluded, truncated: false }
	}

	let minX = Infinity
	let maxX = -Infinity
	let minY = Infinity
	let maxY = -Infinity
	for (const [vx, vy] of verts) {
		if (vx < minX) minX = vx
		if (vx > maxX) maxX = vx
		if (vy < minY) minY = vy
		if (vy > maxY) maxY = vy
	}

	const startX = Math.floor(minX)
	const endX = Math.ceil(maxX)
	const startY = Math.floor(minY)
	const endY = Math.ceil(maxY)
	const total = Math.max(0, endX - startX) * Math.max(0, endY - startY)
	if (total > maxTiles) {
		return { included, excluded, truncated: true }
	}

	for (let gy = startY; gy < endY; gy++) {
		for (let gx = startX; gx < endX; gx++) {
			let count = 0
			for (let sy = 0; sy < 4; sy++) {
				const py = gy + (sy + 0.5) / 4
				for (let sx = 0; sx < 4; sx++) {
					const px = gx + (sx + 0.5) / 4
					if (pointInPolygon2D(px, py, verts)) {
						count++
					}
				}
			}
			if (count === 16) {
				included.push([gx, gy])
			} else if (count > 0) {
				excluded.push([gx, gy])
			}
		}
	}

	return { included, excluded, truncated: false }
}

/** Returns true if a tile-space point `(gx, gy)` lies inside a finalized Box, Polygon, or Circle selection. */
export function pointInAreaSelection(
	gx: number,
	gy: number,
	sel: Pick<AreaSelectionPayload, "mode" | "vertices" | "bounds" | "center" | "radiusTiles">
): boolean {
	if (sel.mode === "circle") {
		const cx = sel.center ? sel.center[0] : (sel.bounds.minX + sel.bounds.maxX) * 0.5
		const cy = sel.center ? sel.center[1] : (sel.bounds.minY + sel.bounds.maxY) * 0.5
		const r =
			typeof sel.radiusTiles === "number"
				? sel.radiusTiles
				: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
		return (gx - cx) ** 2 + (gy - cy) ** 2 <= r * r
	}
	if (
		gx < sel.bounds.minX ||
		gx > sel.bounds.maxX ||
		gy < sel.bounds.minY ||
		gy > sel.bounds.maxY
	) {
		return false
	}
	if (sel.mode === "box") return true
	if (sel.vertices.length < 3) return false
	return pointInPolygon2D(gx, gy, sel.vertices)
}

/** Computes the visual centroid `[gx, gy]` for placing the 3D area move handle. */
export function areaSelectionCentroid(
	sel: Pick<AreaSelectionPayload, "mode" | "vertices" | "bounds" | "center">
): Vec2 {
	if (sel.mode === "circle" && sel.center) {
		return [sel.center[0], sel.center[1]]
	}
	if (sel.mode === "box" || sel.vertices.length < 3) {
		return [(sel.bounds.minX + sel.bounds.maxX) * 0.5, (sel.bounds.minY + sel.bounds.maxY) * 0.5]
	}
	let area2 = 0
	let cx = 0
	let cy = 0
	const v = sel.vertices
	for (let i = 0; i < v.length; i++) {
		const [x0, y0] = v[i]
		const [x1, y1] = v[(i + 1) % v.length]
		const cross = x0 * y1 - x1 * y0
		area2 += cross
		cx += (x0 + x1) * cross
		cy += (y0 + y1) * cross
	}
	if (Math.abs(area2) > 1e-6) {
		return [cx / (3 * area2), cy / (3 * area2)]
	}
	let sx = 0
	let sy = 0
	for (const [x, y] of v) {
		sx += x
		sy += y
	}
	return [sx / v.length, sy / v.length]
}

/** Projects a 2D point `(px, py)` onto segment `A -> B` and returns closest point + squared distance. */
export function closestPointOnSegment2D(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number
): { x: number; y: number; distSq: number; t: number } {
	const dx = bx - ax
	const dy = by - ay
	const len2 = dx * dx + dy * dy
	if (len2 < 1e-9) {
		return { x: ax, y: ay, distSq: (px - ax) ** 2 + (py - ay) ** 2, t: 0 }
	}
	const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
	const x = ax + t * dx
	const y = ay + t * dy
	return { x, y, distSq: (px - x) ** 2 + (py - y) ** 2, t }
}

/** Formats Simba 1.4 / 2.0 / native OSRS `Chunk`/`Region`, `Box`, `Vertices`, and `Coords` snippets matching 2D `leaflet.rect.js`. */
export function formatAreaSnippets(
	sel: AreaSelectionPayload,
	simbaVersion: CoordMode,
	osrsFormat: OsrsExportFormat = "plain"
): FormattedAreaSnippets {
	const plane = sel.plane | 0
	if (simbaVersion === "osrs") {
		const [centGx, centGy] = areaSelectionCentroid(sel)
		const center = formatOsrsTile(centGx, centGy, plane, osrsFormat)
		const regionSummary = formatOsrsRegionSummary(sel.bounds, plane)

		let box: string | undefined
		let circle: string | undefined
		let radiusPx: number | undefined
		let radiusTiles: number | undefined
		let vertices: string
		if (sel.mode === "box") {
			const tx1 = Math.floor(sel.bounds.minX)
			const tx2 = Math.max(tx1, Math.ceil(sel.bounds.maxX) - 1)
			const ty1 = Math.floor(sel.bounds.minY)
			const ty2 = Math.max(ty1, Math.ceil(sel.bounds.maxY) - 1)
			box = formatOsrsBox(tx1, ty1, tx2, ty2, plane, osrsFormat)
			vertices = formatOsrsTileList(
				[
					[tx1, ty2],
					[tx2, ty2],
					[tx2, ty1],
					[tx1, ty1]
				],
				plane,
				osrsFormat
			)
		} else if (sel.mode === "circle") {
			radiusTiles =
				typeof sel.radiusTiles === "number"
					? sel.radiusTiles
					: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
			radiusPx = Math.max(1, Math.round(radiusTiles * 4))
			circle = formatOsrsCircle(Math.floor(centGx), Math.floor(centGy), Math.max(1, Math.round(radiusTiles)), plane, osrsFormat)
			vertices = formatOsrsTileList(
				sel.vertices.map(([vx, vy]) => [Math.floor(vx), Math.floor(vy)]),
				plane,
				osrsFormat
			)
		} else {
			vertices = formatOsrsTileList(
				sel.vertices.map(([vx, vy]) => [Math.floor(vx), Math.floor(vy)]),
				plane,
				osrsFormat
			)
		}

		const tiles = computeAreaTiles(sel, 50_000)
		let coords: string
		if (tiles.truncated) {
			coords = "Area too large (>50,000 tiles)"
		} else {
			const sorted = tiles.included
				.slice()
				.sort((a, b) => b[1] - a[1] || a[0] - b[0])
			coords = formatOsrsTileList(sorted, plane, osrsFormat)
		}

		return {
			chunk14: regionSummary,
			chunk20: regionSummary,
			box,
			circle,
			radiusPx,
			radiusTiles,
			center,
			vertices,
			coords,
			includedCount: tiles.included.length,
			excludedCount: tiles.excluded.length,
			truncated: tiles.truncated
		}
	}

	const xOff = simbaVersion === "2.0" ? SIMBA2_PLANE_X_OFFSET * plane : PLANE_X_OFFSET * plane
	const originX = simbaVersion === "2.0" ? 0 : WALKER_ORIGIN_X
	const toGlobal = (gx: number, gy: number): [number, number] => [
		Math.round(gx * 4 - originX + xOff),
		Math.round(OBJECT_ORIGIN_Y - gy * 4)
	]

	const chunkX1 = (Math.floor(sel.bounds.minX) >> 6) - 1
	const chunkY1 = (Math.floor(sel.bounds.maxY) >> 6) + 1
	const chunkX2 = (Math.floor(sel.bounds.maxX) >> 6) + 1
	const chunkY2 = (Math.floor(sel.bounds.minY) >> 6) - 1

	const chunk14 = `Map.SetupChunk(Chunk([${chunkX1}, ${chunkY1}, ${chunkX2}, ${chunkY2}], ${plane}));`
	const chunk20 = `Map.Setup([Chunk(Box(${chunkX1}, ${chunkY1}, ${chunkX2}, ${chunkY2}), ${plane})]);`

	const [centGx, centGy] = areaSelectionCentroid(sel)
	const [centX, centY] = toGlobal(centGx, centGy)
	const center = `[${centX}, ${centY}]`

	let box: string | undefined
	let circle: string | undefined
	let radiusPx: number | undefined
	let radiusTiles: number | undefined
	let vertices: string
	if (sel.mode === "box") {
		const [x1, y1] = toGlobal(sel.bounds.minX, sel.bounds.maxY)
		const [x2, y2] = toGlobal(sel.bounds.maxX, sel.bounds.minY)
		box = `Box(${x1}, ${y1}, ${x2}, ${y2})`
		vertices = `[[${x1}, ${y1}], [${x2}, ${y1}], [${x2}, ${y2}], [${x1}, ${y2}]]`
	} else if (sel.mode === "circle") {
		radiusTiles =
			typeof sel.radiusTiles === "number"
				? sel.radiusTiles
				: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
		radiusPx = Math.max(1, Math.round(radiusTiles * 4))
		circle =
			simbaVersion === "2.0"
				? `TCircle.Create(${centX}, ${centY}, ${radiusPx})`
				: `[${centX}, ${centY}, ${radiusPx}]`
		const gv = sel.vertices.map(([vx, vy]) => {
			const [x, y] = toGlobal(vx, vy)
			return `[${x}, ${y}]`
		})
		vertices = `[${gv.join(", ")}]`
	} else {
		const gv = sel.vertices.map(([vx, vy]) => {
			const [x, y] = toGlobal(vx, vy)
			return `[${x}, ${y}]`
		})
		vertices = `[${gv.join(", ")}]`
	}

	const tiles = computeAreaTiles(sel, 50_000)
	let coords: string
	if (tiles.truncated) {
		coords = "Area too large (>50,000 tiles)"
	} else {
		// Sort north-to-south (ascending Simba Y), then west-to-east (ascending Simba X) to match 2D
		const pts = tiles.included
			.map(([gx, gy]) => toGlobal(gx, gy))
			.sort((a, b) => a[1] - b[1] || a[0] - b[0])
		coords = `[${pts.map(([x, y]) => `[${x}, ${y}]`).join(", ")}]`
	}

	return {
		chunk14,
		chunk20,
		box,
		circle,
		center,
		radiusPx,
		radiusTiles,
		vertices,
		coords,
		includedCount: tiles.included.length,
		excludedCount: tiles.excluded.length,
		truncated: tiles.truncated
	}
}

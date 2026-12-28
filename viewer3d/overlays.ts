import type { Osrs3DViewer, OverlayHookContext } from "./engine/facade"
import { areaSelectionCentroid, circlePerimeterVertices, computeAreaTiles } from "./simba/area"
import { OBJECT_ORIGIN_Y, PLANE_X_OFFSET, WALKER_ORIGIN_X, WALKER_ORIGIN_Y } from "./simba/coords"
import { CollisionFlag, isTileWalkableBlocked } from "./simba/collision"
import {
	DEFAULT_NPC_RADIUS_PX,
	cuboidCornersWorld,
	type SimbaEntityDef
} from "./simba/objectv2"

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]
export type RgbaColor = [number, number, number, number]

export interface AreaSelectionPayload {
	mode: "box" | "poly" | "circle"
	plane: number
	/** Ordered perimeter vertices in OSRS tile coordinates `[gx, gy]`. */
	vertices: Vec2[]
	bounds: { minX: number; minY: number; maxX: number; maxY: number }
	/** Circle center `[gx, gy]` in OSRS tile coordinates (when `mode === "circle"`). */
	center?: Vec2
	/** Circle radius in OSRS tiles (when `mode === "circle"`; 1 tile = 4 walker px). */
	radiusTiles?: number
	/** True while the user is actively drawing a box, polygon, or circle. */
	inProgress?: boolean
	/** False while drawing an unclosed polygon polyline (defaults to true). */
	closed?: boolean
	/** True when Area Selection's "Walkable only" filter is enabled. */
	walkableOnly?: boolean
}

export type AreaEditHover =
	| { kind: "vertex"; index: number }
	| { kind: "edge"; edgeIndex: number; gx: number; gy: number }
	| { kind: "center" }
	| { kind: "radius" }
	| null

export interface WalkerOverlayData {
	visible: boolean
	plane: number
	nodes: Vec2[]
	edges: [Vec2, Vec2][]
	links: [Vec2, Vec2][]
	doors: Vec2[]
	route: Vec2[]
	routeStart: Vec2 | null
	routeEnd: Vec2 | null
}

export interface CollisionOverlayData {
	showCollision: boolean
	plane: number
	radius: number
}

export interface TransportOverlayMarker {
	x: number
	y: number
	p: number
	kind: "t" | "a" | "n" | "h"
	isHub: boolean
}

export interface ProjectedCuboidMask {
	hulls: Vec2[][]
	insideMask: Uint8Array
	collarMask: Uint8Array
	width: number
	height: number
}

export interface HoverTileData {
	gx: number
	gy: number
	plane: number
}

export interface HoverCuboidData {
	kind: "object" | "npc"
	gx: number
	gy: number
	plane: number
	size: [number, number, number]
	rotation: number
	offset?: [number, number, number]
}

export interface LiveNpcCuboidData {
	coordIndex: number
	cx: number
	cz: number
	plane: number
	size: [number, number, number]
	offset?: [number, number, number]
}

/**
 * Computes the world-space center `[cx, cz]` of a LOC or NPC whose SW corner sits on tile `(gx, gy)`.
 * Rotations 1 and 3 swap `sizeX` and `sizeY` to match OSRS object footprint orientation.
 */
export function hoverCuboidCenter(
	gx: number,
	gy: number,
	size: [number, number, number],
	rotation: number
): Vec2 {
	const swapped = rotation === 1 || rotation === 3
	const effX = Math.max(0.25, swapped ? size[1] : size[0])
	const effY = Math.max(0.25, swapped ? size[0] : size[1])
	return [gx + effX * 0.5, gy + effY * 0.5]
}

const VERT_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec4 a_color;
uniform mat4 u_viewProj;
out vec4 v_color;
void main() {
	v_color = a_color;
	gl_Position = u_viewProj * vec4(a_pos, 1.0);
}
`

const FRAG_SHADER = `#version 300 es
precision highp float;
in vec4 v_color;
out vec4 outColor;
void main() {
	outColor = v_color;
}
`

const FLOATS_PER_VERTEX = 7 // x, y, z, r, g, b, a
const CUBOID_EDGES: [number, number][] = [
	[0, 1],
	[1, 2],
	[2, 3],
	[3, 0],
	[4, 5],
	[5, 6],
	[6, 7],
	[7, 4],
	[0, 4],
	[1, 5],
	[2, 6],
	[3, 7]
]
const CUBOID_FACES: [number, number, number, number][] = [
	[0, 1, 2, 3],
	[4, 5, 6, 7],
	[0, 1, 5, 4],
	[1, 2, 6, 5],
	[2, 3, 7, 6],
	[3, 0, 4, 7]
]

/** Decodes a Simba entity coordinate (with or without plane X offset) to OSRS tile coordinates. */
export function entityCoordToGameTile(
	kind: "object" | "npc",
	wx: number,
	wy: number
): { gx: number; gy: number; plane: number } {
	const plane = wx >= PLANE_X_OFFSET ? Math.min(3, Math.floor(wx / PLANE_X_OFFSET)) : 0
	const localX = wx - plane * PLANE_X_OFFSET
	const originY = kind === "object" ? OBJECT_ORIGIN_Y : WALKER_ORIGIN_Y
	return {
		gx: (localX + WALKER_ORIGIN_X) / 4,
		gy: (originY - wy) / 4,
		plane
	}
}

/**
 * Converts a Simba entity coordinate into 3D WebGL world tile-center space (`+0.5` in X/Z),
 * matching `hoverCuboidCenter` where tile `(gx, gy)` spans `[gx, gx + 1] × [gy, gy + 1]`.
 */
export function entityCoordToWorldCenter(
	kind: "object" | "npc",
	wx: number,
	wy: number
): { gx: number; gy: number; plane: number } {
	const tile = entityCoordToGameTile(kind, wx, wy)
	return {
		gx: tile.gx + 0.5,
		gy: tile.gy + 0.5,
		plane: tile.plane
	}
}

/**
 * Projects a Y-up world point `[gx, yUp, gy]` into top-down pixel coordinates `[sx, sy, ndcZ]`.
 * Returns `null` if the point lies behind or on the camera near clip plane (`w <= 0`).
 */
export function projectWorldToScreen(
	pt: Vec3,
	viewProj: Float32Array | ArrayLike<number>,
	width: number,
	height: number
): Vec3 | null {
	const x = pt[0]
	const y = pt[1]
	const z = pt[2]
	const cx = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12]
	const cy = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13]
	const cz = viewProj[2] * x + viewProj[6] * y + viewProj[10] * z + viewProj[14]
	const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15]
	if (cw <= 1e-5) return null

	const invW = 1 / cw
	const ndcX = cx * invW
	const ndcY = cy * invW
	const ndcZ = cz * invW
	const sx = (ndcX * 0.5 + 0.5) * width
	const sy = (0.5 - ndcY * 0.5) * height
	return [sx, sy, ndcZ]
}

/** Computes the 2D counter-clockwise convex hull using Andrew's monotone chain algorithm. */
export function convexHull2D(points: Vec2[]): Vec2[] {
	if (points.length <= 1) return points.map((p) => [p[0], p[1]])

	const sorted: Vec2[] = points
		.map((p): Vec2 => [p[0], p[1]])
		.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]))

	// Deduplicate coincident points
	const unique: Vec2[] = []
	for (const p of sorted) {
		const last = unique[unique.length - 1]
		if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[1] - p[1]) > 1e-6) {
			unique.push(p)
		}
	}
	if (unique.length <= 2) return unique

	const cross = (o: Vec2, a: Vec2, b: Vec2) =>
		(a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

	const lower: Vec2[] = []
	for (const p of unique) {
		while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
			lower.pop()
		}
		lower.push(p)
	}

	const upper: Vec2[] = []
	for (let i = unique.length - 1; i >= 0; i--) {
		const p = unique[i]
		while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
			upper.pop()
		}
		upper.push(p)
	}

	lower.pop()
	upper.pop()
	return lower.concat(upper)
}

/** Rasterizes one or more 2D screen-space polygons into a binary mask (`1` = inside, `0` = outside). */
export function rasterizePolygonsToMask(
	polygons: Vec2[][],
	width: number,
	height: number
): Uint8Array {
	const w = Math.max(0, width | 0)
	const h = Math.max(0, height | 0)
	const mask = new Uint8Array(w * h)
	if (w === 0 || h === 0) return mask

	const intersections: number[] = []

	for (const poly of polygons) {
		const n = poly.length
		if (n < 3) continue

		let minY = Infinity
		let maxY = -Infinity
		for (let i = 0; i < n; i++) {
			const py = poly[i][1]
			if (py < minY) minY = py
			if (py > maxY) maxY = py
		}

		const yStart = Math.max(0, Math.floor(minY))
		const yEnd = Math.min(h - 1, Math.ceil(maxY))
		if (yStart > yEnd) continue

		for (let y = yStart; y <= yEnd; y++) {
			const scanY = y + 0.5
			intersections.length = 0

			for (let i = 0, j = n - 1; i < n; j = i++) {
				const yi = poly[i][1]
				const yj = poly[j][1]
				if ((yi <= scanY && yj > scanY) || (yj <= scanY && yi > scanY)) {
					const t = (scanY - yi) / (yj - yi)
					intersections.push(poly[i][0] + t * (poly[j][0] - poly[i][0]))
				}
			}

			if (intersections.length < 2) continue
			intersections.sort((a, b) => a - b)

			const rowOffset = y * w
			for (let k = 0; k + 1 < intersections.length; k += 2) {
				const xStart = Math.max(0, Math.ceil(intersections[k] - 0.5))
				const xEnd = Math.min(w - 1, Math.floor(intersections[k + 1] - 0.5))
				for (let x = xStart; x <= xEnd; x++) {
					mask[rowOffset + x] = 1
				}
			}
		}
	}

	return mask
}

/**
 * Expands a 2D convex polygon outward by `padPx` pixels along each edge's outward normal,
 * producing an approximate Minkowski sum suitable for local cuboid-collar precision checks.
 */
export function expandConvexPolygon(poly: Vec2[], padPx: number): Vec2[] {
	const n = poly.length
	if (n < 3 || padPx <= 0) return poly.map((p) => [p[0], p[1]])

	// Signed area tells us winding so outward normals always point away from the polygon interior
	let signedArea = 0
	for (let i = 0; i < n; i++) {
		const [x1, y1] = poly[i]
		const [x2, y2] = poly[(i + 1) % n]
		signedArea += x1 * y2 - x2 * y1
	}
	const sign = signedArea >= 0 ? 1 : -1

	const expanded: Vec2[] = []
	for (let i = 0; i < n; i++) {
		const prev = poly[(i - 1 + n) % n]
		const curr = poly[i]
		const next = poly[(i + 1) % n]

		const e1x = curr[0] - prev[0]
		const e1y = curr[1] - prev[1]
		const l1 = Math.hypot(e1x, e1y) || 1
		const n1x = (sign * e1y) / l1
		const n1y = (-sign * e1x) / l1

		const e2x = next[0] - curr[0]
		const e2y = next[1] - curr[1]
		const l2 = Math.hypot(e2x, e2y) || 1
		const n2x = (sign * e2y) / l2
		const n2y = (-sign * e2x) / l2

		// Push two bevelled points per vertex (prevents extreme miter spikes on thin cuboids)
		expanded.push([curr[0] + n1x * padPx, curr[1] + n1y * padPx])
		expanded.push([curr[0] + n2x * padPx, curr[1] + n2y * padPx])
	}

	return convexHull2D(expanded)
}

/**
 * Rasterizes a local ~`collarPx` pixel ring around each projected cuboid hull, excluding pixels
 * that lie inside `insideMask`.
 */
export function computeCuboidCollarMask(
	hulls: Vec2[][],
	insideMask: Uint8Array,
	width: number,
	height: number,
	collarPx = 48
): Uint8Array {
	const expanded = hulls.map((h) => expandConvexPolygon(h, collarPx))
	const collar = rasterizePolygonsToMask(expanded, width, height)
	for (let i = 0; i < collar.length; i++) {
		if (insideMask[i]) collar[i] = 0
	}
	return collar
}

/**
 * Projects all coordinates of the active `SimbaEntityDef` list through the 3D camera into 2D
 * MainScreen convex hulls (`MM2MS`), rasterizes a pixel-exact `insideMask` and local `collarMask`,
 * and optionally draws hull outlines onto a 2D overlay canvas.
 */
export function projectCuboidsToScreenMask(
	defs: SimbaEntityDef[],
	viewer: Pick<Osrs3DViewer, "getCameraState" | "getTileHeight">,
	overlayCanvas?: HTMLCanvasElement | null,
	drawHulls = true,
	resolveWorldCenter?: (
		def: SimbaEntityDef,
		coordIdx: number
	) => { gx: number; gy: number; plane: number } | null,
	includeCollar = true
): ProjectedCuboidMask {
	const cam = viewer.getCameraState()
	const width = cam.width
	const height = cam.height
	const hulls: Vec2[][] = []

	for (const def of defs) {
		for (let i = 0; i < def.coordinates.length; i++) {
			const [wx, wy] = def.coordinates[i]
			const tile =
				resolveWorldCenter?.(def, i) ?? entityCoordToWorldCenter(def.kind, wx, wy)
			const baseY = viewer.getTileHeight(tile.gx, tile.gy, tile.plane)
			const rot = def.rotations[i] ?? def.rotations[0] ?? 0
			const corners = cuboidCornersWorld(tile.gx, tile.gy, baseY, def.size, rot, def.offset)

			const projected: Vec2[] = []
			for (const c of corners) {
				const p = projectWorldToScreen(c, cam.viewProjMatrix, width, height)
				if (p && p[2] >= -1.2 && p[2] <= 1.2) {
					projected.push([p[0], p[1]])
				}
			}

			if (projected.length >= 3) {
				const hull = convexHull2D(projected)
				if (hull.length >= 3) {
					// Skip hulls completely outside screen bounds
					let anyIn = false
					let minX = Infinity,
						maxX = -Infinity,
						minY = Infinity,
						maxY = -Infinity
					for (const [hx, hy] of hull) {
						if (hx < minX) minX = hx
						if (hx > maxX) maxX = hx
						if (hy < minY) minY = hy
						if (hy > maxY) maxY = hy
					}
					if (maxX >= 0 && minX <= width && maxY >= 0 && minY <= height) {
						anyIn = true
					}
					if (anyIn) hulls.push(hull)
				}
			}
		}
	}

	const insideMask = rasterizePolygonsToMask(hulls, width, height)
	const collarMask = includeCollar
		? computeCuboidCollarMask(hulls, insideMask, width, height, 48)
		: new Uint8Array(0)

	if (overlayCanvas && drawHulls) {
		if (overlayCanvas.width !== width || overlayCanvas.height !== height) {
			overlayCanvas.width = width
			overlayCanvas.height = height
		}
		const ctx = overlayCanvas.getContext("2d")
		if (ctx) {
			ctx.save()
			ctx.strokeStyle = "rgba(0, 224, 255, 0.92)"
			ctx.fillStyle = "rgba(0, 224, 255, 0.08)"
			ctx.lineWidth = Math.max(1.5, Math.round(width / 700))
			ctx.setLineDash([6, 4])
			for (const hull of hulls) {
				if (hull.length < 3) continue
				ctx.beginPath()
				ctx.moveTo(hull[0][0], hull[0][1])
				for (let i = 1; i < hull.length; i++) {
					ctx.lineTo(hull[i][0], hull[i][1])
				}
				ctx.closePath()
				ctx.fill()
				ctx.stroke()
			}
			ctx.restore()
		}
	}

	return { hulls, insideMask, collarMask, width, height }
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
	const shader = gl.createShader(type)
	if (!shader) throw new Error("Failed to allocate WebGL shader")
	gl.shaderSource(shader, src)
	gl.compileShader(shader)
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const info = gl.getShaderInfoLog(shader) ?? "Unknown shader error"
		gl.deleteShader(shader)
		throw new Error(`Overlay shader compile failed: ${info}`)
	}
	return shader
}

/**
 * WebGL2 line and translucent quad overlay renderer invoked inside `Osrs3DViewer.setOverlayHook`.
 * Uses separate static and dynamic-hover GPU buffers with dirty-flag caching so static overlays
 * avoid rebuilding vertex buffers every frame while hover highlights update instantaneously.
 */
export class OverlayRenderer {
	private gl: WebGL2RenderingContext | null = null
	private program: WebGLProgram | null = null
	private uViewProj: WebGLUniformLocation | null = null

	// Cached static geometry buffers (area selection, walker, cuboids, collision/LOS)
	private staticTriVao: WebGLVertexArrayObject | null = null
	private staticTriVbo: WebGLBuffer | null = null
	private staticTriCount = 0
	private staticLineVao: WebGLVertexArrayObject | null = null
	private staticLineVbo: WebGLBuffer | null = null
	private staticLineCount = 0
	private staticDirty = true
	private lastStaticPlane = -1
	private lastCollisionTileX = Number.NaN
	private lastCollisionTileY = Number.NaN

	// Cached dynamic hover geometry buffers (2D/3D tile hover & Object Mode hover cuboid)
	private hoverTriVao: WebGLVertexArrayObject | null = null
	private hoverTriVbo: WebGLBuffer | null = null
	private hoverTriCount = 0
	private hoverLineVao: WebGLVertexArrayObject | null = null
	private hoverLineVbo: WebGLBuffer | null = null
	private hoverLineCount = 0
	private hoverDirty = true
	private lastHoverPlane = -1

	private readonly lineVerts: number[] = []
	private readonly triVerts: number[] = []

	// Build counters for testing & diagnostics
	staticBuildCount = 0
	hoverBuildCount = 0

	// Overlay state
	areaSelection: AreaSelectionPayload | null = null
	private _showAreaSelection = true
	private _showAreaTiles = true
	areaEditHover: AreaEditHover = null

	walker: WalkerOverlayData = {
		visible: false,
		plane: 0,
		nodes: [],
		edges: [],
		links: [],
		doors: [],
		route: [],
		routeStart: null,
		routeEnd: null
	}

	cuboids: SimbaEntityDef[] = []
	private _showCuboids = true

	collision: CollisionOverlayData = {
		showCollision: false,
		plane: 0,
		radius: 16
	}

	transportsVisible = false
	transportMarkers: TransportOverlayMarker[] = []

	hoverTile: HoverTileData | null = null
	hoverCuboid: HoverCuboidData | null = null
	pinnedTile: HoverTileData | null = null
	arrivalTile: HoverTileData | null = null
	selectedEntityCuboid: HoverCuboidData | null = null
	liveNpcCuboids: LiveNpcCuboidData[] = []

	get showAreaSelection(): boolean {
		return this._showAreaSelection
	}

	set showAreaSelection(val: boolean) {
		if (this._showAreaSelection !== val) {
			this._showAreaSelection = val
			this.staticDirty = true
			if (this.areaEditHover !== null) {
				this.hoverDirty = true
			}
		}
	}

	get showAreaTiles(): boolean {
		return this._showAreaTiles
	}

	set showAreaTiles(val: boolean) {
		this.setShowAreaTiles(val)
	}

	setShowAreaTiles(show: boolean): void {
		if (this._showAreaTiles !== show) {
			this._showAreaTiles = show
			this.staticDirty = true
		}
	}

	setTransportsOverlay(visible: boolean, markers?: TransportOverlayMarker[]): void {
		let changed = this.transportsVisible !== visible
		this.transportsVisible = visible
		if (markers !== undefined) {
			if (markers.length !== this.transportMarkers.length) {
				changed = true
			} else {
				for (let i = 0; i < markers.length; i++) {
					const a = markers[i]
					const b = this.transportMarkers[i]
					if (a.x !== b.x || a.y !== b.y || a.p !== b.p || a.kind !== b.kind || a.isHub !== b.isHub) {
						changed = true
						break
					}
				}
			}
			this.transportMarkers = markers
		}
		if (changed) this.staticDirty = true
	}

	setAreaEditHover(hover: AreaEditHover): void {
		const prev = this.areaEditHover
		if (prev === null && hover === null) return
		if (prev && hover && prev.kind === hover.kind) {
			if (prev.kind === "center" || prev.kind === "radius") return
			if (prev.kind === "vertex" && hover.kind === "vertex" && prev.index === hover.index) {
				return
			}
			if (
				prev.kind === "edge" &&
				hover.kind === "edge" &&
				prev.edgeIndex === hover.edgeIndex &&
				prev.gx === hover.gx &&
				prev.gy === hover.gy
			) {
				return
			}
		}
		this.areaEditHover = hover ? { ...hover } : null
		this.hoverDirty = true
	}

	get showCuboids(): boolean {
		return this._showCuboids
	}

	set showCuboids(val: boolean) {
		if (this._showCuboids !== val) {
			this._showCuboids = val
			this.staticDirty = true
			if (this.liveNpcCuboids.length > 0) {
				this.hoverDirty = true
			}
		}
	}

	setAreaSelection(selection: AreaSelectionPayload | null): void {
		this.areaSelection = selection
		this.staticDirty = true
	}

	setWalkerOverlay(partial: Partial<WalkerOverlayData>): void {
		this.walker = { ...this.walker, ...partial }
		this.staticDirty = true
	}

	setCuboids(defs: SimbaEntityDef[]): void {
		this.cuboids = defs
		this.staticDirty = true
	}

	setCollisionOverlay(partial: Partial<CollisionOverlayData>): void {
		this.collision = { ...this.collision, ...partial }
		this.staticDirty = true
	}

	setHoverTile(tile: HoverTileData | null): void {
		const prev = this.hoverTile
		if (prev === null && tile === null) return
		if (prev && tile && prev.gx === tile.gx && prev.gy === tile.gy && prev.plane === tile.plane) {
			return
		}
		this.hoverTile = tile ? { gx: tile.gx, gy: tile.gy, plane: tile.plane } : null
		this.hoverDirty = true
	}

	setHoverCuboid(cuboid: HoverCuboidData | null): void {
		const prev = this.hoverCuboid
		if (prev === null && cuboid === null) return
		if (
			prev &&
			cuboid &&
			prev.kind === cuboid.kind &&
			prev.gx === cuboid.gx &&
			prev.gy === cuboid.gy &&
			prev.plane === cuboid.plane &&
			prev.rotation === cuboid.rotation &&
			prev.size[0] === cuboid.size[0] &&
			prev.size[1] === cuboid.size[1] &&
			prev.size[2] === cuboid.size[2] &&
			(prev.offset?.[0] ?? 0) === (cuboid.offset?.[0] ?? 0) &&
			(prev.offset?.[1] ?? 0) === (cuboid.offset?.[1] ?? 0) &&
			(prev.offset?.[2] ?? 0) === (cuboid.offset?.[2] ?? 0)
		) {
			return
		}
		this.hoverCuboid = cuboid
			? {
					kind: cuboid.kind,
					gx: cuboid.gx,
					gy: cuboid.gy,
					plane: cuboid.plane,
					size: [cuboid.size[0], cuboid.size[1], cuboid.size[2]],
					rotation: cuboid.rotation,
					offset: cuboid.offset ? [cuboid.offset[0], cuboid.offset[1], cuboid.offset[2]] : undefined
				}
			: null
		this.hoverDirty = true
	}

	setPinnedTile(tile: HoverTileData | null): void {
		const prev = this.pinnedTile
		if (prev === null && tile === null) return
		if (prev && tile && prev.gx === tile.gx && prev.gy === tile.gy && prev.plane === tile.plane) {
			return
		}
		this.pinnedTile = tile ? { gx: tile.gx, gy: tile.gy, plane: tile.plane } : null
		this.hoverDirty = true
	}

	setArrivalTile(tile: HoverTileData | null): void {
		const prev = this.arrivalTile
		if (prev === null && tile === null) return
		if (prev && tile && prev.gx === tile.gx && prev.gy === tile.gy && prev.plane === tile.plane) {
			return
		}
		this.arrivalTile = tile ? { gx: tile.gx, gy: tile.gy, plane: tile.plane } : null
		this.hoverDirty = true
	}

	setSelectedEntityCuboid(cuboid: HoverCuboidData | null): void {
		const prev = this.selectedEntityCuboid
		if (prev === null && cuboid === null) return
		if (
			prev &&
			cuboid &&
			prev.kind === cuboid.kind &&
			prev.gx === cuboid.gx &&
			prev.gy === cuboid.gy &&
			prev.plane === cuboid.plane &&
			prev.rotation === cuboid.rotation &&
			prev.size[0] === cuboid.size[0] &&
			prev.size[1] === cuboid.size[1] &&
			prev.size[2] === cuboid.size[2] &&
			(prev.offset?.[0] ?? 0) === (cuboid.offset?.[0] ?? 0) &&
			(prev.offset?.[1] ?? 0) === (cuboid.offset?.[1] ?? 0) &&
			(prev.offset?.[2] ?? 0) === (cuboid.offset?.[2] ?? 0)
		) {
			return
		}
		this.selectedEntityCuboid = cuboid
			? {
					kind: cuboid.kind,
					gx: cuboid.gx,
					gy: cuboid.gy,
					plane: cuboid.plane,
					size: [cuboid.size[0], cuboid.size[1], cuboid.size[2]],
					rotation: cuboid.rotation,
					offset: cuboid.offset ? [cuboid.offset[0], cuboid.offset[1], cuboid.offset[2]] : undefined
				}
			: null
		this.hoverDirty = true
	}

	/**
	 * Updates live-tracked NPC cuboids rendered in the dynamic hover buffer so moving NPCs keep
	 * their 3D cuboid aligned with the live model while static spawn rings stay in the static buffer.
	 */
	setLiveNpcCuboids(cuboids: LiveNpcCuboidData[]): void {
		const prev = this.liveNpcCuboids
		const hadSet = new Set(prev.map((c) => c.coordIndex))
		const nextSet = new Set(cuboids.map((c) => c.coordIndex))
		let indexSetChanged = hadSet.size !== nextSet.size
		if (!indexSetChanged) {
			for (const idx of nextSet) {
				if (!hadSet.has(idx)) {
					indexSetChanged = true
					break
				}
			}
		}

		let same = !indexSetChanged && prev.length === cuboids.length
		if (same) {
			for (let i = 0; i < prev.length; i++) {
				const a = prev[i]
				const b = cuboids[i]
				if (
					a.coordIndex !== b.coordIndex ||
					a.plane !== b.plane ||
					Math.abs(a.cx - b.cx) > 0.005 ||
					Math.abs(a.cz - b.cz) > 0.005 ||
					a.size[0] !== b.size[0] ||
					a.size[1] !== b.size[1] ||
					a.size[2] !== b.size[2] ||
					(a.offset?.[0] ?? 0) !== (b.offset?.[0] ?? 0) ||
					(a.offset?.[1] ?? 0) !== (b.offset?.[1] ?? 0) ||
					(a.offset?.[2] ?? 0) !== (b.offset?.[2] ?? 0)
				) {
					same = false
					break
				}
			}
		}
		if (same) return

		this.liveNpcCuboids = cuboids.map((c) => ({
			coordIndex: c.coordIndex,
			cx: c.cx,
			cz: c.cz,
			plane: c.plane,
			size: [c.size[0], c.size[1], c.size[2]],
			offset: c.offset ? [c.offset[0], c.offset[1], c.offset[2]] : undefined
		}))
		this.hoverDirty = true
		if (indexSetChanged) {
			this.staticDirty = true
		}
	}

	/** Returns true when at least one 3D overlay layer has active geometry to draw. */
	hasContent(): boolean {
		if (
			this._showAreaSelection &&
			this.areaSelection &&
			(this.areaSelection.vertices.length >= 1 || this.areaSelection.mode === "circle")
		) {
			return true
		}
		if (this._showAreaSelection && this.areaEditHover !== null) {
			return true
		}
		if (
			this.walker.visible ||
			this.walker.route.length > 0 ||
			this.walker.routeStart ||
			this.walker.routeEnd
		) {
			return true
		}
		if (this._showCuboids && (this.cuboids.length > 0 || this.liveNpcCuboids.length > 0)) {
			return true
		}
		if (this.collision.showCollision) {
			return true
		}
		if (this.transportsVisible && this.transportMarkers.length > 0) {
			return true
		}
		return (
			this.hoverTile !== null ||
			this.pinnedTile !== null ||
			this.arrivalTile !== null ||
			this.selectedEntityCuboid !== null ||
			this.hoverCuboid !== null
		)
	}

	/** Marks cached geometry dirty (e.g. after newly streamed map squares change terrain heights). */
	invalidateStatic(): void {
		this.staticDirty = true
		this.hoverDirty = true
	}

	render(
		ctx: OverlayHookContext,
		getTileHeight: (gx: number, gy: number, plane?: number) => number,
		getCollisionFlags: (gx: number, gy: number, plane?: number) => number
	): void {
		const gl = ctx.gl
		this.ensureInit(gl)
		if (
			!this.program ||
			!this.uViewProj ||
			!this.staticTriVao ||
			!this.staticTriVbo ||
			!this.staticLineVao ||
			!this.staticLineVbo ||
			!this.hoverTriVao ||
			!this.hoverTriVbo ||
			!this.hoverLineVao ||
			!this.hoverLineVbo
		) {
			return
		}

		const plane = ctx.camera.plane
		const colTileX = Math.floor(ctx.camera.gx)
		const colTileY = Math.floor(ctx.camera.gy)
		const collisionWindowMoved =
			this.collision.showCollision &&
			(colTileX !== this.lastCollisionTileX || colTileY !== this.lastCollisionTileY)

		if (this.staticDirty || plane !== this.lastStaticPlane || collisionWindowMoved) {
			this.lineVerts.length = 0
			this.triVerts.length = 0

			let selectionBlockedTiles: Set<string> | null = null
			if (
				this._showAreaSelection &&
				this.areaSelection &&
				(this.areaSelection.vertices.length >= 1 || this.areaSelection.mode === "circle")
			) {
				selectionBlockedTiles = this.buildAreaSelection(
					this.areaSelection,
					plane,
					getTileHeight,
					getCollisionFlags
				)
			}

			if (
				this.walker.visible ||
				this.walker.route.length > 0 ||
				this.walker.routeStart ||
				this.walker.routeEnd
			) {
				this.buildWalkerOverlay(plane, getTileHeight)
			}

			if (this._showCuboids && this.cuboids.length > 0) {
				this.buildCuboidsOverlay(plane, getTileHeight)
			}

			if (this.collision.showCollision) {
				this.buildCollisionOverlay(
					ctx.camera.gx,
					ctx.camera.gy,
					plane,
					getTileHeight,
					getCollisionFlags,
					selectionBlockedTiles
				)
			}

			if (this.transportsVisible && this.transportMarkers.length > 0) {
				this.buildTransportsOverlay(plane, getTileHeight)
			}

			this.staticTriCount = this.uploadBuffer(gl, this.staticTriVbo, this.triVerts, gl.STATIC_DRAW)
			this.staticLineCount = this.uploadBuffer(
				gl,
				this.staticLineVbo,
				this.lineVerts,
				gl.STATIC_DRAW
			)
			this.staticDirty = false
			this.lastStaticPlane = plane
			this.lastCollisionTileX = colTileX
			this.lastCollisionTileY = colTileY
			this.staticBuildCount++
		}

		if (this.hoverDirty || plane !== this.lastHoverPlane) {
			this.lineVerts.length = 0
			this.triVerts.length = 0

			const hoverSameAsPinned =
				this.hoverTile !== null &&
				this.pinnedTile !== null &&
				Math.floor(this.hoverTile.gx) === Math.floor(this.pinnedTile.gx) &&
				Math.floor(this.hoverTile.gy) === Math.floor(this.pinnedTile.gy) &&
				this.hoverTile.plane === this.pinnedTile.plane

			if (this.hoverTile && !hoverSameAsPinned) {
				this.buildHoverTile(this.hoverTile, getTileHeight)
			}
			if (this.pinnedTile) {
				this.buildPinnedTile(this.pinnedTile, getTileHeight)
			}
			if (this.arrivalTile && this.arrivalTile.plane === plane) {
				this.buildArrivalTile(this.arrivalTile, getTileHeight)
			}
			if (this.selectedEntityCuboid) {
				this.buildSelectedCuboid(this.selectedEntityCuboid, getTileHeight)
			}
			if (this._showCuboids && this.liveNpcCuboids.length > 0) {
				this.buildLiveNpcCuboids(plane, getTileHeight)
			}
			if (this.hoverCuboid) {
				this.buildHoverCuboid(this.hoverCuboid, getTileHeight)
			}
			if (
				this._showAreaSelection &&
				this.areaEditHover &&
				this.areaSelection &&
				!this.areaSelection.inProgress
			) {
				this.buildAreaEditHover(this.areaSelection, this.areaEditHover, plane, getTileHeight)
			}

			this.hoverTriCount = this.uploadBuffer(gl, this.hoverTriVbo, this.triVerts, gl.DYNAMIC_DRAW)
			this.hoverLineCount = this.uploadBuffer(
				gl,
				this.hoverLineVbo,
				this.lineVerts,
				gl.DYNAMIC_DRAW
			)
			this.hoverDirty = false
			this.lastHoverPlane = plane
			this.hoverBuildCount++
		}

		if (
			this.staticTriCount === 0 &&
			this.staticLineCount === 0 &&
			this.hoverTriCount === 0 &&
			this.hoverLineCount === 0
		) {
			return
		}

		const prevCull = gl.isEnabled(gl.CULL_FACE)
		const prevDepth = gl.isEnabled(gl.DEPTH_TEST)
		const prevBlend = gl.isEnabled(gl.BLEND)

		gl.enable(gl.BLEND)
		gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
		gl.enable(gl.DEPTH_TEST)
		gl.depthFunc(gl.LEQUAL)
		gl.depthMask(false)
		gl.disable(gl.CULL_FACE)

		gl.useProgram(this.program)
		gl.uniformMatrix4fv(this.uViewProj, false, ctx.viewProj)

		if (this.staticTriCount > 0) {
			gl.bindVertexArray(this.staticTriVao)
			gl.drawArrays(gl.TRIANGLES, 0, this.staticTriCount)
		}
		if (this.staticLineCount > 0) {
			gl.bindVertexArray(this.staticLineVao)
			gl.drawArrays(gl.LINES, 0, this.staticLineCount)
		}
		if (this.hoverTriCount > 0) {
			gl.bindVertexArray(this.hoverTriVao)
			gl.drawArrays(gl.TRIANGLES, 0, this.hoverTriCount)
		}
		if (this.hoverLineCount > 0) {
			gl.bindVertexArray(this.hoverLineVao)
			gl.drawArrays(gl.LINES, 0, this.hoverLineCount)
		}

		gl.bindVertexArray(null)
		gl.useProgram(null)

		gl.depthMask(true)
		if (prevCull) gl.enable(gl.CULL_FACE)
		else gl.disable(gl.CULL_FACE)
		if (prevDepth) gl.enable(gl.DEPTH_TEST)
		else gl.disable(gl.DEPTH_TEST)
		if (prevBlend) gl.enable(gl.BLEND)
		else gl.disable(gl.BLEND)
	}

	destroy(): void {
		if (!this.gl) return
		if (this.staticTriVbo) this.gl.deleteBuffer(this.staticTriVbo)
		if (this.staticTriVao) this.gl.deleteVertexArray(this.staticTriVao)
		if (this.staticLineVbo) this.gl.deleteBuffer(this.staticLineVbo)
		if (this.staticLineVao) this.gl.deleteVertexArray(this.staticLineVao)
		if (this.hoverTriVbo) this.gl.deleteBuffer(this.hoverTriVbo)
		if (this.hoverTriVao) this.gl.deleteVertexArray(this.hoverTriVao)
		if (this.hoverLineVbo) this.gl.deleteBuffer(this.hoverLineVbo)
		if (this.hoverLineVao) this.gl.deleteVertexArray(this.hoverLineVao)
		if (this.program) this.gl.deleteProgram(this.program)
		this.staticTriVbo = null
		this.staticTriVao = null
		this.staticTriCount = 0
		this.staticLineVbo = null
		this.staticLineVao = null
		this.staticLineCount = 0
		this.hoverTriVbo = null
		this.hoverTriVao = null
		this.hoverTriCount = 0
		this.hoverLineVbo = null
		this.hoverLineVao = null
		this.hoverLineCount = 0
		this.program = null
		this.uViewProj = null
		this.gl = null
		this.staticDirty = true
		this.hoverDirty = true
	}

	private uploadBuffer(
		gl: WebGL2RenderingContext,
		vbo: WebGLBuffer,
		verts: number[],
		usage: number
	): number {
		const vertCount = verts.length / FLOATS_PER_VERTEX
		if (vertCount === 0) return 0
		gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), usage)
		gl.bindBuffer(gl.ARRAY_BUFFER, null)
		return vertCount
	}

	private createBufferPair(gl: WebGL2RenderingContext): {
		vao: WebGLVertexArrayObject
		vbo: WebGLBuffer
	} {
		const vao = gl.createVertexArray()
		const vbo = gl.createBuffer()
		if (!vao || !vbo) {
			if (vao) gl.deleteVertexArray(vao)
			if (vbo) gl.deleteBuffer(vbo)
			throw new Error("Failed to allocate overlay VAO/VBO")
		}
		gl.bindVertexArray(vao)
		gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
		const stride = FLOATS_PER_VERTEX * 4
		gl.enableVertexAttribArray(0)
		gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0)
		gl.enableVertexAttribArray(1)
		gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 3 * 4)
		gl.bindVertexArray(null)
		gl.bindBuffer(gl.ARRAY_BUFFER, null)
		return { vao, vbo }
	}

	private ensureInit(gl: WebGL2RenderingContext): void {
		if (this.gl === gl && this.program) return
		if (this.gl && this.gl !== gl) this.destroy()

		const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER)
		const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER)
		const program = gl.createProgram()
		if (!program) {
			gl.deleteShader(vs)
			gl.deleteShader(fs)
			throw new Error("Failed to create overlay WebGL program")
		}
		gl.attachShader(program, vs)
		gl.attachShader(program, fs)
		gl.linkProgram(program)
		gl.deleteShader(vs)
		gl.deleteShader(fs)

		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			const info = gl.getProgramInfoLog(program) ?? "Unknown link error"
			gl.deleteProgram(program)
			throw new Error(`Overlay program link failed: ${info}`)
		}

		const sTri = this.createBufferPair(gl)
		const sLine = this.createBufferPair(gl)
		const hTri = this.createBufferPair(gl)
		const hLine = this.createBufferPair(gl)

		this.gl = gl
		this.program = program
		this.uViewProj = gl.getUniformLocation(program, "u_viewProj")
		this.staticTriVao = sTri.vao
		this.staticTriVbo = sTri.vbo
		this.staticLineVao = sLine.vao
		this.staticLineVbo = sLine.vbo
		this.hoverTriVao = hTri.vao
		this.hoverTriVbo = hTri.vbo
		this.hoverLineVao = hLine.vao
		this.hoverLineVbo = hLine.vbo
		this.staticDirty = true
		this.hoverDirty = true
	}

	// ---- Geometry builders ----

	private pushLine(a: Vec3, b: Vec3, c: RgbaColor): void {
		this.lineVerts.push(a[0], a[1], a[2], c[0], c[1], c[2], c[3])
		this.lineVerts.push(b[0], b[1], b[2], c[0], c[1], c[2], c[3])
	}

	private pushTri(a: Vec3, b: Vec3, d: Vec3, c: RgbaColor): void {
		this.triVerts.push(a[0], a[1], a[2], c[0], c[1], c[2], c[3])
		this.triVerts.push(b[0], b[1], b[2], c[0], c[1], c[2], c[3])
		this.triVerts.push(d[0], d[1], d[2], c[0], c[1], c[2], c[3])
	}

	private pushQuad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, col: RgbaColor): void {
		this.pushTri(a, b, c, col)
		this.pushTri(a, c, d, col)
	}

	private pushOctahedron(
		cx: number,
		cy: number,
		cz: number,
		rx: number,
		ry: number,
		rz: number,
		fill: RgbaColor,
		wire: RgbaColor
	): void {
		const top: Vec3 = [cx, cy + ry, cz]
		const bot: Vec3 = [cx, cy - ry, cz]
		const e: Vec3 = [cx + rx, cy, cz]
		const w: Vec3 = [cx - rx, cy, cz]
		const n: Vec3 = [cx, cy, cz + rz]
		const s: Vec3 = [cx, cy, cz - rz]

		// 4 upper faces
		this.pushTri(top, n, e, fill)
		this.pushTri(top, e, s, fill)
		this.pushTri(top, s, w, fill)
		this.pushTri(top, w, n, fill)
		// 4 lower faces
		this.pushTri(bot, e, n, fill)
		this.pushTri(bot, s, e, fill)
		this.pushTri(bot, w, s, fill)
		this.pushTri(bot, n, w, fill)

		// 12 edges
		this.pushLine(top, n, wire)
		this.pushLine(top, e, wire)
		this.pushLine(top, s, wire)
		this.pushLine(top, w, wire)
		this.pushLine(bot, n, wire)
		this.pushLine(bot, e, wire)
		this.pushLine(bot, s, wire)
		this.pushLine(bot, w, wire)
		this.pushLine(n, e, wire)
		this.pushLine(e, s, wire)
		this.pushLine(s, w, wire)
		this.pushLine(w, n, wire)
	}

	private pushPillar(
		gx: number,
		gy: number,
		baseY: number,
		radius: number,
		height: number,
		fill: RgbaColor,
		wire: RgbaColor
	): void {
		const y0 = baseY + 0.04
		const y1 = baseY + height
		const corners: Vec3[] = [
			[gx - radius, y0, gy - radius],
			[gx + radius, y0, gy - radius],
			[gx + radius, y0, gy + radius],
			[gx - radius, y0, gy + radius],
			[gx - radius, y1, gy - radius],
			[gx + radius, y1, gy - radius],
			[gx + radius, y1, gy + radius],
			[gx - radius, y1, gy + radius]
		]
		for (const [a, b, c, d] of CUBOID_FACES) {
			this.pushQuad(corners[a], corners[b], corners[c], corners[d], fill)
		}
		for (const [a, b] of CUBOID_EDGES) {
			this.pushLine(corners[a], corners[b], wire)
		}
	}

	private pushTileQuad(
		tx: number,
		ty: number,
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number,
		fill: RgbaColor,
		yLift = 0.06,
		inset = 0.05
	): void {
		const x0 = tx + inset
		const x1 = tx + 1 - inset
		const z0 = ty + inset
		const z1 = ty + 1 - inset
		const p0: Vec3 = [x0, getTileHeight(x0, z0, plane) + yLift, z0]
		const p1: Vec3 = [x1, getTileHeight(x1, z0, plane) + yLift, z0]
		const p2: Vec3 = [x1, getTileHeight(x1, z1, plane) + yLift, z1]
		const p3: Vec3 = [x0, getTileHeight(x0, z1, plane) + yLift, z1]
		this.pushQuad(p0, p1, p2, p3, fill)
	}

	private buildAreaSelection(
		sel: AreaSelectionPayload,
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number,
		getCollisionFlags?: (gx: number, gy: number, plane?: number) => number
	): Set<string> | null {
		let blockedKeys: Set<string> | null = null
		const isCircle = sel.mode === "circle"
		const circleCenter: Vec2 | null = isCircle
			? (sel.center ?? [(sel.bounds.minX + sel.bounds.maxX) * 0.5, (sel.bounds.minY + sel.bounds.maxY) * 0.5])
			: null
		const circleRadius = isCircle
			? Math.max(
					0.25,
					typeof sel.radiusTiles === "number"
						? sel.radiusTiles
						: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
				)
			: 0
		const verts =
			isCircle && circleCenter
				? circlePerimeterVertices(circleCenter[0], circleCenter[1], circleRadius, 48)
				: sel.vertices
		const wallHeight = 1.65
		const isOpen = !isCircle && sel.closed === false
		const wallColor: RgbaColor = sel.inProgress ? [0.0, 0.86, 1.0, 0.16] : [0.0, 0.83, 1.0, 0.22]
		const lineTop: RgbaColor = [0.15, 0.94, 1.0, 0.95]
		const lineBase: RgbaColor = [0.0, 0.83, 1.0, 0.7]
		const previewLineTop: RgbaColor = [0.6, 0.98, 1.0, 0.9]
		const previewWallColor: RgbaColor = [0.0, 0.88, 1.0, 0.1]
		const closeBeaconColor: RgbaColor = [0.25, 1.0, 0.65, 0.95]
		const groundColor: RgbaColor = [0.0, 0.83, 1.0, 0.09]

		const n = verts.length
		if (n === 0) return null

		const segCount = isOpen ? Math.max(0, n - 1) : n
		for (let i = 0; i < segCount; i++) {
			const a = verts[i]
			const b = verts[(i + 1) % n]
			const isRubberBand = isOpen && sel.inProgress && i === segCount - 1
			const segWall = isRubberBand ? previewWallColor : wallColor
			const segTop = isRubberBand ? previewLineTop : lineTop
			const dist = Math.hypot(b[0] - a[0], b[1] - a[1])
			const steps = isCircle ? 1 : Math.max(1, Math.min(96, Math.ceil(dist)))

			for (let s = 0; s < steps; s++) {
				const t0 = s / steps
				const t1 = (s + 1) / steps
				const x0 = a[0] + (b[0] - a[0]) * t0
				const z0 = a[1] + (b[1] - a[1]) * t0
				const x1 = a[0] + (b[0] - a[0]) * t1
				const z1 = a[1] + (b[1] - a[1]) * t1
				const h0 = getTileHeight(x0, z0, plane) + 0.05
				const h1 = getTileHeight(x1, z1, plane) + 0.05

				const b0: Vec3 = [x0, h0, z0]
				const b1: Vec3 = [x1, h1, z1]
				const u1: Vec3 = [x1, h1 + wallHeight, z1]
				const u0: Vec3 = [x0, h0 + wallHeight, z0]
				this.pushQuad(b0, b1, u1, u0, segWall)
				this.pushLine(b0, b1, lineBase)
				this.pushLine(u0, u1, segTop)
			}
		}

		// Corner posts / radius knob
		const knobFill: RgbaColor = [0.08, 0.9, 1.0, 0.88]
		const knobWire: RgbaColor = [0.8, 0.99, 1.0, 1.0]
		const closeKnobFill: RgbaColor = [0.22, 1.0, 0.62, 0.94]
		const closeKnobWire: RgbaColor = [0.85, 1.0, 0.92, 1.0]
		if (isCircle && circleCenter) {
			const rx = circleCenter[0] + circleRadius
			const rz = circleCenter[1]
			const rh = getTileHeight(rx, rz, plane) + 0.05
			const ch = getTileHeight(circleCenter[0], circleCenter[1], plane) + 0.08
			// Radius handle post + diamond knob on East perimeter + subtle ground radius spoke
			this.pushLine([rx, rh, rz], [rx, rh + wallHeight, rz], lineTop)
			this.pushOctahedron(rx, rh + wallHeight, rz, 0.16, 0.18, 0.16, knobFill, knobWire)
			this.pushLine(
				[circleCenter[0], ch, circleCenter[1]],
				[rx, rh + 0.03, rz],
				[0.35, 0.95, 1.0, 0.55]
			)
		} else {
			for (let i = 0; i < n; i++) {
				const a = verts[i]
				const ch = getTileHeight(a[0], a[1], plane) + 0.05
				const topY = ch + wallHeight
				const isCloseTarget = isOpen && i === 0 && n >= 4
				const postColor = isCloseTarget ? closeBeaconColor : lineTop
				this.pushLine([a[0], ch, a[1]], [a[0], topY, a[1]], postColor)
				if (isCloseTarget) {
					this.pushOctahedron(a[0], topY, a[1], 0.22, 0.24, 0.22, closeKnobFill, closeKnobWire)
				} else {
					this.pushOctahedron(a[0], topY, a[1], 0.14, 0.16, 0.14, knobFill, knobWire)
				}
				if (sel.inProgress) {
					const r = isCloseTarget ? 0.35 : 0.2
					const fh = ch + 0.08
					this.pushLine([a[0], fh, a[1] - r], [a[0] + r, fh, a[1]], postColor)
					this.pushLine([a[0] + r, fh, a[1]], [a[0], fh, a[1] + r], postColor)
					this.pushLine([a[0], fh, a[1] + r], [a[0] - r, fh, a[1]], postColor)
					this.pushLine([a[0] - r, fh, a[1]], [a[0], fh, a[1] - r], postColor)
				}
			}
		}

		// Center move handle for finalized selections
		if (!sel.inProgress && !isOpen && (isCircle || n >= 3)) {
			const [cx, cz] = areaSelectionCentroid(sel)
			const baseH = getTileHeight(cx, cz, plane) + 0.08
			const centerY = baseH + 0.12
			this.pushOctahedron(
				cx,
				centerY,
				cz,
				0.18,
				0.18,
				0.18,
				[0.05, 0.88, 1.0, 0.72],
				[0.86, 0.99, 1.0, 0.98]
			)
			const arm = 0.42
			const tip = 0.12
			const tickColor: RgbaColor = [0.45, 0.96, 1.0, 0.88]
			this.pushLine([cx - arm, baseH, cz], [cx + arm, baseH, cz], tickColor)
			this.pushLine([cx, baseH, cz - arm], [cx, baseH, cz + arm], tickColor)
			this.pushLine([cx + arm, baseH, cz], [cx + arm - tip, baseH, cz - tip * 0.7], tickColor)
			this.pushLine([cx + arm, baseH, cz], [cx + arm - tip, baseH, cz + tip * 0.7], tickColor)
			this.pushLine([cx - arm, baseH, cz], [cx - arm + tip, baseH, cz - tip * 0.7], tickColor)
			this.pushLine([cx - arm, baseH, cz], [cx - arm + tip, baseH, cz + tip * 0.7], tickColor)
			this.pushLine([cx, baseH, cz + arm], [cx - tip * 0.7, baseH, cz + arm - tip], tickColor)
			this.pushLine([cx, baseH, cz + arm], [cx + tip * 0.7, baseH, cz + arm - tip], tickColor)
			this.pushLine([cx, baseH, cz - arm], [cx - tip * 0.7, baseH, cz - arm + tip], tickColor)
			this.pushLine([cx, baseH, cz - arm], [cx + tip * 0.7, baseH, cz - arm + tip], tickColor)
		}

		// Per-tile included vs. blocked vs. excluded ground overlays (matches 2D Simba Coords 16-subpixel math)
		let drewTileOverlay = false
		const checkCollision =
			Boolean(getCollisionFlags) &&
			(this.collision.showCollision || Boolean(sel.walkableOnly))
		if (
			this._showAreaTiles &&
			!isOpen &&
			(isCircle || n >= 3) &&
			(!sel.inProgress || sel.mode === "box" || isCircle)
		) {
			const tiles = computeAreaTiles(sel, 2500)
			if (!tiles.truncated && (tiles.included.length > 0 || tiles.excluded.length > 0)) {
				drewTileOverlay = true
				const incFill: RgbaColor = [0.0, 0.85, 1.0, 0.22]
				const incLine: RgbaColor = [0.18, 0.95, 1.0, 0.56]
				const blkFill: RgbaColor = [0.96, 0.72, 0.22, sel.walkableOnly ? 0.24 : 0.19]
				const blkLine: RgbaColor = [0.98, 0.78, 0.32, 0.62]
				const blkHatch: RgbaColor = [0.98, 0.84, 0.42, 0.48]
				const excFill: RgbaColor = [1.0, 0.32, 0.18, 0.28]
				const excLine: RgbaColor = [1.0, 0.48, 0.3, 0.78]
				const excSlash: RgbaColor = [1.0, 0.62, 0.44, 0.74]

				for (let i = 0; i < tiles.included.length; i++) {
					const [tx, ty] = tiles.included[i]
					const isBlocked =
						checkCollision &&
						getCollisionFlags !== undefined &&
						isTileWalkableBlocked(getCollisionFlags(tx, ty, plane))

					const x0 = tx + 0.025
					const x1 = tx + 0.975
					const z0 = ty + 0.025
					const z1 = ty + 0.975
					const lift = isBlocked ? 0.068 : 0.06
					const p0: Vec3 = [x0, getTileHeight(x0, z0, plane) + lift, z0]
					const p1: Vec3 = [x1, getTileHeight(x1, z0, plane) + lift, z0]
					const p2: Vec3 = [x1, getTileHeight(x1, z1, plane) + lift, z1]
					const p3: Vec3 = [x0, getTileHeight(x0, z1, plane) + lift, z1]
					const fill = isBlocked ? blkFill : incFill
					const line = isBlocked ? blkLine : incLine
					this.pushQuad(p0, p1, p2, p3, fill)
					const l0: Vec3 = [p0[0], p0[1] + 0.008, p0[2]]
					const l1: Vec3 = [p1[0], p1[1] + 0.008, p1[2]]
					const l2: Vec3 = [p2[0], p2[1] + 0.008, p2[2]]
					const l3: Vec3 = [p3[0], p3[1] + 0.008, p3[2]]
					this.pushLine(l0, l1, line)
					this.pushLine(l1, l2, line)
					this.pushLine(l2, l3, line)
					this.pushLine(l3, l0, line)

					if (isBlocked) {
						if (!blockedKeys) blockedKeys = new Set<string>()
						blockedKeys.add(`${tx},${ty}`)
						// Subtle two-stripe amber diagonal hatch (distinct from bold orange-red border slash)
						const mx0 = tx + 0.5
						const mz0 = ty + 0.5
						const hN: Vec3 = [mx0, getTileHeight(mx0, z0, plane) + lift + 0.009, z0]
						const hE: Vec3 = [x1, getTileHeight(x1, mz0, plane) + lift + 0.009, mz0]
						const hS: Vec3 = [mx0, getTileHeight(mx0, z1, plane) + lift + 0.009, z1]
						const hW: Vec3 = [x0, getTileHeight(x0, mz0, plane) + lift + 0.009, mz0]
						this.pushLine(hW, hN, blkHatch)
						this.pushLine(hS, hE, blkHatch)
					}
				}

				for (let i = 0; i < tiles.excluded.length; i++) {
					const [tx, ty] = tiles.excluded[i]
					const x0 = tx + 0.03
					const x1 = tx + 0.97
					const z0 = ty + 0.03
					const z1 = ty + 0.97
					const p0: Vec3 = [x0, getTileHeight(x0, z0, plane) + 0.07, z0]
					const p1: Vec3 = [x1, getTileHeight(x1, z0, plane) + 0.07, z0]
					const p2: Vec3 = [x1, getTileHeight(x1, z1, plane) + 0.07, z1]
					const p3: Vec3 = [x0, getTileHeight(x0, z1, plane) + 0.07, z1]
					this.pushQuad(p0, p1, p2, p3, excFill)
					const l0: Vec3 = [p0[0], p0[1] + 0.008, p0[2]]
					const l1: Vec3 = [p1[0], p1[1] + 0.008, p1[2]]
					const l2: Vec3 = [p2[0], p2[1] + 0.008, p2[2]]
					const l3: Vec3 = [p3[0], p3[1] + 0.008, p3[2]]
					this.pushLine(l0, l1, excLine)
					this.pushLine(l1, l2, excLine)
					this.pushLine(l2, l3, excLine)
					this.pushLine(l3, l0, excLine)
					// Diagonal cross-slash so excluded partial tiles are unmistakable on any terrain
					this.pushLine(l0, l2, excSlash)
				}
			}
		}

		// Fallback subtle ground fill when tile overlay is hidden or area exceeds 2,500 tiles
		if (!drewTileOverlay && !isOpen && sel.mode === "box" && n === 4) {
			const spanX = sel.bounds.maxX - sel.bounds.minX
			const spanY = sel.bounds.maxY - sel.bounds.minY
			if (spanX > 0 && spanY > 0 && spanX * spanY <= 2500) {
				const stepX = Math.max(1, Math.ceil(spanX / 24))
				const stepY = Math.max(1, Math.ceil(spanY / 24))
				for (let x = sel.bounds.minX; x < sel.bounds.maxX; x += stepX) {
					const nx = Math.min(sel.bounds.maxX, x + stepX)
					for (let y = sel.bounds.minY; y < sel.bounds.maxY; y += stepY) {
						const ny = Math.min(sel.bounds.maxY, y + stepY)
						this.pushQuad(
							[x, getTileHeight(x, y, plane) + 0.06, y],
							[nx, getTileHeight(nx, y, plane) + 0.06, y],
							[nx, getTileHeight(nx, ny, plane) + 0.06, ny],
							[x, getTileHeight(x, ny, plane) + 0.06, ny],
							groundColor
						)
					}
				}
			}
		} else if (!drewTileOverlay && n >= 3) {
			// Fan ground fill from polygon centroid
			const [cx, cy] = areaSelectionCentroid(sel)
			const centerPt: Vec3 = [cx, getTileHeight(cx, cy, plane) + 0.06, cy]
			for (let i = 0; i < n; i++) {
				const a = verts[i]
				const b = verts[(i + 1) % n]
				this.pushTri(
					centerPt,
					[a[0], getTileHeight(a[0], a[1], plane) + 0.06, a[1]],
					[b[0], getTileHeight(b[0], b[1], plane) + 0.06, b[1]],
					groundColor
				)
			}
		}
		return blockedKeys
	}

	private buildAreaEditHover(
		sel: AreaSelectionPayload,
		hover: NonNullable<AreaEditHover>,
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const wallHeight = 1.65
		if (hover.kind === "vertex") {
			const v = sel.vertices[hover.index]
			if (!v) return
			const ch = getTileHeight(v[0], v[1], plane) + 0.05
			const topY = ch + wallHeight
			this.pushOctahedron(
				v[0],
				topY,
				v[1],
				0.22,
				0.25,
				0.22,
				[0.52, 0.98, 1.0, 0.96],
				[1.0, 1.0, 1.0, 1.0]
			)
			const r = 0.28
			const fh = ch + 0.06
			const ringCol: RgbaColor = [0.75, 1.0, 1.0, 0.98]
			this.pushLine([v[0], fh, v[1] - r], [v[0] + r, fh, v[1]], ringCol)
			this.pushLine([v[0] + r, fh, v[1]], [v[0], fh, v[1] + r], ringCol)
			this.pushLine([v[0], fh, v[1] + r], [v[0] - r, fh, v[1]], ringCol)
			this.pushLine([v[0] - r, fh, v[1]], [v[0], fh, v[1] - r], ringCol)
		} else if (hover.kind === "edge") {
			const ch = getTileHeight(hover.gx, hover.gy, plane) + 0.05
			const topY = ch + wallHeight
			const guideCol: RgbaColor = [0.35, 1.0, 0.72, 0.95]
			this.pushLine([hover.gx, ch, hover.gy], [hover.gx, topY, hover.gy], guideCol)
			this.pushOctahedron(
				hover.gx,
				topY,
				hover.gy,
				0.18,
				0.2,
				0.18,
				[0.24, 1.0, 0.7, 0.88],
				[0.9, 1.0, 0.96, 1.0]
			)
		} else if (hover.kind === "center") {
			const [cx, cz] = areaSelectionCentroid(sel)
			const baseH = getTileHeight(cx, cz, plane) + 0.08
			this.pushOctahedron(
				cx,
				baseH + 0.14,
				cz,
				0.25,
				0.26,
				0.25,
				[0.52, 0.98, 1.0, 0.95],
				[1.0, 1.0, 1.0, 1.0]
			)
		} else if (hover.kind === "radius" && sel.mode === "circle") {
			const [cx, cz] = areaSelectionCentroid(sel)
			const r =
				typeof sel.radiusTiles === "number"
					? sel.radiusTiles
					: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
			const rx = cx + r
			const ch = getTileHeight(rx, cz, plane) + 0.05
			const topY = ch + wallHeight
			this.pushOctahedron(
				rx,
				topY,
				cz,
				0.23,
				0.26,
				0.23,
				[0.52, 0.98, 1.0, 0.96],
				[1.0, 1.0, 1.0, 1.0]
			)
		}
	}

	private buildWalkerOverlay(
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const w = this.walker
		if (w.plane !== plane) return
		if (w.visible) {
			const edgeColor: RgbaColor = [1.0, 0.9, 0.2, 0.7]
			const linkColor: RgbaColor = [0.2, 0.9, 1.0, 0.85]
			const nodeColor: RgbaColor = [1.0, 0.35, 0.25, 0.92]
			const doorFill: RgbaColor = [1.0, 0.22, 0.26, 0.62]
			const doorWire: RgbaColor = [1.0, 0.45, 0.48, 0.98]

			for (const [a, b] of w.edges) {
				const ha = getTileHeight(a[0], a[1], plane) + 0.12
				const hb = getTileHeight(b[0], b[1], plane) + 0.12
				this.pushLine([a[0], ha, a[1]], [b[0], hb, b[1]], edgeColor)
			}

			for (const [a, b] of w.links) {
				const ha = getTileHeight(a[0], a[1], plane) + 0.16
				const hb = getTileHeight(b[0], b[1], plane) + 0.16
				this.pushLine([a[0], ha, a[1]], [b[0], hb, b[1]], linkColor)
			}

			const r = 0.14
			for (const n of w.nodes) {
				const h = getTileHeight(n[0], n[1], plane) + 0.15
				this.pushLine([n[0] - r, h, n[1]], [n[0] + r, h, n[1]], nodeColor)
				this.pushLine([n[0], h, n[1] - r], [n[0], h, n[1] + r], nodeColor)
			}

			// Flat ground diamond + outer ring for WaspWeb graph doors (never obscures real 3D door cuboids)
			const dIn = 0.22
			const dOut = 0.34
			for (const d of w.doors) {
				const dx = d[0]
				const dz = d[1]
				const h = getTileHeight(dx, dz, plane) + 0.18
				const hRing = h + 0.015
				this.pushQuad(
					[dx, h, dz - dIn],
					[dx + dIn, h, dz],
					[dx, h, dz + dIn],
					[dx - dIn, h, dz],
					doorFill
				)
				this.pushLine([dx, hRing, dz - dIn], [dx + dIn, hRing, dz], doorWire)
				this.pushLine([dx + dIn, hRing, dz], [dx, hRing, dz + dIn], doorWire)
				this.pushLine([dx, hRing, dz + dIn], [dx - dIn, hRing, dz], doorWire)
				this.pushLine([dx - dIn, hRing, dz], [dx, hRing, dz - dIn], doorWire)
				this.pushLine([dx, hRing, dz - dOut], [dx + dOut, hRing, dz], doorWire)
				this.pushLine([dx + dOut, hRing, dz], [dx, hRing, dz + dOut], doorWire)
				this.pushLine([dx, hRing, dz + dOut], [dx - dOut, hRing, dz], doorWire)
				this.pushLine([dx - dOut, hRing, dz], [dx, hRing, dz - dOut], doorWire)
			}
		}

		// Glowing A* route ribbon
		if (w.route.length >= 2) {
			const ribbonFill: RgbaColor = [0.1, 1.0, 0.65, 0.52]
			const ribbonLine: RgbaColor = [0.55, 1.0, 0.85, 0.98]
			const halfW = 0.16

			for (let i = 0; i + 1 < w.route.length; i++) {
				const a = w.route[i]
				const b = w.route[i + 1]
				const dx = b[0] - a[0]
				const dz = b[1] - a[1]
				const len = Math.hypot(dx, dz) || 1
				const px = (-dz / len) * halfW
				const pz = (dx / len) * halfW
				const ha = getTileHeight(a[0], a[1], plane) + 0.24
				const hb = getTileHeight(b[0], b[1], plane) + 0.24

				this.pushQuad(
					[a[0] - px, ha, a[1] - pz],
					[a[0] + px, ha, a[1] + pz],
					[b[0] + px, hb, b[1] + pz],
					[b[0] - px, hb, b[1] - pz],
					ribbonFill
				)
				this.pushLine([a[0], ha + 0.04, a[1]], [b[0], hb + 0.04, b[1]], ribbonLine)
			}
		}

		if (w.routeStart) {
			const h = getTileHeight(w.routeStart[0], w.routeStart[1], plane)
			this.pushPillar(
				w.routeStart[0],
				w.routeStart[1],
				h,
				0.22,
				2.0,
				[0.12, 0.92, 0.35, 0.5],
				[0.35, 1.0, 0.55, 0.98]
			)
		}

		if (w.routeEnd) {
			const h = getTileHeight(w.routeEnd[0], w.routeEnd[1], plane)
			this.pushPillar(
				w.routeEnd[0],
				w.routeEnd[1],
				h,
				0.22,
				2.0,
				[1.0, 0.55, 0.08, 0.55],
				[1.0, 0.78, 0.25, 0.98]
			)
		}
	}

	private pushGroundRing(
		cx: number,
		cz: number,
		radiusTiles: number,
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number,
		color: RgbaColor,
		segments = 48
	): void {
		if (radiusTiles <= 0.1) return
		const n = Math.max(16, segments)
		const yLift = 0.08
		for (let i = 0; i < n; i++) {
			// Subtle dashed ring effect (draw 2 of every 3 segments)
			if (i % 3 === 2) continue
			const a0 = (i / n) * Math.PI * 2
			const a1 = ((i + 1) / n) * Math.PI * 2
			const x0 = cx + Math.cos(a0) * radiusTiles
			const z0 = cz + Math.sin(a0) * radiusTiles
			const x1 = cx + Math.cos(a1) * radiusTiles
			const z1 = cz + Math.sin(a1) * radiusTiles
			const y0 = getTileHeight(x0, z0, plane) + yLift
			const y1 = getTileHeight(x1, z1, plane) + yLift
			this.pushLine([x0, y0, z0], [x1, y1, z1], color)
		}
	}

	private buildCuboidsOverlay(
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const liveNpcIndices = new Set<number>()
		for (const lc of this.liveNpcCuboids) {
			if (lc.plane === plane) liveNpcIndices.add(lc.coordIndex)
		}

		for (const def of this.cuboids) {
			const isNpc = def.kind === "npc"
			const fill: RgbaColor = isNpc ? [1.0, 0.78, 0.14, 0.18] : [0.0, 0.85, 1.0, 0.16]
			const wire: RgbaColor = isNpc ? [1.0, 0.86, 0.25, 0.96] : [0.15, 0.95, 1.0, 0.96]
			const radiusTiles = isNpc ? Math.max(0, (def.radius ?? DEFAULT_NPC_RADIUS_PX) / 4) : 0

			for (let i = 0; i < def.coordinates.length; i++) {
				const [wx, wy] = def.coordinates[i]
				const tile = entityCoordToWorldCenter(def.kind, wx, wy)
				const targetPlane = tile.plane

				if (isNpc) {
					// Draw static spawn tile marker + DotFilter wandering radius ring on ground
					const spawnTx = Math.floor(tile.gx - def.size[0] * 0.5 + 0.001)
					const spawnTy = Math.floor(tile.gy - def.size[1] * 0.5 + 0.001)
					this.pushTileMarker(
						spawnTx,
						spawnTy,
						targetPlane,
						getTileHeight,
						[1.0, 0.76, 0.18, 0.75],
						[1.0, 0.76, 0.18, 0.1],
						0.06,
						0.04
					)
					if (radiusTiles > 0.25) {
						this.pushGroundRing(
							tile.gx,
							tile.gy,
							radiusTiles,
							targetPlane,
							getTileHeight,
							[1.0, 0.82, 0.22, 0.65]
						)
					}
					// Skip static spawn cuboid when live NPC cuboid is actively tracking this instance
					if (liveNpcIndices.has(i)) continue
				}

				const baseY = getTileHeight(tile.gx, tile.gy, targetPlane)
				const rot = def.rotations[i] ?? def.rotations[0] ?? 0
				const corners = cuboidCornersWorld(tile.gx, tile.gy, baseY, def.size, rot, def.offset)

				for (const [a, b, c, d] of CUBOID_FACES) {
					this.pushQuad(corners[a], corners[b], corners[c], corners[d], fill)
				}
				for (const [a, b] of CUBOID_EDGES) {
					this.pushLine(corners[a], corners[b], wire)
				}
			}
		}
	}

	private buildLiveNpcCuboids(
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const fill: RgbaColor = [1.0, 0.78, 0.14, 0.18]
		const wire: RgbaColor = [1.0, 0.86, 0.25, 0.96]
		for (const lc of this.liveNpcCuboids) {
			if (lc.plane !== plane) continue
			const baseY = getTileHeight(lc.cx, lc.cz, plane)
			const corners = cuboidCornersWorld(
				lc.cx,
				lc.cz,
				baseY,
				lc.size,
				0,
				lc.offset ?? [0, 0, 0]
			)
			for (const [a, b, c, d] of CUBOID_FACES) {
				this.pushQuad(corners[a], corners[b], corners[c], corners[d], fill)
			}
			for (const [a, b] of CUBOID_EDGES) {
				this.pushLine(corners[a], corners[b], wire)
			}
		}
	}

	private buildCollisionOverlay(
		camGx: number,
		camGy: number,
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number,
		getCollisionFlags: (gx: number, gy: number, plane?: number) => number,
		skipFloorTiles?: Set<string> | null
	): void {
		const cfg = this.collision
		if (!cfg.showCollision) return
			const cx = Math.floor(camGx)
			const cy = Math.floor(camGy)
			const r = Math.max(4, Math.min(28, cfg.radius))

			const fullBlockFill: RgbaColor = [0.95, 0.18, 0.22, 0.34]
			const lowObjFill: RgbaColor = [1.0, 0.62, 0.12, 0.3]
			const floorFill: RgbaColor = [0.6, 0.25, 0.85, 0.26]
			const wallProjColor: RgbaColor = [1.0, 0.2, 0.25, 0.58]
			const wallLowColor: RgbaColor = [1.0, 0.72, 0.18, 0.5]
			const wallLine: RgbaColor = [1.0, 0.85, 0.85, 0.9]

			for (let ty = cy - r; ty <= cy + r; ty++) {
				for (let tx = cx - r; tx <= cx + r; tx++) {
					const f = getCollisionFlags(tx, ty, plane)
					if (f === 0) continue

					const skipFloor =
						skipFloorTiles !== null &&
						skipFloorTiles !== undefined &&
						skipFloorTiles.has(`${tx},${ty}`)
					if (!skipFloor) {
						if ((f & CollisionFlag.OBJECT_PROJECTILE_BLOCKER) !== 0) {
							this.pushTileQuad(tx, ty, plane, getTileHeight, fullBlockFill, 0.08)
						} else if ((f & CollisionFlag.OBJECT) !== 0) {
							this.pushTileQuad(tx, ty, plane, getTileHeight, lowObjFill, 0.08)
						} else if ((f & (CollisionFlag.FLOOR | CollisionFlag.FLOOR_DECORATION)) !== 0) {
							this.pushTileQuad(tx, ty, plane, getTileHeight, floorFill, 0.07)
						}
					}

					const drawWall = (x0: number, z0: number, x1: number, z1: number, isProj: boolean) => {
						const h = isProj ? 1.15 : 0.5
						const col = isProj ? wallProjColor : wallLowColor
						const y0 = getTileHeight(x0, z0, plane) + 0.05
						const y1 = getTileHeight(x1, z1, plane) + 0.05
						this.pushQuad([x0, y0, z0], [x1, y1, z1], [x1, y1 + h, z1], [x0, y0 + h, z0], col)
						this.pushLine([x0, y0 + h, z0], [x1, y1 + h, z1], wallLine)
					}

					if ((f & (CollisionFlag.WALL_NORTH | CollisionFlag.WALL_NORTH_PROJECTILE)) !== 0) {
						drawWall(tx, ty + 1, tx + 1, ty + 1, (f & CollisionFlag.WALL_NORTH_PROJECTILE) !== 0)
					}
					if ((f & (CollisionFlag.WALL_SOUTH | CollisionFlag.WALL_SOUTH_PROJECTILE)) !== 0) {
						drawWall(tx, ty, tx + 1, ty, (f & CollisionFlag.WALL_SOUTH_PROJECTILE) !== 0)
					}
					if ((f & (CollisionFlag.WALL_EAST | CollisionFlag.WALL_EAST_PROJECTILE)) !== 0) {
						drawWall(tx + 1, ty, tx + 1, ty + 1, (f & CollisionFlag.WALL_EAST_PROJECTILE) !== 0)
					}
					if ((f & (CollisionFlag.WALL_WEST | CollisionFlag.WALL_WEST_PROJECTILE)) !== 0) {
						drawWall(tx, ty, tx, ty + 1, (f & CollisionFlag.WALL_WEST_PROJECTILE) !== 0)
					}
				}
			}
	}

	/**
	 * Renders a RuneLite-style terrain-hugging flat tile marker using crisp perimeter ribbon quads
	 * (avoiding jagged 1px WebGL lines) and a subtle translucent interior fill.
	 */
	private pushTileMarker(
		tx: number,
		ty: number,
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number,
		borderColor: RgbaColor,
		fillColor: RgbaColor,
		borderWidth = 0.065,
		yLift = 0.035
	): void {
		const outerInset = 0.015
		const ox0 = tx + outerInset
		const ox1 = tx + 1 - outerInset
		const oz0 = ty + outerInset
		const oz1 = ty + 1 - outerInset

		const innerInset = outerInset + borderWidth
		const ix0 = tx + innerInset
		const ix1 = tx + 1 - innerInset
		const iz0 = ty + innerInset
		const iz1 = ty + 1 - innerInset

		const pt = (x: number, z: number): Vec3 => [x, getTileHeight(x, z, plane) + yLift, z]

		const o0 = pt(ox0, oz0)
		const o1 = pt(ox1, oz0)
		const o2 = pt(ox1, oz1)
		const o3 = pt(ox0, oz1)

		const i0 = pt(ix0, iz0)
		const i1 = pt(ix1, iz0)
		const i2 = pt(ix1, iz1)
		const i3 = pt(ix0, iz1)

		// Subtle translucent center fill
		if (fillColor[3] > 0) {
			this.pushQuad(i0, i1, i2, i3, fillColor)
		}

		// Crisp flat perimeter border ribbons (S, E, N, W) with clean mitered corners
		this.pushQuad(o0, o1, i1, i0, borderColor)
		this.pushQuad(o1, o2, i2, i1, borderColor)
		this.pushQuad(o2, o3, i3, i2, borderColor)
		this.pushQuad(o3, o0, i0, i3, borderColor)
	}

	private buildHoverTile(
		tile: HoverTileData,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const tx = Math.floor(tile.gx)
		const ty = Math.floor(tile.gy)
		this.pushTileMarker(
			tx,
			ty,
			tile.plane,
			getTileHeight,
			[0.94, 0.97, 1.0, 0.72],
			[1.0, 1.0, 1.0, 0.07],
			0.055,
			0.03
		)
	}

	private buildHoverCuboid(
		cuboid: HoverCuboidData,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const [cx, cz] = hoverCuboidCenter(cuboid.gx, cuboid.gy, cuboid.size, cuboid.rotation)
		const baseY = getTileHeight(cx, cz, cuboid.plane)
		const corners = cuboidCornersWorld(
			cx,
			cz,
			baseY,
			cuboid.size,
			cuboid.rotation,
			cuboid.offset ?? [0, 0, 0]
		)

		const isNpc = cuboid.kind === "npc"
		const fill: RgbaColor = isNpc ? [1.0, 0.7, 0.08, 0.26] : [0.05, 0.92, 1.0, 0.24]
		const wire: RgbaColor = isNpc ? [1.0, 0.9, 0.3, 1.0] : [1.0, 0.88, 0.25, 1.0]

		for (const [a, b, c, d] of CUBOID_FACES) {
			this.pushQuad(corners[a], corners[b], corners[c], corners[d], fill)
		}
		for (const [a, b] of CUBOID_EDGES) {
			this.pushLine(corners[a], corners[b], wire)
		}
	}

	private buildPinnedTile(
		tile: HoverTileData,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const tx = Math.floor(tile.gx)
		const ty = Math.floor(tile.gy)
		this.pushTileMarker(
			tx,
			ty,
			tile.plane,
			getTileHeight,
			[1.0, 0.78, 0.22, 0.96],
			[1.0, 0.76, 0.2, 0.14],
			0.075,
			0.04
		)
	}

	private buildArrivalTile(
		tile: HoverTileData,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const tx = Math.floor(tile.gx)
		const ty = Math.floor(tile.gy)
		this.pushTileMarker(
			tx,
			ty,
			tile.plane,
			getTileHeight,
			[0.14, 0.88, 0.98, 0.78],
			[0.08, 0.84, 0.96, 0.1],
			0.055,
			0.035
		)

		// Subtle flat center ring on the landing tile
		const cx = tx + 0.5
		const cz = ty + 0.5
		const ringY = getTileHeight(cx, cz, tile.plane) + 0.05
		const segs = 16
		const rInner = 0.16
		const ringCol: RgbaColor = [0.45, 0.94, 1.0, 0.65]
		const fillCol: RgbaColor = [0.1, 0.86, 0.98, 0.14]
		const centerPt: Vec3 = [cx, ringY, cz]
		for (let i = 0; i < segs; i++) {
			const a0 = (i / segs) * Math.PI * 2
			const a1 = ((i + 1) / segs) * Math.PI * 2
			const p0: Vec3 = [cx + Math.cos(a0) * rInner, ringY, cz + Math.sin(a0) * rInner]
			const p1: Vec3 = [cx + Math.cos(a1) * rInner, ringY, cz + Math.sin(a1) * rInner]
			this.pushLine(p0, p1, ringCol)
			this.pushTri(centerPt, p0, p1, fillCol)
		}
	}

	private buildSelectedCuboid(
		cuboid: HoverCuboidData,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const [cx, cz] = hoverCuboidCenter(cuboid.gx, cuboid.gy, cuboid.size, cuboid.rotation)
		const baseY = getTileHeight(cx, cz, cuboid.plane)
		const corners = cuboidCornersWorld(
			cx,
			cz,
			baseY,
			cuboid.size,
			cuboid.rotation,
			cuboid.offset ?? [0, 0, 0]
		)

		const isNpc = cuboid.kind === "npc"
		const fill: RgbaColor = isNpc ? [1.0, 0.65, 0.12, 0.2] : [0.0, 0.9, 0.72, 0.2]
		const wire: RgbaColor = isNpc ? [1.0, 0.82, 0.22, 1.0] : [0.2, 1.0, 0.85, 1.0]

		for (const [a, b, c, d] of CUBOID_FACES) {
			this.pushQuad(corners[a], corners[b], corners[c], corners[d], fill)
		}
		for (const [a, b] of CUBOID_EDGES) {
			this.pushLine(corners[a], corners[b], wire)
		}
	}

	private buildTransportsOverlay(
		plane: number,
		getTileHeight: (gx: number, gy: number, plane?: number) => number
	): void {
		const ringSegs = 12
		for (const m of this.transportMarkers) {
			if (m.p !== plane) continue
			const cx = m.x + 0.5
			const cz = m.y + 0.5
			const baseY = getTileHeight(cx, cz, plane)

			let ringCol: RgbaColor
			let fillCol: RgbaColor
			let beamCol: RgbaColor
			if (m.kind === "h" || m.isHub) {
				ringCol = [0.78, 0.46, 1.0, 0.96]
				fillCol = [0.74, 0.38, 1.0, 0.22]
				beamCol = [0.88, 0.68, 1.0, 0.92]
			} else if (m.kind === "n") {
				ringCol = [1.0, 0.78, 0.24, 0.96]
				fillCol = [1.0, 0.74, 0.18, 0.2]
				beamCol = [1.0, 0.88, 0.46, 0.92]
			} else if (m.kind === "a") {
				ringCol = [0.3, 0.9, 0.52, 0.96]
				fillCol = [0.24, 0.84, 0.46, 0.18]
				beamCol = [0.52, 0.96, 0.68, 0.9]
			} else {
				ringCol = [0.16, 0.88, 0.98, 0.96]
				fillCol = [0.12, 0.84, 0.96, 0.2]
				beamCol = [0.48, 0.96, 1.0, 0.92]
			}

			const r = m.isHub ? 0.52 : 0.42
			const yGround = baseY + 0.08
			const centerPt: Vec3 = [cx, yGround, cz]
			for (let i = 0; i < ringSegs; i++) {
				const a0 = (i / ringSegs) * Math.PI * 2
				const a1 = ((i + 1) / ringSegs) * Math.PI * 2
				const p0: Vec3 = [cx + Math.cos(a0) * r, yGround, cz + Math.sin(a0) * r]
				const p1: Vec3 = [cx + Math.cos(a1) * r, yGround, cz + Math.sin(a1) * r]
				this.pushLine(p0, p1, ringCol)
				this.pushTri(centerPt, p0, p1, fillCol)
				if (m.isHub) {
					const rOuter = r + 0.14
					const q0: Vec3 = [cx + Math.cos(a0) * rOuter, yGround + 0.03, cz + Math.sin(a0) * rOuter]
					const q1: Vec3 = [cx + Math.cos(a1) * rOuter, yGround + 0.03, cz + Math.sin(a1) * rOuter]
					this.pushLine(q0, q1, beamCol)
				}
			}

			// Subtle vertical pin + floating diamond beacon so exits/NPCs stand out cleanly
			const topY = baseY + (m.isHub ? 1.55 : 1.25)
			const dHalf = m.isHub ? 0.2 : 0.15
			const dMidY = topY
			this.pushLine([cx, yGround, cz], [cx, dMidY - dHalf, cz], beamCol)

			const topTip: Vec3 = [cx, dMidY + dHalf, cz]
			const botTip: Vec3 = [cx, dMidY - dHalf, cz]
			const dN: Vec3 = [cx, dMidY, cz + dHalf * 0.72]
			const dS: Vec3 = [cx, dMidY, cz - dHalf * 0.72]
			const dE: Vec3 = [cx + dHalf * 0.72, dMidY, cz]
			const dW: Vec3 = [cx - dHalf * 0.72, dMidY, cz]
			const ringPts: Vec3[] = [dN, dE, dS, dW]
			for (let i = 0; i < 4; i++) {
				const a = ringPts[i]
				const b = ringPts[(i + 1) % 4]
				this.pushLine(topTip, a, beamCol)
				this.pushLine(botTip, a, ringCol)
				this.pushLine(a, b, ringCol)
				this.pushTri(topTip, a, b, fillCol)
				this.pushTri(botTip, b, a, fillCol)
			}
		}
	}
}

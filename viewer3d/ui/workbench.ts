import type { Osrs3DViewer, PickResult, ViewerStatus } from "../engine/facade"
import {
	OverlayRenderer,
	entityCoordToGameTile,
	projectCuboidsToScreenMask,
	projectWorldToScreen,
	type AreaEditHover,
	type AreaSelectionPayload,
	type HoverCuboidData,
	type HoverTileData,
	type LiveNpcCuboidData,
	type Vec2
} from "../overlays"
import {
	BRIGHTNESS_OPTIONS,
	OSRS_ZOOM_MAX,
	OSRS_ZOOM_MIN,
	isMonsterNpc,
	osrsZoomToOrbitDistance,
	type EntityBehavior
} from "../presets"
import {
	buildShareUrl,
	decodeShareState,
	type WorkbenchSharePayload
} from "../share-state"
import { formatAcaCode, type AcaColorResult } from "../simba/aca"
import {
	areaSelectionCentroid,
	closestPointOnSegment2D,
	pointInAreaSelection
} from "../simba/area"
import { CollisionFlag } from "../simba/collision"
import {
	OBJECT_ORIGIN_Y,
	PLANE_X_OFFSET,
	WALKER_ORIGIN_X,
	WALKER_ORIGIN_Y,
	gameTileToSimba2000,
	gameTileToWalker1400,
	walker1400CoordToSimba2000
} from "../simba/coords"
import { fitCts2ClustersFromBgr } from "../simba/cts2"
import {
	TransportIndex,
	TravelHistory,
	formatTransportDestTitle,
	formatTransportTooltipSummary,
	type ResolvedTransport,
	type ResolvedTransportDest,
	type TransportDataset,
	type TravelPoint
} from "../simba/transports"
import {
	DEFAULT_NPC_RADIUS_PX,
	formatSimba1400,
	formatSimba2000,
	parseSimbaEntitySnippetDetailed,
	type SimbaEntityDef
} from "../simba/objectv2"
import {
	OSRS_FORMATS,
	OSRS_FORMAT_LABELS,
	formatOsrsEntity,
	formatOsrsTile,
	formatOsrsTileList,
	normalizeCoordMode,
	normalizeOsrsFormat,
	tileToRegionId,
	type CoordMode,
	type OsrsExportFormat
} from "../simba/osrs-format"
import { WalkerGraphIndex, type GraphChunkJson, type WalkerRouteResult } from "../simba/walker"
import { AcaPanelController, acaSpecToEntityColor } from "./aca-panel"

export type SimbaVersion = CoordMode
export type WorkbenchTab = "entity" | "aca"
export type RouteTesterDisplayState = "hidden" | "minimized" | "open"
export type CanvasPickMode =
	| "inspect"
	| "walker-start"
	| "walker-end"
	| "aca-pixel"
	| "area-draw-box"
	| "area-draw-poly"
	| "area-draw-circle"

export interface AreaDrawStatePayload {
	mode: "box" | "poly" | "circle" | null
	step?: "box_first" | "box_second" | "poly_first" | "poly_drawing" | "circle_center" | "circle_radius" | null
	vertexCount?: number
}

export type AreaDraw3DEvent =
	| { type: "hover"; gx: number; gy: number }
	| { type: "box-start"; gx: number; gy: number }
	| { type: "box-end"; gx: number; gy: number }
	| { type: "poly-vertex"; gx: number; gy: number }
	| { type: "poly-finish" }
	| { type: "poly-undo" }
	| { type: "circle-start"; gx: number; gy: number }
	| { type: "circle-end"; gx: number; gy: number }
	| { type: "cancel" }

export type AreaCommand3D =
	| { type: "start-box" }
	| { type: "start-poly"; firstVertex?: Vec2 }
	| { type: "start-circle" }
	| { type: "clear" }
	| { type: "preview-box"; bounds: { minX: number; minY: number; maxX: number; maxY: number } }
	| { type: "preview-clear" }
	| { type: "set-box"; bounds: { minX: number; minY: number; maxX: number; maxY: number } }
	| { type: "set-poly"; vertices: Vec2[] }
	| { type: "set-circle"; center: Vec2; radiusTiles: number }

export interface SearchEntity3DInstance {
	id: number
	gx: number
	gy: number
	plane: number
	rotation?: number
	name?: string
}

export interface SearchEntity3DPayload {
	kind: "object" | "npc"
	name: string
	ids: number[]
	plane: number
	focus?: SearchEntity3DInstance
	instances?: SearchEntity3DInstance[]
}

const PASCAL_KEYWORDS = new Set([
	"CTS0",
	"CTS1",
	"CTS2",
	"EColorSpace",
	"EDot",
	"NPC",
	"TObject",
	"TEntity",
	"ColorTolerance",
	"TRSObjectV2",
	"TRSNPCV2",
	"Create",
	"Setup",
	"SetupEx",
	"SetupUpText",
	"UpText",
	"Finder",
	"Colors",
	"Offset",
	"Rotations",
	"Radius",
	"Map",
	"Walker",
	"Objects",
	"NPCs",
	"RGB",
	"HSL",
	"HSV",
	"LAB",
	"LCH",
	"DELTAE"
])

function escapeHtml(raw: string): string {
	return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/**
 * Lightweight, XSS-safe Pascal syntax highlighter for the layered `Live Pascal Snippet` editor.
 * Uses color-only spans (no bold/italic) so monospace character widths stay identical to `<textarea>`.
 */
export function highlightPascalHtml(code: string): string {
	if (!code) return ""
	const tokenRe =
		/(\/\/[^\n]*|\{[^}]*(?:\}|$)|'(?:''|[^'])*(?:'|$)|\$[0-9a-fA-F]+|0x[0-9a-fA-F]+|-?\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*|:=|\+=|[[\](),.;:])/g
	let out = ""
	let lastIdx = 0
	for (const m of code.matchAll(tokenRe)) {
		const idx = m.index ?? 0
		if (idx > lastIdx) {
			out += escapeHtml(code.slice(lastIdx, idx))
		}
		const tok = m[0]
		if (tok.startsWith("//") || tok.startsWith("{")) {
			out += `<span class="v3d-hl-com">${escapeHtml(tok)}</span>`
		} else if (tok.startsWith("'")) {
			out += `<span class="v3d-hl-str">${escapeHtml(tok)}</span>`
		} else if (
			tok.startsWith("$") ||
			tok.startsWith("0x") ||
			tok.startsWith("0X") ||
			/^-?\d/.test(tok)
		) {
			out += `<span class="v3d-hl-num">${escapeHtml(tok)}</span>`
		} else if (/^[A-Za-z_]/.test(tok)) {
			if (PASCAL_KEYWORDS.has(tok)) {
				out += `<span class="v3d-hl-kw">${escapeHtml(tok)}</span>`
			} else {
				out += `<span class="v3d-hl-id">${escapeHtml(tok)}</span>`
			}
		} else {
			out += `<span class="v3d-hl-punc">${escapeHtml(tok)}</span>`
		}
		lastIdx = idx + tok.length
	}
	if (lastIdx < code.length) {
		out += escapeHtml(code.slice(lastIdx))
	}
	if (code.endsWith("\n")) {
		out += "\n"
	}
	return out
}

export const WORKBENCH_TABS: readonly { id: WorkbenchTab; label: string }[] = [
	{ id: "entity", label: "Entity" },
	{ id: "aca", label: "ACA" }
]

const WORKBENCH_TAB_ICONS: Record<WorkbenchTab, string> = {
	entity:
		'<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5 3.5 7v10L12 21.5 20.5 17V7L12 2.5Z"/><path d="M3.5 7 12 11.5 20.5 7"/><path d="M12 11.5V21.5"/></svg>',
	aca: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>'
}

export const DEFAULT_COLLISION_RADIUS = 24

/** Computes the bottom-right Route Tester modal visibility state from WaspWeb Graph layer + minimize state. */
export function resolveRouteTesterDisplay(
	walkerVisible: boolean,
	minimized: boolean
): RouteTesterDisplayState {
	if (!walkerVisible) return "hidden"
	return minimized ? "minimized" : "open"
}

export type SharedLayerKey = "collision" | "walker" | "transports"
export type SharedLayerState = Record<SharedLayerKey, boolean>

export const ENTITY_BEHAVIOR_BUTTONS: readonly {
	value: EntityBehavior
	label: string
	activeClass: string
}[] = [
	{ value: "moving", label: "Move", activeClass: "" },
	{ value: "frozen", label: "Freeze", activeClass: "is-frozen" },
	{ value: "hidden", label: "Hide", activeClass: "is-hidden" }
]

/** Computes the next shared-layer visibility state without mutating `current`. */
export function applySharedLayerUpdate(
	current: SharedLayerState,
	layer: SharedLayerKey,
	visible: boolean
): { next: SharedLayerState; changed: boolean } {
	if (current[layer] === visible) {
		return { next: current, changed: false }
	}
	return {
		next: { ...current, [layer]: visible },
		changed: true
	}
}

export interface LoadingBarTracker {
	hasShownScene: boolean
	initialPercent: number
	batchTotal: number
}

export interface LoadingBarState extends LoadingBarTracker {
	mode: "initial" | "streaming" | "hidden" | "error"
	percent: number
	label: string
}

/** Computes the 3D loading overlay / streaming progress bar state from a `ViewerStatus` update. */
export function computeLoadingBarState(
	status: ViewerStatus,
	prev: LoadingBarTracker = { hasShownScene: false, initialPercent: 12, batchTotal: 0 }
): LoadingBarState {
	if (status.phase === "error") {
		return {
			mode: "error",
			percent: 100,
			label: status.message || "Failed to load 3D world",
			hasShownScene: prev.hasShownScene,
			initialPercent: 100,
			batchTotal: 0
		}
	}

	const hasShownScene = prev.hasShownScene || status.loadedMaps > 0 || status.phase === "ready"

	if (!hasShownScene) {
		let mapped = 25
		if (status.phase === "streaming") {
			mapped = 78
		} else if (/webgl2/i.test(status.message)) {
			mapped = 18
		} else if (/metadata|reference/i.test(status.message)) {
			mapped = 34
		} else if (/configs|textures/i.test(status.message)) {
			mapped = 52
		} else if (/sprites/i.test(status.message)) {
			mapped = 68
		}
		const percent = Math.max(prev.initialPercent, mapped)
		return {
			mode: "initial",
			percent,
			label: status.message || "Loading 3D world...",
			hasShownScene: false,
			initialPercent: percent,
			batchTotal: Math.max(prev.batchTotal, status.pendingMaps)
		}
	}

	if (status.phase === "streaming" && status.pendingMaps > 0) {
		const batchTotal = Math.max(prev.batchTotal, status.pendingMaps)
		const done = Math.max(0, batchTotal - status.pendingMaps)
		const percent =
			batchTotal > 0 ? Math.max(12, Math.min(96, Math.round((done / batchTotal) * 100))) : 50
		return {
			mode: "streaming",
			percent,
			label: `Loading location (${done}/${batchTotal})...`,
			hasShownScene: true,
			initialPercent: 100,
			batchTotal
		}
	}

	return {
		mode: "hidden",
		percent: 100,
		label: status.message || "Ready",
		hasShownScene: true,
		initialPercent: 100,
		batchTotal: 0
	}
}

/** Summarizes an OSRS collision bitmask into a concise human-readable label for the Quick Inspector. */
export function describeCollisionFlags(flags: number): { label: string; blocked: boolean } {
	if ((flags & CollisionFlag.OBJECT_PROJECTILE_BLOCKER) !== 0) {
		return { label: "Blocked (High Object)", blocked: true }
	}
	if ((flags & CollisionFlag.OBJECT) !== 0) {
		return { label: "Blocked (Low Object)", blocked: true }
	}
	if ((flags & (CollisionFlag.FLOOR | CollisionFlag.FLOOR_DECORATION)) !== 0) {
		return { label: "Blocked (Floor)", blocked: true }
	}
	const walls: string[] = []
	if ((flags & (CollisionFlag.WALL_NORTH | CollisionFlag.WALL_NORTH_PROJECTILE)) !== 0)
		walls.push("N")
	if ((flags & (CollisionFlag.WALL_EAST | CollisionFlag.WALL_EAST_PROJECTILE)) !== 0)
		walls.push("E")
	if ((flags & (CollisionFlag.WALL_SOUTH | CollisionFlag.WALL_SOUTH_PROJECTILE)) !== 0)
		walls.push("S")
	if ((flags & (CollisionFlag.WALL_WEST | CollisionFlag.WALL_WEST_PROJECTILE)) !== 0)
		walls.push("W")
	if (walls.length > 0) {
		return { label: `Walkable · Wall ${walls.join("/")}`, blocked: false }
	}
	return { label: "Walkable", blocked: false }
}

export interface SimbaObjectDumpEntry {
	id: number
	name: string
	type?: number
	category?: number
	actions?: string[]
	coordinates: [number, number][]
	size: [number, number, number] // [sx, sy, rawModelHeight]
	rotations?: number[]
	colors?: number[]
}

export interface SimbaNpcDumpEntry {
	id: number
	name: string
	level?: number
	category?: number
	minimapdot?: boolean
	actions?: string[]
	size: [number, number, number] // [sx, sy, rawModelHeight]
	coordinates: [number, number][]
	colors?: number[]
}

function minTileDistToDumpEntry(
	kind: "object" | "npc",
	entry: { coordinates: [number, number][] },
	refGx: number,
	refGy: number
): number {
	let best = Infinity
	for (let i = 0; i < entry.coordinates.length; i++) {
		const t = entityCoordToGameTile(kind, entry.coordinates[i][0], entry.coordinates[i][1])
		const d = Math.hypot(t.gx - refGx, t.gy - refGy)
		if (d < best) best = d
	}
	return best
}

function pickClosestDumpEntry<T extends { coordinates: [number, number][] }>(
	kind: "object" | "npc",
	candidates: readonly T[],
	refGx: number,
	refGy: number
): { entry: T; dist: number } | null {
	let bestEntry: T | null = null
	let bestDist = Infinity
	for (const entry of candidates) {
		const dist = minTileDistToDumpEntry(kind, entry, refGx, refGy)
		if (dist < bestDist) {
			bestDist = dist
			bestEntry = entry
		}
	}
	return bestEntry ? { entry: bestEntry, dist: bestDist } : null
}

/**
 * Matches a picked 3D object against a chunk's `simba_objects` dump:
 * 1) exact ID match,
 * 2) cache `locType.transforms` morph ID match (closest instance to the hit tile),
 * 3) same normalized name within 2.5 tiles.
 */
export function findMatchingObjectDumpEntry(
	entries: readonly SimbaObjectDumpEntry[] | undefined,
	hit: PickResult
): SimbaObjectDumpEntry | undefined {
	if (!entries || entries.length === 0 || hit.locId === undefined) return undefined
	const exact = entries.find((e) => e.id === hit.locId)
	if (exact) return exact

	const sx = Math.max(1, hit.locType?.sizeX ?? 1)
	const sy = Math.max(1, hit.locType?.sizeY ?? 1)
	const rot = hit.rotation ?? 0
	const swapped = rot === 1 || rot === 3
	const refGx = hit.gx + ((swapped ? sy : sx) - 1) * 0.5
	const refGy = hit.gy + ((swapped ? sx : sy) - 1) * 0.5

	const transforms = hit.locType?.transforms
	if (Array.isArray(transforms) && transforms.length > 0) {
		const idSet = new Set(transforms.filter((id) => id >= 0))
		const morphMatches = entries.filter((e) => idSet.has(e.id))
		if (morphMatches.length > 0) {
			return pickClosestDumpEntry("object", morphMatches, refGx, refGy)?.entry ?? morphMatches[0]
		}
	}

	const rawName = hit.locType?.name ? stripOsrsColorTags(hit.locType.name) : ""
	if (rawName && rawName.toLowerCase() !== "null") {
		const lower = rawName.toLowerCase()
		const byName = entries.filter(
			(e) => e.name && stripOsrsColorTags(e.name).toLowerCase() === lower
		)
		const closest = pickClosestDumpEntry("object", byName, refGx, refGy)
		if (closest && closest.dist <= 2.5) return closest.entry
	}

	return undefined
}

/**
 * Matches a picked 3D NPC against a chunk's `simba_npcs` dump:
 * 1) exact ID match,
 * 2) cache `npcType.transforms` morph ID match (closest spawn to the hit tile, e.g. Perdu #7456 -> #7458),
 * 3) same normalized name within 2.5 tiles.
 */
export function findMatchingNpcDumpEntry(
	entries: readonly SimbaNpcDumpEntry[] | undefined,
	hit: PickResult
): SimbaNpcDumpEntry | undefined {
	if (!entries || entries.length === 0 || hit.npcId === undefined) return undefined
	const exact = entries.find((e) => e.id === hit.npcId)
	if (exact) return exact

	const sz = Math.max(1, hit.size ?? hit.npcType?.size ?? 1)
	const refGx = (hit.spawnGx ?? hit.gx) + (sz - 1) * 0.5
	const refGy = (hit.spawnGy ?? hit.gy) + (sz - 1) * 0.5

	const transforms = hit.npcType?.transforms
	if (Array.isArray(transforms) && transforms.length > 0) {
		const idSet = new Set(transforms.filter((id) => id >= 0))
		const morphMatches = entries.filter((e) => idSet.has(e.id))
		if (morphMatches.length > 0) {
			return pickClosestDumpEntry("npc", morphMatches, refGx, refGy)?.entry ?? morphMatches[0]
		}
	}

	const rawName = hit.npcType?.name ? stripOsrsColorTags(hit.npcType.name) : ""
	if (rawName && rawName.toLowerCase() !== "null") {
		const lower = rawName.toLowerCase()
		const byName = entries.filter(
			(e) => e.name && stripOsrsColorTags(e.name).toLowerCase() === lower
		)
		const closest = pickClosestDumpEntry("npc", byName, refGx, refGy)
		if (closest && closest.dist <= 2.5) return closest.entry
	}

	return undefined
}

export function resolveHoverDimensions(
	hit: PickResult,
	objEntry?: Pick<SimbaObjectDumpEntry, "size">,
	npcEntry?: Pick<SimbaNpcDumpEntry, "size">
): [number, number, number] {
	if (hit.npcId !== undefined) {
		if (npcEntry?.size && npcEntry.size.length >= 3 && npcEntry.size[2] > 0) {
			return [
				Math.max(1, npcEntry.size[0] || 1),
				Math.max(1, npcEntry.size[1] || 1),
				rawHeightToTiles(npcEntry.size[2])
			]
		}
		const sz = Math.max(1, hit.size ?? hit.npcType?.size ?? 1)
		return [sz, sz, estimateNpcHeightTiles(hit.npcType?.heightScale)]
	}
	if (objEntry?.size && objEntry.size.length >= 3 && objEntry.size[2] > 0) {
		return [
			Math.max(1, objEntry.size[0] || 1),
			Math.max(1, objEntry.size[1] || 1),
			rawHeightToTiles(objEntry.size[2])
		]
	}
	const sx = Math.max(1, hit.locType?.sizeX ?? 1)
	const sy = Math.max(1, hit.locType?.sizeY ?? 1)
	return [sx, sy, estimateLocHeightTiles(hit.locType?.modelSizeHeight)]
}

export interface OsrsMenuOption {
	action: string
	target?: string
	targetClass?: "is-loc" | "is-npc"
	levelText?: string
	levelClass?: "is-lvl-low" | "is-lvl-mid" | "is-lvl-high"
	kind: "action" | "examine" | "walk" | "cancel"
}

function stripOsrsColorTags(text: string): string {
	return text.replace(/<\/?col[^>]*>/gi, "").trim()
}

function cleanOsrsActions(actions: readonly (string | null | undefined)[] | undefined): string[] {
	if (!Array.isArray(actions)) return []
	const out: string[] = []
	for (const raw of actions) {
		if (typeof raw !== "string") continue
		const trimmed = stripOsrsColorTags(raw)
		if (!trimmed || trimmed.toLowerCase() === "null" || trimmed.toLowerCase() === "hidden") {
			continue
		}
		out.push(trimmed)
	}
	return out
}

/**
 * Returns true when a picked LOC has neither a real OSRS name nor any interactive actions
 * (e.g. decorative flowers, grass tufts, wall trim like `Object 4735`).
 */
export function isUnnamedDecorativeLoc(hit: PickResult): boolean {
	if (hit.locId === undefined || hit.npcId !== undefined) return false
	const rawName = hit.locType?.name ? stripOsrsColorTags(hit.locType.name) : ""
	const hasName = Boolean(rawName && rawName.toLowerCase() !== "null")
	if (hasName) return false
	return cleanOsrsActions(hit.locType?.actions).length === 0
}

/**
 * Computes the Simba 1.4 walker coordinate `[wx, wy]` matching the rotated footprint center
 * of a picked object or NPC (aligning Quick Inspector `Copy 1.4` with `simba_objects` / `SetupEx`).
 */
export function computeEntityWalkerCoord(hit: PickResult): [number, number] {
	const planeOff = hit.plane * PLANE_X_OFFSET
	if (hit.npcId !== undefined) {
		const sz = Math.max(1, hit.size ?? hit.npcType?.size ?? 1)
		const baseGx = hit.spawnGx ?? hit.gx
		const baseGy = hit.spawnGy ?? hit.gy
		const centerGx = baseGx + (sz - 1) * 0.5
		const centerGy = baseGy + (sz - 1) * 0.5
		return [
			Math.round(centerGx * 4 - WALKER_ORIGIN_X + planeOff),
			Math.round(WALKER_ORIGIN_Y - centerGy * 4)
		]
	}
	const sx = Math.max(1, hit.locType?.sizeX ?? 1)
	const sy = Math.max(1, hit.locType?.sizeY ?? 1)
	const rot = hit.rotation ?? 0
	const swapped = rot === 1 || rot === 3
	const effX = swapped ? sy : sx
	const effY = swapped ? sx : sy
	const centerGx = hit.gx + (effX - 1) * 0.5
	const centerGy = hit.gy + (effY - 1) * 0.5
	return [
		Math.round(centerGx * 4 - WALKER_ORIGIN_X + planeOff),
		Math.round(OBJECT_ORIGIN_Y - centerGy * 4)
	]
}

/**
 * Adjusts a numeric range slider value by one step in response to a mouse-wheel event
 * (scroll up = increase, scroll down = decrease), clamped to `[min, max]` without float drift.
 */
export function stepSliderByWheel(
	current: number,
	min: number,
	max: number,
	step: number,
	deltaY: number
): number {
	if (!Number.isFinite(deltaY) || deltaY === 0 || step <= 0) return current
	const dir = deltaY < 0 ? 1 : -1
	const raw = Math.max(min, Math.min(max, current + dir * step))
	const decimals = step < 1 ? Math.min(4, (String(step).split(".")[1] ?? "").length) : 0
	return Number(raw.toFixed(decimals))
}

/**
 * Parses a user-typed numeric parameter value, clamping to `[min, max]`.
 * Returns `null` for empty or incomplete numeric text (e.g. `"-"`, `"."`) so typing isn't interrupted.
 */
export function parseTypedSliderValue(
	raw: string,
	min: number,
	max: number,
	integerOnly = false
): number | null {
	const t = raw.trim().replace(",", ".")
	if (!t || t === "-" || t === "+" || t === "." || t === "-." || t === "+.") return null
	const n = Number(t)
	if (!Number.isFinite(n)) return null
	const clamped = Math.max(min, Math.min(max, integerOnly ? Math.round(n) : n))
	return integerOnly ? Math.round(clamped) : Number(clamped.toFixed(3))
}

/**
 * Returns true if `hit` refers to an entity instance that is already highlighted by either
 * the active workbench `SimbaEntityDef` or the Quick Inspector's `selectedCuboid`.
 */
export function isHitMatchingSelectedEntity(
	hit: PickResult,
	pickedMeta: { id: number; kind: "object" | "npc"; plane: number } | null,
	entity: Pick<SimbaEntityDef, "kind" | "coordinates" | "size">,
	selectedCuboid: HoverCuboidData | null
): boolean {
	if (hit.locId !== undefined) {
		if (
			selectedCuboid &&
			selectedCuboid.kind === "object" &&
			selectedCuboid.gx === hit.gx &&
			selectedCuboid.gy === hit.gy &&
			selectedCuboid.plane === hit.plane
		) {
			return true
		}
		if (
			pickedMeta &&
			pickedMeta.kind === "object" &&
			pickedMeta.plane === hit.plane &&
			entity.kind === "object" &&
			entity.coordinates.length > 0
		) {
			const sx = Math.max(1, hit.locType?.sizeX ?? entity.size[0] ?? 1)
			const sy = Math.max(1, hit.locType?.sizeY ?? entity.size[1] ?? 1)
			const rot = hit.rotation ?? 0
			const swapped = rot === 1 || rot === 3
			const targetGx = hit.gx + ((swapped ? sy : sx) - 1) * 0.5
			const targetGy = hit.gy + ((swapped ? sx : sy) - 1) * 0.5
			for (const [wx, wy] of entity.coordinates) {
				const t = entityCoordToGameTile("object", wx, wy)
				if (Math.hypot(t.gx - targetGx, t.gy - targetGy) <= 0.75) return true
			}
		}
		return false
	}

	if (hit.npcId !== undefined) {
		if (
			selectedCuboid &&
			selectedCuboid.kind === "npc" &&
			selectedCuboid.gx === hit.gx &&
			selectedCuboid.gy === hit.gy &&
			selectedCuboid.plane === hit.plane
		) {
			return true
		}
		if (
			pickedMeta &&
			pickedMeta.kind === "npc" &&
			pickedMeta.plane === hit.plane &&
			entity.kind === "npc" &&
			entity.coordinates.length > 0
		) {
			const sz = Math.max(1, hit.size ?? hit.npcType?.size ?? entity.size[0] ?? 1)
			const spawnGx = (hit.spawnGx ?? hit.gx) + (sz - 1) * 0.5
			const spawnGy = (hit.spawnGy ?? hit.gy) + (sz - 1) * 0.5
			for (const [wx, wy] of entity.coordinates) {
				const t = entityCoordToGameTile("npc", wx, wy)
				if (Math.hypot(t.gx - spawnGx, t.gy - spawnGy) <= 1.25) return true
			}
		}
	}

	return false
}

/** Builds an authentic OSRS right-click option list for a picked 3D object, NPC, or ground tile. */
export function buildOsrsContextMenu(hit: PickResult | null): OsrsMenuOption[] {
	const items: OsrsMenuOption[] = []
	if (!hit) {
		items.push({ action: "Cancel", kind: "cancel" })
		return items
	}

	if (hit.locId !== undefined) {
		const rawName = hit.locType?.name ? stripOsrsColorTags(hit.locType.name) : ""
		const name = rawName && rawName.toLowerCase() !== "null" ? rawName : `Object ${hit.locId}`
		for (const action of cleanOsrsActions(hit.locType?.actions)) {
			items.push({ action, target: name, targetClass: "is-loc", kind: "action" })
		}
		items.push({ action: "Examine", target: name, targetClass: "is-loc", kind: "examine" })
		items.push({ action: "Walk here", kind: "walk" })
		items.push({ action: "Cancel", kind: "cancel" })
		return items
	}

	if (hit.npcId !== undefined) {
		const rawName = hit.npcType?.name ? stripOsrsColorTags(hit.npcType.name) : ""
		const name = rawName && rawName.toLowerCase() !== "null" ? rawName : `NPC ${hit.npcId}`
		const lvl = hit.npcType?.combatLevel ?? 0
		const levelText = lvl > 0 ? `(level-${lvl})` : undefined
		const levelClass: OsrsMenuOption["levelClass"] =
			lvl > 0 ? (lvl <= 30 ? "is-lvl-low" : lvl <= 80 ? "is-lvl-mid" : "is-lvl-high") : undefined
		for (const action of cleanOsrsActions(hit.npcType?.actions)) {
			items.push({
				action,
				target: name,
				targetClass: "is-npc",
				levelText,
				levelClass,
				kind: "action"
			})
		}
		items.push({
			action: "Examine",
			target: name,
			targetClass: "is-npc",
			levelText,
			levelClass,
			kind: "examine"
		})
		items.push({ action: "Walk here", kind: "walk" })
		items.push({ action: "Cancel", kind: "cancel" })
		return items
	}

	items.push({ action: "Walk here", kind: "walk" })
	items.push({ action: "Cancel", kind: "cancel" })
	return items
}

export interface ShareSnapshotItem {
	label: string
	detail: string
}

export interface ShareSnapshot {
	url: string
	items: ShareSnapshotItem[]
}

export interface WorkbenchOptions {
	rootEl: HTMLElement
	hudEl: HTMLElement
	drawerEl: HTMLElement
	canvasEl: HTMLCanvasElement
	overlay2dEl: HTMLCanvasElement
	modeBannerEl: HTMLElement
	hoverTooltipEl?: HTMLElement
	contextMenuEl?: HTMLElement
	quickInspectorEl?: HTMLElement
	routeTesterSlotEl?: HTMLElement
	transportPickerEl?: HTMLElement
	travelHistoryEl?: HTMLElement
	viewer: Osrs3DViewer
	overlays: OverlayRenderer
	tilesBase: string
	dataBase: string
	tileStamp: string
	getAreaSelection: () => AreaSelectionPayload | null
	isSplitView?: () => boolean
	onHoverTile3D?: (tile: HoverTileData | null) => void
	onPinTile3D?: (tile: HoverTileData | null) => void
	onPlaneChange3D: (plane: number) => void
	onLayerToggle3D?: (layer: SharedLayerKey, visible: boolean) => void
	onDrawerChange?: (open: boolean) => void
	initialSimbaVersion?: SimbaVersion
	onSimbaVersionChange?: (version: SimbaVersion) => void
	initialOsrsFormat?: OsrsExportFormat
	onOsrsFormatChange?: (format: OsrsExportFormat) => void
	onAreaDraw3D?: (ev: AreaDraw3DEvent) => void
	onAreaCommand3D?: (cmd: AreaCommand3D) => void
	onTransportJump3D?: (target: { gx: number; gy: number; plane: number; label: string }) => void
	onTransportsLoaded?: (data: TransportDataset) => void
	notify?: (message: string) => void
}

const PRIVACY_FETCH_INIT: RequestInit = {
	referrerPolicy: "no-referrer",
	credentials: "omit"
}

const CAMERA_SETTLE_DELAY_MS = 140
const HOVER_PICK_THROTTLE_MS = 30
const SPLIT_HOVER_THROTTLE_MS = 45

function isTypingTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false
	const tag = target.tagName
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable
}

function estimateLocHeightTiles(modelSizeHeight?: number): number {
	if (!modelSizeHeight || !Number.isFinite(modelSizeHeight)) return 2
	return Math.max(0.75, Math.min(5, Number((1.8 * (modelSizeHeight / 128)).toFixed(2))))
}

function estimateNpcHeightTiles(heightScale?: number): number {
	if (!heightScale || !Number.isFinite(heightScale)) return 1.8
	return Math.max(1, Math.min(4.5, Number((1.8 * (heightScale / 128)).toFixed(2))))
}

function graphWalkerToTile(wx: number, wy: number): Vec2 {
	const localX =
		wx >= PLANE_X_OFFSET ? wx - Math.min(3, Math.floor(wx / PLANE_X_OFFSET)) * PLANE_X_OFFSET : wx
	return [(localX + WALKER_ORIGIN_X) / 4, (OBJECT_ORIGIN_Y - wy) / 4]
}

function tileToGraphWalker(gx: number, gy: number): [number, number] {
	return [Math.round(gx * 4 - WALKER_ORIGIN_X), Math.round(OBJECT_ORIGIN_Y - gy * 4)]
}

function sanitizeVarName(name: string, kind: "object" | "npc"): string {
	const cleaned = name
		.replace(/<[^>]+>/g, "")
		.replace(/[^a-zA-Z0-9\s]/g, " ")
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase())
		.join("")
	if (!cleaned) return kind === "npc" ? "NpcTarget" : "ObjTarget"
	const prefix = /^[0-9]/.test(cleaned) ? (kind === "npc" ? "Npc" : "Obj") : ""
	return `${prefix}${cleaned}`
}

function rawHeightToTiles(rawH: number): number {
	return Math.max(0.5, Number((rawH / 128).toFixed(2)))
}

function copyToClipboard(text: string, notify?: (msg: string) => void, label = "Snippet"): void {
	if (!navigator.clipboard) return
	navigator.clipboard.writeText(text).then(
		() => notify?.(`Copied ${label} to clipboard`),
		() => notify?.(`Failed to copy ${label}`)
	)
}

export class SimbaWorkbench {
	private readonly opts: WorkbenchOptions
	private readonly cleanupFns: (() => void)[] = []

	// UI state
	private simbaVersion: SimbaVersion = "1.4"
	private osrsFormat: OsrsExportFormat = "plain"
	private activeTab: WorkbenchTab = "entity"
	private pickMode: CanvasPickMode = "inspect"
	private areaDrawStep: AreaDrawStatePayload["step"] = null
	private areaDrawVertexCount = 0
	private inspectHoverEnabled = true
	private drawerOpen = true
	private userToggledDrawer = false
	private currentView: "2d" | "split" | "3d" = "3d"
	private pinnedTile: HoverTileData | null = null

	// HUD elements
	private inspectBtn!: HTMLButtonElement
	private npcBehaviorBtns: Record<EntityBehavior, HTMLButtonElement> = {} as never
	private monsterBehaviorBtns: Record<EntityBehavior, HTMLButtonElement> = {} as never
	private sharedLayers: SharedLayerState = { collision: false, walker: false, transports: false }
	private viewWrap!: HTMLDivElement
	private viewBtn!: HTMLButtonElement
	private brightnessSelect!: HTMLSelectElement
	private roofsCb!: HTMLInputElement
	private zoomInput!: HTMLInputElement
	private zoomValEl!: HTMLSpanElement
	private distInput!: HTMLInputElement
	private distValEl!: HTMLSpanElement
	private cameraBtns: Record<"orbit" | "freecam", HTMLButtonElement> = {} as never
	private drawerToggleBtn!: HTMLButtonElement
	private hoverTooltipEl!: HTMLElement
	private contextMenuEl!: HTMLElement
	private quickInspectorEl!: HTMLElement
	private verBtns: Record<SimbaVersion, HTMLButtonElement> = {} as never
	private tabBtns: Record<WorkbenchTab, HTMLButtonElement> = {} as never
	private tabPanels: Record<WorkbenchTab, HTMLDivElement> = {} as never

	// Hover, pointer & overlay state
	private canvasPointerDown = false
	private lastHoverPickMs = 0
	private lastSplitHoverMs = 0
	private lastEmitted3DHoverKey: string | null = null
	private lastHoverTooltipKey = ""
	private hullDirty = true
	private lastCamMotionMs = 0
	private lastFrameCam = {
		gx: Number.NaN,
		gy: Number.NaN,
		plane: -1,
		yaw: Number.NaN,
		pitch: Number.NaN,
		zoom: Number.NaN,
		vp12: Number.NaN,
		vp13: Number.NaN,
		vp14: Number.NaN,
		vp15: Number.NaN,
		width: 0,
		height: 0
	}

	// Walker & Route Tester state (anchored to bottom-right WaspWeb Graph toggle)
	private readonly walkerGraph = new WalkerGraphIndex()
	private readonly walkerChunkData = new Map<string, GraphChunkJson>()
	private readonly walkerPending = new Set<string>()
	private walkerShowGraph = false
	private routeModalMinimized = false
	private walkerStart: [number, number] | null = null // graph walker space [wx, wy]
	private walkerEnd: [number, number] | null = null
	private walkerRoute: WalkerRouteResult | null = null
	private walkerRouteTiles: Vec2[] = []
	private walkingRoute = false
	private walkRouteIndex = 0
	private lastGraphChunkKey = ""

	private routeTesterWrap!: HTMLDivElement
	private routeTesterPanel!: HTMLDivElement
	private routeTesterPillBtn!: HTMLButtonElement
	private walkerStartBtn!: HTMLButtonElement
	private walkerEndBtn!: HTMLButtonElement
	private walkerWalkBtn!: HTMLButtonElement
	private walkerCopyBtn!: HTMLButtonElement
	private walkerSummaryEl!: HTMLDivElement

	// Entity tab state
	private entity: SimbaEntityDef = {
		kind: "object",
		varName: "BankBooth",
		size: [1, 1, 2],
		coordinates: [],
		rotations: [],
		offset: [0, 0, 0],
		colors: [],
		upText: []
	}
	private pickedMeta: {
		id: number
		name: string
		kind: "object" | "npc"
		isMonster?: boolean
		actions: string[]
		plane: number
		dumpColors: number[]
		combatLevel?: number
		chunkTotal?: number
	} | null = null
	private readonly objectChunkCache = new Map<string, SimbaObjectDumpEntry[]>()
	private readonly objectChunkInflight = new Map<string, Promise<SimbaObjectDumpEntry[]>>()
	private readonly npcChunkCache = new Map<string, SimbaNpcDumpEntry[]>()
	private readonly npcChunkInflight = new Map<string, Promise<SimbaNpcDumpEntry[]>>()
	private lastDumpPrefetchKey = ""
	private lastHoverHit: PickResult | null = null
	private lastLiveNpcSig = ""
	private instanceNpcIds: number[] = []
	private pickRequestSeq = 0
	private pickedDefaults: {
		size: [number, number, number]
		offset: [number, number, number]
		rotation: number
		radius: number
	} | null = null
	private autoSyncAca =
		typeof localStorage === "undefined" || localStorage.getItem("v3d.autoSyncAca") !== "0"
	private showMm2msHull = false
	private skipUnnamedScenery = true
	private snippetWordWrap = false

	private entityClearBtn!: HTMLButtonElement
	private entityNearbyBtn!: HTMLButtonElement
	private entityColorsBtn!: HTMLButtonElement
	private entityResetBtn!: HTMLButtonElement
	private entityRotBtns: HTMLButtonElement[] = []
	private entityAutoSyncBtn!: HTMLButtonElement
	private entitySyncAcaBtn!: HTMLButtonElement
	private entityGeomCard!: HTMLDivElement
	private entityOsrsDetailsEl!: HTMLDivElement
	private entityOsrsFmtBar!: HTMLDivElement
	private entityOsrsFmtBtns: Partial<Record<OsrsExportFormat, HTMLButtonElement>> = {}
	private entityCodeTitleSpan!: HTMLSpanElement
	private entityCodeActionsEl!: HTMLDivElement
	private entityCodeCopyBtn!: HTMLButtonElement
	private entityCuboidOptLbl!: HTMLLabelElement
	private entityHullOptLbl!: HTMLLabelElement
	private entityMetaEl!: HTMLDivElement
	private entityOptsSummaryEl!: HTMLSpanElement
	private entityCodeEl!: HTMLTextAreaElement
	private entityCodeHlEl!: HTMLPreElement
	private entityCodeStatusEl!: HTMLDivElement
	private entitySliders!: {
		sx: HTMLInputElement
		sy: HTMLInputElement
		sh: HTMLInputElement
		ox: HTMLInputElement
		oy: HTMLInputElement
		oz: HTMLInputElement
		radius: HTMLInputElement
	}
	private entitySliderWraps!: {
		rot: HTMLDivElement
		radius: HTMLDivElement
	}
	private entitySliderNums!: Record<string, HTMLInputElement>
	private entitySliderSuffixes!: Record<string, HTMLSpanElement>
	private entityShowCuboidsCb!: HTMLInputElement
	private entityShowHullCb!: HTMLInputElement
	private entitySkipUnnamedCb!: HTMLInputElement

	// ACA tab controller
	private acaPanel!: AcaPanelController

	// 3D Collision & Transports overlay state (toggled from shared corner layer bar)
	private collisionVisible = false
	private transportsVisible = false
	private transportIndex: TransportIndex | null = null
	private lastTransportMarkerPos: { gx: number; gy: number; plane: number } | null = null
	private travelHistory = new TravelHistory()
	private travelHistoryDismissed = false
	private transportPickerEl!: HTMLElement
	private travelHistoryEl!: HTMLElement
	private entityTravelBtn!: HTMLButtonElement
	private entityTravelRowEl!: HTMLDivElement
	private entityTravelReqEl!: HTMLDivElement
	private activeEntityTransport: ResolvedTransport | null = null

	constructor(opts: WorkbenchOptions) {
		this.opts = opts
		this.simbaVersion = normalizeCoordMode(opts.initialSimbaVersion)
		this.osrsFormat = normalizeOsrsFormat(opts.initialOsrsFormat)
		this.hoverTooltipEl = opts.hoverTooltipEl ?? this.ensureFallbackTooltip()
		this.contextMenuEl = opts.contextMenuEl ?? this.ensureFallbackContextMenu()
		this.quickInspectorEl = opts.quickInspectorEl ?? this.ensureFallbackQuickInspector()
		this.transportPickerEl = opts.transportPickerEl ?? this.ensureFallbackTransportPicker()
		this.travelHistoryEl = opts.travelHistoryEl ?? this.ensureFallbackTravelHistory()
		this.buildHud()
		this.buildDrawer()
		this.buildRouteTesterPopover()
		this.bindViewerEvents()
		this.bindCanvasEvents()
		this.bindLayoutObserver()
		this.syncHudFromPreset()
		this.syncInspectToggleUi()
		this.syncRouteTesterUi()
		this.syncTravelHistoryUi()
		this.syncCoordModeUi()
		this.syncEntityUi(true)
		this.opts.onDrawerChange?.(this.drawerOpen)
		void this.loadTransportsData()
	}

	private ensureFallbackTransportPicker(): HTMLElement {
		const el = this.el("div", "v3d-transport-picker")
		el.setAttribute("role", "dialog")
		el.setAttribute("aria-label", "Choose transport destination")
		this.opts.canvasEl.parentElement?.appendChild(el)
		return el
	}

	private ensureFallbackTravelHistory(): HTMLElement {
		const el = this.el("div", "v3d-travel-history")
		el.setAttribute("aria-label", "Transport travel history")
		this.opts.canvasEl.parentElement?.appendChild(el)
		return el
	}

	private ensureFallbackTooltip(): HTMLElement {
		const el = this.el("div", "v3d-hover-tooltip")
		this.opts.canvasEl.parentElement?.appendChild(el)
		return el
	}

	private ensureFallbackContextMenu(): HTMLElement {
		const el = this.el("div", "v3d-osrs-menu")
		el.setAttribute("role", "menu")
		this.opts.canvasEl.parentElement?.appendChild(el)
		return el
	}

	private ensureFallbackQuickInspector(): HTMLElement {
		const el = this.el("div", "v3d-quick-inspector")
		this.opts.canvasEl.parentElement?.appendChild(el)
		return el
	}

	private bindLayoutObserver(): void {
		if (typeof ResizeObserver === "undefined") return
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const w = entry.contentRect.width
				if (w > 0 && !this.userToggledDrawer) {
					if (this.currentView === "split" && w < 740 && this.drawerOpen) {
						this.setDrawerOpen(false)
					} else if (this.currentView === "3d" && w >= 900 && !this.drawerOpen) {
						this.setDrawerOpen(true)
					}
				}
			}
		})
		observer.observe(this.opts.rootEl)
		this.cleanupFns.push(() => observer.disconnect())
	}

	/** Called when view mode (`2d`/`split`/`3d`) changes or on mount to apply smart drawer defaults. */
	onViewportLayoutChanged(view: "2d" | "split" | "3d", paneWidth?: number): void {
		const changed = view !== this.currentView
		this.currentView = view
		if (changed) {
			this.userToggledDrawer = false
		}
		if (this.userToggledDrawer) return
		const w = paneWidth ?? this.opts.rootEl.getBoundingClientRect().width
		if (view === "split" && w > 0 && w < 740) {
			this.setDrawerOpen(false)
		} else if (view === "3d" && (w === 0 || w >= 900)) {
			this.setDrawerOpen(true)
		}
	}

	/** Called externally when 2D changes plane so 3D overlays refresh for the new plane. */
	setPlaneUi(plane: number): void {
		const p = Math.max(0, Math.min(3, plane | 0))
		if (this.walkerShowGraph) {
			const cam = this.opts.viewer.getCameraState()
			void this.ensureWalkerChunksAround(cam.gx, cam.gy, p)
		}
		this.opts.overlays.setCollisionOverlay({
			showCollision: this.collisionVisible,
			plane: p,
			radius: DEFAULT_COLLISION_RADIUS
		})
		if (this.transportsVisible) {
			const cam = this.opts.viewer.getCameraState()
			this.refreshTransportOverlayMarkers(cam.gx, cam.gy, p, true)
		}
	}

	/** Called externally when the shared minimalist corner bar toggles Collision, Walker Graph, or Transports. */
	setLayerVisible(layer: SharedLayerKey, visible: boolean): void {
		const { next, changed } = applySharedLayerUpdate(this.sharedLayers, layer, visible)
		this.sharedLayers = next
		if (!changed) return

		if (layer === "walker") {
			this.walkerShowGraph = visible
			if (visible) {
				this.routeModalMinimized = false
			} else if (this.pickMode === "walker-start" || this.pickMode === "walker-end") {
				this.setPickMode("inspect")
			}
			this.syncRouteTesterUi()
			this.opts.overlays.setWalkerOverlay({ visible })
			if (visible) {
				const cam = this.opts.viewer.getCameraState()
				void this.ensureWalkerChunksAround(cam.gx, cam.gy, cam.plane)
			}
		} else if (layer === "collision") {
			this.collisionVisible = visible
			this.opts.overlays.setCollisionOverlay({
				showCollision: visible,
				plane: this.opts.viewer.getCameraState().plane,
				radius: DEFAULT_COLLISION_RADIUS
			})
		} else if (layer === "transports") {
			this.transportsVisible = visible
			if (visible) {
				const cam = this.opts.viewer.getCameraState()
				this.refreshTransportOverlayMarkers(cam.gx, cam.gy, cam.plane, true)
			} else {
				this.opts.overlays.setTransportsOverlay(false)
			}
		}
	}

	destroy(): void {
		this.walkingRoute = false
		this.acaPanel?.destroy()
		this.routeTesterWrap?.remove()
		for (const fn of this.cleanupFns) fn()
		this.cleanupFns.length = 0
	}

	// ---- Slim Single-Row Top HUD ----

	private buildHud(): void {
		const hud = this.opts.hudEl
		hud.innerHTML = ""

		// 1. Inspect toggle (toggles hover cuboid highlight; enabled by default)
		this.inspectBtn = this.el("button", "v3d-btn v3d-inspect-btn is-active") as HTMLButtonElement
		this.inspectBtn.type = "button"
		this.inspectBtn.setAttribute("aria-pressed", "true")
		this.inspectBtn.title = "Toggle 3D object/NPC hover cuboid preview (Shortcut: O)"
		this.inspectBtn.innerHTML =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><span>Inspect</span>'
		this.inspectBtn.addEventListener("click", () => this.toggleInspectHover())

		// 3. Anchored View settings & controls popover (Eye + View)
		this.viewWrap = this.el("div", "v3d-view-wrap") as HTMLDivElement
		this.viewBtn = this.el("button", "v3d-btn v3d-view-btn") as HTMLButtonElement
		this.viewBtn.type = "button"
		this.viewBtn.innerHTML =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg><span>View</span>'
		this.viewBtn.setAttribute("aria-expanded", "false")
		this.viewBtn.title = "Display settings, camera options, and keyboard controls"

		const popover = this.el("div", "v3d-view-popover")
		popover.addEventListener("click", (e) => e.stopPropagation())

		const buildBehaviorRow = (
			label: string,
			target: "npcBehavior" | "monsterBehavior",
			store: Record<EntityBehavior, HTMLButtonElement>
		): HTMLDivElement => {
			const row = this.el("div", "v3d-pop-row")
			const lbl = this.el("span", "v3d-pop-lbl")
			lbl.textContent = label
			const seg = this.el("div", "v3d-seg")
			for (const opt of ENTITY_BEHAVIOR_BUTTONS) {
				const btn = this.el(
					"button",
					opt.activeClass ? `v3d-seg-btn ${opt.activeClass}` : "v3d-seg-btn"
				) as HTMLButtonElement
				btn.type = "button"
				btn.textContent = opt.label
				btn.title = `${label}: ${opt.label}`
				btn.addEventListener("click", () => {
					this.opts.viewer.setPreset({ [target]: opt.value })
					this.syncHudFromPreset()
					this.acaPanel?.markFrameDirty(true)
				})
				seg.appendChild(btn)
				store[opt.value] = btn
			}
			row.append(lbl, seg)
			return row
		}

		const npcBehRow = buildBehaviorRow("3D NPCs", "npcBehavior", this.npcBehaviorBtns)
		const mobBehRow = buildBehaviorRow("3D Mobs", "monsterBehavior", this.monsterBehaviorBtns)
		const entityDivider = this.el("div", "v3d-pop-divider")

		// Brightness row
		const brightRow = this.el("div", "v3d-pop-row")
		const brightLbl = this.el("span", "v3d-pop-lbl")
		brightLbl.textContent = "Brightness"
		this.brightnessSelect = this.el("select", "v3d-select") as HTMLSelectElement
		for (const b of BRIGHTNESS_OPTIONS) {
			const opt = document.createElement("option")
			opt.value = String(b.value)
			opt.textContent = `${b.label} (${b.value.toFixed(1)})`
			this.brightnessSelect.appendChild(opt)
		}
		this.brightnessSelect.addEventListener("change", () => {
			const val = Number(this.brightnessSelect.value) as 0.6 | 0.7 | 0.8 | 0.9
			this.opts.viewer.setPreset({ brightness: val })
			this.acaPanel?.markFrameDirty(true)
		})
		brightRow.append(brightLbl, this.brightnessSelect)

		// Roofs checkbox row
		const roofsRow = this.el("label", "v3d-pop-check")
		this.roofsCb = document.createElement("input")
		this.roofsCb.type = "checkbox"
		this.roofsCb.addEventListener("change", () => {
			this.opts.viewer.setPreset({ hideRoofs: !this.roofsCb.checked })
			this.acaPanel?.markFrameDirty(true)
		})
		const roofsTxt = document.createElement("span")
		roofsTxt.textContent = "Show Roofs"
		roofsRow.append(this.roofsCb, roofsTxt)

		// Camera Mode row: Orbit | Free-fly
		const camRow = this.el("div", "v3d-pop-row")
		const camLbl = this.el("span", "v3d-pop-lbl")
		camLbl.textContent = "Camera"
		const camSeg = this.el("div", "v3d-seg")
		for (const [mode, label] of [
			["orbit", "Orbit"],
			["freecam", "Free-fly"]
		] as ["orbit" | "freecam", string][]) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.textContent = label
			btn.addEventListener("click", () => {
				this.opts.viewer.setPreset({ cameraMode: mode })
				this.syncHudFromPreset()
			})
			camSeg.appendChild(btn)
			this.cameraBtns[mode] = btn
		}
		camRow.append(camLbl, camSeg)

		// OSRS Zoom slider (-100..100; 0..100 matches Options.GetZoomLevel(), <0 extends zoom-out)
		const zoomRow = this.el("div", "v3d-pop-slider v3d-wheel-field")
		zoomRow.title = "Drag slider or scroll wheel (Ctrl+Scroll: ±1)"
		const zoomHead = this.el("div", "v3d-pop-slider-head")
		const zoomLbl = this.el("span", "v3d-pop-lbl")
		zoomLbl.textContent = "OSRS Zoom"
		this.zoomValEl = this.el("span", "v3d-hud-val") as HTMLSpanElement
		zoomHead.append(zoomLbl, this.zoomValEl)
		this.zoomInput = this.el("input", "v3d-range v3d-pop-range") as HTMLInputElement
		this.zoomInput.type = "range"
		this.zoomInput.min = String(OSRS_ZOOM_MIN)
		this.zoomInput.max = String(OSRS_ZOOM_MAX)
		this.zoomInput.step = "1"
		const applyZoomSlider = (z: number) => {
			this.zoomInput.value = String(z)
			this.zoomValEl.textContent =
				z < 0 ? `Ext (${Math.round(osrsZoomToOrbitDistance(z))}t)` : String(z)
			this.opts.viewer.setPreset({ osrsZoom: z })
		}
		this.zoomInput.addEventListener("input", () => {
			applyZoomSlider(Number(this.zoomInput.value))
		})
		zoomRow.addEventListener(
			"wheel",
			(e: WheelEvent) => {
				e.preventDefault()
				e.stopPropagation()
				const step = e.ctrlKey || e.metaKey ? 1 : 5
				const cur = Number(this.zoomInput.value)
				const next = stepSliderByWheel(cur, OSRS_ZOOM_MIN, OSRS_ZOOM_MAX, step, e.deltaY)
				if (next !== cur) applyZoomSlider(next)
			},
			{ passive: false }
		)
		zoomRow.append(zoomHead, this.zoomInput)

		// Draw Distance slider (32..128 tiles)
		const distRow = this.el("div", "v3d-pop-slider v3d-wheel-field")
		distRow.title = "Drag slider or scroll wheel (Ctrl+Scroll: ±1)"
		const distHead = this.el("div", "v3d-pop-slider-head")
		const distLbl = this.el("span", "v3d-pop-lbl")
		distLbl.textContent = "Draw Distance"
		this.distValEl = this.el("span", "v3d-hud-val") as HTMLSpanElement
		distHead.append(distLbl, this.distValEl)
		this.distInput = this.el("input", "v3d-range v3d-pop-range") as HTMLInputElement
		this.distInput.type = "range"
		this.distInput.min = "32"
		this.distInput.max = "128"
		this.distInput.step = "1"
		const applyDistSlider = (d: number) => {
			this.distInput.value = String(d)
			this.distValEl.textContent = `${d}t`
			this.opts.viewer.setPreset({ drawDistance: d })
		}
		this.distInput.addEventListener("input", () => {
			applyDistSlider(Number(this.distInput.value))
		})
		distRow.addEventListener(
			"wheel",
			(e: WheelEvent) => {
				e.preventDefault()
				e.stopPropagation()
				const step = e.ctrlKey || e.metaKey ? 1 : 4
				const cur = Number(this.distInput.value)
				const next = stepSliderByWheel(cur, 32, 128, step, e.deltaY)
				if (next !== cur) applyDistSlider(next)
			},
			{ passive: false }
		)
		distRow.append(distHead, this.distInput)

		// Divider + Keyboard Controls reference
		const divider = this.el("div", "v3d-pop-divider")
		const keysTitle = this.el("div", "v3d-pop-sec-title")
		keysTitle.textContent = "Controls"
		const keysList = this.el("div", "v3d-pop-keys")
		const shortcuts: [string, string][] = [
			["WASD", "Move camera"],
			["Space / C", "Up / Down"],
			["Shift", "Fast move"],
			["Drag", "Look / Orbit"],
			["Ctrl+Click", "Copy tile coord"],
			["Ctrl+Drag", "Draw 3D Box"],
			["Ctrl+Shift+Click", "Start 3D Polygon"],
			["Click", "Inspect / Pin tile"],
			["Right-Click", "OSRS options menu"],
			["Dbl-Click", "Travel / Focus tile"],
			["Alt+← / →", "Travel Back / Forward"],
			["O", "Inspect hover"],
			["Esc", "Cancel / Close"]
		]
		for (const [k, desc] of shortcuts) {
			const row = this.el("div", "v3d-help-row")
			const kbd = this.el("kbd", "v3d-kbd")
			kbd.textContent = k
			const span = document.createElement("span")
			span.textContent = desc
			row.append(kbd, span)
			keysList.appendChild(row)
		}

		const acaDivider = this.el("div", "v3d-pop-divider")
		const acaKeysTitle = this.el("div", "v3d-pop-sec-title")
		acaKeysTitle.textContent = "ACA Shortcuts"
		const acaKeysList = this.el("div", "v3d-pop-keys")
		const acaShortcuts: [string, string][] = [
			["1–8 / Shift+1–8", "Select / Toggle slot"],
			["Ctrl+Click", "Multi-select slot / chip"],
			["H / F / P", "Highlight / Freeze / Pick"],
			["Ctrl+Z / Shift+Z", "Undo / Redo"],
			["Del", "Remove selected chip(s)"]
		]
		for (const [k, desc] of acaShortcuts) {
			const row = this.el("div", "v3d-help-row")
			const kbd = this.el("kbd", "v3d-kbd")
			kbd.textContent = k
			const span = document.createElement("span")
			span.textContent = desc
			row.append(kbd, span)
			acaKeysList.appendChild(row)
		}

		popover.append(
			npcBehRow,
			mobBehRow,
			entityDivider,
			brightRow,
			roofsRow,
			camRow,
			zoomRow,
			distRow,
			divider,
			keysTitle,
			keysList,
			acaDivider,
			acaKeysTitle,
			acaKeysList
		)

		this.viewBtn.addEventListener("click", (e) => {
			e.stopPropagation()
			const open = this.viewWrap.classList.toggle("is-open")
			this.viewBtn.setAttribute("aria-expanded", open ? "true" : "false")
			this.viewBtn.classList.toggle("is-active", open)
			if (open) {
				this.syncHudFromPreset()
			}
		})
		const closeViewOnOutside = (e: MouseEvent) => {
			if (!this.viewWrap.contains(e.target as Node)) {
				this.closeViewPopover()
			}
		}
		document.addEventListener("click", closeViewOnOutside)
		this.cleanupFns.push(() => document.removeEventListener("click", closeViewOnOutside))
		this.viewWrap.append(this.viewBtn, popover)

		hud.appendChild(this.el("div", "v3d-hud-spacer"))

		// Right-side floating buttons: [Eye View] [Inspect] [Wrench Workbench] (+ Fullscreen appended by sync3d)
		hud.append(this.viewWrap, this.inspectBtn)

		this.drawerToggleBtn = this.el("button", "v3d-btn v3d-wb-toggle is-active") as HTMLButtonElement
		this.drawerToggleBtn.type = "button"
		this.drawerToggleBtn.innerHTML =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg><span>Workbench</span>'
		this.drawerToggleBtn.title = "Expand or collapse the Workbench panel"
		this.drawerToggleBtn.addEventListener("click", () => {
			this.userToggledDrawer = true
			this.setDrawerOpen(!this.drawerOpen)
		})
		hud.appendChild(this.drawerToggleBtn)
	}

	private closeViewPopover(): void {
		if (!this.viewWrap) return
		this.viewWrap.classList.remove("is-open")
		this.viewBtn?.setAttribute("aria-expanded", "false")
		this.viewBtn?.classList.remove("is-active")
	}

	/** Clears stale 3D area hover feedback when the active selection clears or enters draw mode. */
	setAreaSelectionUi(sel: AreaSelectionPayload | null): void {
		if (!sel || sel.inProgress || (sel.mode !== "circle" && sel.vertices.length < 3)) {
			this.opts.overlays.setAreaEditHover(null)
		}
	}

	private toggleInspectHover(): void {
		if (this.pickMode !== "inspect") {
			this.inspectHoverEnabled = true
			this.setPickMode("inspect")
			return
		}
		this.inspectHoverEnabled = !this.inspectHoverEnabled
		if (!this.inspectHoverEnabled) {
			this.clearHoverInspect()
		}
		this.syncInspectToggleUi()
	}

	private syncInspectToggleUi(): void {
		const active = this.pickMode === "inspect" && this.inspectHoverEnabled
		if (this.inspectBtn) {
			this.inspectBtn.classList.toggle("is-active", active)
			this.inspectBtn.setAttribute("aria-pressed", active ? "true" : "false")
		}
	}

	private setDrawerOpen(open: boolean): void {
		this.drawerOpen = open
		this.opts.drawerEl.classList.toggle("is-collapsed", !this.drawerOpen)
		this.drawerToggleBtn?.classList.toggle("is-active", this.drawerOpen)
		this.drawerToggleBtn?.classList.toggle("is-collapsed-hint", !this.drawerOpen)
		this.acaPanel?.onTabVisibilityChanged(this.drawerOpen && this.activeTab === "aca")
		this.opts.onDrawerChange?.(this.drawerOpen)
	}

	private setActiveTab(tab: WorkbenchTab): void {
		const prevTab = this.activeTab
		this.activeTab = tab
		for (const { id: tid } of WORKBENCH_TABS) {
			const active = tid === tab
			this.tabBtns[tid]?.classList.toggle("is-active", active)
			this.tabBtns[tid]?.setAttribute("aria-selected", active ? "true" : "false")
			this.tabPanels[tid]?.classList.toggle("is-active", active)
		}
		if (prevTab === "aca" && tab !== "aca" && this.pickMode === "aca-pixel") {
			this.setPickMode("inspect")
		}
		this.acaPanel?.onTabVisibilityChanged(this.drawerOpen && this.activeTab === "aca")
	}

	setSimbaVersion(v: SimbaVersion, emit = true): void {
		const next = normalizeCoordMode(v)
		const changed = this.simbaVersion !== next
		this.simbaVersion = next
		this.verBtns["1.4"]?.classList.toggle("is-active", next === "1.4")
		this.verBtns["2.0"]?.classList.toggle("is-active", next === "2.0")
		this.verBtns["osrs"]?.classList.toggle("is-active", next === "osrs")
		if (next === "osrs" && this.activeTab === "aca") {
			this.setActiveTab("entity")
		}
		this.syncCoordModeUi()
		this.syncWalkerCopyBtnLabel()
		this.renderPickedMeta()
		this.syncEntityUi(true)
		if (next === "1.4" || next === "2.0") {
			this.acaPanel?.setSimbaTarget(next === "1.4" ? "1400" : "2000")
		}
		if (emit && changed) {
			this.opts.onSimbaVersionChange?.(next)
		}
	}

	setOsrsFormat(format: OsrsExportFormat, emit = true): void {
		const next = normalizeOsrsFormat(format)
		const changed = this.osrsFormat !== next
		this.osrsFormat = next
		for (const fmtId of OSRS_FORMATS) {
			const btn = this.entityOsrsFmtBtns[fmtId]
			if (!btn) continue
			const active = fmtId === next
			btn.classList.toggle("is-active", active)
			btn.setAttribute("aria-pressed", active ? "true" : "false")
		}
		if (this.simbaVersion === "osrs") {
			this.syncWalkerCopyBtnLabel()
			this.syncEntityUi(true)
		}
		if (emit && changed) {
			this.opts.onOsrsFormatChange?.(next)
		}
	}

	private isOsrsMode(): boolean {
		return this.simbaVersion === "osrs"
	}

	private syncCoordModeUi(): void {
		const isOsrs = this.isOsrsMode()
		if (this.tabBtns?.aca) {
			this.tabBtns.aca.hidden = isOsrs
		}
		if (this.entityGeomCard) {
			this.entityGeomCard.hidden = isOsrs
		}
		if (this.entityColorsBtn) {
			this.entityColorsBtn.hidden = isOsrs
		}
		if (this.entityCodeActionsEl) {
			this.entityCodeActionsEl.hidden = isOsrs
		}
		if (this.entityOsrsFmtBar) {
			this.entityOsrsFmtBar.hidden = !isOsrs
			for (const fmtId of OSRS_FORMATS) {
				const btn = this.entityOsrsFmtBtns[fmtId]
				if (!btn) continue
				const active = fmtId === this.osrsFormat
				btn.classList.toggle("is-active", active)
				btn.setAttribute("aria-pressed", active ? "true" : "false")
			}
		}
		if (this.entityOsrsDetailsEl) {
			this.entityOsrsDetailsEl.hidden = !isOsrs || !this.pickedMeta
		}
		if (this.entityCuboidOptLbl) {
			this.entityCuboidOptLbl.hidden = isOsrs
		}
		if (this.entityHullOptLbl) {
			this.entityHullOptLbl.hidden = isOsrs
		}
		if (this.entityCodeTitleSpan) {
			this.entityCodeTitleSpan.textContent = isOsrs ? "OSRS Export" : "Live Pascal Snippet"
		}
		if (this.entityCodeCopyBtn) {
			this.entityCodeCopyBtn.title = isOsrs
				? "Copy OSRS export to clipboard"
				: "Copy Pascal snippet to clipboard"
		}
		if (this.entityCodeEl) {
			this.entityCodeEl.readOnly = isOsrs
			this.entityCodeEl.placeholder = isOsrs
				? "Click an object or NPC in 3D to export OSRS details"
				: "Paste TRSObjectV2 / TRSNPCV2 / TEntity code to preview in 3D"
			this.entityCodeEl.setAttribute("aria-label", isOsrs ? "OSRS Export" : "Live Pascal Snippet")
		}
	}

	private syncHudFromPreset(): void {
		const p = this.opts.viewer.getPreset()
		if (this.brightnessSelect) this.brightnessSelect.value = String(p.brightness)
		if (this.roofsCb) this.roofsCb.checked = !p.hideRoofs
		for (const opt of ENTITY_BEHAVIOR_BUTTONS) {
			this.npcBehaviorBtns[opt.value]?.classList.toggle("is-active", p.npcBehavior === opt.value)
			this.monsterBehaviorBtns[opt.value]?.classList.toggle(
				"is-active",
				p.monsterBehavior === opt.value
			)
		}
		if (this.zoomInput) {
			const z = Math.round(p.osrsZoom)
			this.zoomInput.value = String(z)
			this.zoomValEl.textContent =
				z < 0 ? `Ext (${Math.round(osrsZoomToOrbitDistance(z))}t)` : String(z)
		}
		if (this.distInput) {
			const d = Math.round(Math.max(32, Math.min(128, p.drawDistance)))
			this.distInput.value = String(d)
			this.distValEl.textContent = `${d}t`
		}
		this.cameraBtns.orbit?.classList.toggle("is-active", p.cameraMode === "orbit")
		this.cameraBtns.freecam?.classList.toggle("is-active", p.cameraMode === "freecam")
	}

	// ---- Collapsible Workbench Drawer ----

	private buildDrawer(): void {
		const drawer = this.opts.drawerEl
		drawer.innerHTML = ""

		// Header (Simba 1.4 | Simba 2.0 | OSRS switcher lives in the global top bar)
		const header = this.el("div", "v3d-drawer-header")
		const title = this.el("span", "v3d-drawer-title")
		title.textContent = "Workbench"
		this.verBtns = {} as never
		header.append(title)
		drawer.appendChild(header)

		// Tab bar
		const tabBar = this.el("div", "v3d-tabs")
		tabBar.setAttribute("role", "tablist")
		tabBar.setAttribute("aria-label", "Workbench sections")
		this.tabBtns = {} as never
		this.tabPanels = {} as never

		const tabBody = this.el("div", "v3d-tab-body")

		for (const { id, label } of WORKBENCH_TABS) {
			const btn = this.el("button", "v3d-tab-btn") as HTMLButtonElement
			btn.type = "button"
			btn.setAttribute("role", "tab")
			btn.setAttribute("aria-selected", id === this.activeTab ? "true" : "false")
			btn.innerHTML = `${WORKBENCH_TAB_ICONS[id]}<span>${label}</span>`
			btn.classList.toggle("is-active", id === this.activeTab)
			btn.addEventListener("click", () => {
				this.setActiveTab(id)
			})
			tabBar.appendChild(btn)
			this.tabBtns[id] = btn

			const panel = this.el("div", "v3d-tab-panel") as HTMLDivElement
			panel.setAttribute("role", "tabpanel")
			panel.classList.toggle("is-active", id === this.activeTab)
			tabBody.appendChild(panel)
			this.tabPanels[id] = panel
		}

		drawer.append(tabBar, tabBody)

		this.buildEntityTab(this.tabPanels.entity)
		this.buildAcaTab(this.tabPanels.aca)
	}

	// ---- Bottom-Right Route Tester Modal (anchored to WaspWeb Graph toggle) ----

	private buildRouteTesterPopover(): void {
		this.routeTesterWrap = this.el("div", "v3d-route-wrap") as HTMLDivElement
		this.routeTesterWrap.dataset.state = "hidden"

		this.routeTesterPanel = this.el("div", "v3d-route-panel") as HTMLDivElement
		this.routeTesterPanel.setAttribute("role", "dialog")
		this.routeTesterPanel.setAttribute("aria-label", "Route Tester")

		const head = this.el("div", "v3d-route-head")
		const title = this.el("span", "v3d-route-title")
		title.textContent = "Route Tester"

		const minBtn = this.el("button", "v3d-route-min-btn") as HTMLButtonElement
		minBtn.type = "button"
		minBtn.textContent = "−"
		minBtn.title = "Minimize Route Tester (keeps WaspWeb Graph visible)"
		minBtn.setAttribute("aria-label", "Minimize Route Tester")
		minBtn.addEventListener("click", () => {
			this.routeModalMinimized = true
			if (this.pickMode === "walker-start" || this.pickMode === "walker-end") {
				this.setPickMode("inspect")
			}
			this.syncRouteTesterUi()
		})
		head.append(title, minBtn)

		const body = this.el("div", "v3d-route-body")

		const legend = this.el("div", "v3d-route-legend")
		const legendItems: [string, string][] = [
			["is-edge", "Edges"],
			["is-link", "Links"],
			["is-door", "Doors"]
		]
		for (const [cls, text] of legendItems) {
			const item = this.el("span", "v3d-route-legend-item")
			const dot = this.el("span", `v3d-route-dot ${cls}`)
			item.append(dot, document.createTextNode(text))
			legend.appendChild(item)
		}

		const pickRow = this.el("div", "v3d-row")
		this.walkerStartBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.walkerStartBtn.type = "button"
		this.walkerStartBtn.textContent = "Set Start"
		this.walkerStartBtn.addEventListener("click", () => {
			this.setPickMode(this.pickMode === "walker-start" ? "inspect" : "walker-start")
		})

		this.walkerEndBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.walkerEndBtn.type = "button"
		this.walkerEndBtn.textContent = "Set End"
		this.walkerEndBtn.addEventListener("click", () => {
			this.setPickMode(this.pickMode === "walker-end" ? "inspect" : "walker-end")
		})

		const clearBtn = this.el("button", "v3d-btn is-danger") as HTMLButtonElement
		clearBtn.type = "button"
		clearBtn.textContent = "Clear"
		clearBtn.addEventListener("click", () => {
			this.walkingRoute = false
			this.walkerStart = null
			this.walkerEnd = null
			this.walkerRoute = null
			this.walkerRouteTiles = []
			this.walkerWalkBtn.textContent = "Walk Route"
			this.opts.overlays.setWalkerOverlay({ route: [], routeStart: null, routeEnd: null })
			this.updateWalkerSummary()
		})
		pickRow.append(this.walkerStartBtn, this.walkerEndBtn, clearBtn)

		this.walkerSummaryEl = this.el("div", "v3d-meta v3d-route-summary") as HTMLDivElement
		this.walkerSummaryEl.textContent = "Pick Start and End tiles in 3D to compute a route."

		const actionRow = this.el("div", "v3d-row")
		this.walkerWalkBtn = this.el("button", "v3d-btn is-primary") as HTMLButtonElement
		this.walkerWalkBtn.type = "button"
		this.walkerWalkBtn.textContent = "Walk Route"
		this.walkerWalkBtn.addEventListener("click", () => this.toggleWalkRoute())

		this.walkerCopyBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.walkerCopyBtn.type = "button"
		this.syncWalkerCopyBtnLabel()
		this.walkerCopyBtn.addEventListener("click", () => this.copyRouteTpa())

		actionRow.append(this.walkerWalkBtn, this.walkerCopyBtn)
		body.append(legend, pickRow, this.walkerSummaryEl, actionRow)
		this.routeTesterPanel.append(head, body)

		this.routeTesterPillBtn = this.el("button", "v3d-route-pill") as HTMLButtonElement
		this.routeTesterPillBtn.type = "button"
		this.routeTesterPillBtn.textContent = "Route Tester"
		this.routeTesterPillBtn.title = "Show Route Tester"
		this.routeTesterPillBtn.addEventListener("click", () => {
			this.routeModalMinimized = false
			this.syncRouteTesterUi()
		})

		this.routeTesterWrap.append(this.routeTesterPanel, this.routeTesterPillBtn)

		const mountHost =
			this.opts.routeTesterSlotEl ?? this.opts.canvasEl.parentElement ?? this.opts.rootEl
		mountHost.appendChild(this.routeTesterWrap)
	}

	private syncWalkerCopyBtnLabel(): void {
		if (!this.walkerCopyBtn) return
		if (this.isOsrsMode()) {
			const fmtLabel = OSRS_FORMAT_LABELS[this.osrsFormat]
			this.walkerCopyBtn.textContent = `Copy Route (${fmtLabel})`
			this.walkerCopyBtn.title = `Copy route as native OSRS tiles (${fmtLabel})`
			return
		}
		this.walkerCopyBtn.textContent = `Copy TPA (${this.simbaVersion})`
		this.walkerCopyBtn.title = `Copy route as Simba ${this.simbaVersion} TPointArray`
	}

	private syncRouteTesterUi(): void {
		if (!this.routeTesterWrap) return
		const state = resolveRouteTesterDisplay(this.walkerShowGraph, this.routeModalMinimized)
		this.routeTesterWrap.dataset.state = state
		this.routeTesterWrap.classList.toggle("is-open", state !== "hidden")
		this.routeTesterWrap.classList.toggle("is-minimized", state === "minimized")
	}

	private async ensureWalkerChunksAround(gx: number, gy: number, plane: number): Promise<void> {
		const cx = Math.floor(gx / 64)
		const cy = Math.floor(gy / 64)
		const key = `${plane}:${cx}-${cy}`
		if (key === this.lastGraphChunkKey && this.walkerChunkData.size > 0) {
			this.rebuildWalkerOverlayGeometry(plane, cx, cy)
			return
		}
		this.lastGraphChunkKey = key

		const tasks: Promise<void>[] = []
		for (let dx = -1; dx <= 1; dx++) {
			for (let dy = -1; dy <= 1; dy++) {
				const ncx = cx + dx
				const ncy = cy + dy
				const chunkName = `${ncx}-${ncy}`
				const tag = `${plane}/${chunkName}`
				if (this.walkerGraph.hasChunk(plane, chunkName) || this.walkerPending.has(tag)) continue
				this.walkerPending.add(tag)

				const url = `${this.opts.tilesBase}data_osrs/graphs/${plane}/${chunkName}.json${this.opts.tileStamp}`
				tasks.push(
					fetch(url, PRIVACY_FETCH_INIT)
						.then((res) => (res.ok ? (res.json() as Promise<GraphChunkJson>) : null))
						.then((data) => {
							if (data && Array.isArray(data.nodes)) {
								this.walkerGraph.addChunk(plane, chunkName, data)
								this.walkerChunkData.set(tag, data)
							}
						})
						.catch(() => {})
						.finally(() => {
							this.walkerPending.delete(tag)
						})
				)
			}
		}

		if (tasks.length > 0) {
			await Promise.all(tasks)
		}
		this.rebuildWalkerOverlayGeometry(plane, cx, cy)
		if (this.walkerStart && this.walkerEnd) {
			this.recomputeWalkerRoute(plane)
		}
	}

	private rebuildWalkerOverlayGeometry(plane: number, cx: number, cy: number): void {
		const nodes: Vec2[] = []
		const edges: [Vec2, Vec2][] = []
		const links: [Vec2, Vec2][] = []
		const doors: Vec2[] = []

		for (let dx = -1; dx <= 1; dx++) {
			for (let dy = -1; dy <= 1; dy++) {
				const data = this.walkerChunkData.get(`${plane}/${cx + dx}-${cy + dy}`)
				if (!data) continue
				const chunkTiles = data.nodes.map(([wx, wy]) => graphWalkerToTile(wx, wy))
				for (const pt of chunkTiles) nodes.push(pt)
				for (const [a, b] of data.edges ?? []) {
					if (chunkTiles[a] && chunkTiles[b]) edges.push([chunkTiles[a], chunkTiles[b]])
				}
				for (const [a, tx, ty] of data.links ?? []) {
					const fromRaw = data.nodes[a]
					if (!fromRaw || !chunkTiles[a]) continue
					if (fromRaw[1] > ty || (fromRaw[1] === ty && fromRaw[0] > tx)) continue
					links.push([chunkTiles[a], graphWalkerToTile(tx, ty)])
				}
				for (const [dxw, dyw] of data.doors ?? []) {
					doors.push(graphWalkerToTile(dxw, dyw))
				}
			}
		}

		this.opts.overlays.setWalkerOverlay({
			visible: this.walkerShowGraph,
			plane,
			nodes,
			edges,
			links,
			doors
		})
	}

	private recomputeWalkerRoute(plane: number): void {
		if (!this.walkerStart || !this.walkerEnd) {
			this.walkerRoute = null
			this.walkerRouteTiles = []
			this.opts.overlays.setWalkerOverlay({ route: [] })
			this.updateWalkerSummary()
			return
		}
		const res = this.walkerGraph.findPath(plane, this.walkerStart, this.walkerEnd)
		this.walkerRoute = res
		this.walkerRouteTiles = res.points.map(([wx, wy]) => graphWalkerToTile(wx, wy))
		this.opts.overlays.setWalkerOverlay({ route: this.walkerRouteTiles })
		this.updateWalkerSummary()
	}

	private updateWalkerSummary(): void {
		const startTile = this.walkerStart
			? graphWalkerToTile(this.walkerStart[0], this.walkerStart[1])
			: null
		const endTile = this.walkerEnd ? graphWalkerToTile(this.walkerEnd[0], this.walkerEnd[1]) : null

		this.walkerSummaryEl.innerHTML = ""
		if (!startTile && !endTile) {
			this.walkerSummaryEl.textContent = "Pick Start and End tiles in 3D to compute a route."
			return
		}
		const lines: string[] = []
		if (startTile) lines.push(`Start: (${Math.floor(startTile[0])}, ${Math.floor(startTile[1])})`)
		if (endTile) lines.push(`End: (${Math.floor(endTile[0])}, ${Math.floor(endTile[1])})`)

		if (this.walkerRoute) {
			if (this.walkerRoute.found) {
				const tilesDist = (this.walkerRoute.distance / 4).toFixed(1)
				lines.push(
					`Route: ${this.walkerRoute.points.length} nodes · ${tilesDist} tiles · ${this.walkerRoute.doors.length} door(s)`
				)
			} else {
				lines.push("Unreachable: no path found across loaded chunks.")
			}
		}
		this.walkerSummaryEl.textContent = lines.join("\n")
		this.walkerSummaryEl.style.whiteSpace = "pre-line"
	}

	private toggleWalkRoute(): void {
		if (this.walkingRoute) {
			this.walkingRoute = false
			this.walkerWalkBtn.textContent = "Walk Route"
			return
		}
		if (this.walkerRouteTiles.length < 2) {
			this.opts.notify?.("Compute a valid route first")
			return
		}
		if (this.opts.viewer.getPreset().cameraMode !== "orbit") {
			this.opts.viewer.setPreset({ cameraMode: "orbit" })
			this.syncHudFromPreset()
		}
		const first = this.walkerRouteTiles[0]
		const cam = this.opts.viewer.getCameraState()
		this.opts.viewer.teleport(first[0], first[1], cam.plane)
		this.walkRouteIndex = 1
		this.walkingRoute = true
		this.walkerWalkBtn.textContent = "Stop Walk"
		const next = this.walkerRouteTiles[1]
		this.opts.viewer.walkToTile(next[0] - 0.5, next[1] - 0.5)
	}

	private copyRouteTpa(): void {
		if (!this.walkerRoute || !this.walkerRoute.found || this.walkerRoute.points.length === 0) {
			this.opts.notify?.("No route to copy")
			return
		}
		const plane = this.opts.viewer.getCameraState().plane
		if (this.isOsrsMode()) {
			const tiles = this.walkerRoute.points.map(([wx, wy]): [number, number] => {
				const [gx, gy] = graphWalkerToTile(wx, wy)
				return [Math.floor(gx), Math.floor(gy)]
			})
			const text = formatOsrsTileList(tiles, plane, this.osrsFormat)
			copyToClipboard(text, this.opts.notify, `OSRS route (${OSRS_FORMAT_LABELS[this.osrsFormat]})`)
			return
		}
		const off = plane * PLANE_X_OFFSET
		let text: string
		if (this.simbaVersion === "1.4") {
			const pts = this.walkerRoute.points.map(([wx, wy]) => `[${wx + off}, ${wy}]`).join(", ")
			text = `[${pts}]`
		} else {
			const pts = this.walkerRoute.points
				.map(([wx, wy]) => {
					const [x2, y2] = walker1400CoordToSimba2000(wx + off, wy, "object")
					return `[${x2}, ${y2}]`
				})
				.join(", ")
			text = `[${pts}]`
		}
		copyToClipboard(text, this.opts.notify, `Simba ${this.simbaVersion} TPointArray`)
	}

	// ---- Tab 2: ObjectV2 / NPCV2 ----

	private buildEntityTab(panel: HTMLDivElement): void {
		const pickCard = this.el("div", "v3d-card v3d-picker-card")
		const title = this.el("div", "v3d-card-title")
		const titleSpan = document.createElement("span")
		titleSpan.textContent = "Selected Entity"

		this.entityClearBtn = this.el("button", "v3d-btn v3d-btn-xs is-danger") as HTMLButtonElement
		this.entityClearBtn.type = "button"
		this.entityClearBtn.textContent = "Clear"
		this.entityClearBtn.title = "Clear selected object/NPC cuboid & snippet"
		this.entityClearBtn.addEventListener("click", () => {
			this.clearSelectedEntity()
		})
		title.append(titleSpan, this.entityClearBtn)

		this.entityMetaEl = this.el("div", "v3d-entity-summary is-empty") as HTMLDivElement
		this.entityMetaEl.textContent =
			"Click any object or NPC in 3D to inspect · Shift+Click to add/remove instances."

		const actRow = this.el("div", "v3d-entity-actions")
		this.entityNearbyBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.entityNearbyBtn.type = "button"
		this.entityNearbyBtn.textContent = "Select Nearby"
		this.entityNearbyBtn.title =
			"Load all instances of the selected object/NPC within 20 tiles (or Shift+Click individual ones in 3D)"
		this.entityNearbyBtn.addEventListener("click", () => {
			void this.selectNearbyInstances()
		})

		this.entityColorsBtn = this.el("button", "v3d-btn is-primary") as HTMLButtonElement
		this.entityColorsBtn.type = "button"
		this.entityColorsBtn.textContent = "Pick Colors"
		this.entityColorsBtn.title = "Open ACA with this entity's colors loaded & highlighted"
		this.entityColorsBtn.addEventListener("click", () => {
			if (!this.pickedMeta) return
			this.setDrawerOpen(true)
			this.setActiveTab("aca")
			this.acaPanel?.activateColorDebugForEntity(
				this.pickedMeta.dumpColors,
				this.pickedMeta.name
			)
		})
		actRow.append(this.entityNearbyBtn, this.entityColorsBtn)

		this.entityTravelRowEl = this.el("div", "v3d-entity-travel-row") as HTMLDivElement
		this.entityTravelRowEl.hidden = true
		this.entityTravelBtn = this.el("button", "v3d-btn v3d-btn-transport") as HTMLButtonElement
		this.entityTravelBtn.type = "button"
		this.entityTravelBtn.addEventListener("click", () => {
			if (this.activeEntityTransport) {
				this.triggerTransport(this.activeEntityTransport)
			}
		})
		this.entityTravelReqEl = this.el("div", "v3d-entity-travel-req") as HTMLDivElement
		this.entityTravelRowEl.append(this.entityTravelBtn, this.entityTravelReqEl)

		// Collapsible display & picker options (keeps main picker card clean)
		const optsDetails = this.el("details", "v3d-picker-opts") as HTMLDetailsElement
		const optsSummary = document.createElement("summary")
		const optsLabel = document.createElement("span")
		optsLabel.textContent = "Display & Picker Options"
		this.entityOptsSummaryEl = this.el("span", "v3d-picker-opts-hint") as HTMLSpanElement
		optsSummary.append(optsLabel, this.entityOptsSummaryEl)
		optsDetails.appendChild(optsSummary)

		const updateOptsSummary = () => {
			const active: string[] = []
			if (this.entityShowCuboidsCb?.checked) active.push("Cuboids")
			if (this.entityShowHullCb?.checked) active.push("Hull")
			if (this.entitySkipUnnamedCb?.checked) active.push("Skip scenery")
			this.entityOptsSummaryEl.textContent = active.length > 0 ? active.join(" · ") : "None"
		}

		const optsBody = this.el("div", "v3d-picker-opts-body")
		const cubLbl = this.el("label", "v3d-check") as HTMLLabelElement
		this.entityCuboidOptLbl = cubLbl
		this.entityShowCuboidsCb = document.createElement("input")
		this.entityShowCuboidsCb.type = "checkbox"
		this.entityShowCuboidsCb.checked = true
		this.entityShowCuboidsCb.addEventListener("change", () => {
			this.opts.overlays.showCuboids = this.entityShowCuboidsCb.checked
			updateOptsSummary()
		})
		cubLbl.append(this.entityShowCuboidsCb, document.createTextNode("3D Cuboids"))

		const hullLbl = this.el("label", "v3d-check") as HTMLLabelElement
		this.entityHullOptLbl = hullLbl
		hullLbl.title = "Draw 2D screen convex hull projected from the 3D cuboid (used by ACA)"
		this.entityShowHullCb = document.createElement("input")
		this.entityShowHullCb.type = "checkbox"
		this.entityShowHullCb.checked = this.showMm2msHull
		this.entityShowHullCb.addEventListener("change", () => {
			this.showMm2msHull = this.entityShowHullCb.checked
			this.hullDirty = true
			updateOptsSummary()
			if (this.acaPanel?.hasActiveOverlay()) {
				this.acaPanel.renderActiveOverlay()
			} else if (!this.showMm2msHull) {
				this.clear2DOverlay()
			}
		})
		hullLbl.append(this.entityShowHullCb, document.createTextNode("Screen Hull (MM2MS)"))

		const skipLbl = this.el("label", "v3d-check")
		skipLbl.title =
			"Ignore unnamed decorative scenery props on hover/click (hold Shift to inspect raw scenery)"
		this.entitySkipUnnamedCb = document.createElement("input")
		this.entitySkipUnnamedCb.type = "checkbox"
		this.entitySkipUnnamedCb.checked = this.skipUnnamedScenery
		this.entitySkipUnnamedCb.addEventListener("change", () => {
			this.skipUnnamedScenery = this.entitySkipUnnamedCb.checked
			updateOptsSummary()
			if (this.skipUnnamedScenery && this.lastHoverHit && isUnnamedDecorativeLoc(this.lastHoverHit)) {
				this.clearHoverInspect()
			}
		})
		skipLbl.append(this.entitySkipUnnamedCb, document.createTextNode("Skip unnamed scenery"))

		optsBody.append(cubLbl, hullLbl, skipLbl)
		optsDetails.appendChild(optsBody)
		updateOptsSummary()

		pickCard.append(title, this.entityMetaEl, actRow, this.entityTravelRowEl, optsDetails)
		panel.appendChild(pickCard)

		// Native OSRS Entity Details card (visible only in OSRS mode when an entity is selected)
		this.entityOsrsDetailsEl = this.el("div", "v3d-card v3d-osrs-details") as HTMLDivElement
		this.entityOsrsDetailsEl.hidden = true
		panel.appendChild(this.entityOsrsDetailsEl)

		// Geometry controls (Q3: grouped Size X/Y/H + Offset X/Y/Z + full-width Rotation/Wander Radius + Reset)
		const geomCard = this.el("div", "v3d-card") as HTMLDivElement
		this.entityGeomCard = geomCard
		const gTitle = this.el("div", "v3d-card-title")
		const gTitleSpan = document.createElement("span")
		gTitleSpan.textContent = "Cuboid Dimensions & Offset"

		this.entityResetBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
		this.entityResetBtn.type = "button"
		this.entityResetBtn.textContent = "Reset"
		this.entityResetBtn.title = "Reset dimensions, offset, and rotation/radius back to entity defaults"
		this.entityResetBtn.disabled = true
		this.entityResetBtn.addEventListener("click", () => this.resetEntityGeometry())
		gTitle.append(gTitleSpan, this.entityResetBtn)

		this.entitySliderNums = {}
		this.entitySliderSuffixes = {}
		const mkSlider = (
			parent: HTMLElement,
			key: string,
			label: string,
			min: number,
			max: number,
			step: number,
			getValue: () => number,
			onChange: (val: number) => void,
			opts?: {
				formatSuffix?: (val: number) => string
				centered?: boolean
				fullWidth?: boolean
				fineStep?: number
			}
		): { input: HTMLInputElement; wrap: HTMLDivElement } => {
			const integerOnly = step >= 1 && (!opts?.fineStep || opts.fineStep >= 1)
			const formatNum = (v: number) => (integerOnly ? String(Math.round(v)) : v.toFixed(2))
			const formatSuffix = opts?.formatSuffix
			const decimals = step < 1 ? Math.min(4, (String(step).split(".")[1] ?? "").length) : 0

			const wrap = this.el(
				"div",
				`v3d-field v3d-wheel-field${opts?.fullWidth ? " is-full" : ""}`
			) as HTMLDivElement
			wrap.title = opts?.fineStep
				? `Drag slider, scroll (±${step}, Ctrl+Scroll: ±${opts.fineStep}), or click value to type`
				: "Drag slider, scroll wheel, or click value to type exact number"

			const head = this.el("div", "v3d-field-head")
			const nameSpan = this.el("span", "v3d-field-name")
			nameSpan.textContent = label

			const valWrap = this.el("span", "v3d-field-val")
			const numInput = this.el("input", "v3d-slider-num") as HTMLInputElement
			numInput.type = "text"
			numInput.inputMode = integerOnly ? "numeric" : "decimal"
			numInput.spellcheck = false
			numInput.setAttribute("aria-label", label)
			valWrap.appendChild(numInput)

			let suffixSpan: HTMLSpanElement | undefined
			if (formatSuffix) {
				suffixSpan = this.el("span", "v3d-slider-suffix") as HTMLSpanElement
				valWrap.appendChild(suffixSpan)
				this.entitySliderSuffixes[key] = suffixSpan
			}

			head.append(nameSpan, valWrap)

			const input = document.createElement("input")
			input.type = "range"
			input.className = opts?.centered ? "v3d-dark-range is-centered" : "v3d-dark-range"
			input.min = String(min)
			input.max = String(max)
			input.step = "any"

			const applyValue = (v: number, fromTyping = false) => {
				if (!fromTyping) {
					numInput.value = formatNum(v)
				}
				if (suffixSpan && formatSuffix) {
					suffixSpan.textContent = formatSuffix(v)
				}
				input.value = String(v)
				onChange(v)
				this.syncEntityUi(true)
			}

			input.addEventListener("input", () => {
				const raw = Number(input.value)
				const snapped = Math.max(min, Math.min(max, Math.round((raw - min) / step) * step + min))
				applyValue(Number(snapped.toFixed(decimals)))
			})

			numInput.addEventListener("focus", () => {
				numInput.select()
			})
			numInput.addEventListener("input", () => {
				const parsed = parseTypedSliderValue(numInput.value, min, max, integerOnly)
				if (parsed === null) return
				applyValue(parsed, true)
			})
			numInput.addEventListener("blur", () => {
				const parsed = parseTypedSliderValue(numInput.value, min, max, integerOnly)
				const finalVal = parsed ?? getValue()
				numInput.value = formatNum(finalVal)
				if (parsed !== null) {
					applyValue(finalVal)
				}
			})
			numInput.addEventListener("keydown", (e: KeyboardEvent) => {
				if (e.key === "Enter") {
					e.preventDefault()
					numInput.blur()
				} else if (e.key === "Escape") {
					e.preventDefault()
					e.stopPropagation()
					numInput.value = formatNum(getValue())
					numInput.blur()
				}
			})

			wrap.addEventListener(
				"wheel",
				(e: WheelEvent) => {
					e.preventDefault()
					e.stopPropagation()
					const cur = getValue()
					const activeStep = (e.ctrlKey || e.metaKey) && opts?.fineStep ? opts.fineStep : step
					const next = stepSliderByWheel(cur, min, max, activeStep, e.deltaY)
					if (next === cur) return
					applyValue(next)
				},
				{ passive: false }
			)

			wrap.append(head, input)
			parent.appendChild(wrap)
			this.entitySliderNums[key] = numInput
			return { input, wrap }
		}

		// Row 1: Size (X / Y / H)
		const sizeSec = this.el("div", "v3d-geom-section")
		const sizeSecLbl = this.el("div", "v3d-geom-sec-lbl")
		sizeSecLbl.textContent = "Size (tiles)"
		const sizeGrid = this.el("div", "v3d-grid-3")
		const sxS = mkSlider(
			sizeGrid,
			"sx",
			"X",
			0.25,
			16,
			0.25,
			() => this.entity.size[0],
			(v) => (this.entity.size[0] = v),
			{ fineStep: 0.05 }
		)
		const syS = mkSlider(
			sizeGrid,
			"sy",
			"Y",
			0.25,
			16,
			0.25,
			() => this.entity.size[1],
			(v) => (this.entity.size[1] = v),
			{ fineStep: 0.05 }
		)
		const shS = mkSlider(
			sizeGrid,
			"sh",
			"H",
			0.25,
			12,
			0.25,
			() => this.entity.size[2],
			(v) => (this.entity.size[2] = v),
			{ fineStep: 0.05 }
		)
		sizeSec.append(sizeSecLbl, sizeGrid)

		// Row 2: Offset (X / Y / Z) with centered zero-tick
		const offSec = this.el("div", "v3d-geom-section")
		const offSecLbl = this.el("div", "v3d-geom-sec-lbl")
		offSecLbl.textContent = "Offset"
		const offGrid = this.el("div", "v3d-grid-3")
		const oxS = mkSlider(
			offGrid,
			"ox",
			"X",
			-5,
			5,
			0.1,
			() => this.entity.offset[0],
			(v) => (this.entity.offset[0] = v),
			{ centered: true, fineStep: 0.01 }
		)
		const oyS = mkSlider(
			offGrid,
			"oy",
			"Y",
			-5,
			5,
			0.1,
			() => this.entity.offset[1],
			(v) => (this.entity.offset[1] = v),
			{ centered: true, fineStep: 0.01 }
		)
		const ozS = mkSlider(
			offGrid,
			"oz",
			"Z",
			-4,
			6,
			0.1,
			() => this.entity.offset[2],
			(v) => (this.entity.offset[2] = v),
			{ centered: true, fineStep: 0.01 }
		)
		offSec.append(offSecLbl, offGrid)

		// Row 3 (Full-width): Rotation 4-way segmented buttons (Objects) OR Wander Radius (NPCs)
		const rotWrap = this.el("div", "v3d-geom-section v3d-rot-row") as HTMLDivElement
		const rotLbl = this.el("span", "v3d-geom-sec-lbl")
		rotLbl.textContent = "Rotation"
		const rotSeg = this.el("div", "v3d-seg v3d-rot-seg")
		rotSeg.setAttribute("role", "group")
		rotSeg.setAttribute("aria-label", "Object rotation")
		this.entityRotBtns = []
		const rotLabels: [number, string][] = [
			[0, "0°"],
			[1, "90°"],
			[2, "180°"],
			[3, "270°"]
		]
		for (const [val, label] of rotLabels) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.textContent = label
			btn.setAttribute("aria-pressed", val === 0 ? "true" : "false")
			btn.addEventListener("click", () => {
				const count = Math.max(1, this.entity.coordinates.length)
				this.entity.rotations = new Array(count).fill(val)
				this.syncEntityUi(true)
			})
			rotSeg.appendChild(btn)
			this.entityRotBtns.push(btn)
		}
		rotWrap.append(rotLbl, rotSeg)

		const radWrap = this.el("div", "v3d-geom-section") as HTMLDivElement
		const radS = mkSlider(
			radWrap,
			"radius",
			"Wander Radius",
			4,
			200,
			2,
			() => Math.max(4, Math.round(this.entity.radius ?? DEFAULT_NPC_RADIUS_PX)),
			(v) => (this.entity.radius = v),
			{
				formatSuffix: (v) => `px (${Number((v / 4).toFixed(2))}t)`,
				fullWidth: true,
				fineStep: 1
			}
		)

		this.entitySliders = {
			sx: sxS.input,
			sy: syS.input,
			sh: shS.input,
			radius: radS.input,
			ox: oxS.input,
			oy: oyS.input,
			oz: ozS.input
		}
		this.entitySliderWraps = {
			rot: rotWrap,
			radius: radWrap
		}
		geomCard.append(gTitle, sizeSec, offSec, rotWrap, radWrap)
		panel.appendChild(geomCard)

		// Live Pascal Editor / OSRS Export card
		const codeCard = this.el("div", "v3d-card v3d-code-card")
		const cTitle = this.el("div", "v3d-card-title v3d-code-title")
		const cTitleSpan = document.createElement("span")
		cTitleSpan.textContent = "Live Pascal Snippet"
		this.entityCodeTitleSpan = cTitleSpan

		const codeActions = this.el("div", "v3d-code-actions") as HTMLDivElement
		this.entityCodeActionsEl = codeActions

		this.entityAutoSyncBtn = this.el("button", "v3d-btn v3d-btn-xs v3d-autosync-btn") as HTMLButtonElement
		this.entityAutoSyncBtn.type = "button"
		this.entityAutoSyncBtn.textContent = "Auto ACA"
		this.entityAutoSyncBtn.title =
			"Automatically sync tuned ACA colors into this entity's Finder.Colors"
		this.entityAutoSyncBtn.classList.toggle("is-active", this.autoSyncAca)
		this.entityAutoSyncBtn.setAttribute("aria-pressed", this.autoSyncAca ? "true" : "false")
		this.entityAutoSyncBtn.addEventListener("click", () => {
			this.autoSyncAca = !this.autoSyncAca
			try {
				localStorage.setItem("v3d.autoSyncAca", this.autoSyncAca ? "1" : "0")
			} catch {
				// Ignore storage quota errors
			}
			this.entityAutoSyncBtn.classList.toggle("is-active", this.autoSyncAca)
			this.entityAutoSyncBtn.setAttribute("aria-pressed", this.autoSyncAca ? "true" : "false")
			if (this.autoSyncAca) {
				this.syncAcaColorsIntoEntity(false)
			} else {
				this.updateAcaSyncControls()
			}
		})

		this.entitySyncAcaBtn = this.el("button", "v3d-btn v3d-btn-xs v3d-syncaca-btn") as HTMLButtonElement
		this.entitySyncAcaBtn.type = "button"
		this.entitySyncAcaBtn.innerHTML = `<span class="v3d-sync-dot" aria-hidden="true"></span><span>Sync ACA</span>`
		this.entitySyncAcaBtn.title = "Copy current ACA color slots into this Pascal snippet"
		this.entitySyncAcaBtn.addEventListener("click", () => {
			this.syncAcaColorsIntoEntity(true)
		})

		codeActions.append(this.entityAutoSyncBtn, this.entitySyncAcaBtn)
		cTitle.append(cTitleSpan, codeActions)

		// OSRS Export Format segmented toggle (visible only in OSRS mode)
		this.entityOsrsFmtBar = this.el("div", "osrs-fmt-bar") as HTMLDivElement
		this.entityOsrsFmtBar.setAttribute("role", "group")
		this.entityOsrsFmtBar.setAttribute("aria-label", "OSRS export format")
		this.entityOsrsFmtBtns = {}
		for (const fmtId of OSRS_FORMATS) {
			const fbtn = this.el("button", "osrs-fmt-btn") as HTMLButtonElement
			fbtn.type = "button"
			fbtn.textContent = OSRS_FORMAT_LABELS[fmtId]
			fbtn.classList.toggle("is-active", fmtId === this.osrsFormat)
			fbtn.setAttribute("aria-pressed", fmtId === this.osrsFormat ? "true" : "false")
			fbtn.addEventListener("click", () => {
				this.setOsrsFormat(fmtId, true)
			})
			this.entityOsrsFmtBar.appendChild(fbtn)
			this.entityOsrsFmtBtns[fmtId] = fbtn
		}
		this.entityOsrsFmtBar.hidden = !this.isOsrsMode()

		// Secondary toolbar row: Copy | Word Wrap (default OFF)
		const codeBar = this.el("div", "v3d-code-toolbar")
		const copyBtn = this.el("button", "v3d-btn v3d-btn-xs is-primary") as HTMLButtonElement
		this.entityCodeCopyBtn = copyBtn
		copyBtn.type = "button"
		copyBtn.textContent = "Copy"
		copyBtn.title = "Copy Pascal snippet to clipboard"
		let copyResetTimer: ReturnType<typeof setTimeout> | null = null
		copyBtn.addEventListener("click", () => {
			const label = this.isOsrsMode()
				? `OSRS export (${OSRS_FORMAT_LABELS[this.osrsFormat]})`
				: `Simba ${this.simbaVersion} snippet`
			copyToClipboard(this.entityCodeEl.value, this.opts.notify, label)
			copyBtn.textContent = "Copied"
			copyBtn.classList.add("is-copied")
			if (copyResetTimer) clearTimeout(copyResetTimer)
			copyResetTimer = setTimeout(() => {
				copyBtn.textContent = "Copy"
				copyBtn.classList.remove("is-copied")
				copyResetTimer = null
			}, 1200)
		})

		const wrapBtn = this.el("button", "v3d-icon-btn") as HTMLButtonElement
		wrapBtn.type = "button"
		wrapBtn.title = "Toggle word wrap (default: off)"
		wrapBtn.setAttribute("aria-label", "Toggle word wrap")
		wrapBtn.setAttribute("aria-pressed", "false")
		wrapBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4h12"/><path d="M2 8h9.5a2 2 0 1 1 0 4H9"/><path d="M10.75 10.25 9 12l1.75 1.75"/><path d="M2 12h4"/></svg>`

		codeBar.append(copyBtn, wrapBtn)

		const codeWrap = this.el("div", "v3d-code-wrap")
		this.entityCodeHlEl = this.el("pre", "v3d-code-hl") as HTMLPreElement
		this.entityCodeHlEl.setAttribute("aria-hidden", "true")

		this.entityCodeEl = this.el("textarea", "v3d-code") as HTMLTextAreaElement
		this.entityCodeEl.spellcheck = false
		this.entityCodeEl.wrap = "off"
		this.entityCodeEl.placeholder = "Paste TRSObjectV2 / TRSNPCV2 / TEntity code to preview in 3D"
		this.entityCodeEl.setAttribute("aria-label", "Live Pascal Snippet")
		const syncCodeScroll = () => {
			this.entityCodeHlEl.scrollTop = this.entityCodeEl.scrollTop
			this.entityCodeHlEl.scrollLeft = this.entityCodeEl.scrollLeft
		}
		this.entityCodeEl.addEventListener("scroll", syncCodeScroll)
		this.entityCodeEl.addEventListener("input", () => {
			if (this.isOsrsMode()) return
			this.applySnippetTextInput(this.entityCodeEl.value, false)
			syncCodeScroll()
		})

		wrapBtn.addEventListener("click", () => {
			this.snippetWordWrap = !this.snippetWordWrap
			wrapBtn.classList.toggle("is-active", this.snippetWordWrap)
			wrapBtn.setAttribute("aria-pressed", this.snippetWordWrap ? "true" : "false")
			this.entityCodeEl.classList.toggle("is-wrap", this.snippetWordWrap)
			this.entityCodeHlEl.classList.toggle("is-wrap", this.snippetWordWrap)
			this.entityCodeEl.wrap = this.snippetWordWrap ? "soft" : "off"
			syncCodeScroll()
		})

		codeWrap.append(this.entityCodeHlEl, this.entityCodeEl)

		this.entityCodeStatusEl = this.el("div", "v3d-code-status") as HTMLDivElement
		this.entityCodeStatusEl.setAttribute("aria-live", "polite")
		this.entityCodeStatusEl.hidden = true

		codeCard.append(cTitle, this.entityOsrsFmtBar, codeBar, codeWrap, this.entityCodeStatusEl)
		panel.appendChild(codeCard)
	}

	private applySnippetTextInput(rawCode: string, notifyOnResult: boolean): void {
		if (this.entityCodeHlEl) {
			this.entityCodeHlEl.innerHTML = highlightPascalHtml(rawCode)
		}
		const trimmed = rawCode.trim()
		if (!trimmed) {
			if (this.entityCodeStatusEl) {
				this.entityCodeStatusEl.hidden = true
				this.entityCodeStatusEl.textContent = ""
			}
			this.entity = {
				...this.entity,
				coordinates: [],
				rotations: [],
				colors: [],
				acaColors: undefined
			}
			this.syncEntityUi(false)
			return
		}
		const plane = this.opts.viewer.getCameraState().plane
		const res = parseSimbaEntitySnippetDetailed(rawCode, plane)
		if (!res.valid) {
			if (this.entityCodeStatusEl) {
				this.entityCodeStatusEl.hidden = false
				this.entityCodeStatusEl.textContent =
					"Incomplete snippet — keeping last valid 3D cuboid"
			}
			if (notifyOnResult) {
				this.opts.notify?.("Clipboard text is not a recognized Simba entity snippet")
			}
			return
		}
		if (this.entityCodeStatusEl) {
			this.entityCodeStatusEl.hidden = true
			this.entityCodeStatusEl.textContent = ""
		}
		this.entity = res.def
		this.syncEntityUi(false)
		if (notifyOnResult) {
			this.opts.notify?.(
				`Loaded ${res.def.varName} (${res.def.coordinates.length} coordinate${res.def.coordinates.length === 1 ? "" : "s"})`
			)
		}
	}

	private resetEntityGeometry(): void {
		if (!this.pickedDefaults) return
		const d = this.pickedDefaults
		this.entity.size = [...d.size]
		this.entity.offset = [...d.offset]
		if (this.entity.kind === "npc") {
			this.entity.radius = d.radius
		} else {
			const count = Math.max(1, this.entity.coordinates.length)
			this.entity.rotations = new Array(count).fill(d.rotation)
		}
		this.syncEntityUi(true)
		this.opts.notify?.("Reset cuboid dimensions & offset to entity defaults")
	}

	private isGeometryModified(): boolean {
		const d = this.pickedDefaults
		if (!d) return false
		const e = this.entity
		const eps = 0.005
		if (
			Math.abs(e.size[0] - d.size[0]) > eps ||
			Math.abs(e.size[1] - d.size[1]) > eps ||
			Math.abs(e.size[2] - d.size[2]) > eps ||
			Math.abs(e.offset[0] - d.offset[0]) > eps ||
			Math.abs(e.offset[1] - d.offset[1]) > eps ||
			Math.abs(e.offset[2] - d.offset[2]) > eps
		) {
			return true
		}
		if (e.kind === "npc") {
			return Math.round(e.radius ?? DEFAULT_NPC_RADIUS_PX) !== Math.round(d.radius)
		}
		return (e.rotations[0] ?? 0) !== d.rotation
	}

	private syncAcaColorsIntoEntity(showToast: boolean): void {
		const specs = this.acaPanel?.getSyncableSpecs() ?? []
		if (specs.length === 0) {
			if (showToast) this.opts.notify?.("No ACA colors to sync")
			this.updateAcaSyncControls()
			return
		}
		this.entity.colors = specs.map((s) => acaSpecToEntityColor(s))
		this.entity.acaColors = specs.map((s) => ({ ...s, mods: [...s.mods] as [number, number, number] }))
		this.syncEntityUi(true)
		if (showToast) {
			this.opts.notify?.(`Synced ${specs.length} ACA color(s) into Pascal snippet`)
		}
	}

	private updateAcaSyncControls(): void {
		if (!this.entitySyncAcaBtn) return
		const acaSpecs = this.acaPanel?.getSyncableSpecs() ?? []
		const acaKey = acaSpecs.map((s) => formatAcaCode(s)).join("|")
		const entKey = (this.entity.acaColors ?? []).map((s) => formatAcaCode(s)).join("|")
		const hasAca = acaSpecs.length > 0
		const isOutOfSync = hasAca && acaKey !== entKey
		this.entitySyncAcaBtn.disabled = !hasAca
		this.entitySyncAcaBtn.classList.toggle("is-dirty", isOutOfSync && !this.autoSyncAca)
		this.entitySyncAcaBtn.style.display = this.autoSyncAca ? "none" : ""
	}

	private syncEntityUi(rewriteTextarea: boolean): void {
		const e = this.entity
		this.opts.overlays.setCuboids(e.coordinates.length > 0 ? [e] : [])
		this.syncLiveNpcCuboids()
		this.hullDirty = true
		if (e.coordinates.length === 0 && !(this.acaPanel?.hasActiveOverlay() ?? false)) {
			this.clear2DOverlay()
		}

		if (this.entityClearBtn) {
			this.entityClearBtn.disabled = e.coordinates.length === 0 && this.pickedMeta === null
		}
		if (this.entityNearbyBtn) {
			this.entityNearbyBtn.disabled = this.pickedMeta === null
		}
		if (this.entityColorsBtn) {
			this.entityColorsBtn.disabled = this.pickedMeta === null
		}

		if (this.entitySliders) {
			const setNum = (key: string, formatted: string) => {
				const el = this.entitySliderNums?.[key]
				if (el && document.activeElement !== el) {
					el.value = formatted
				}
			}
			this.entitySliders.sx.value = String(e.size[0])
			setNum("sx", e.size[0].toFixed(2))
			this.entitySliders.sy.value = String(e.size[1])
			setNum("sy", e.size[1].toFixed(2))
			this.entitySliders.sh.value = String(e.size[2])
			setNum("sh", e.size[2].toFixed(2))
			const r0 = ((e.rotations[0] ?? 0) % 4 + 4) % 4
			for (let i = 0; i < this.entityRotBtns.length; i++) {
				const active = i === r0
				this.entityRotBtns[i].classList.toggle("is-active", active)
				this.entityRotBtns[i].setAttribute("aria-pressed", active ? "true" : "false")
			}
			const rad = Math.max(4, Math.round(e.radius ?? DEFAULT_NPC_RADIUS_PX))
			this.entitySliders.radius.value = String(rad)
			setNum("radius", String(rad))
			if (this.entitySliderSuffixes?.radius) {
				this.entitySliderSuffixes.radius.textContent = `px (${(rad / 4).toFixed(1)}t)`
			}
			if (this.entitySliderWraps) {
				const isNpc = e.kind === "npc"
				this.entitySliderWraps.rot.style.display = isNpc ? "none" : ""
				this.entitySliderWraps.radius.style.display = isNpc ? "" : "none"
			}
			this.entitySliders.ox.value = String(e.offset[0])
			setNum("ox", e.offset[0].toFixed(2))
			this.entitySliders.oy.value = String(e.offset[1])
			setNum("oy", e.offset[1].toFixed(2))
			this.entitySliders.oz.value = String(e.offset[2])
			setNum("oz", e.offset[2].toFixed(2))
		}
		if (this.entityResetBtn) {
			this.entityResetBtn.disabled = !this.isGeometryModified()
		}

		if (rewriteTextarea && this.entityCodeEl) {
			const isOsrs = this.isOsrsMode()
			let formatted = ""
			if (e.coordinates.length > 0 || this.pickedMeta) {
				if (isOsrs) {
					formatted = this.formatSelectedEntityOsrs()
				} else {
					formatted = this.simbaVersion === "1.4" ? formatSimba1400(e) : formatSimba2000(e)
				}
			}
			this.entityCodeEl.value = formatted
			if (this.entityCodeHlEl) {
				if (isOsrs) {
					this.entityCodeHlEl.textContent = formatted
				} else {
					this.entityCodeHlEl.innerHTML = highlightPascalHtml(formatted)
				}
				this.entityCodeHlEl.scrollTop = this.entityCodeEl.scrollTop
				this.entityCodeHlEl.scrollLeft = this.entityCodeEl.scrollLeft
			}
			if (this.entityCodeStatusEl) {
				this.entityCodeStatusEl.hidden = true
				this.entityCodeStatusEl.textContent = ""
			}
		}
		this.renderOsrsEntityDetails()

		this.updateAcaSyncControls()

		if (this.acaPanel?.isDebugColorActive() || this.acaPanel?.hasActiveOverlay()) {
			this.acaPanel.markFrameDirty(false)
			this.acaPanel.renderActiveOverlay()
		}
	}

	private resolveEntityWorldCenter(
		def: SimbaEntityDef,
		coordIdx: number
	): { gx: number; gy: number; plane: number } | null {
		if (def.kind !== "npc" || !this.pickedMeta || this.pickedMeta.kind !== "npc") {
			return null
		}
		const coord = def.coordinates[coordIdx]
		if (!coord) return null
		const t = entityCoordToGameTile("npc", coord[0], coord[1])
		const sz = Math.max(1, Math.round(def.size[0] || 1))
		const spawnGx = Math.round(t.gx - (sz - 1) * 0.5)
		const spawnGy = Math.round(t.gy - (sz - 1) * 0.5)
		const npcId = this.instanceNpcIds[coordIdx] ?? this.pickedMeta.id
		const live = this.opts.viewer.getLiveNpcWorldCenter(npcId, spawnGx, spawnGy, t.plane)
		if (!live) return null
		return { gx: live.gx, gy: live.gy, plane: live.plane }
	}

	private syncLiveNpcCuboids(): void {
		if (
			this.entity.kind !== "npc" ||
			!this.pickedMeta ||
			this.pickedMeta.kind !== "npc" ||
			this.entity.coordinates.length === 0
		) {
			if (this.lastLiveNpcSig !== "") {
				this.lastLiveNpcSig = ""
				this.opts.overlays.setLiveNpcCuboids([])
			}
			return
		}

		const liveList: LiveNpcCuboidData[] = []
		let sig = ""
		for (let i = 0; i < this.entity.coordinates.length; i++) {
			const live = this.resolveEntityWorldCenter(this.entity, i)
			if (!live) continue
			liveList.push({
				coordIndex: i,
				cx: live.gx,
				cz: live.gy,
				plane: live.plane,
				size: this.entity.size,
				offset: this.entity.offset
			})
			sig += `${i}:${live.gx.toFixed(2)},${live.gy.toFixed(2)},${live.plane}|`
		}

		this.opts.overlays.setLiveNpcCuboids(liveList)
		if (sig !== this.lastLiveNpcSig) {
			this.lastLiveNpcSig = sig
			if (this.showMm2msHull || (this.acaPanel?.hasActiveOverlay() ?? false)) {
				this.hullDirty = true
			}
			if (this.acaPanel?.isDebugColorActive() || (this.acaPanel?.hasActiveOverlay() ?? false)) {
				this.acaPanel.markFrameDirty(false)
			}
		}
	}

	private async fetchSimbaObjectsChunk(
		plane: number,
		cx: number,
		cy: number
	): Promise<SimbaObjectDumpEntry[]> {
		const key = `${plane}/${cx}-${cy}`
		const cached = this.objectChunkCache.get(key)
		if (cached) return cached
		const inflight = this.objectChunkInflight.get(key)
		if (inflight) return inflight

		const promise = (async () => {
			const preferLocal =
				typeof location !== "undefined" &&
				(location.hostname === "localhost" ||
					location.hostname === "127.0.0.1" ||
					new URLSearchParams(location.search).get("data") === "local")
			const urls: string[] = []
			if (preferLocal && this.opts.dataBase) {
				urls.push(`data_osrs/simba_objects/${key}.json`)
			}
			urls.push(`${this.opts.dataBase}data_osrs/simba_objects/${key}.json${this.opts.tileStamp}`)
			let allNotFound = true
			for (const url of urls) {
				try {
					const res = await fetch(url, PRIVACY_FETCH_INIT)
					if (!res.ok) {
						if (res.status !== 404) allNotFound = false
						continue
					}
					const data = (await res.json()) as SimbaObjectDumpEntry[]
					const list = Array.isArray(data) ? data : []
					this.objectChunkCache.set(key, list)
					return list
				} catch {
					allNotFound = false
				}
			}
			if (allNotFound) {
				this.objectChunkCache.set(key, [])
			}
			return []
		})().finally(() => {
			this.objectChunkInflight.delete(key)
		})

		this.objectChunkInflight.set(key, promise)
		return promise
	}

	private async fetchSimbaNpcsChunk(
		plane: number,
		cx: number,
		cy: number
	): Promise<SimbaNpcDumpEntry[]> {
		const key = `${plane}/${cx}-${cy}`
		const cached = this.npcChunkCache.get(key)
		if (cached) return cached
		const inflight = this.npcChunkInflight.get(key)
		if (inflight) return inflight

		const promise = (async () => {
			const preferLocal =
				typeof location !== "undefined" &&
				(location.hostname === "localhost" ||
					location.hostname === "127.0.0.1" ||
					new URLSearchParams(location.search).get("data") === "local")
			const urls: string[] = []
			if (preferLocal && this.opts.dataBase) {
				urls.push(`data_osrs/simba_npcs/${key}.json`)
			}
			urls.push(`${this.opts.dataBase}data_osrs/simba_npcs/${key}.json${this.opts.tileStamp}`)
			let allNotFound = true
			for (const url of urls) {
				try {
					const res = await fetch(url, PRIVACY_FETCH_INIT)
					if (!res.ok) {
						if (res.status !== 404) allNotFound = false
						continue
					}
					const data = (await res.json()) as SimbaNpcDumpEntry[]
					const list = Array.isArray(data) ? data : []
					this.npcChunkCache.set(key, list)
					return list
				} catch {
					allNotFound = false
				}
			}
			if (allNotFound) {
				this.npcChunkCache.set(key, [])
			}
			return []
		})().finally(() => {
			this.npcChunkInflight.delete(key)
		})

		this.npcChunkInflight.set(key, promise)
		return promise
	}

	private applyPickedEntity(
		meta: {
			id: number
			name: string
			kind: "object" | "npc"
			isMonster?: boolean
			actions: string[]
			plane: number
			dumpColors: number[]
			combatLevel?: number
			chunkTotal?: number
		},
		entityDef: Omit<SimbaEntityDef, "colors">,
		openWorkbench = true
	): void {
		const fittedColors =
			meta.dumpColors.length > 0 ? fitCts2ClustersFromBgr(meta.dumpColors, 4) : []
		this.pickedMeta = meta
		this.pickedDefaults = {
			size: [...entityDef.size],
			offset: [...entityDef.offset],
			rotation: entityDef.rotations[0] ?? 0,
			radius: entityDef.kind === "npc" ? (entityDef.radius ?? DEFAULT_NPC_RADIUS_PX) : DEFAULT_NPC_RADIUS_PX
		}
		this.entity = {
			...entityDef,
			radius: entityDef.kind === "npc" ? (entityDef.radius ?? DEFAULT_NPC_RADIUS_PX) : undefined,
			colors: fittedColors,
			acaColors: undefined
		}
		this.instanceNpcIds =
			entityDef.kind === "npc" ? new Array(entityDef.coordinates.length).fill(meta.id) : []
		this.opts.overlays.setSelectedEntityCuboid(null)
		this.renderPickedMeta()
		this.acaPanel?.onEntityPicked(meta.dumpColors, meta.name)
		this.syncEntityUi(true)
		if (openWorkbench) {
			this.setDrawerOpen(true)
			this.setActiveTab("entity")
		}
	}

	private async resolveHitInstanceCoord(
		hit: PickResult
	): Promise<{ coord: [number, number]; rot: number; chunkTotal?: number }> {
		const plane = hit.plane
		const planeOff = plane * PLANE_X_OFFSET
		const cx = Math.floor((hit.spawnGx ?? hit.gx) / 64)
		const cy = Math.floor((hit.spawnGy ?? hit.gy) / 64)

		if (hit.locId !== undefined) {
			const entries = await this.fetchSimbaObjectsChunk(plane, cx, cy)
			const match = findMatchingObjectDumpEntry(entries, hit)
			if (match && match.coordinates.length > 0) {
				const sx = Math.max(1, hit.locType?.sizeX ?? match.size[0] ?? 1)
				const sy = Math.max(1, hit.locType?.sizeY ?? match.size[1] ?? 1)
				const rot = hit.rotation ?? 0
				const swapped = rot === 1 || rot === 3
				const targetGx = hit.gx + ((swapped ? sy : sx) - 1) * 0.5
				const targetGy = hit.gy + ((swapped ? sx : sy) - 1) * 0.5
				let bestIdx = 0
				let bestDist = Infinity
				for (let i = 0; i < match.coordinates.length; i++) {
					const t = entityCoordToGameTile(
						"object",
						match.coordinates[i][0],
						match.coordinates[i][1]
					)
					const d = Math.hypot(t.gx - targetGx, t.gy - targetGy)
					if (d < bestDist) {
						bestDist = d
						bestIdx = i
					}
				}
				const rawCoord = match.coordinates[bestIdx]
				return {
					coord: [rawCoord[0] + planeOff, rawCoord[1]],
					rot: match.rotations?.[bestIdx] ?? rot,
					chunkTotal: match.coordinates.length
				}
			}
			return { coord: computeEntityWalkerCoord(hit), rot: hit.rotation ?? 0 }
		}

		if (hit.npcId !== undefined) {
			const entries = await this.fetchSimbaNpcsChunk(plane, cx, cy)
			const match = findMatchingNpcDumpEntry(entries, hit)
			if (match && match.coordinates.length > 0) {
				const sz = Math.max(1, hit.size ?? hit.npcType?.size ?? match.size[0] ?? 1)
				const refGx = (hit.spawnGx ?? hit.gx) + (sz - 1) * 0.5
				const refGy = (hit.spawnGy ?? hit.gy) + (sz - 1) * 0.5
				let bestIdx = 0
				let bestDist = Infinity
				for (let i = 0; i < match.coordinates.length; i++) {
					const t = entityCoordToGameTile("npc", match.coordinates[i][0], match.coordinates[i][1])
					const d = Math.hypot(t.gx - refGx, t.gy - refGy)
					if (d < bestDist) {
						bestDist = d
						bestIdx = i
					}
				}
				return {
					coord: [match.coordinates[bestIdx][0] + planeOff, match.coordinates[bestIdx][1]],
					rot: 0,
					chunkTotal: match.coordinates.length
				}
			}
		}

		return { coord: computeEntityWalkerCoord(hit), rot: 0 }
	}

	private async toggleInstanceFromHit(hit: PickResult): Promise<void> {
		if (!this.pickedMeta) {
			await this.populateEntityFromHit(hit, false)
			return
		}
		const isNpc = hit.npcId !== undefined
		const hitKind: "object" | "npc" = isNpc ? "npc" : "object"
		if (this.pickedMeta.kind !== hitKind) {
			await this.populateEntityFromHit(hit, false)
			return
		}

		const { coord, rot } = await this.resolveHitInstanceCoord(hit)
		const existingIdx = this.entity.coordinates.findIndex(
			([wx, wy]) => Math.abs(wx - coord[0]) <= 2 && Math.abs(wy - coord[1]) <= 2
		)

		const rawHitName = isNpc ? hit.npcType?.name : hit.locType?.name
		const hitName =
			rawHitName && rawHitName !== "null"
				? stripOsrsColorTags(rawHitName)
				: this.pickedMeta.name

		if (existingIdx >= 0) {
			if (this.entity.coordinates.length <= 1) {
				const clearedName = this.pickedMeta.name
				this.clearSelectedEntity()
				this.opts.notify?.(`Cleared ${clearedName}`)
				return
			}
			this.entity.coordinates.splice(existingIdx, 1)
			if (this.entity.rotations.length > existingIdx) {
				this.entity.rotations.splice(existingIdx, 1)
			}
			if (this.instanceNpcIds.length > existingIdx) {
				this.instanceNpcIds.splice(existingIdx, 1)
			}
			this.renderPickedMeta()
			this.syncEntityUi(true)
			this.opts.notify?.(
				`Removed ${hitName} (${this.entity.coordinates.length} left)`
			)
		} else {
			this.entity.coordinates.push(coord)
			this.entity.rotations.push(rot)
			if (isNpc) {
				this.instanceNpcIds.push(hit.npcId!)
			}
			if (hitName && !this.entity.upText.includes(hitName)) {
				this.entity.upText.push(hitName)
			}
			this.renderPickedMeta()
			this.syncEntityUi(true)
			this.opts.notify?.(
				`Added ${hitName} (${this.entity.coordinates.length} total)`
			)
		}
	}

	private async populateEntityFromHit(hit: PickResult, openWorkbench: boolean): Promise<void> {
		const reqId = ++this.pickRequestSeq
		const plane = hit.plane
		const cx = Math.floor((hit.spawnGx ?? hit.gx) / 64)
		const cy = Math.floor((hit.spawnGy ?? hit.gy) / 64)

		if (hit.locId !== undefined) {
			const entries = await this.fetchSimbaObjectsChunk(plane, cx, cy)
			if (reqId !== this.pickRequestSeq) return
			const match = findMatchingObjectDumpEntry(entries, hit)
			if (match && match.coordinates.length > 0) {
				const { coord, rot } = await this.resolveHitInstanceCoord(hit)
				if (reqId !== this.pickRequestSeq) return
				const hTiles = rawHeightToTiles(match.size[2] ?? 128)
				const name = match.name || hit.locType?.name || `Object ${match.id}`

				this.applyPickedEntity(
					{
						id: match.id,
						name,
						kind: "object",
						actions:
							match.actions ?? (hit.locType?.actions ?? []).filter((a): a is string => Boolean(a)),
						plane,
						dumpColors: match.colors ?? [],
						chunkTotal: match.coordinates.length
					},
					{
						kind: "object",
						varName: sanitizeVarName(name, "object"),
						size: [match.size[0] || 1, match.size[1] || 1, hTiles],
						coordinates: [coord],
						rotations: [rot],
						offset: [0, 0, 0],
						upText: name ? [name] : []
					},
					openWorkbench
				)
				return
			}

			// Fallback from engine LocType if chunk dump wasn't found
			const name = hit.locType?.name || `Object ${hit.locId}`
			const sx = Math.max(1, hit.locType?.sizeX ?? 1)
			const sy = Math.max(1, hit.locType?.sizeY ?? 1)
			const rot = hit.rotation ?? 0
			const [wx, wy] = computeEntityWalkerCoord(hit)
			const hTiles = estimateLocHeightTiles(hit.locType?.modelSizeHeight)
			this.applyPickedEntity(
				{
					id: hit.locId,
					name,
					kind: "object",
					actions: (hit.locType?.actions ?? []).filter((a): a is string => Boolean(a)),
					plane,
					dumpColors: []
				},
				{
					kind: "object",
					varName: sanitizeVarName(name, "object"),
					size: [sx, sy, hTiles],
					coordinates: [[wx, wy]],
					rotations: [rot],
					offset: [0, 0, 0],
					upText: [name]
				},
				openWorkbench
			)
			return
		}

		if (hit.npcId !== undefined) {
			const entries = await this.fetchSimbaNpcsChunk(plane, cx, cy)
			if (reqId !== this.pickRequestSeq) return
			const match = findMatchingNpcDumpEntry(entries, hit)
			const combatLevel = hit.npcType?.combatLevel ?? match?.level ?? 0
			const isMonster = Boolean(hit.npcType && isMonsterNpc(hit.npcType))
			if (match && match.coordinates.length > 0) {
				const { coord } = await this.resolveHitInstanceCoord(hit)
				if (reqId !== this.pickRequestSeq) return
				const hTiles = rawHeightToTiles(match.size[2] ?? 192)
				const name = match.name || hit.npcType?.name || `NPC ${match.id}`

				this.applyPickedEntity(
					{
						id: match.id,
						name,
						kind: "npc",
						isMonster,
						actions:
							match.actions ?? (hit.npcType?.actions ?? []).filter((a): a is string => Boolean(a)),
						plane,
						dumpColors: match.colors ?? [],
						combatLevel: combatLevel > 0 ? combatLevel : undefined,
						chunkTotal: match.coordinates.length
					},
					{
						kind: "npc",
						varName: sanitizeVarName(name, "npc"),
						size: [match.size[0] || 1, match.size[1] || 1, hTiles],
						coordinates: [coord],
						rotations: [0],
						radius: DEFAULT_NPC_RADIUS_PX,
						offset: [0, 0, 0],
						upText: name ? [name] : []
					},
					openWorkbench
				)
				return
			}

			// Fallback from engine NpcType if chunk dump wasn't found
			const name = hit.npcType?.name || `NPC ${hit.npcId}`
			const sz = Math.max(1, hit.size ?? hit.npcType?.size ?? 1)
			const [wx, wy] = computeEntityWalkerCoord(hit)
			const hTiles = estimateNpcHeightTiles(hit.npcType?.heightScale)
			this.applyPickedEntity(
				{
					id: hit.npcId,
					name,
					kind: "npc",
					isMonster,
					actions: (hit.npcType?.actions ?? []).filter((a): a is string => Boolean(a)),
					plane,
					dumpColors: [],
					combatLevel: combatLevel > 0 ? combatLevel : undefined
				},
				{
					kind: "npc",
					varName: sanitizeVarName(name, "npc"),
					size: [sz, sz, hTiles],
					coordinates: [[wx, wy]],
					rotations: [0],
					radius: DEFAULT_NPC_RADIUS_PX,
					offset: [0, 0, 0],
					upText: [name]
				},
				openWorkbench
			)
			return
		}
	}

	private renderPickedMeta(): void {
		this.entityMetaEl.innerHTML = ""
		if (!this.pickedMeta) {
			this.entityMetaEl.classList.add("is-empty")
			this.entityMetaEl.textContent =
				"Click any object or NPC in 3D to inspect · Shift+Click to add/remove instances."
			this.activeEntityTransport = null
			if (this.entityTravelRowEl) this.entityTravelRowEl.hidden = true
			return
		}
		this.entityMetaEl.classList.remove("is-empty")
		const m = this.pickedMeta

		const head = this.el("div", "v3d-entity-head")
		const badge = this.el(
			"span",
			`v3d-qi-badge ${m.isMonster ? "is-monster" : m.kind === "npc" ? "is-npc" : "is-obj"}`
		)
		badge.textContent = m.isMonster ? "MOB" : m.kind === "npc" ? "NPC" : "OBJ"

		const nameEl = document.createElement("strong")
		nameEl.className = "v3d-entity-name"
		nameEl.textContent = m.name

		const idEl = this.el("span", "v3d-entity-id")
		idEl.textContent =
			m.combatLevel && m.combatLevel > 0 ? `#${m.id} · Lvl ${m.combatLevel}` : `#${m.id}`

		const countEl = this.el("span", "v3d-entity-count")
		const n = this.entity.coordinates.length
		countEl.textContent =
			m.chunkTotal && m.chunkTotal > 1 ? `${n}/${m.chunkTotal}` : `${n} inst`
		countEl.title =
			m.chunkTotal && m.chunkTotal > 1
				? `${n} selected of ${m.chunkTotal} in chunk · Shift+Click in 3D to toggle`
				: `${n} selected instance · Shift+Click in 3D to add/remove`

		head.append(badge, nameEl, idEl, countEl)
		this.entityMetaEl.appendChild(head)

		const actions = cleanOsrsActions(m.actions)
		if (actions.length > 0 || m.dumpColors.length > 0) {
			const pills = this.el("div", "v3d-entity-pills")
			for (const act of actions) {
				const pill = this.el("span", "v3d-entity-pill")
				pill.textContent = act
				pills.appendChild(pill)
			}
			if (m.dumpColors.length > 0 && !this.isOsrsMode()) {
				const dumpPill = this.el("span", "v3d-entity-pill is-dump")
				dumpPill.textContent = `${m.dumpColors.length} dump colors`
				dumpPill.title = "Lit cache colors available to auto-split in ACA"
				pills.appendChild(dumpPill)
			}
			this.entityMetaEl.appendChild(pills)
		}

		this.renderOsrsEntityDetails()
		this.syncEntityTravelRow()
	}

	private getSelectedEntityOsrsTiles(): { tiles: [number, number][]; plane: number } {
		const plane = this.pickedMeta?.plane ?? this.opts.viewer.getCameraState().plane
		const tiles: [number, number][] = this.entity.coordinates.map(([cx, cy]) => {
			const t = entityCoordToGameTile(this.entity.kind, cx, cy)
			return [Math.floor(t.gx), Math.floor(t.gy)]
		})
		return { tiles, plane }
	}

	private formatSelectedEntityOsrs(): string {
		const { tiles, plane } = this.getSelectedEntityOsrsTiles()
		const m = this.pickedMeta
		const rot = this.entity.kind === "object" ? (this.entity.rotations[0] ?? 0) : undefined
		return formatOsrsEntity(
			{
				kind: this.entity.kind,
				name: m?.name ?? this.entity.varName,
				id: m?.id,
				plane,
				tiles,
				sizeX: Math.max(1, Math.round(this.entity.size[0] || 1)),
				sizeY: Math.max(1, Math.round(this.entity.size[1] || 1)),
				orientation: rot,
				actions: m ? cleanOsrsActions(m.actions) : [],
				combatLevel: m?.combatLevel
			},
			this.osrsFormat
		)
	}

	private renderOsrsEntityDetails(): void {
		if (!this.entityOsrsDetailsEl) return
		const isOsrs = this.isOsrsMode()
		const m = this.pickedMeta
		if (!isOsrs || (!m && this.entity.coordinates.length === 0)) {
			this.entityOsrsDetailsEl.hidden = true
			return
		}
		this.entityOsrsDetailsEl.hidden = false
		this.entityOsrsDetailsEl.innerHTML = ""

		const { tiles, plane } = this.getSelectedEntityOsrsTiles()
		const first = tiles[0]
		const regionId = first ? tileToRegionId(first[0], first[1]) : 0
		const sizeX = Math.max(1, Math.round(this.entity.size[0] || 1))
		const sizeY = Math.max(1, Math.round(this.entity.size[1] || 1))

		const title = this.el("div", "v3d-card-title")
		const titleSpan = document.createElement("span")
		titleSpan.textContent = "OSRS Details"
		title.appendChild(titleSpan)
		if (first) {
			const copyTileBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copyTileBtn.type = "button"
			copyTileBtn.textContent = "Copy Tile"
			copyTileBtn.title = "Copy bare x, y, plane coordinate"
			copyTileBtn.addEventListener("click", () => {
				const bare = `${first[0]}, ${first[1]}, ${plane}`
				copyToClipboard(bare, this.opts.notify, bare)
			})
			title.appendChild(copyTileBtn)
		}

		const grid = this.el("div", "v3d-osrs-grid")
		const addRow = (k: string, v: string) => {
			const cell = this.el("div", "v3d-osrs-cell")
			const lbl = this.el("span", "v3d-osrs-k")
			lbl.textContent = k
			const val = this.el("span", "v3d-osrs-v")
			val.textContent = v
			cell.append(lbl, val)
			grid.appendChild(cell)
		}

		if (first) {
			addRow(tiles.length > 1 ? "First Tile" : "Tile", `(${first[0]}, ${first[1]}, ${plane})`)
			addRow("Region", `${regionId} (${first[0] >> 6}, ${first[1] >> 6})`)
		}
		addRow("Footprint", `${sizeX} x ${sizeY} tiles`)
		if (this.entity.kind === "object") {
			const rot = ((this.entity.rotations[0] ?? 0) % 4 + 4) % 4
			addRow("Orientation", `${rot} (${rot * 90}°)`)
		} else if (m?.combatLevel && m.combatLevel > 0) {
			addRow("Combat", `Lvl ${m.combatLevel}`)
		}

		this.entityOsrsDetailsEl.append(title, grid)
	}

	private syncEntityTravelRow(): void {
		if (!this.entityTravelRowEl) return
		if (!this.pickedMeta || !this.transportIndex || this.entity.coordinates.length === 0) {
			this.activeEntityTransport = null
			this.entityTravelRowEl.hidden = true
			return
		}
		const m = this.pickedMeta
		const tile = entityCoordToGameTile(
			this.entity.kind,
			this.entity.coordinates[0][0],
			this.entity.coordinates[0][1]
		)
		const resolved = this.transportIndex.findForEntity({
			locId: m.kind === "object" ? m.id : undefined,
			npcId: m.kind === "npc" ? m.id : undefined,
			gx: tile.gx,
			gy: tile.gy,
			plane: m.plane ?? this.opts.viewer.getCameraState().plane,
			sizeX: Math.max(1, Math.round(this.entity.size[0])),
			sizeY: Math.max(1, Math.round(this.entity.size[1]))
		})
		this.activeEntityTransport = resolved
		if (!resolved) {
			this.entityTravelRowEl.hidden = true
			return
		}
		const summary = formatTransportTooltipSummary(resolved)
		this.entityTravelBtn.textContent = summary.primary
		this.entityTravelBtn.title =
			resolved.destinations.length === 1
				? `Jump 2D & 3D to ${formatTransportDestTitle(resolved.destinations[0])}`
				: `Choose from ${resolved.destinations.length} destinations`
		if (summary.req) {
			this.entityTravelReqEl.textContent = `Req: ${summary.req}`
			this.entityTravelReqEl.hidden = false
		} else {
			this.entityTravelReqEl.textContent = ""
			this.entityTravelReqEl.hidden = true
		}
		this.entityTravelRowEl.hidden = false
	}

	private async selectNearbyInstances(radiusTiles = 20): Promise<void> {
		if (!this.pickedMeta) {
			this.opts.notify?.("Pick an object or NPC in 3D first")
			return
		}
		const cam = this.opts.viewer.getCameraState()
		const plane = this.pickedMeta.plane ?? cam.plane
		let refGx = cam.gx
		let refGy = cam.gy
		if (this.entity.coordinates.length > 0) {
			const t = entityCoordToGameTile(
				this.entity.kind,
				this.entity.coordinates[0][0],
				this.entity.coordinates[0][1]
			)
			refGx = t.gx
			refGy = t.gy
		}

		const minCx = Math.floor((refGx - radiusTiles) / 64)
		const maxCx = Math.floor((refGx + radiusTiles) / 64)
		const minCy = Math.floor((refGy - radiusTiles) / 64)
		const maxCy = Math.floor((refGy + radiusTiles) / 64)
		const planeOff = plane * PLANE_X_OFFSET

		const found: { coord: [number, number]; rot: number; npcId?: number; dist: number }[] = []
		const seen = new Set<string>()
		const matchNameLower =
			this.pickedMeta.name &&
			!/^(Object|NPC)\s+\d+$/i.test(this.pickedMeta.name)
				? this.pickedMeta.name.toLowerCase()
				: null
		const allowDmm = this.pickedMeta.combatLevel === 1337

		for (let cx = minCx; cx <= maxCx; cx++) {
			for (let cy = minCy; cy <= maxCy; cy++) {
				if (this.pickedMeta.kind === "object") {
					const list = await this.fetchSimbaObjectsChunk(plane, cx, cy)
					for (const e of list) {
						const idMatch = e.id === this.pickedMeta.id
						const nameMatch = Boolean(matchNameLower && e.name?.toLowerCase() === matchNameLower)
						if (!idMatch && !nameMatch) continue
						for (let i = 0; i < e.coordinates.length; i++) {
							const [wx, wy] = e.coordinates[i]
							const tile = entityCoordToGameTile("object", wx, wy)
							const dist = Math.hypot(tile.gx - refGx, tile.gy - refGy)
							if (dist > radiusTiles) continue
							const k = `${wx},${wy}`
							if (seen.has(k)) continue
							seen.add(k)
							found.push({ coord: [wx + planeOff, wy], rot: e.rotations?.[i] ?? 0, dist })
						}
					}
				} else {
					const list = await this.fetchSimbaNpcsChunk(plane, cx, cy)
					for (const e of list) {
						if (!allowDmm && e.level === 1337) continue
						const idMatch = e.id === this.pickedMeta.id
						const nameMatch = Boolean(matchNameLower && e.name?.toLowerCase() === matchNameLower)
						if (!idMatch && !nameMatch) continue
						for (let i = 0; i < e.coordinates.length; i++) {
							const [wx, wy] = e.coordinates[i]
							const tile = entityCoordToGameTile("npc", wx, wy)
							const dist = Math.hypot(tile.gx - refGx, tile.gy - refGy)
							if (dist > radiusTiles) continue
							const k = `${wx},${wy}`
							if (seen.has(k)) continue
							seen.add(k)
							found.push({ coord: [wx + planeOff, wy], rot: 0, npcId: e.id, dist })
						}
					}
				}
			}
		}

		if (found.length === 0) {
			this.opts.notify?.(`No instances of ${this.pickedMeta.name} within ${radiusTiles} tiles`)
			return
		}

		found.sort((a, b) => a.dist - b.dist)
		this.entity.coordinates = found.map((f) => f.coord)
		this.entity.rotations = found.map((f) => f.rot)
		this.instanceNpcIds =
			this.pickedMeta.kind === "npc" ? found.map((f) => f.npcId ?? this.pickedMeta!.id) : []
		this.renderPickedMeta()
		this.syncEntityUi(true)
		this.opts.notify?.(
			`Selected ${found.length} nearby instance(s) of ${this.pickedMeta.name} (≤${radiusTiles}t)`
		)
	}

	// ---- Tab 3: ACA (Color & Object Finder) ----

	private buildAcaTab(panel: HTMLDivElement): void {
		this.acaPanel = new AcaPanelController({
			containerEl: panel,
			canvasEl: this.opts.canvasEl,
			overlay2dEl: this.opts.overlay2dEl,
			viewer: this.opts.viewer,
			getSimbaTarget: () => (this.simbaVersion === "1.4" ? "1400" : "2000"),
			isTabActive: () => this.drawerOpen && this.activeTab === "aca",
			is2DView: () => this.currentView === "2d",
			isAcaPixelMode: () => this.pickMode === "aca-pixel",
			setAcaPickMode: (mode) => this.setPickMode(mode === "pixel" ? "aca-pixel" : "inspect"),
			getActiveEntity: () => this.entity,
			resolveEntityWorldCenter: (def, idx) => this.resolveEntityWorldCenter(def, idx),
			onSyncEntityColors: (colors, acaSpecs) => {
				this.entity.colors = colors
				this.entity.acaColors = acaSpecs
					? acaSpecs.map((s) => ({ ...s, mods: [...s.mods] as [number, number, number] }))
					: undefined
				this.syncEntityUi(true)
			},
			onSpecsChanged: (colors, acaSpecs) => {
				if (this.autoSyncAca && this.entity.coordinates.length > 0) {
					if (acaSpecs.length > 0) {
						this.entity.colors = colors
						this.entity.acaColors = acaSpecs.map((s) => ({
							...s,
							mods: [...s.mods] as [number, number, number]
						}))
						this.syncEntityUi(true)
						return
					}
					if (this.entity.acaColors && this.entity.acaColors.length > 0) {
						this.entity.colors = []
						this.entity.acaColors = undefined
						this.syncEntityUi(true)
						return
					}
				}
				this.updateAcaSyncControls()
			},
			onRequestSimbaTarget: (target) => {
				this.setSimbaVersion(target === "1400" ? "1.4" : "2.0")
			},
			onPresetSynced: () => this.syncHudFromPreset(),
			onHudSyncNeeded: () => this.syncHudFromPreset(),
			onDebugStateChanged: (active) => {
				this.tabBtns.aca?.classList.toggle("has-active-badge", active)
			},
			drawMm2msHull: (canvas) => {
				if (this.entity.coordinates.length > 0) {
					projectCuboidsToScreenMask(
						[this.entity],
						this.opts.viewer,
						canvas,
						true,
						(def, idx) => this.resolveEntityWorldCenter(def, idx)
					)
				}
			},
			onOverlayCleared: () => {
				this.hullDirty = true
				const cam = this.opts.viewer.getCameraState()
				if (this.showMm2msHull && this.entity.coordinates.length > 0) {
					this.drawMm2msHullOnly(cam.width, cam.height)
				}
			},
			notify: this.opts.notify
		})
	}

	// ---- Quick Inspector Bar & Pinned Tile ----

	private setPinnedTile(tile: HoverTileData | null): void {
		this.pinnedTile = tile ? { gx: tile.gx, gy: tile.gy, plane: tile.plane } : null
		this.opts.overlays.setPinnedTile(this.pinnedTile)
		this.opts.onPinTile3D?.(this.pinnedTile)
	}

	private clearPinnedTile(): void {
		if (this.pinnedTile !== null) {
			this.setPinnedTile(null)
		}
	}

	/** Dismisses the floating Quick Inspector bar & pinned tile without wiping edited workbench entity state. */
	private dismissQuickInspector(): boolean {
		const hadInspector = this.quickInspectorEl?.classList.contains("is-visible") ?? false
		const hadPinned = this.pinnedTile !== null
		const hadArrival = this.opts.overlays.arrivalTile !== null
		const hadSelected = this.opts.overlays.selectedEntityCuboid !== null
		if (!hadInspector && !hadPinned && !hadArrival && !hadSelected) return false

		this.quickInspectorEl?.classList.remove("is-visible")
		if (this.quickInspectorEl) this.quickInspectorEl.innerHTML = ""
		this.clearPinnedTile()
		this.opts.overlays.setArrivalTile(null)
		this.opts.overlays.setSelectedEntityCuboid(null)
		return true
	}

	/** Explicitly clears the selected workbench entity, cuboids, and snippet. */
	private clearSelectedEntity(): void {
		this.dismissQuickInspector()
		this.opts.overlays.setLiveNpcCuboids([])
		this.lastLiveNpcSig = ""
		this.instanceNpcIds = []
		this.pickedMeta = null
		this.pickedDefaults = null
		this.entity = {
			...this.entity,
			coordinates: [],
			rotations: [],
			colors: [],
			acaColors: undefined,
			upText: []
		}
		this.renderPickedMeta()
		this.syncEntityUi(true)
	}

	// ---- Stateless Shareable URLs (#wb=<token>) ----

	exportSharePayload(): WorkbenchSharePayload {
		const cam = this.opts.viewer.getCameraState()
		const preset = this.opts.viewer.getPreset()
		const payload: WorkbenchSharePayload = {
			v: 1,
			view: this.currentView === "3d" ? "3d" : "split",
			sv: this.simbaVersion,
			...(this.isOsrsMode() ? { of: this.osrsFormat } : {}),
			dr: this.drawerOpen,
			tab: this.activeTab,
			cam: {
				gx: cam.gx,
				gy: cam.gy,
				p: cam.plane,
				yaw: cam.yaw,
				pitch: cam.pitch,
				z: Math.round(preset.osrsZoom),
				m: preset.cameraMode,
				b: preset.brightness,
				r: preset.hideRoofs,
				d: Math.round(preset.drawDistance),
				nb: preset.npcBehavior,
				mb: preset.monsterBehavior
			}
		}

		if (this.entity.coordinates.length > 0) {
			payload.ent = {
				k: this.entity.kind,
				id: this.pickedMeta?.id,
				n: this.entity.varName,
				dn: this.pickedMeta?.name,
				s: [...this.entity.size],
				c: this.entity.coordinates.slice(0, 60).map(([x, y]) => [x, y]),
				rot: this.entity.rotations.slice(0, 60),
				rad: this.entity.kind === "npc" ? this.entity.radius : undefined,
				o: [...this.entity.offset],
				u: this.entity.upText.slice(0, 8),
				col: this.entity.colors.slice(0, 12),
				acaCol: this.entity.acaColors?.slice(0, 12),
				dump: this.pickedMeta?.dumpColors.slice(0, 32)
			}
		}

		if (this.acaPanel) {
			const aca = this.acaPanel.exportShareState()
			const hasAcaData =
				aca.slots.length > 1 ||
				aca.slots.some((s) => (s.c && s.c.length > 0) || Boolean(s.m)) ||
				Boolean(aca.debugColorOn)
			if (hasAcaData) {
				payload.aca = aca
			}
		}

		if (this.walkerStart || this.walkerEnd) {
			payload.rt = {
				s: this.walkerStart,
				e: this.walkerEnd,
				p: cam.plane
			}
		}

		return payload
	}

	getShareSnapshot(): ShareSnapshot {
		const payload = this.exportSharePayload()
		const url = buildShareUrl(window.location.href, payload)
		const items: ShareSnapshotItem[] = []

		const c = payload.cam
		const viewLabel = payload.view === "3d" ? "3D view" : "Split view"
		const brightVal = c.b ?? 0.6
		const brightOpt = BRIGHTNESS_OPTIONS.find((o) => Math.abs(o.value - brightVal) < 0.01)
		const brightLabel = brightOpt ? `${brightOpt.label} brightness` : "custom brightness"
		const camParts = [
			viewLabel,
			`Tile (${Math.floor(c.gx)}, ${Math.floor(c.gy)}, p${c.p})`,
			`Zoom ${c.z ?? 50}`,
			c.m === "freecam" ? "Freecam" : "Orbit",
			brightLabel,
			c.r !== false ? "Roofs hidden" : "Roofs shown"
		]
		items.push({ label: "View & Camera", detail: camParts.join(" · ") })

		if (payload.ent) {
			const e = payload.ent
			const count = e.c.length
			const name = e.dn || e.n
			const idTag = typeof e.id === "number" ? ` (#${e.id})` : ""
			const modeLabel =
				payload.sv === "osrs" ? "OSRS" : `Simba ${payload.sv ?? "1.4"}`
			const entParts = [
				`${name}${idTag}`,
				`${count} instance${count === 1 ? "" : "s"}`,
				modeLabel
			]
			const colCount = e.col?.length ?? 0
			if (colCount > 0) {
				entParts.push(`${colCount} color${colCount === 1 ? "" : "s"}`)
			}
			items.push({ label: "Selected Entity", detail: entParts.join(" · ") })
		}

		if (payload.aca) {
			const slotCount = payload.aca.slots.length
			const pickedCount = payload.aca.slots.reduce((sum, s) => sum + (s.c?.length ?? 0), 0)
			const acaParts = [`${slotCount} slot${slotCount === 1 ? "" : "s"}`]
			if (pickedCount > 0) {
				acaParts.push(`${pickedCount} picked color${pickedCount === 1 ? "" : "s"}`)
			}
			if (payload.aca.debugColorOn) {
				acaParts.push("Highlight ON")
			}
			if (payload.aca.dimNonMatches) {
				acaParts.push("Dim ON")
			}
			items.push({ label: "ACA Colors", detail: acaParts.join(" · ") })
		}

		if (payload.rt && (payload.rt.s || payload.rt.e)) {
			const sTxt = payload.rt.s ? `(${payload.rt.s[0]}, ${payload.rt.s[1]})` : "—"
			const eTxt = payload.rt.e ? `(${payload.rt.e[0]}, ${payload.rt.e[1]})` : "—"
			items.push({ label: "Route Tester", detail: `${sTxt} → ${eTxt} · p${payload.rt.p}` })
		}

		return { url, items }
	}

	applyShareToken(token: string): boolean {
		const payload = decodeShareState(token)
		if (!payload) return false

		if (payload.of === "plain" || payload.of === "runelite" || payload.of === "json" || payload.of === "lua") {
			this.setOsrsFormat(payload.of)
		}
		if (payload.sv === "1.4" || payload.sv === "2.0" || payload.sv === "osrs") {
			this.setSimbaVersion(payload.sv)
		}

		// Restore camera & preset
		const c = payload.cam
		const presetPatch: Partial<ReturnType<Osrs3DViewer["getPreset"]>> = {}
		if (c.m === "orbit" || c.m === "freecam") presetPatch.cameraMode = c.m
		if (typeof c.z === "number" && Number.isFinite(c.z)) presetPatch.osrsZoom = c.z
		if (c.b === 0.6 || c.b === 0.7 || c.b === 0.8 || c.b === 0.9) presetPatch.brightness = c.b
		if (typeof c.r === "boolean") presetPatch.hideRoofs = c.r
		if (typeof c.d === "number" && Number.isFinite(c.d)) presetPatch.drawDistance = c.d
		if (c.nb === "moving" || c.nb === "frozen" || c.nb === "hidden") {
			presetPatch.npcBehavior = c.nb
		}
		if (c.mb === "moving" || c.mb === "frozen" || c.mb === "hidden") {
			presetPatch.monsterBehavior = c.mb
		}
		if (Object.keys(presetPatch).length > 0) {
			this.opts.viewer.setPreset(presetPatch)
			this.syncHudFromPreset()
		}

		const plane = Math.max(0, Math.min(3, c.p | 0))
		this.opts.viewer.teleport(c.gx, c.gy, plane)
		this.opts.viewer.setCameraAngles(c.yaw, c.pitch)
		this.setPlaneUi(plane)
		this.opts.onPlaneChange3D(plane)

		// Restore entity
		if (payload.ent && Array.isArray(payload.ent.c) && payload.ent.c.length > 0) {
			const ent = payload.ent
			const safeKind: "object" | "npc" = ent.k === "npc" ? "npc" : "object"
			const safeVarName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(ent.n)
				? ent.n
				: sanitizeVarName(String(ent.n || ""), safeKind)
			const cleanText = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, 80)
			const safeUpText = Array.isArray(ent.u) ? ent.u.slice(0, 8).map((u) => cleanText(String(u))).filter(Boolean) : []
			const displayName = cleanText(String(ent.dn || safeUpText[0] || safeVarName)) || safeVarName
			const safeSize: [number, number, number] = [
				Number.isFinite(ent.s[0]) ? ent.s[0] : 1,
				Number.isFinite(ent.s[1]) ? ent.s[1] : 1,
				Number.isFinite(ent.s[2]) ? ent.s[2] : 1
			]
			const safeOffset: [number, number, number] = ent.o
				? [
						Number.isFinite(ent.o[0]) ? ent.o[0] : 0,
						Number.isFinite(ent.o[1]) ? ent.o[1] : 0,
						Number.isFinite(ent.o[2]) ? ent.o[2] : 0
					]
				: [0, 0, 0]
			const safeCoords: [number, number][] = ent.c
				.slice(0, 256)
				.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
				.map(([x, y]) => [Number(x), Number(y)])
			if (safeCoords.length === 0) return true
			const safeRotations = ent.rot
				? safeCoords.map((_, idx) => (Number.isFinite(ent.rot![idx]) ? Number(ent.rot![idx]) : 0))
				: new Array(safeCoords.length).fill(0)
			const safeRadius =
				typeof ent.rad === "number" && Number.isFinite(ent.rad) ? ent.rad : DEFAULT_NPC_RADIUS_PX
			this.pickedMeta = {
				id: typeof ent.id === "number" && Number.isFinite(ent.id) ? Math.max(0, Math.round(ent.id)) : 0,
				name: displayName,
				kind: safeKind,
				actions: [],
				plane,
				dumpColors: Array.isArray(ent.dump) ? ent.dump.slice(0, 128) : []
			}
			this.pickedDefaults = {
				size: [...safeSize],
				offset: [...safeOffset],
				rotation: safeRotations[0] ?? 0,
				radius: safeRadius
			}
			this.entity = {
				kind: safeKind,
				varName: safeVarName,
				size: [...safeSize],
				coordinates: safeCoords,
				rotations: safeRotations,
				radius: safeKind === "npc" ? safeRadius : undefined,
				offset: [...safeOffset],
				colors: ent.col ? [...ent.col] : [],
				acaColors: ent.acaCol ? ent.acaCol.map((s) => ({ ...s, mods: [...s.mods] as [number, number, number] })) : undefined,
				upText: safeUpText
			}
			this.instanceNpcIds =
				safeKind === "npc" && this.pickedMeta.id
					? new Array(safeCoords.length).fill(this.pickedMeta.id)
					: []
			this.renderPickedMeta()
			this.syncEntityUi(true)
			if (this.pickedMeta.dumpColors.length > 0 && !payload.aca) {
				this.acaPanel?.onEntityPicked(this.pickedMeta.dumpColors, displayName)
			}
		}

		// Restore ACA state
		if (payload.aca && this.acaPanel) {
			this.acaPanel.importShareState(payload.aca)
		}

		// Restore route tester endpoints
		if (payload.rt && (payload.rt.s || payload.rt.e)) {
			const rPlane = typeof payload.rt.p === "number" ? payload.rt.p : plane
			this.walkerStart = payload.rt.s ?? null
			this.walkerEnd = payload.rt.e ?? null
			const startTile = this.walkerStart ? graphWalkerToTile(this.walkerStart[0], this.walkerStart[1]) : null
			const endTile = this.walkerEnd ? graphWalkerToTile(this.walkerEnd[0], this.walkerEnd[1]) : null
			this.opts.overlays.setWalkerOverlay({
				routeStart: startTile,
				routeEnd: endTile
			})
			if (startTile && endTile) {
				this.setLayerVisible("walker", true)
				this.opts.onLayerToggle3D?.("walker", true)
				void Promise.all([
					this.ensureWalkerChunksAround(startTile[0], startTile[1], rPlane),
					this.ensureWalkerChunksAround(endTile[0], endTile[1], rPlane)
				]).then(() => this.recomputeWalkerRoute(rPlane))
			}
		}

		// Restore drawer visibility & active tab
		if (typeof payload.dr === "boolean") {
			this.userToggledDrawer = true
			this.setDrawerOpen(payload.dr)
		}
		if (payload.tab === "entity" || payload.tab === "aca") {
			this.setActiveTab(payload.tab)
		}

		this.opts.notify?.("Restored shared 3D workbench session")
		return true
	}

	// ---- 2D Object / NPC Search -> 3D Selection Sync ----

	async selectFrom2DSearch(payload: SearchEntity3DPayload): Promise<void> {
		if (!payload) return
		const reqId = ++this.pickRequestSeq
		const cam = this.opts.viewer.getCameraState()
		const targetPlane = payload.focus?.plane ?? payload.plane ?? cam.plane
		const allInst = payload.instances ?? (payload.focus ? [payload.focus] : [])
		const planeInst = allInst.filter((i) => i.plane === targetPlane)
		const pool = planeInst.length > 0 ? planeInst : allInst

		let anchor = payload.focus
		if (!anchor && pool.length > 0) {
			let best = pool[0]
			let bestDist = Infinity
			for (const inst of pool) {
				const d = Math.hypot(inst.gx - cam.gx, inst.gy - cam.gy)
				if (d < bestDist) {
					bestDist = d
					best = inst
				}
			}
			anchor = best
		}
		if (!anchor) return

		// Move/focus 3D camera toward the searched or clicked 2D entity
		const distFromCam = Math.hypot(anchor.gx - cam.gx, anchor.gy - cam.gy)
		if (targetPlane !== cam.plane || distFromCam > 48) {
			this.opts.viewer.teleport(anchor.gx, anchor.gy, targetPlane)
			this.setPlaneUi(targetPlane)
		} else if (payload.focus || distFromCam > 8) {
			this.opts.viewer.focusTile(anchor.gx, anchor.gy, targetPlane)
		}

		const cx = Math.floor(anchor.gx / 64)
		const cy = Math.floor(anchor.gy / 64)
		const planeOff = targetPlane * PLANE_X_OFFSET
		const idSet = new Set(payload.ids ?? [anchor.id])
		const normName = (payload.name || anchor.name || "").trim().toLowerCase()

		if (payload.kind === "object") {
			const entries = await this.fetchSimbaObjectsChunk(targetPlane, cx, cy)
			if (reqId !== this.pickRequestSeq) return

			let match = entries.find((e) => idSet.has(e.id))
			if (!match && normName) {
				match = entries.find((e) => (e.name || "").trim().toLowerCase() === normName)
			}

			if (match && match.coordinates.length > 0) {
				const hTiles = rawHeightToTiles(match.size[2] ?? 128)
				const name = match.name || payload.name || `Object ${match.id}`
				let coords: [number, number][]
				let rots: number[]

				if (payload.focus) {
					// Clicked a specific 2D pin -> select that instance
					let bestIdx = 0
					let bestDist = Infinity
					for (let i = 0; i < match.coordinates.length; i++) {
						const t = entityCoordToGameTile("object", match.coordinates[i][0], match.coordinates[i][1])
						const d = Math.hypot(t.gx - anchor.gx, t.gy - anchor.gy)
						if (d < bestDist) {
							bestDist = d
							bestIdx = i
						}
					}
					coords = [[match.coordinates[bestIdx][0] + planeOff, match.coordinates[bestIdx][1]]]
					rots = [match.rotations?.[bestIdx] ?? anchor.rotation ?? 0]
				} else {
					// Searched in 2D -> select all matching instances in this chunk (capped at 40)
					const limit = Math.min(40, match.coordinates.length)
					coords = match.coordinates
						.slice(0, limit)
						.map(([wx, wy]) => [wx + planeOff, wy] as [number, number])
					rots = match.coordinates.slice(0, limit).map((_, i) => match.rotations?.[i] ?? 0)
				}

				this.applyPickedEntity(
					{
						id: match.id,
						name,
						kind: "object",
						actions: match.actions ?? [],
						plane: targetPlane,
						dumpColors: match.colors ?? [],
						chunkTotal: match.coordinates.length
					},
					{
						kind: "object",
						varName: sanitizeVarName(name, "object"),
						size: [match.size[0] || 1, match.size[1] || 1, hTiles],
						coordinates: coords,
						rotations: rots,
						offset: [0, 0, 0],
						upText: name ? [name] : []
					},
					false
				)
				this.opts.notify?.(
					`Synced ${name} (${coords.length} instance${coords.length === 1 ? "" : "s"}) from 2D search`
				)
				return
			}

			// Fallback when chunk dump isn't available yet: build from 2D instances directly
			const chosen = payload.focus
				? [payload.focus]
				: pool
						.filter((i) => Math.hypot(i.gx - anchor!.gx, i.gy - anchor!.gy) <= 48)
						.slice(0, 40)
			const name = payload.name || anchor.name || `Object ${anchor.id}`
			const coords: [number, number][] = chosen.map((i) => [
				Math.round(i.gx * 4 - WALKER_ORIGIN_X + planeOff),
				Math.round(OBJECT_ORIGIN_Y - i.gy * 4)
			])
			const rots = chosen.map((i) => i.rotation ?? 0)
			this.applyPickedEntity(
				{
					id: anchor.id,
					name,
					kind: "object",
					actions: [],
					plane: targetPlane,
					dumpColors: []
				},
				{
					kind: "object",
					varName: sanitizeVarName(name, "object"),
					size: [1, 1, 2],
					coordinates: coords,
					rotations: rots,
					offset: [0, 0, 0],
					upText: [name]
				},
				false
			)
			this.opts.notify?.(`Synced ${name} from 2D search`)
			return
		}

		// NPC search / marker click
		const entries = await this.fetchSimbaNpcsChunk(targetPlane, cx, cy)
		if (reqId !== this.pickRequestSeq) return

		let match = entries.find((e) => idSet.has(e.id))
		if (!match && normName) {
			match = entries.find((e) => (e.name || "").trim().toLowerCase() === normName)
		}

		if (match && match.coordinates.length > 0) {
			const hTiles = rawHeightToTiles(match.size[2] ?? 192)
			const name = match.name || payload.name || anchor.name || `NPC ${match.id}`
			let coords: [number, number][]
			if (payload.focus) {
				let bestIdx = 0
				let bestDist = Infinity
				for (let i = 0; i < match.coordinates.length; i++) {
					const t = entityCoordToGameTile("npc", match.coordinates[i][0], match.coordinates[i][1])
					const d = Math.hypot(t.gx - anchor.gx, t.gy - anchor.gy)
					if (d < bestDist) {
						bestDist = d
						bestIdx = i
					}
				}
				coords = [[match.coordinates[bestIdx][0] + planeOff, match.coordinates[bestIdx][1]]]
			} else {
				coords = match.coordinates
					.slice(0, 40)
					.map(([wx, wy]) => [wx + planeOff, wy] as [number, number])
			}

			this.applyPickedEntity(
				{
					id: match.id,
					name,
					kind: "npc",
					actions: match.actions ?? [],
					plane: targetPlane,
					dumpColors: match.colors ?? [],
					combatLevel: (match.level ?? 0) > 0 ? match.level : undefined,
					chunkTotal: match.coordinates.length
				},
				{
					kind: "npc",
					varName: sanitizeVarName(name, "npc"),
					size: [match.size[0] || 1, match.size[1] || 1, hTiles],
					coordinates: coords,
					rotations: new Array(coords.length).fill(0),
					radius: DEFAULT_NPC_RADIUS_PX,
					offset: [0, 0, 0],
					upText: name ? [name] : []
				},
				false
			)
			this.opts.notify?.(
				`Synced ${name} (${coords.length} spawn${coords.length === 1 ? "" : "s"}) from 2D search`
			)
			return
		}

		// Fallback for NPC without simba_npcs chunk
		const chosen = payload.focus
			? [payload.focus]
			: pool.filter((i) => Math.hypot(i.gx - anchor!.gx, i.gy - anchor!.gy) <= 48).slice(0, 40)
		const name = payload.name || anchor.name || `NPC ${anchor.id}`
		const coords: [number, number][] = chosen.map((i) => [
			Math.round(i.gx * 4 - WALKER_ORIGIN_X + planeOff),
			Math.round(WALKER_ORIGIN_Y - i.gy * 4)
		])
		this.applyPickedEntity(
			{
				id: anchor.id,
				name,
				kind: "npc",
				actions: [],
				plane: targetPlane,
				dumpColors: []
			},
			{
				kind: "npc",
				varName: sanitizeVarName(name, "npc"),
				size: [1, 1, 1.8],
				coordinates: coords,
				rotations: new Array(coords.length).fill(0),
				radius: DEFAULT_NPC_RADIUS_PX,
				offset: [0, 0, 0],
				upText: [name]
			},
			false
		)
		this.opts.notify?.(`Synced ${name} from 2D search`)
	}

	private showQuickInspectorForEntity(hit: PickResult): void {
		const el = this.quickInspectorEl
		if (!el) return

		const isNpc = hit.npcId !== undefined
		const id = isNpc ? hit.npcId! : hit.locId!
		const isMonster = isNpc && Boolean(hit.npcType && isMonsterNpc(hit.npcType))
		const rawName = isNpc ? hit.npcType?.name : hit.locType?.name
		const name = rawName && rawName !== "null" ? rawName : isNpc ? `NPC ${id}` : `Object ${id}`
		const rawActions = isNpc ? hit.npcType?.actions : hit.locType?.actions
		const actions = cleanOsrsActions(rawActions)
		const combatLevel = isNpc ? (hit.npcType?.combatLevel ?? 0) : 0

		const [wx, wy] = computeEntityWalkerCoord(hit)
		const cx = Math.floor((hit.spawnGx ?? hit.gx) / 64)
		const cy = Math.floor((hit.spawnGy ?? hit.gy) / 64)
		const chunkKey = `${hit.plane}/${cx}-${cy}`
		const chunkTotal = isNpc
			? findMatchingNpcDumpEntry(this.npcChunkCache.get(chunkKey), hit)?.coordinates.length
			: findMatchingObjectDumpEntry(this.objectChunkCache.get(chunkKey), hit)?.coordinates.length

		el.innerHTML = ""

		const header = this.el("div", "v3d-qi-head")
		const badge = this.el(
			"span",
			`v3d-qi-badge ${isMonster ? "is-monster" : isNpc ? "is-npc" : "is-obj"}`
		)
		badge.textContent = isMonster ? "MONSTER" : isNpc ? "NPC" : "OBJ"

		const title = document.createElement("strong")
		title.className = "v3d-qi-name"
		title.textContent = name

		const idSpan = this.el("span", "v3d-qi-id")
		idSpan.textContent = combatLevel > 0 ? `#${id} · Lvl ${combatLevel}` : `#${id}`

		const closeBtn = this.el("button", "v3d-qi-close") as HTMLButtonElement
		closeBtn.type = "button"
		closeBtn.textContent = "×"
		closeBtn.title = "Dismiss (Esc)"
		closeBtn.addEventListener("click", () => this.dismissQuickInspector())

		header.append(badge, title, idSpan, closeBtn)

		const meta = this.el("div", "v3d-qi-meta")
		const isOsrs = this.isOsrsMode()
		const tileGx = isNpc && hit.spawnGx !== undefined ? hit.spawnGx : hit.gx
		const tileGy = isNpc && hit.spawnGy !== undefined ? hit.spawnGy : hit.gy
		const tileLabel =
			isNpc &&
			hit.spawnGx !== undefined &&
			hit.spawnGy !== undefined &&
			(hit.spawnGx !== hit.gx || hit.spawnGy !== hit.gy)
				? `Spawn (${hit.spawnGx}, ${hit.spawnGy}, p${hit.plane})`
				: `Tile (${hit.gx}, ${hit.gy}, p${hit.plane})`
		const metaParts = isOsrs
			? [tileLabel, `Region ${tileToRegionId(tileGx, tileGy)}`]
			: [tileLabel, `Walker [${wx}, ${wy}]`]
		if (chunkTotal && chunkTotal > 1) {
			metaParts.push(`${chunkTotal} ${isNpc ? "spawns" : "in chunk"}`)
		}
		if (actions.length > 0) metaParts.unshift(actions.join(", "))
		meta.textContent = metaParts.join(" · ")

		const acts = this.el("div", "v3d-qi-actions")

		const resolvedTransport = this.resolveTransportForHit(hit)
		if (resolvedTransport) {
			const trSummary = formatTransportTooltipSummary(resolvedTransport)
			const travelBtn = this.el(
				"button",
				"v3d-btn v3d-btn-xs v3d-btn-transport"
			) as HTMLButtonElement
			travelBtn.type = "button"
			if (resolvedTransport.destinations.length === 1) {
				const dest = resolvedTransport.destinations[0]
				const label = formatTransportDestTitle(dest)
				travelBtn.textContent = `${dest.opt || resolvedTransport.opt || "Travel"} → ${label}`
			} else {
				const label = resolvedTransport.networkLabel || resolvedTransport.name || "Destinations"
				travelBtn.textContent = `${label} (${resolvedTransport.destinations.length}) →`
			}
			travelBtn.title = trSummary.req
				? `${trSummary.primary} · Req: ${trSummary.req}`
				: trSummary.primary
			travelBtn.addEventListener("click", () => {
				this.triggerTransport(resolvedTransport)
			})
			acts.appendChild(travelBtn)
		}

		const editBtn = this.el("button", "v3d-btn v3d-btn-xs is-primary") as HTMLButtonElement
		editBtn.type = "button"
		editBtn.textContent = isOsrs ? "Inspect" : isNpc ? "Edit NPCV2" : "Edit ObjectV2"
		editBtn.addEventListener("click", () => {
			void this.populateEntityFromHit(hit, true)
		})

		if (isOsrs) {
			acts.append(editBtn)
		} else {
			const pickColorsBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			pickColorsBtn.type = "button"
			pickColorsBtn.textContent = "Pick Colors"
			pickColorsBtn.addEventListener("click", () => {
				this.setDrawerOpen(true)
				this.setActiveTab("aca")
				void this.populateEntityFromHit(hit, false).then(() => {
					this.acaPanel?.activateColorDebugForEntity(
						this.pickedMeta?.dumpColors ?? [],
						this.pickedMeta?.name
					)
				})
			})
			acts.append(editBtn, pickColorsBtn)
		}

		if (isNpc) {
			const behKey = isMonster ? "monsterBehavior" : "npcBehavior"
			const freezeBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			freezeBtn.type = "button"
			const syncFreezeLabel = () => {
				const cur = this.opts.viewer.getPreset()[behKey]
				freezeBtn.textContent = cur === "frozen" ? "Unfreeze" : "Freeze"
				freezeBtn.classList.toggle("is-active", cur === "frozen")
			}
			syncFreezeLabel()
			freezeBtn.title = `Toggle ${isMonster ? "3D Mobs" : "3D NPCs"} between Freeze and Move`
			freezeBtn.addEventListener("click", () => {
				const cur = this.opts.viewer.getPreset()[behKey]
				const next: EntityBehavior = cur === "frozen" ? "moving" : "frozen"
				this.opts.viewer.setPreset({ [behKey]: next })
				this.syncHudFromPreset()
				syncFreezeLabel()
				this.acaPanel?.markFrameDirty(true)
			})
			acts.append(freezeBtn)
		}

		if (isOsrs) {
			const copyTileBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copyTileBtn.type = "button"
			copyTileBtn.textContent = "Copy Tile"
			copyTileBtn.addEventListener("click", () => {
				const bare = `${tileGx}, ${tileGy}, ${hit.plane}`
				copyToClipboard(bare, this.opts.notify, bare)
			})
			acts.append(copyTileBtn)
			if (this.osrsFormat !== "plain") {
				const copyFmtBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
				copyFmtBtn.type = "button"
				copyFmtBtn.textContent = `Copy ${OSRS_FORMAT_LABELS[this.osrsFormat]}`
				copyFmtBtn.addEventListener("click", () => {
					const formatted = formatOsrsTile(tileGx, tileGy, hit.plane, this.osrsFormat)
					copyToClipboard(formatted, this.opts.notify, formatted)
				})
				acts.append(copyFmtBtn)
			}
		} else {
			const copy14Btn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copy14Btn.type = "button"
			copy14Btn.textContent = "Copy 1.4"
			copy14Btn.addEventListener("click", () => {
				copyToClipboard(`[${wx}, ${wy}]`, this.opts.notify, `1.4 [${wx}, ${wy}]`)
			})

			const copy20Btn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copy20Btn.type = "button"
			copy20Btn.textContent = "Copy 2.0"
			const [wx20, wy20] = walker1400CoordToSimba2000(wx, wy, isNpc ? "npc" : "object")
			copy20Btn.addEventListener("click", () => {
				copyToClipboard(`[${wx20}, ${wy20}]`, this.opts.notify, `2.0 [${wx20}, ${wy20}]`)
			})

			acts.append(copy14Btn, copy20Btn)
		}
		el.append(header, meta, acts)
		el.classList.add("is-visible")
	}

	private showQuickInspectorForTile(gx: number, gy: number, plane: number): void {
		const el = this.quickInspectorEl
		if (!el) return

		const isOsrs = this.isOsrsMode()
		const w14 = gameTileToWalker1400(gx, gy, plane)
		const w20 = gameTileToSimba2000(gx, gy, plane)
		const activeCoord = this.simbaVersion === "2.0" ? w20 : w14
		const height = this.opts.viewer.getTileHeight(gx + 0.5, gy + 0.5, plane)
		const colFlags = this.opts.viewer.getCollisionFlags(gx, gy, plane)
		const col = describeCollisionFlags(colFlags)

		el.innerHTML = ""

		const header = this.el("div", "v3d-qi-head")
		const badge = this.el("span", "v3d-qi-badge is-tile")
		badge.textContent = "TILE"

		const title = document.createElement("strong")
		title.className = "v3d-qi-name"
		title.textContent = `(${gx}, ${gy}, p${plane})`

		const colPill = this.el("span", `v3d-qi-col ${col.blocked ? "is-blocked" : "is-clear"}`)
		colPill.textContent = col.label

		const closeBtn = this.el("button", "v3d-qi-close") as HTMLButtonElement
		closeBtn.type = "button"
		closeBtn.textContent = "×"
		closeBtn.title = "Dismiss (Esc)"
		closeBtn.addEventListener("click", () => this.dismissQuickInspector())

		header.append(badge, title, colPill, closeBtn)

		const meta = this.el("div", "v3d-qi-meta")
		meta.textContent = isOsrs
			? `Region ${tileToRegionId(gx, gy)} (${gx >> 6}, ${gy >> 6}) · Height ${height.toFixed(2)}`
			: `Walker (${this.simbaVersion}) [${activeCoord.x}, ${activeCoord.y}] · Height ${height.toFixed(2)}`

		const acts = this.el("div", "v3d-qi-actions")

		const focusBtn = this.el("button", "v3d-btn v3d-btn-xs is-primary") as HTMLButtonElement
		focusBtn.type = "button"
		focusBtn.textContent = "Focus"
		focusBtn.title = "Smoothly recenter camera on this tile (Double-click / Alt+Click)"
		focusBtn.addEventListener("click", () => {
			this.opts.viewer.focusTile(gx, gy, plane)
		})

		if (isOsrs) {
			const copyTileBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copyTileBtn.type = "button"
			copyTileBtn.textContent = "Copy Tile"
			copyTileBtn.addEventListener("click", () => {
				const bare = `${gx}, ${gy}, ${plane}`
				copyToClipboard(bare, this.opts.notify, bare)
			})
			acts.append(focusBtn, copyTileBtn)
			if (this.osrsFormat !== "plain") {
				const copyFmtBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
				copyFmtBtn.type = "button"
				copyFmtBtn.textContent = `Copy ${OSRS_FORMAT_LABELS[this.osrsFormat]}`
				copyFmtBtn.addEventListener("click", () => {
					const formatted = formatOsrsTile(gx, gy, plane, this.osrsFormat)
					copyToClipboard(formatted, this.opts.notify, formatted)
				})
				acts.append(copyFmtBtn)
			}
		} else {
			const copy14Btn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copy14Btn.type = "button"
			copy14Btn.textContent = "Copy 1.4"
			copy14Btn.addEventListener("click", () => {
				copyToClipboard(`[${w14.x}, ${w14.y}]`, this.opts.notify, `1.4 [${w14.x}, ${w14.y}]`)
			})

			const copy20Btn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
			copy20Btn.type = "button"
			copy20Btn.textContent = "Copy 2.0"
			copy20Btn.addEventListener("click", () => {
				copyToClipboard(`[${w20.x}, ${w20.y}]`, this.opts.notify, `2.0 [${w20.x}, ${w20.y}]`)
			})

			acts.append(focusBtn, copy14Btn, copy20Btn)
		}
		el.append(header, meta, acts)
		el.classList.add("is-visible")
	}

	// ---- Pick Modes & Event Wiring ----

	/** Syncs active 2D area-drawing mode (`+ Redraw` Box, Polygon, or Circle) so the 3D canvas can draw too. */
	setAreaDrawState(state: AreaDrawStatePayload | null): void {
		const mode = state?.mode ?? null
		this.areaDrawStep = state?.step ?? null
		this.areaDrawVertexCount = state?.vertexCount ?? 0
		if (mode === "box") {
			this.setPickMode("area-draw-box")
		} else if (mode === "poly") {
			this.setPickMode("area-draw-poly")
		} else if (mode === "circle") {
			this.setPickMode("area-draw-circle")
		} else if (
			this.pickMode === "area-draw-box" ||
			this.pickMode === "area-draw-poly" ||
			this.pickMode === "area-draw-circle"
		) {
			this.setPickMode("inspect")
		}
	}

	private setPickMode(mode: CanvasPickMode): void {
		this.pickMode = mode
		const isCrosshair = mode !== "inspect"
		const isAcaPick = mode === "aca-pixel"
		const isAreaDraw =
			mode === "area-draw-box" || mode === "area-draw-poly" || mode === "area-draw-circle"
		this.opts.canvasEl.classList.toggle("is-crosshair", isCrosshair)

		// Disable left-drag camera rotation during ACA Pixel picking & 3D Area Drawing (right/middle drag still rotate)
		this.opts.viewer.setDragRotateOnLeftClick(!(isAcaPick || isAreaDraw))

		if (mode !== "inspect" || !this.inspectHoverEnabled) {
			this.clearHoverInspect()
		}
		if (isAcaPick) {
			this.opts.overlays.setHoverTile(null)
		}

		if (mode !== "inspect") {
			this.opts.overlays.setAreaEditHover(null)
			this.opts.canvasEl.classList.remove("is-grab", "is-grabbing", "is-move", "is-copy")
		}

		this.syncInspectToggleUi()
		this.walkerStartBtn?.classList.toggle("is-active", mode === "walker-start")
		this.walkerEndBtn?.classList.toggle("is-active", mode === "walker-end")
		this.acaPanel?.onPickModeChanged()

		const polyHint =
			this.areaDrawVertexCount >= 3
				? `Draw Polygon (${this.areaDrawVertexCount} pts): Click to add · Double-click / Enter to finish · Backspace undo · Esc cancel`
				: `Draw Polygon: Click 3D ground to place vertices (right-drag to rotate) · Backspace undo · Esc cancel`
		const boxHint =
			this.areaDrawStep === "box_second"
				? "Draw Box: Click opposite corner on 3D ground · Esc to cancel"
				: "Draw Box: Click & drag (or click 2 corners) on 3D ground · right-drag to rotate · Esc cancel"
		const circleHint =
			this.areaDrawStep === "circle_radius"
				? "Draw Circle: Click or release on 3D ground to set radius · Esc to cancel"
				: "Draw Circle: Click & drag from center on 3D ground · right-drag to rotate · Esc cancel"

		const labels: Record<CanvasPickMode, string> = {
			inspect: "",
			"walker-start": "Click a 3D tile to set Route Start (Esc to cancel)",
			"walker-end": "Click a 3D tile to set Route End (Esc to cancel)",
			"aca-pixel": "ACA Pick: Click or drag pixels · Shift+click to remove · Esc to inspect",
			"area-draw-box": boxHint,
			"area-draw-poly": polyHint,
			"area-draw-circle": circleHint
		}

		const text = labels[mode]
		this.opts.modeBannerEl.textContent = text
		this.opts.modeBannerEl.classList.toggle("is-visible", Boolean(text))
	}

	private clearHoverInspect(): void {
		this.lastHoverHit = null
		this.opts.overlays.setHoverCuboid(null)
		this.lastHoverTooltipKey = ""
		if (this.hoverTooltipEl) {
			this.hoverTooltipEl.classList.remove("is-visible")
		}
	}

	private emit3DHoverTile(tile: HoverTileData | null): void {
		if (!this.opts.onHoverTile3D) return
		const key = tile ? `${Math.floor(tile.gx)},${Math.floor(tile.gy)},${tile.plane}` : null
		if (key === this.lastEmitted3DHoverKey) return
		this.lastEmitted3DHoverKey = key
		this.opts.onHoverTile3D(
			tile ? { gx: Math.floor(tile.gx), gy: Math.floor(tile.gy), plane: tile.plane } : null
		)
	}

	private buildHoverCuboidFromHit(hit: PickResult): HoverCuboidData | null {
		const cx = Math.floor(hit.gx / 64)
		const cy = Math.floor(hit.gy / 64)
		const chunkKey = `${hit.plane}/${cx}-${cy}`

		if (hit.npcId !== undefined) {
			const cached = this.npcChunkCache.get(chunkKey)
			if (!cached) {
				void this.fetchSimbaNpcsChunk(hit.plane, cx, cy).then(() => {
					if (
						this.lastHoverHit &&
						this.lastHoverHit.npcId === hit.npcId &&
						this.lastHoverHit.gx === hit.gx &&
						this.lastHoverHit.gy === hit.gy &&
						this.lastHoverHit.plane === hit.plane &&
						!isHitMatchingSelectedEntity(
							this.lastHoverHit,
							this.pickedMeta,
							this.entity,
							this.opts.overlays.selectedEntityCuboid
						)
					) {
						this.opts.overlays.setHoverCuboid(this.buildHoverCuboidFromHit(this.lastHoverHit))
					}
				})
			}
			const npcEntry = findMatchingNpcDumpEntry(cached, hit)
			const size = resolveHoverDimensions(hit, undefined, npcEntry)
			return {
				kind: "npc",
				gx: hit.gx,
				gy: hit.gy,
				plane: hit.plane,
				size,
				rotation: 0
			}
		}
		if (hit.locId !== undefined) {
			const cached = this.objectChunkCache.get(chunkKey)
			if (!cached) {
				void this.fetchSimbaObjectsChunk(hit.plane, cx, cy).then(() => {
					if (
						this.lastHoverHit &&
						this.lastHoverHit.locId === hit.locId &&
						this.lastHoverHit.gx === hit.gx &&
						this.lastHoverHit.gy === hit.gy &&
						this.lastHoverHit.plane === hit.plane &&
						!isHitMatchingSelectedEntity(
							this.lastHoverHit,
							this.pickedMeta,
							this.entity,
							this.opts.overlays.selectedEntityCuboid
						)
					) {
						this.opts.overlays.setHoverCuboid(this.buildHoverCuboidFromHit(this.lastHoverHit))
					}
				})
			}
			const objEntry = findMatchingObjectDumpEntry(cached, hit)
			const size = resolveHoverDimensions(hit, objEntry, undefined)
			return {
				kind: "object",
				gx: hit.gx,
				gy: hit.gy,
				plane: hit.plane,
				size,
				rotation: hit.rotation ?? 0
			}
		}
		return null
	}

	private showHoverTooltip(
		hit: PickResult,
		px: number,
		py: number,
		stageW: number,
		stageH: number,
		alreadySelected = false
	): void {
		const el = this.hoverTooltipEl
		if (!el) return

		const isNpc = hit.npcId !== undefined
		const id = isNpc ? hit.npcId! : hit.locId!
		const isMonster = isNpc && Boolean(hit.npcType && isMonsterNpc(hit.npcType))
		const rawName = isNpc ? hit.npcType?.name : hit.locType?.name
		const name = rawName && rawName !== "null" ? rawName : isNpc ? `NPC ${id}` : `Object ${id}`
		const actions = cleanOsrsActions(isNpc ? hit.npcType?.actions : hit.locType?.actions)
		const combatLevel = isNpc ? (hit.npcType?.combatLevel ?? 0) : 0
		const samePickedKind =
			this.pickedMeta !== null &&
			this.pickedMeta.kind === (isNpc ? "npc" : "object")

		const cx = Math.floor((hit.spawnGx ?? hit.gx) / 64)
		const cy = Math.floor((hit.spawnGy ?? hit.gy) / 64)
		const chunkKey = `${hit.plane}/${cx}-${cy}`
		const chunkTotal = isNpc
			? findMatchingNpcDumpEntry(this.npcChunkCache.get(chunkKey), hit)?.coordinates.length
			: findMatchingObjectDumpEntry(this.objectChunkCache.get(chunkKey), hit)?.coordinates.length

		const resolvedTransport = this.resolveTransportForHit(hit)
		const transportKey = resolvedTransport
			? `${resolvedTransport.id}:${resolvedTransport.destinations.length}:${resolvedTransport.networkId ?? ""}`
			: ""

		const contentKey = `${isNpc ? "n" : "o"}:${id}:${hit.gx}:${hit.gy}:${hit.plane}:${alreadySelected ? 1 : 0}:${samePickedKind ? 1 : 0}:${chunkTotal ?? 0}:${transportKey}`
		if (contentKey !== this.lastHoverTooltipKey) {
			this.lastHoverTooltipKey = contentKey
			el.innerHTML = ""

			const head = this.el("div", "v3d-tt-head")
			const nameEl = document.createElement("strong")
			nameEl.textContent = name
			const idEl = this.el("span", "v3d-tt-id")
			idEl.textContent = combatLevel > 0 ? `(#${id} · Lvl ${combatLevel})` : `(#${id})`
			head.append(nameEl, idEl)
			if (isNpc) {
				const badge = this.el("span", `v3d-tt-badge ${isMonster ? "is-monster" : "is-npc"}`)
				badge.textContent = isMonster ? "MOB" : "NPC"
				head.appendChild(badge)
			}
			el.appendChild(head)

			if (actions.length > 0) {
				const actEl = this.el("div", "v3d-tt-actions")
				actEl.textContent = actions.join(" · ")
				el.appendChild(actEl)
			}

			if (resolvedTransport) {
				const trSummary = formatTransportTooltipSummary(resolvedTransport)
				const trEl = this.el("div", "v3d-tt-transport")
				trEl.textContent = `↳ ${trSummary.primary}`
				el.appendChild(trEl)
				if (trSummary.req) {
					const reqEl = this.el("div", "v3d-tt-req")
					reqEl.textContent = `Req: ${trSummary.req}`
					el.appendChild(reqEl)
				}
			}

			const foot = this.el("div", "v3d-tt-foot")
			const countPart =
				chunkTotal && chunkTotal > 1 ? ` · ${chunkTotal} ${isNpc ? "spawns" : "in chunk"}` : ""
			const hintPart = alreadySelected
				? "Selected · Shift+Click to remove"
				: samePickedKind
					? "Click to inspect · Shift+Click to add"
					: "Click to inspect"
			const travelHint = resolvedTransport ? " · Double-click to travel" : ""
			foot.textContent = `(${hit.gx}, ${hit.gy}, p${hit.plane})${countPart} · ${hintPart}${travelHint}`
			el.appendChild(foot)
		}

		el.classList.add("is-visible")
		const ttW = el.offsetWidth || 220
		const ttH = el.offsetHeight || 64
		const left = Math.max(8, Math.min(stageW - ttW - 8, px + 14))
		const top = py + 14 + ttH > stageH - 8 ? Math.max(8, py - ttH - 12) : Math.max(8, py + 14)
		el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`
	}

	private clear2DOverlay(): void {
		const c = this.opts.overlay2dEl
		const ctx = c.getContext("2d")
		if (ctx) ctx.clearRect(0, 0, c.width, c.height)
	}

	private drawMm2msHullOnly(width: number, height: number): void {
		const c = this.opts.overlay2dEl
		const ctx = c.getContext("2d")
		if (!ctx) return
		if (c.width !== width || c.height !== height) {
			c.width = width
			c.height = height
		}
		ctx.clearRect(0, 0, c.width, c.height)
		if (this.showMm2msHull && this.entity.coordinates.length > 0) {
			projectCuboidsToScreenMask([this.entity], this.opts.viewer, c, true, (def, idx) =>
				this.resolveEntityWorldCenter(def, idx)
			)
		}
	}

	private bindViewerEvents(): void {
		const unsubMove = this.opts.viewer.onMove((pos) => {
			const cx = Math.floor(pos.gx / 64)
			const cy = Math.floor(pos.gy / 64)
			const dumpKey = `${pos.plane}/${cx}-${cy}`
			if (dumpKey !== this.lastDumpPrefetchKey) {
				this.lastDumpPrefetchKey = dumpKey
				void this.fetchSimbaObjectsChunk(pos.plane, cx, cy)
				void this.fetchSimbaNpcsChunk(pos.plane, cx, cy)
			}

			if (this.walkerShowGraph) {
				void this.ensureWalkerChunksAround(pos.gx, pos.gy, pos.plane)
			}
			if (this.transportsVisible) {
				this.refreshTransportOverlayMarkers(pos.gx, pos.gy, pos.plane, false)
			}
			// Advance animated route walk when near current waypoint
			if (this.walkingRoute && this.walkRouteIndex < this.walkerRouteTiles.length) {
				const target = this.walkerRouteTiles[this.walkRouteIndex]
				if (Math.hypot(pos.gx - target[0], pos.gy - target[1]) < 0.75) {
					this.walkRouteIndex++
					if (this.walkRouteIndex >= this.walkerRouteTiles.length) {
						this.walkingRoute = false
						this.walkerWalkBtn.textContent = "Walk Route"
					} else {
						const next = this.walkerRouteTiles[this.walkRouteIndex]
						this.opts.viewer.walkToTile(next[0] - 0.5, next[1] - 0.5)
					}
				}
			}
		})

		const unsubFrame = this.opts.viewer.onFrame((cam) => {
			const now = performance.now()
			this.syncLiveNpcCuboids()
			// Keep HUD zoom slider synchronized with mouse-wheel zoom
			const z = Math.round(cam.zoom)
			if (this.zoomInput && Number(this.zoomInput.value) !== z) {
				this.zoomInput.value = String(z)
				this.zoomValEl.textContent =
					z < 0 ? `Ext (${Math.round(osrsZoomToOrbitDistance(z))}t)` : String(z)
			}

			const vp = cam.viewProjMatrix
			const camMoved =
				Math.abs(cam.gx - this.lastFrameCam.gx) > 0.015 ||
				Math.abs(cam.gy - this.lastFrameCam.gy) > 0.015 ||
				Math.abs(cam.yaw - this.lastFrameCam.yaw) > 0.008 ||
				Math.abs(cam.pitch - this.lastFrameCam.pitch) > 0.008 ||
				Math.abs(cam.zoom - this.lastFrameCam.zoom) > 0.25 ||
				Math.abs(vp[12] - this.lastFrameCam.vp12) > 1e-4 ||
				Math.abs(vp[13] - this.lastFrameCam.vp13) > 1e-4 ||
				Math.abs(vp[14] - this.lastFrameCam.vp14) > 1e-4 ||
				Math.abs(vp[15] - this.lastFrameCam.vp15) > 1e-4 ||
				cam.plane !== this.lastFrameCam.plane ||
				cam.width !== this.lastFrameCam.width ||
				cam.height !== this.lastFrameCam.height

			if (camMoved) {
				this.lastFrameCam.gx = cam.gx
				this.lastFrameCam.gy = cam.gy
				this.lastFrameCam.plane = cam.plane
				this.lastFrameCam.yaw = cam.yaw
				this.lastFrameCam.pitch = cam.pitch
				this.lastFrameCam.zoom = cam.zoom
				this.lastFrameCam.vp12 = vp[12]
				this.lastFrameCam.vp13 = vp[13]
				this.lastFrameCam.vp14 = vp[14]
				this.lastFrameCam.vp15 = vp[15]
				this.lastFrameCam.width = cam.width
				this.lastFrameCam.height = cam.height
				this.lastCamMotionMs = now
				this.hullDirty = true
				this.acaPanel?.markFrameDirty(true)
			}

			const isMovingFast =
				this.canvasPointerDown || now - this.lastCamMotionMs < CAMERA_SETTLE_DELAY_MS
			const acaOwnsOverlay = this.acaPanel?.hasActiveOverlay() ?? false

			if (acaOwnsOverlay) {
				if (isMovingFast) {
					if (this.hullDirty) {
						this.hullDirty = false
						this.drawMm2msHullOnly(cam.width, cam.height)
					}
				} else {
					this.hullDirty = false
					this.acaPanel.onFrame(false)
				}
			} else {
				this.acaPanel?.onFrame(isMovingFast)
				if (this.hullDirty) {
					this.hullDirty = false
					this.drawMm2msHullOnly(cam.width, cam.height)
				}
			}
		})

		this.cleanupFns.push(unsubMove, unsubFrame)
	}

	private closeOsrsContextMenu(): void {
		if (!this.contextMenuEl) return
		this.contextMenuEl.classList.remove("is-visible")
		this.contextMenuEl.innerHTML = ""
	}

	private showOsrsContextMenu(
		hit: PickResult | null,
		px: number,
		py: number,
		stageW: number,
		stageH: number
	): void {
		const menu = this.contextMenuEl
		if (!menu) return
		const options = buildOsrsContextMenu(hit)
		const resolvedTransport = hit ? this.resolveTransportForHit(hit) : null
		menu.innerHTML = ""

		const header = this.el("div", "v3d-osrs-menu-head")
		header.textContent = "Choose Option"
		menu.appendChild(header)

		const list = this.el("div", "v3d-osrs-menu-list")
		let addedTravelAction = false
		for (const opt of options) {
			const row = this.el("button", "v3d-osrs-menu-item") as HTMLButtonElement
			row.type = "button"
			row.setAttribute("role", "menuitem")

			const actionSpan = this.el("span", "v3d-osrs-menu-action")
			actionSpan.textContent = opt.action
			row.appendChild(actionSpan)

			if (opt.target) {
				row.appendChild(document.createTextNode(" "))
				const targetSpan = this.el("span", `v3d-osrs-menu-target ${opt.targetClass ?? ""}`)
				targetSpan.textContent = opt.target
				row.appendChild(targetSpan)
			}

			if (opt.levelText) {
				row.appendChild(document.createTextNode(" "))
				const lvlSpan = this.el("span", `v3d-osrs-menu-lvl ${opt.levelClass ?? ""}`)
				lvlSpan.textContent = opt.levelText
				row.appendChild(lvlSpan)
			}

			let matchedDests: ResolvedTransportDest[] = []
			if (
				resolvedTransport &&
				this.transportIndex &&
				opt.kind !== "walk" &&
				opt.kind !== "cancel" &&
				opt.action.toLowerCase() !== "examine"
			) {
				matchedDests = this.transportIndex.findDestinationsForOption(resolvedTransport, opt.action)
				if (matchedDests.length === 0 && !addedTravelAction && options[0] === opt) {
					matchedDests = resolvedTransport.destinations
				}
			}

			if (matchedDests.length > 0 && resolvedTransport) {
				addedTravelAction = true
				row.classList.add("is-transport")
				const destTag = this.el("span", "v3d-osrs-menu-dest")
				if (matchedDests.length === 1) {
					destTag.textContent = `→ ${formatTransportDestTitle(matchedDests[0])}`
					if (matchedDests[0].req) {
						row.title = `Req: ${matchedDests[0].req}`
					}
				} else {
					destTag.textContent = `→ ${matchedDests.length} destinations`
				}
				row.appendChild(destTag)
			}

			row.addEventListener("click", (e) => {
				e.stopPropagation()
				this.closeOsrsContextMenu()
				if (!hit || opt.kind === "cancel") return

				if (matchedDests.length > 0 && resolvedTransport) {
					if (matchedDests.length === 1) {
						this.executeTransportJump(matchedDests[0], resolvedTransport.originLabel)
					} else {
						this.openTransportPicker(
							{ ...resolvedTransport, destinations: matchedDests },
							{ x: px, y: py }
						)
					}
					return
				}

				if (opt.kind === "walk") {
					this.opts.viewer.focusTile(hit.gx, hit.gy, hit.plane)
					return
				}

				if (hit.locId !== undefined || hit.npcId !== undefined) {
					this.clearPinnedTile()
					this.opts.overlays.setHoverCuboid(null)
					this.opts.overlays.setSelectedEntityCuboid(this.buildHoverCuboidFromHit(hit))
					this.showQuickInspectorForEntity(hit)
					void this.populateEntityFromHit(hit, false)
				}
			})

			list.appendChild(row)
		}

		if (addedTravelAction && hit && (hit.locId !== undefined || hit.npcId !== undefined)) {
			const inspectRow = this.el("button", "v3d-osrs-menu-item") as HTMLButtonElement
			inspectRow.type = "button"
			inspectRow.setAttribute("role", "menuitem")
			const actSpan = this.el("span", "v3d-osrs-menu-action")
			actSpan.textContent = "Inspect"
			const tgtSpan = this.el(
				"span",
				`v3d-osrs-menu-target ${hit.npcId !== undefined ? "is-npc" : "is-obj"}`
			)
			const rawName = hit.npcId !== undefined ? hit.npcType?.name : hit.locType?.name
			tgtSpan.textContent = rawName && rawName !== "null" ? rawName : "Entity"
			inspectRow.append(actSpan, document.createTextNode(" "), tgtSpan)
			inspectRow.addEventListener("click", (e) => {
				e.stopPropagation()
				this.closeOsrsContextMenu()
				this.clearPinnedTile()
				this.opts.overlays.setHoverCuboid(null)
				this.opts.overlays.setSelectedEntityCuboid(this.buildHoverCuboidFromHit(hit))
				this.showQuickInspectorForEntity(hit)
				void this.populateEntityFromHit(hit, false)
			})
			const lastChild = list.lastElementChild
			if (lastChild) list.insertBefore(inspectRow, lastChild)
			else list.appendChild(inspectRow)
		}

		menu.appendChild(list)

		menu.style.left = "0px"
		menu.style.top = "0px"
		menu.classList.add("is-visible")

		const mw = menu.offsetWidth || 180
		const mh = menu.offsetHeight || 110
		const left = Math.max(6, Math.min(px - 8, Math.max(6, stageW - mw - 6)))
		const top = Math.max(6, Math.min(py - 8, Math.max(6, stageH - mh - 6)))
		menu.style.left = `${Math.round(left)}px`
		menu.style.top = `${Math.round(top)}px`
	}

	private bindCanvasEvents(): void {
		const canvas = this.opts.canvasEl
		let downX = 0
		let downY = 0
		let downBtn = -1
		let areaBoxDraggingFromDown = false
		let ignoreNextPolyUp = false

		type AreaEditDrag =
			| {
					kind: "ctrl-box"
					startGx: number
					startGy: number
					rawTileGx: number
					rawTileGy: number
					lastGx: number
					lastGy: number
					plane: number
					moved: boolean
					prevSelection: AreaSelectionPayload | null
			  }
			| {
					kind: "vertex"
					mode: "box" | "poly"
					index: number
					opposite: Vec2
					vertices: Vec2[]
					origVertices: Vec2[]
					origBounds: { minX: number; minY: number; maxX: number; maxY: number }
					plane: number
					lastSentKey: string
					insertedNew: boolean
			  }
			| {
					kind: "move"
					mode: "box" | "poly" | "circle"
					startGx: number
					startGy: number
					origVertices: Vec2[]
					origBounds: { minX: number; minY: number; maxX: number; maxY: number }
					origCenter?: Vec2
					origRadiusTiles?: number
					plane: number
					moved: boolean
					fromInterior: boolean
					lastSentKey: string
			  }
			| {
					kind: "radius"
					center: Vec2
					origRadiusTiles: number
					plane: number
					lastSentKey: string
			  }

		let areaEditDrag: AreaEditDrag | null = null

		const setEditCursor = (mode: "" | "grab" | "grabbing" | "move" | "copy") => {
			canvas.classList.toggle("is-grab", mode === "grab")
			canvas.classList.toggle("is-grabbing", mode === "grabbing")
			canvas.classList.toggle("is-move", mode === "move")
			canvas.classList.toggle("is-copy", mode === "copy")
		}

		const pickGroundHit = (
			clientX: number,
			clientY: number
		): { gx: number; gy: number; tileGx: number; tileGy: number; plane: number } | null => {
			const rect = canvas.getBoundingClientRect()
			if (rect.width <= 0 || rect.height <= 0) return null
			const px = clientX - rect.left
			const py = clientY - rect.top
			const hit =
				this.opts.viewer.pickTerrainAtScreen(px, py) ?? this.opts.viewer.pickAtScreen(px, py)
			if (!hit) return null
			return {
				gx: Math.round(hit.gx),
				gy: Math.round(hit.gy),
				tileGx: Math.floor(hit.gx),
				tileGy: Math.floor(hit.gy),
				plane: hit.plane
			}
		}

		const pickSnappedGround = (clientX: number, clientY: number): { gx: number; gy: number } | null => {
			const hit = pickGroundHit(clientX, clientY)
			return hit ? { gx: hit.gx, gy: hit.gy } : null
		}

		const copyGroundTileCoord = (tileGx: number, tileGy: number, plane: number) => {
			let copystr: string
			if (this.isOsrsMode()) {
				copystr = `${tileGx}, ${tileGy}, ${plane}`
			} else {
				const pt =
					this.simbaVersion === "2.0"
						? gameTileToSimba2000(tileGx, tileGy, plane)
						: gameTileToWalker1400(tileGx, tileGy, plane)
				copystr = `[${pt.x}, ${pt.y}]`
			}
			if (navigator.clipboard) {
				navigator.clipboard.writeText(copystr).then(
					() => this.opts.notify?.(`Copied to clipboard: ${copystr}`),
					() => this.opts.notify?.(`Failed to copy ${copystr}`)
				)
			}
		}

		const hitTestAreaSelection = (
			px: number,
			py: number,
			width: number,
			height: number
		): AreaEditHover => {
			if (this.pickMode !== "inspect" || !this.opts.overlays.showAreaSelection) return null
			const sel = this.opts.getAreaSelection()
			if (!sel || sel.inProgress || sel.closed === false) return null
			if (sel.mode !== "circle" && sel.vertices.length < 3) return null
			const cam = this.opts.viewer.getCameraState()
			if (sel.plane !== cam.plane) return null

			const wallHeight = 1.65

			// Circle selection: radius handle on East perimeter + center move handle
			if (sel.mode === "circle") {
				const [cx, cz] = areaSelectionCentroid(sel)
				const r =
					typeof sel.radiusTiles === "number"
						? sel.radiusTiles
						: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
				const rx = cx + r
				const rBase = this.opts.viewer.getTileHeight(rx, cz, cam.plane) + 0.05
				const pTop = projectWorldToScreen([rx, rBase + wallHeight, cz], cam.viewProjMatrix, width, height)
				const pBot = projectWorldToScreen([rx, rBase, cz], cam.viewProjMatrix, width, height)
				if (pTop && pTop[2] >= -1.2 && pTop[2] <= 1.2) {
					if ((px - pTop[0]) ** 2 + (py - pTop[1]) ** 2 <= 16 * 16) {
						return { kind: "radius" }
					}
					if (pBot && pBot[2] >= -1.2 && pBot[2] <= 1.2) {
						const seg = closestPointOnSegment2D(px, py, pBot[0], pBot[1], pTop[0], pTop[1])
						if (seg.distSq <= 12 * 12) return { kind: "radius" }
					}
				}
				const ch = this.opts.viewer.getTileHeight(cx, cz, cam.plane) + 0.2
				const pCenter = projectWorldToScreen([cx, ch, cz], cam.viewProjMatrix, width, height)
				if (pCenter && pCenter[2] >= -1.2 && pCenter[2] <= 1.2) {
					if ((px - pCenter[0]) ** 2 + (py - pCenter[1]) ** 2 <= 18 * 18) {
						return { kind: "center" }
					}
				}
				return null
			}

			const n = sel.vertices.length

			// 1. Vertex knobs & vertical corner posts (highest priority)
			let bestVertIdx = -1
			let bestVertDistSq = 15 * 15
			for (let i = 0; i < n; i++) {
				const [vx, vy] = sel.vertices[i]
				const baseH = this.opts.viewer.getTileHeight(vx, vy, cam.plane) + 0.05
				const pTop = projectWorldToScreen([vx, baseH + wallHeight, vy], cam.viewProjMatrix, width, height)
				const pBot = projectWorldToScreen([vx, baseH, vy], cam.viewProjMatrix, width, height)
				if (pTop && pTop[2] >= -1.2 && pTop[2] <= 1.2) {
					const dTopSq = (px - pTop[0]) ** 2 + (py - pTop[1]) ** 2
					if (dTopSq < bestVertDistSq) {
						bestVertDistSq = dTopSq
						bestVertIdx = i
					}
					if (pBot && pBot[2] >= -1.2 && pBot[2] <= 1.2) {
						const seg = closestPointOnSegment2D(px, py, pBot[0], pBot[1], pTop[0], pTop[1])
						if (seg.distSq < 11 * 11 && seg.distSq < bestVertDistSq) {
							bestVertDistSq = seg.distSq
							bestVertIdx = i
						}
					}
				}
			}
			if (bestVertIdx >= 0) {
				return { kind: "vertex", index: bestVertIdx }
			}

			// 2. Center move handle at centroid
			const [cx, cz] = areaSelectionCentroid(sel)
			const ch = this.opts.viewer.getTileHeight(cx, cz, cam.plane) + 0.2
			const pCenter = projectWorldToScreen([cx, ch, cz], cam.viewProjMatrix, width, height)
			if (pCenter && pCenter[2] >= -1.2 && pCenter[2] <= 1.2) {
				if ((px - pCenter[0]) ** 2 + (py - pCenter[1]) ** 2 <= 18 * 18) {
					return { kind: "center" }
				}
			}

			// 3. Polygon edge insertion preview
			if (sel.mode === "poly") {
				let bestEdge = -1
				let bestEdgeDistSq = 11 * 11
				let bestT = 0.5
				for (let i = 0; i < n; i++) {
					const a = sel.vertices[i]
					const b = sel.vertices[(i + 1) % n]
					const ha = this.opts.viewer.getTileHeight(a[0], a[1], cam.plane) + 0.05
					const hb = this.opts.viewer.getTileHeight(b[0], b[1], cam.plane) + 0.05
					const paTop = projectWorldToScreen([a[0], ha + wallHeight, a[1]], cam.viewProjMatrix, width, height)
					const pbTop = projectWorldToScreen([b[0], hb + wallHeight, b[1]], cam.viewProjMatrix, width, height)
					if (paTop && pbTop && paTop[2] <= 1.2 && pbTop[2] <= 1.2) {
						const seg = closestPointOnSegment2D(px, py, paTop[0], paTop[1], pbTop[0], pbTop[1])
						if (seg.t >= 0.06 && seg.t <= 0.94 && seg.distSq < bestEdgeDistSq) {
							bestEdgeDistSq = seg.distSq
							bestEdge = i
							bestT = seg.t
						}
					}
					const paBot = projectWorldToScreen([a[0], ha, a[1]], cam.viewProjMatrix, width, height)
					const pbBot = projectWorldToScreen([b[0], hb, b[1]], cam.viewProjMatrix, width, height)
					if (paBot && pbBot && paBot[2] <= 1.2 && pbBot[2] <= 1.2) {
						const seg = closestPointOnSegment2D(px, py, paBot[0], paBot[1], pbBot[0], pbBot[1])
						if (seg.t >= 0.06 && seg.t <= 0.94 && seg.distSq < bestEdgeDistSq) {
							bestEdgeDistSq = seg.distSq
							bestEdge = i
							bestT = seg.t
						}
					}
				}
				if (bestEdge >= 0) {
					const a = sel.vertices[bestEdge]
					const b = sel.vertices[(bestEdge + 1) % n]
					const gx = Math.round(a[0] + (b[0] - a[0]) * bestT)
					const gy = Math.round(a[1] + (b[1] - a[1]) * bestT)
					return { kind: "edge", edgeIndex: bestEdge, gx, gy }
				}
			}

			return null
		}

		const cancelAreaEditDrag = (): boolean => {
			if (!areaEditDrag) return false
			const drag = areaEditDrag
			areaEditDrag = null
			this.canvasPointerDown = false
			downBtn = -1
			setEditCursor("")
			this.opts.overlays.setAreaEditHover(null)

			if (drag.kind === "ctrl-box") {
				this.opts.onAreaCommand3D?.({ type: "preview-clear" })
				this.opts.overlays.setAreaSelection(drag.prevSelection)
			} else if (drag.kind === "radius") {
				this.opts.onAreaCommand3D?.({
					type: "set-circle",
					center: [drag.center[0], drag.center[1]],
					radiusTiles: drag.origRadiusTiles
				})
			} else if (drag.kind === "vertex" || drag.kind === "move") {
				if (drag.mode === "box") {
					this.opts.onAreaCommand3D?.({ type: "set-box", bounds: { ...drag.origBounds } })
				} else if (drag.mode === "circle" && drag.kind === "move" && drag.origCenter) {
					this.opts.onAreaCommand3D?.({
						type: "set-circle",
						center: [drag.origCenter[0], drag.origCenter[1]],
						radiusTiles: drag.origRadiusTiles ?? 5
					})
				} else {
					this.opts.onAreaCommand3D?.({
						type: "set-poly",
						vertices: drag.origVertices.map((v): Vec2 => [v[0], v[1]])
					})
				}
			}
			return true
		}

		const resolveUnnamedSceneryHit = (
			rawHit: PickResult | null,
			px: number,
			py: number,
			shiftKey: boolean,
			allowBareTile: boolean
		): { hit: PickResult | null; ignoredScenery: boolean } => {
			if (!rawHit || !this.skipUnnamedScenery || shiftKey || !isUnnamedDecorativeLoc(rawHit)) {
				return { hit: rawHit, ignoredScenery: false }
			}
			// Unnamed scenery (cave rock/arch/pedestal) may sit on or overhang a tile with a real
			// interactive object (e.g. Stronghold Portal #20786). Check the tile under the cursor first!
			const ground = this.opts.viewer.pickTerrainAtScreen(px, py)
			if (ground) {
				const under = this.opts.viewer.pickActionableLocAtTile(ground.gx, ground.gy, ground.plane)
				if (under) return { hit: under, ignoredScenery: false }
			}
			const sameTile = this.opts.viewer.pickActionableLocAtTile(
				rawHit.gx,
				rawHit.gy,
				rawHit.plane
			)
			if (sameTile) return { hit: sameTile, ignoredScenery: false }
			return { hit: allowBareTile ? ground : null, ignoredScenery: true }
		}

		const handleInspectLeftClick = (px: number, py: number, shiftKey: boolean) => {
			if (this.acaPanel?.handleCanvasClick(px, py)) {
				return
			}
			const { hit } = resolveUnnamedSceneryHit(
				this.opts.viewer.pickAtScreen(px, py),
				px,
				py,
				shiftKey,
				true
			)
			if (!hit) {
				this.dismissQuickInspector()
				return
			}
			this.opts.overlays.setArrivalTile(null)

			if (hit.locId !== undefined || hit.npcId !== undefined) {
				if (shiftKey && this.pickedMeta) {
					this.clearPinnedTile()
					this.opts.overlays.setHoverCuboid(null)
					this.showQuickInspectorForEntity(hit)
					void this.toggleInstanceFromHit(hit)
					return
				}
				this.clearPinnedTile()
				this.opts.overlays.setHoverCuboid(null)
				this.opts.overlays.setSelectedEntityCuboid(this.buildHoverCuboidFromHit(hit))
				this.showQuickInspectorForEntity(hit)
				void this.populateEntityFromHit(hit, false)
			} else {
				this.opts.overlays.setSelectedEntityCuboid(null)
				this.setPinnedTile({ gx: hit.gx, gy: hit.gy, plane: hit.plane })
				this.showQuickInspectorForTile(hit.gx, hit.gy, hit.plane)
			}
		}

		const onPointerDown = (e: PointerEvent) => {
			this.closeOsrsContextMenu()
			downX = e.clientX
			downY = e.clientY
			downBtn = e.button
			this.canvasPointerDown = true
			areaBoxDraggingFromDown = false

			if (e.button === 0 && this.pickMode === "area-draw-box") {
				const pt = pickSnappedGround(e.clientX, e.clientY)
				if (pt) {
					if (this.areaDrawStep === "box_second") {
						this.opts.onAreaDraw3D?.({ type: "box-end", gx: pt.gx, gy: pt.gy })
					} else {
						areaBoxDraggingFromDown = true
						this.opts.onAreaDraw3D?.({ type: "box-start", gx: pt.gx, gy: pt.gy })
					}
				}
				return
			}

			if (e.button === 0 && this.pickMode === "area-draw-circle") {
				const pt = pickSnappedGround(e.clientX, e.clientY)
				if (pt) {
					if (this.areaDrawStep === "circle_radius") {
						this.opts.onAreaDraw3D?.({ type: "circle-end", gx: pt.gx, gy: pt.gy })
					} else {
						areaBoxDraggingFromDown = true
						this.opts.onAreaDraw3D?.({ type: "circle-start", gx: pt.gx, gy: pt.gy })
					}
				}
				return
			}

			// Ctrl+Shift+Click starts a fresh Polygon with Vertex 1 placed immediately (matches 2D)
			if (
				e.button === 0 &&
				(e.ctrlKey || e.metaKey) &&
				e.shiftKey &&
				!e.altKey &&
				this.pickMode === "inspect"
			) {
				const pt = pickSnappedGround(e.clientX, e.clientY)
				if (pt) {
					e.preventDefault()
					e.stopImmediatePropagation()
					this.clearHoverInspect()
					this.opts.overlays.setAreaEditHover(null)
					setEditCursor("")
					ignoreNextPolyUp = true
					this.opts.onAreaCommand3D?.({ type: "start-poly", firstVertex: [pt.gx, pt.gy] })
				}
				return
			}

			// Direct 3D Ctrl+Click (copy tile coord) / Ctrl+Drag (draw Box), matching 2D
			if (
				e.button === 0 &&
				(e.ctrlKey || e.metaKey) &&
				!e.shiftKey &&
				!e.altKey &&
				this.pickMode === "inspect"
			) {
				const pt = pickGroundHit(e.clientX, e.clientY)
				if (pt) {
					e.preventDefault()
					e.stopImmediatePropagation()
					this.clearHoverInspect()
					areaEditDrag = {
						kind: "ctrl-box",
						startGx: pt.gx,
						startGy: pt.gy,
						rawTileGx: pt.tileGx,
						rawTileGy: pt.tileGy,
						lastGx: pt.gx,
						lastGy: pt.gy,
						plane: pt.plane,
						moved: false,
						prevSelection: this.opts.getAreaSelection()
					}
					setEditCursor("")
					canvas.classList.add("is-crosshair")
				}
				return
			}

			// Direct 3D Area Editing (vertex drag, radius drag, edge insert, center handle move, or interior move)
			if (e.button === 0 && !e.altKey && this.pickMode === "inspect") {
				const sel = this.opts.getAreaSelection()
				if (sel && !sel.inProgress && sel.closed !== false && (sel.mode === "circle" || sel.vertices.length >= 3)) {
					const rect = canvas.getBoundingClientRect()
					const px = e.clientX - rect.left
					const py = e.clientY - rect.top
					const areaHit = hitTestAreaSelection(px, py, rect.width, rect.height)

					if (areaHit?.kind === "radius" && sel.mode === "circle") {
						e.preventDefault()
						e.stopImmediatePropagation()
						this.clearHoverInspect()
						const center = areaSelectionCentroid(sel)
						const r =
							typeof sel.radiusTiles === "number"
								? sel.radiusTiles
								: Math.max(sel.bounds.maxX - sel.bounds.minX, sel.bounds.maxY - sel.bounds.minY) * 0.5
						areaEditDrag = {
							kind: "radius",
							center,
							origRadiusTiles: r,
							plane: sel.plane,
							lastSentKey: ""
						}
						this.opts.overlays.setAreaEditHover({ kind: "radius" })
						setEditCursor("grabbing")
						return
					}

					if (areaHit?.kind === "vertex" && sel.mode !== "circle") {
						e.preventDefault()
						e.stopImmediatePropagation()
						this.clearHoverInspect()
						const verts = sel.vertices.map((v): Vec2 => [v[0], v[1]])
						const oppIdx = (areaHit.index + 2) % verts.length
						areaEditDrag = {
							kind: "vertex",
							mode: sel.mode,
							index: areaHit.index,
							opposite: [verts[oppIdx][0], verts[oppIdx][1]],
							vertices: verts,
							origVertices: sel.vertices.map((v): Vec2 => [v[0], v[1]]),
							origBounds: { ...sel.bounds },
							plane: sel.plane,
							lastSentKey: "",
							insertedNew: false
						}
						this.opts.overlays.setAreaEditHover({ kind: "vertex", index: areaHit.index })
						setEditCursor("grabbing")
						return
					}

					if (areaHit?.kind === "edge" && sel.mode === "poly") {
						e.preventDefault()
						e.stopImmediatePropagation()
						this.clearHoverInspect()
						const origVertices = sel.vertices.map((v): Vec2 => [v[0], v[1]])
						const nextVerts = sel.vertices.map((v): Vec2 => [v[0], v[1]])
						const insertIdx = areaHit.edgeIndex + 1
						nextVerts.splice(insertIdx, 0, [areaHit.gx, areaHit.gy])
						this.opts.onAreaCommand3D?.({ type: "set-poly", vertices: nextVerts })
						areaEditDrag = {
							kind: "vertex",
							mode: "poly",
							index: insertIdx,
							opposite: [0, 0],
							vertices: nextVerts,
							origVertices,
							origBounds: { ...sel.bounds },
							plane: sel.plane,
							lastSentKey: `${areaHit.gx},${areaHit.gy}`,
							insertedNew: true
						}
						this.opts.overlays.setAreaEditHover({ kind: "vertex", index: insertIdx })
						setEditCursor("grabbing")
						return
					}

					if (areaHit?.kind === "center") {
						const pt = pickSnappedGround(e.clientX, e.clientY)
						if (pt) {
							e.preventDefault()
							e.stopImmediatePropagation()
							this.clearHoverInspect()
							areaEditDrag = {
								kind: "move",
								mode: sel.mode,
								startGx: pt.gx,
								startGy: pt.gy,
								origVertices: sel.vertices.map((v): Vec2 => [v[0], v[1]]),
								origBounds: { ...sel.bounds },
								origCenter: sel.mode === "circle" ? areaSelectionCentroid(sel) : undefined,
								origRadiusTiles: sel.radiusTiles,
								plane: sel.plane,
								moved: true,
								fromInterior: false,
								lastSentKey: "0,0"
							}
							this.opts.overlays.setAreaEditHover({ kind: "center" })
							setEditCursor("grabbing")
							return
						}
					}

					// Interior drag-to-move when Area modal is open OR Shift is held
					const areaPanelEl = document.querySelector(
						".leaflet-control-display-panel-rect"
					) as HTMLElement | null
					const isAreaModalOpen = Boolean(areaPanelEl && areaPanelEl.style.display !== "none")
					const allowInteriorMove = isAreaModalOpen || e.shiftKey
					if (allowInteriorMove && sel.plane === this.opts.viewer.getCameraState().plane) {
						const pt = pickSnappedGround(e.clientX, e.clientY)
						if (pt && pointInAreaSelection(pt.gx, pt.gy, sel)) {
							e.preventDefault()
							e.stopImmediatePropagation()
							areaEditDrag = {
								kind: "move",
								mode: sel.mode,
								startGx: pt.gx,
								startGy: pt.gy,
								origVertices: sel.vertices.map((v): Vec2 => [v[0], v[1]]),
								origBounds: { ...sel.bounds },
								origCenter: sel.mode === "circle" ? areaSelectionCentroid(sel) : undefined,
								origRadiusTiles: sel.radiusTiles,
								plane: sel.plane,
								moved: false,
								fromInterior: true,
								lastSentKey: "0,0"
							}
							return
						}
					}
				}
			}
		}

		const onWindowPointerMove = (e: PointerEvent) => {
			if (!areaEditDrag) return
			const pt = pickSnappedGround(e.clientX, e.clientY)
			if (!pt) return

			if (areaEditDrag.kind === "ctrl-box") {
				if (!areaEditDrag.moved && Math.hypot(e.clientX - downX, e.clientY - downY) < 4) {
					return
				}
				areaEditDrag.moved = true
				areaEditDrag.lastGx = pt.gx
				areaEditDrag.lastGy = pt.gy
				const minX = Math.min(areaEditDrag.startGx, pt.gx)
				const maxX = Math.max(areaEditDrag.startGx, pt.gx)
				const minY = Math.min(areaEditDrag.startGy, pt.gy)
				const maxY = Math.max(areaEditDrag.startGy, pt.gy)
				const verts: Vec2[] =
					minX === maxX && minY === maxY
						? [[minX, minY]]
						: [
								[minX, minY],
								[maxX, minY],
								[maxX, maxY],
								[minX, maxY]
							]
				this.opts.overlays.setAreaSelection({
					mode: "box",
					plane: areaEditDrag.plane,
					vertices: verts,
					bounds: { minX, minY, maxX, maxY },
					inProgress: true,
					closed: verts.length === 4
				})
				this.opts.onAreaCommand3D?.({
					type: "preview-box",
					bounds: { minX, minY, maxX, maxY }
				})
				return
			}

			if (areaEditDrag.kind === "vertex") {
				const key = `${pt.gx},${pt.gy}`
				if (key === areaEditDrag.lastSentKey) return
				areaEditDrag.lastSentKey = key
				if (areaEditDrag.mode === "box") {
					const ox = areaEditDrag.opposite[0]
					const oy = areaEditDrag.opposite[1]
					const minX = Math.min(ox, pt.gx)
					let maxX = Math.max(ox, pt.gx)
					const minY = Math.min(oy, pt.gy)
					let maxY = Math.max(oy, pt.gy)
					if (maxX === minX) maxX = minX + 1
					if (maxY === minY) maxY = minY + 1
					this.opts.onAreaCommand3D?.({
						type: "set-box",
						bounds: { minX, minY, maxX, maxY }
					})
				} else {
					areaEditDrag.vertices[areaEditDrag.index] = [pt.gx, pt.gy]
					this.opts.onAreaCommand3D?.({
						type: "set-poly",
						vertices: areaEditDrag.vertices.map((v): Vec2 => [v[0], v[1]])
					})
				}
				return
			}

			if (areaEditDrag.kind === "radius") {
				const rawHit = (() => {
					const rect = canvas.getBoundingClientRect()
					const px = e.clientX - rect.left
					const py = e.clientY - rect.top
					return this.opts.viewer.pickTerrainAtScreen(px, py) ?? this.opts.viewer.pickAtScreen(px, py)
				})()
				if (!rawHit) return
				const r = Math.max(
					0.5,
					Math.round(Math.hypot(rawHit.gx - areaEditDrag.center[0], rawHit.gy - areaEditDrag.center[1]) * 4) / 4
				)
				const key = String(r)
				if (key === areaEditDrag.lastSentKey) return
				areaEditDrag.lastSentKey = key
				this.opts.onAreaCommand3D?.({
					type: "set-circle",
					center: [areaEditDrag.center[0], areaEditDrag.center[1]],
					radiusTiles: r
				})
				return
			}

			if (areaEditDrag.kind === "move") {
				if (!areaEditDrag.moved && Math.hypot(e.clientX - downX, e.clientY - downY) < 4) {
					return
				}
				if (!areaEditDrag.moved) {
					areaEditDrag.moved = true
					this.clearHoverInspect()
					setEditCursor("grabbing")
				}
				const dx = pt.gx - areaEditDrag.startGx
				const dy = pt.gy - areaEditDrag.startGy
				const key = `${dx},${dy}`
				if (key === areaEditDrag.lastSentKey) return
				areaEditDrag.lastSentKey = key

				if (areaEditDrag.mode === "box") {
					const b = areaEditDrag.origBounds
					this.opts.onAreaCommand3D?.({
						type: "set-box",
						bounds: {
							minX: b.minX + dx,
							minY: b.minY + dy,
							maxX: b.maxX + dx,
							maxY: b.maxY + dy
						}
					})
				} else if (areaEditDrag.mode === "circle" && areaEditDrag.origCenter) {
					this.opts.onAreaCommand3D?.({
						type: "set-circle",
						center: [areaEditDrag.origCenter[0] + dx, areaEditDrag.origCenter[1] + dy],
						radiusTiles: areaEditDrag.origRadiusTiles ?? 5
					})
				} else {
					this.opts.onAreaCommand3D?.({
						type: "set-poly",
						vertices: areaEditDrag.origVertices.map(([vx, vy]): Vec2 => [vx + dx, vy + dy])
					})
				}
			}
		}

		const onCanvasPointerMove = (e: PointerEvent) => {
			if (areaEditDrag) {
				return
			}
			if (
				this.pickMode === "area-draw-box" ||
				this.pickMode === "area-draw-poly" ||
				this.pickMode === "area-draw-circle"
			) {
				// Allow right/middle-button camera drag without interfering; left-drag in box mode rubber-bands live
				if (this.canvasPointerDown && downBtn !== 0) {
					this.opts.overlays.setHoverTile(null)
					return
				}
				const pt = pickSnappedGround(e.clientX, e.clientY)
				if (pt) {
					this.opts.onAreaDraw3D?.({ type: "hover", gx: pt.gx, gy: pt.gy })
					const plane = this.opts.viewer.getCameraState().plane
					this.opts.overlays.setHoverTile({ gx: pt.gx, gy: pt.gy, plane })
				}
				return
			}

			if (this.canvasPointerDown || e.buttons !== 0) {
				if (this.pickMode === "inspect") {
					this.clearHoverInspect()
				}
				this.opts.overlays.setHoverTile(null)
				this.opts.overlays.setAreaEditHover(null)
				setEditCursor("")
				return
			}

			const now = performance.now()
			const rect = canvas.getBoundingClientRect()
			if (rect.width <= 0 || rect.height <= 0) return
			const px = e.clientX - rect.left
			const py = e.clientY - rect.top
			const inSplit = Boolean(this.opts.isSplitView?.())

			// Check 3D Area Selection handles first (vertex knobs, centroid move handle, polygon edges)
			if (this.pickMode === "inspect") {
				const areaHit = hitTestAreaSelection(px, py, rect.width, rect.height)
				if (areaHit) {
					this.opts.overlays.setAreaEditHover(areaHit)
					this.clearHoverInspect()
					this.opts.overlays.setHoverTile(null)
					if (areaHit.kind === "vertex" || areaHit.kind === "radius") setEditCursor("grab")
					else if (areaHit.kind === "center") setEditCursor("move")
					else setEditCursor("copy")
					return
				}
				if (this.opts.overlays.areaEditHover !== null) {
					this.opts.overlays.setAreaEditHover(null)
					setEditCursor("")
				}
			}

			if (this.pickMode === "inspect" && this.inspectHoverEnabled) {
				if (now - this.lastHoverPickMs < HOVER_PICK_THROTTLE_MS) return
				this.lastHoverPickMs = now

				const rawHit = this.opts.viewer.pickInteractFast(px, py)
				const { hit, ignoredScenery } = resolveUnnamedSceneryHit(
					rawHit,
					px,
					py,
					e.shiftKey,
					false
				)

				if (hit && (hit.locId !== undefined || hit.npcId !== undefined)) {
					this.lastHoverHit = hit
					this.opts.overlays.setHoverTile(null)
					const alreadySelected = isHitMatchingSelectedEntity(
						hit,
						this.pickedMeta,
						this.entity,
						this.opts.overlays.selectedEntityCuboid
					)
					const cuboid = alreadySelected ? null : this.buildHoverCuboidFromHit(hit)
					this.opts.overlays.setHoverCuboid(cuboid)
					this.showHoverTooltip(hit, px, py, rect.width, rect.height, alreadySelected)
					if (inSplit) {
						this.emit3DHoverTile({ gx: hit.gx, gy: hit.gy, plane: hit.plane })
					}
				} else {
					this.clearHoverInspect()
					if (now - this.lastSplitHoverMs >= SPLIT_HOVER_THROTTLE_MS) {
						this.lastSplitHoverMs = now
						const tileHit = ignoredScenery
							? this.opts.viewer.pickTerrainAtScreen(px, py)
							: this.opts.viewer.pickAtScreen(px, py)
						const tile = tileHit ? { gx: tileHit.gx, gy: tileHit.gy, plane: tileHit.plane } : null
						this.opts.overlays.setHoverTile(tile)
						if (inSplit) {
							this.emit3DHoverTile(tile)
						}
					}
				}
				return
			}

			const showGroundTileHover = this.pickMode !== "aca-pixel"
			if ((showGroundTileHover || inSplit) && now - this.lastSplitHoverMs >= SPLIT_HOVER_THROTTLE_MS) {
				this.lastSplitHoverMs = now
				const tileHit = this.opts.viewer.pickAtScreen(px, py)
				const tile = tileHit ? { gx: tileHit.gx, gy: tileHit.gy, plane: tileHit.plane } : null
				if (showGroundTileHover) {
					this.opts.overlays.setHoverTile(tile)
				}
				if (inSplit) {
					this.emit3DHoverTile(tile)
				}
			}
		}

		const onCanvasPointerLeave = () => {
			if (!areaEditDrag) {
				this.opts.overlays.setAreaEditHover(null)
				setEditCursor("")
			}
			this.clearHoverInspect()
			this.opts.overlays.setHoverTile(null)
			this.emit3DHoverTile(null)
		}

		const onPointerUp = (e: PointerEvent) => {
			const prevDownBtn = downBtn
			const wasBoxDragStart = areaBoxDraggingFromDown
			const skipPolyUp = ignoreNextPolyUp
			downBtn = -1
			this.canvasPointerDown = false
			areaBoxDraggingFromDown = false
			ignoreNextPolyUp = false

			if (skipPolyUp && prevDownBtn === 0 && e.button === 0) {
				return
			}

			if (areaEditDrag) {
				const drag = areaEditDrag
				areaEditDrag = null
				setEditCursor("")
				if (this.pickMode === "inspect") {
					canvas.classList.remove("is-crosshair")
				}

				if (drag.kind === "ctrl-box") {
					if (drag.moved) {
						const minX = Math.min(drag.startGx, drag.lastGx)
						let maxX = Math.max(drag.startGx, drag.lastGx)
						const minY = Math.min(drag.startGy, drag.lastGy)
						let maxY = Math.max(drag.startGy, drag.lastGy)
						if (maxX === minX) maxX = minX + 1
						if (maxY === minY) maxY = minY + 1
						this.opts.onAreaCommand3D?.({
							type: "set-box",
							bounds: { minX, minY, maxX, maxY }
						})
					} else {
						// Quick Ctrl+Click without drag copies the ground tile coordinate & keeps prior selection
						this.opts.onAreaCommand3D?.({ type: "preview-clear" })
						this.opts.overlays.setAreaSelection(drag.prevSelection)
						copyGroundTileCoord(drag.rawTileGx, drag.rawTileGy, drag.plane)
					}
					return
				}

				if (drag.kind === "move" && drag.fromInterior && !drag.moved) {
					// User clicked inside selection without dragging — let normal click inspection happen
					const rect = canvas.getBoundingClientRect()
					const px = e.clientX - rect.left
					const py = e.clientY - rect.top
					handleInspectLeftClick(px, py, e.shiftKey)
					return
				}

				this.opts.overlays.setAreaEditHover(null)
				return
			}

			const localDragDist = Math.hypot(e.clientX - downX, e.clientY - downY)
			const dragged = this.opts.viewer.wasLastPointerDrag() || localDragDist > 4

			if (prevDownBtn === 0 && e.button === 0 && this.pickMode === "area-draw-box") {
				if (wasBoxDragStart && localDragDist > 5) {
					const pt = pickSnappedGround(e.clientX, e.clientY)
					if (pt) {
						this.opts.onAreaDraw3D?.({ type: "box-end", gx: pt.gx, gy: pt.gy })
					}
				}
				return
			}

			if (prevDownBtn === 0 && e.button === 0 && this.pickMode === "area-draw-circle") {
				if (wasBoxDragStart && localDragDist > 5) {
					const pt = pickSnappedGround(e.clientX, e.clientY)
					if (pt) {
						this.opts.onAreaDraw3D?.({ type: "circle-end", gx: pt.gx, gy: pt.gy })
					}
				}
				return
			}

			if (prevDownBtn === 0 && e.button === 0 && this.pickMode === "area-draw-poly") {
				if (localDragDist <= 5) {
					const pt = pickSnappedGround(e.clientX, e.clientY)
					if (pt) {
						this.opts.onAreaDraw3D?.({ type: "poly-vertex", gx: pt.gx, gy: pt.gy })
					}
				}
				return
			}

			if (e.button === 2 && prevDownBtn === 2) {
				if (dragged) return
				const rect = canvas.getBoundingClientRect()
				const px = e.clientX - rect.left
				const py = e.clientY - rect.top
				if (px < 0 || py < 0 || px > rect.width || py > rect.height) return

				// Right-click a polygon vertex handle to delete it (down to 3 vertices)
				const areaHit = hitTestAreaSelection(px, py, rect.width, rect.height)
				const sel = this.opts.getAreaSelection()
				if (areaHit?.kind === "vertex" && sel?.mode === "poly") {
					if (sel.vertices.length > 3) {
						const nextVerts = sel.vertices
							.filter((_, idx) => idx !== areaHit.index)
							.map((v): Vec2 => [v[0], v[1]])
						this.opts.overlays.setAreaEditHover(null)
						setEditCursor("")
						this.opts.onAreaCommand3D?.({ type: "set-poly", vertices: nextVerts })
						this.opts.notify?.(`Removed polygon vertex V${areaHit.index + 1}`)
					} else {
						this.opts.notify?.("Polygon requires at least 3 vertices")
					}
					return
				}

				this.clearHoverInspect()
				const { hit } = resolveUnnamedSceneryHit(
					this.opts.viewer.pickAtScreen(px, py),
					px,
					py,
					e.shiftKey,
					true
				)
				this.showOsrsContextMenu(hit, px, py, rect.width, rect.height)
				return
			}

			if (e.button !== 0 || prevDownBtn !== 0) return
			if (dragged) {
				return
			}

			const rect = canvas.getBoundingClientRect()
			const px = e.clientX - rect.left
			const py = e.clientY - rect.top

			// Alt + Left-Click anywhere smoothly focuses tile (180ms ease-out)
			if (e.altKey) {
				const hit = this.opts.viewer.pickAtScreen(px, py)
				if (hit) {
					this.opts.viewer.focusTile(hit.gx, hit.gy, hit.plane)
				}
				return
			}

			if (this.pickMode === "aca-pixel") {
				return
			}

			if (this.pickMode === "inspect") {
				handleInspectLeftClick(px, py, e.shiftKey)
				return
			}

			const hit = this.opts.viewer.pickAtScreen(px, py)
			if (!hit) return

			if (this.pickMode === "walker-start") {
				this.walkerStart = tileToGraphWalker(hit.gx + 0.5, hit.gy + 0.5)
				this.opts.overlays.setWalkerOverlay({ routeStart: [hit.gx + 0.5, hit.gy + 0.5] })
				void this.ensureWalkerChunksAround(hit.gx, hit.gy, hit.plane).then(() => {
					this.recomputeWalkerRoute(hit.plane)
				})
				this.setPickMode("inspect")
			} else if (this.pickMode === "walker-end") {
				this.walkerEnd = tileToGraphWalker(hit.gx + 0.5, hit.gy + 0.5)
				this.opts.overlays.setWalkerOverlay({ routeEnd: [hit.gx + 0.5, hit.gy + 0.5] })
				void this.ensureWalkerChunksAround(hit.gx, hit.gy, hit.plane).then(() => {
					this.recomputeWalkerRoute(hit.plane)
				})
				this.setPickMode("inspect")
			}
		}

		// Double Left-Click anywhere smoothly focuses that tile (or finishes polygon when drawing)
		const onCanvasDblClick = (e: MouseEvent) => {
			if (
				this.pickMode === "aca-pixel" ||
				this.pickMode === "area-draw-box" ||
				this.pickMode === "area-draw-circle"
			) {
				return
			}
			if (this.pickMode === "area-draw-poly") {
				e.preventDefault()
				this.opts.onAreaDraw3D?.({ type: "poly-finish" })
				return
			}
			e.preventDefault()
			const rect = canvas.getBoundingClientRect()
			const px = e.clientX - rect.left
			const py = e.clientY - rect.top
			const { hit } = resolveUnnamedSceneryHit(
				this.opts.viewer.pickAtScreen(px, py),
				px,
				py,
				e.shiftKey,
				true
			)
			if (hit) {
				const tr = this.resolveTransportForHit(hit)
				if (tr) {
					this.triggerTransport(tr, { x: px, y: py })
					return
				}
				this.opts.viewer.focusTile(hit.gx, hit.gy, hit.plane)
			}
		}

		const onKeyDown = (e: KeyboardEvent) => {
			if (this.pickMode === "area-draw-poly" && !isTypingTarget(e.target)) {
				if (e.key === "Enter") {
					e.preventDefault()
					this.opts.onAreaDraw3D?.({ type: "poly-finish" })
					return
				}
				if (e.key === "Backspace") {
					e.preventDefault()
					this.opts.onAreaDraw3D?.({ type: "poly-undo" })
					return
				}
			}
			if (e.key === "Escape") {
				if (this.transportPickerEl?.classList.contains("is-visible")) {
					e.preventDefault()
					this.closeTransportPicker()
					return
				}
				if (cancelAreaEditDrag()) {
					e.preventDefault()
					return
				}
				if (this.contextMenuEl?.classList.contains("is-visible")) {
					e.preventDefault()
					this.closeOsrsContextMenu()
					return
				}
				if (this.viewWrap?.classList.contains("is-open")) {
					e.preventDefault()
					this.closeViewPopover()
					return
				}
				if (this.acaPanel?.clearSelectionHighlight()) {
					e.preventDefault()
					return
				}
				if (
					this.pickMode === "area-draw-box" ||
					this.pickMode === "area-draw-poly" ||
					this.pickMode === "area-draw-circle"
				) {
					e.preventDefault()
					this.opts.onAreaDraw3D?.({ type: "cancel" })
					this.setPickMode("inspect")
					return
				}
				if (this.pickMode !== "inspect") {
					e.preventDefault()
					this.setPickMode("inspect")
					return
				}
				// If 2D leaflet.rect.js already collapsed the MAP card & cleared selection, stop here
				if (e.defaultPrevented) {
					return
				}
				if (this.opts.getAreaSelection()) {
					e.preventDefault()
					this.opts.onAreaCommand3D?.({ type: "clear" })
					return
				}
				this.dismissQuickInspector()
				return
			}
			if (
				e.altKey &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.shiftKey &&
				!isTypingTarget(e.target) &&
				(e.key === "ArrowLeft" || e.key === "ArrowRight")
			) {
				if (e.key === "ArrowLeft" && this.travelHistory.canBack()) {
					e.preventDefault()
					this.travelBack()
					return
				}
				if (e.key === "ArrowRight" && this.travelHistory.canForward()) {
					e.preventDefault()
					this.travelForward()
					return
				}
			}
			if (
				(e.key === "o" || e.key === "O") &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.altKey &&
				!isTypingTarget(e.target)
			) {
				e.preventDefault()
				this.toggleInspectHover()
			}
		}

		const onDocPointerDown = (e: PointerEvent) => {
			if (
				this.contextMenuEl?.classList.contains("is-visible") &&
				!this.contextMenuEl.contains(e.target as Node)
			) {
				this.closeOsrsContextMenu()
			}
			if (
				this.transportPickerEl?.classList.contains("is-visible") &&
				!this.transportPickerEl.contains(e.target as Node)
			) {
				this.closeTransportPicker()
			}
		}

		const onCanvasWheel = () => {
			this.closeOsrsContextMenu()
		}

		// Suppress the native browser right-click menu across the 3D stage and OSRS menu itself
		// (Windows fires `contextmenu` right after `pointerup`, when the OSRS menu is already under the cursor)
		const stageEl = canvas.parentElement
		const suppressNativeContextMenu = (e: MouseEvent) => {
			e.preventDefault()
		}

		canvas.addEventListener("pointerdown", onPointerDown, true)
		canvas.addEventListener("pointermove", onCanvasPointerMove)
		canvas.addEventListener("pointerleave", onCanvasPointerLeave)
		canvas.addEventListener("dblclick", onCanvasDblClick)
		canvas.addEventListener("wheel", onCanvasWheel, { passive: true })
		stageEl?.addEventListener("contextmenu", suppressNativeContextMenu)
		this.contextMenuEl?.addEventListener("contextmenu", suppressNativeContextMenu)
		window.addEventListener("pointermove", onWindowPointerMove)
		window.addEventListener("pointerup", onPointerUp)
		window.addEventListener("keydown", onKeyDown)
		document.addEventListener("pointerdown", onDocPointerDown)

		this.cleanupFns.push(() => {
			canvas.removeEventListener("pointerdown", onPointerDown, true)
			canvas.removeEventListener("pointermove", onCanvasPointerMove)
			canvas.removeEventListener("pointerleave", onCanvasPointerLeave)
			canvas.removeEventListener("dblclick", onCanvasDblClick)
			canvas.removeEventListener("wheel", onCanvasWheel)
			stageEl?.removeEventListener("contextmenu", suppressNativeContextMenu)
			this.contextMenuEl?.removeEventListener("contextmenu", suppressNativeContextMenu)
			window.removeEventListener("pointermove", onWindowPointerMove)
			window.removeEventListener("pointerup", onPointerUp)
			window.removeEventListener("keydown", onKeyDown)
			document.removeEventListener("pointerdown", onDocPointerDown)
		})
	}

	// ---- Interactive Transports & Travel History ----

	private async loadTransportsData(): Promise<void> {
		const candidates: string[] = []
		if (this.opts.dataBase) {
			candidates.push(`${this.opts.dataBase}data_osrs/transports.json`)
		}
		candidates.push("data_osrs/transports.json")

		for (const url of candidates) {
			try {
				const res = await fetch(url, PRIVACY_FETCH_INIT)
				if (!res.ok) continue
				const data = (await res.json()) as TransportDataset
				if (!data || !Array.isArray(data.links)) continue
				this.transportIndex = new TransportIndex(data)
				this.opts.onTransportsLoaded?.(data)
				this.syncEntityTravelRow()
				if (this.transportsVisible) {
					const cam = this.opts.viewer.getCameraState()
					this.refreshTransportOverlayMarkers(cam.gx, cam.gy, cam.plane, true)
				}
				return
			} catch {
				// Try next fallback URL
			}
		}
	}

	private resolveTransportForHit(hit: PickResult | null): ResolvedTransport | null {
		if (!hit || !this.transportIndex) return null
		if (hit.locId === undefined && hit.npcId === undefined) return null
		return this.transportIndex.findForEntity({
			locId: hit.locId,
			npcId: hit.npcId,
			gx: hit.spawnGx ?? hit.gx,
			gy: hit.spawnGy ?? hit.gy,
			plane: hit.plane,
			sizeX: hit.locType?.sizeX ?? hit.npcType?.size ?? 1,
			sizeY: hit.locType?.sizeY ?? hit.npcType?.size ?? 1
		})
	}

	private refreshTransportOverlayMarkers(
		gx: number,
		gy: number,
		plane: number,
		force: boolean
	): void {
		if (!this.transportsVisible || !this.transportIndex) return
		if (
			!force &&
			this.lastTransportMarkerPos &&
			this.lastTransportMarkerPos.plane === plane &&
			Math.hypot(gx - this.lastTransportMarkerPos.gx, gy - this.lastTransportMarkerPos.gy) < 16
		) {
			return
		}
		this.lastTransportMarkerPos = { gx, gy, plane }
		const nodes = this.transportIndex.getNearbyNodes(gx, gy, plane, 76)
		this.opts.overlays.setTransportsOverlay(
			true,
			nodes.map((n) => ({
				x: n.x,
				y: n.y,
				p: n.p,
				kind: n.kind,
				isHub: n.isHub
			}))
		)
	}

	private triggerTransport(
		resolved: ResolvedTransport,
		anchorPx?: { x: number; y: number }
	): void {
		if (resolved.destinations.length === 0) return
		if (resolved.destinations.length === 1) {
			this.executeTransportJump(resolved.destinations[0], resolved.originLabel)
			return
		}
		this.openTransportPicker(resolved, anchorPx)
	}

	/** Opens the searchable multi-destination picker popover (used by both 3D and 2D hub triggers). */
	openTransportPicker(
		resolved: ResolvedTransport,
		anchorPx?: { x: number; y: number }
	): void {
		const el = this.transportPickerEl
		if (!el) return
		this.closeOsrsContextMenu()
		el.innerHTML = ""

		const head = this.el("div", "v3d-tp-head")
		const titleWrap = this.el("div", "v3d-tp-title-wrap")
		const title = document.createElement("strong")
		title.className = "v3d-tp-title"
		const hubName = resolved.networkLabel || resolved.name || "Transport"
		title.textContent = resolved.code ? `${hubName} · ${resolved.code}` : hubName
		const sub = this.el("span", "v3d-tp-sub")
		sub.textContent = `${resolved.destinations.length} destinations`
		titleWrap.append(title, sub)

		const closeBtn = this.el("button", "v3d-tp-close") as HTMLButtonElement
		closeBtn.type = "button"
		closeBtn.textContent = "×"
		closeBtn.title = "Close (Esc)"
		closeBtn.setAttribute("aria-label", "Close destination picker")
		closeBtn.addEventListener("click", () => this.closeTransportPicker())
		head.append(titleWrap, closeBtn)

		const search = document.createElement("input")
		search.type = "search"
		search.className = "v3d-tp-search"
		search.placeholder =
			resolved.networkId === "fairy_ring"
				? "Filter by code (e.g. AKQ), area, or coords..."
				: "Filter destinations by name or coords..."
		search.setAttribute("aria-label", "Filter transport destinations")

		const list = this.el("div", "v3d-tp-list")
		list.setAttribute("role", "listbox")

		let filtered: ResolvedTransportDest[] = resolved.destinations
		let activeIdx = 0

		const renderList = () => {
			const q = search.value.trim().toLowerCase()
			filtered = q
				? resolved.destinations.filter((d) => {
						const hay = `${d.code ?? ""} ${d.name} ${d.opt} ${d.req ?? ""} ${d.x} ${d.y} p${d.p}`.toLowerCase()
						return hay.includes(q)
					})
				: resolved.destinations
			if (activeIdx >= filtered.length) activeIdx = Math.max(0, filtered.length - 1)
			list.innerHTML = ""

			if (filtered.length === 0) {
				const empty = this.el("div", "v3d-tp-empty")
				empty.textContent = "No matching destinations"
				list.appendChild(empty)
				return
			}

			filtered.forEach((d, idx) => {
				const btn = this.el(
					"button",
					`v3d-tp-item${idx === activeIdx ? " is-active" : ""}`
				) as HTMLButtonElement
				btn.type = "button"
				btn.setAttribute("role", "option")
				btn.setAttribute("aria-selected", idx === activeIdx ? "true" : "false")

				const mainRow = this.el("div", "v3d-tp-item-main")
				if (d.code) {
					const codeBadge = this.el("span", "v3d-tp-code")
					codeBadge.textContent = d.code
					mainRow.appendChild(codeBadge)
				}
				const nameSpan = this.el("span", "v3d-tp-name")
				const showOpt =
					!resolved.networkId &&
					d.opt &&
					d.opt.toLowerCase() !== (resolved.opt || "").toLowerCase()
				nameSpan.textContent = showOpt ? `${d.opt} · ${d.name}` : d.name
				const coordSpan = this.el("span", "v3d-tp-coord")
				coordSpan.textContent = `(${d.x}, ${d.y}, p${d.p})`
				mainRow.append(nameSpan, coordSpan)
				btn.appendChild(mainRow)

				if (d.req) {
					const reqLine = this.el("div", "v3d-tp-req")
					reqLine.textContent = `Req: ${d.req}`
					btn.appendChild(reqLine)
				}

				btn.addEventListener("mouseenter", () => {
					if (activeIdx !== idx) {
						const prev = list.children[activeIdx] as HTMLElement | undefined
						prev?.classList.remove("is-active")
						prev?.setAttribute("aria-selected", "false")
						activeIdx = idx
						btn.classList.add("is-active")
						btn.setAttribute("aria-selected", "true")
					}
				})
				btn.addEventListener("click", () => {
					this.executeTransportJump(d, resolved.originLabel)
				})
				list.appendChild(btn)
			})
		}

		search.addEventListener("input", () => {
			activeIdx = 0
			renderList()
		})
		search.addEventListener("keydown", (e) => {
			if (e.key === "ArrowDown") {
				e.preventDefault()
				if (filtered.length > 0) {
					activeIdx = (activeIdx + 1) % filtered.length
					renderList()
					;(list.children[activeIdx] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" })
				}
			} else if (e.key === "ArrowUp") {
				e.preventDefault()
				if (filtered.length > 0) {
					activeIdx = (activeIdx - 1 + filtered.length) % filtered.length
					renderList()
					;(list.children[activeIdx] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" })
				}
			} else if (e.key === "Enter") {
				e.preventDefault()
				const pick = filtered[activeIdx] ?? filtered[0]
				if (pick) this.executeTransportJump(pick, resolved.originLabel)
			} else if (e.key === "Escape") {
				e.preventDefault()
				this.closeTransportPicker()
			}
		})

		renderList()
		el.append(head, search, list)
		el.classList.add("is-visible")

		// Position near click anchor when inside stage, else center horizontally
		const stageRect = this.opts.canvasEl.parentElement?.getBoundingClientRect()
		const stageW = stageRect?.width || 600
		const stageH = stageRect?.height || 500
		const pw = el.offsetWidth || 300
		const ph = el.offsetHeight || 320
		if (anchorPx) {
			const left = Math.max(12, Math.min(stageW - pw - 12, anchorPx.x + 12))
			const top = Math.max(54, Math.min(stageH - ph - 12, anchorPx.y - 24))
			el.style.left = `${Math.round(left)}px`
			el.style.top = `${Math.round(top)}px`
			el.style.transform = "none"
		} else {
			el.style.left = "50%"
			el.style.top = "68px"
			el.style.transform = "translateX(-50%)"
		}

		requestAnimationFrame(() => search.focus())
	}

	private closeTransportPicker(): void {
		if (!this.transportPickerEl) return
		this.transportPickerEl.classList.remove("is-visible")
		this.transportPickerEl.innerHTML = ""
	}

	private executeTransportJump(dest: ResolvedTransportDest, originLabel?: string): void {
		const cam = this.opts.viewer.getCameraState()
		const fromLabel =
			originLabel && !originLabel.startsWith("(")
				? originLabel
				: this.transportIndex?.guessAreaLabel(cam.gx, cam.gy, cam.plane) ||
					`(${Math.round(cam.gx)}, ${Math.round(cam.gy)}, p${cam.plane})`
		const toLabel = formatTransportDestTitle(dest)

		this.travelHistory.pushTransition(
			{ x: Math.round(cam.gx), y: Math.round(cam.gy), p: cam.plane, label: fromLabel },
			{ x: dest.x, y: dest.y, p: dest.p, label: toLabel }
		)
		this.travelHistoryDismissed = false
		this.closeTransportPicker()
		this.closeOsrsContextMenu()
		this.clearHoverInspect()
		this.jumpCameraToTravelPoint({ x: dest.x, y: dest.y, p: dest.p, label: toLabel })
		this.syncTravelHistoryUi()
		const reqSuffix = dest.req ? ` · Req: ${dest.req}` : ""
		this.opts.notify?.(`Traveled to ${toLabel} (${dest.x}, ${dest.y}, p${dest.p})${reqSuffix}`)
	}

	/** Called when a 2D transport marker initiates a jump so 3D camera & shared travel history stay in sync. */
	handleExternalTransportJump(from: TravelPoint, to: TravelPoint): void {
		this.travelHistory.pushTransition(from, to)
		this.travelHistoryDismissed = false
		this.closeTransportPicker()
		this.dismissQuickInspector()
		const prevPlane = this.opts.viewer.getCameraState().plane
		this.opts.viewer.teleport(to.x, to.y, to.p)
		if (to.p !== prevPlane) {
			this.setPlaneUi(to.p)
		}
		this.opts.overlays.setArrivalTile({ gx: to.x, gy: to.y, plane: to.p })
		this.syncTravelHistoryUi()
	}

	private jumpCameraToTravelPoint(pt: TravelPoint): void {
		this.dismissQuickInspector()
		const prevPlane = this.opts.viewer.getCameraState().plane
		this.opts.viewer.teleport(pt.x, pt.y, pt.p)
		if (pt.p !== prevPlane) {
			this.setPlaneUi(pt.p)
			this.opts.onPlaneChange3D(pt.p)
		}
		this.opts.overlays.setArrivalTile({ gx: pt.x, gy: pt.y, plane: pt.p })
		this.opts.onTransportJump3D?.({ gx: pt.x, gy: pt.y, plane: pt.p, label: pt.label })
	}

	private travelBack(): void {
		const target = this.travelHistory.goBack()
		if (!target) return
		this.travelHistoryDismissed = false
		this.jumpCameraToTravelPoint(target)
		this.syncTravelHistoryUi()
		this.opts.notify?.(`Returned to ${target.label} (${target.x}, ${target.y}, p${target.p})`)
	}

	private travelForward(): void {
		const target = this.travelHistory.goForward()
		if (!target) return
		this.travelHistoryDismissed = false
		this.jumpCameraToTravelPoint(target)
		this.syncTravelHistoryUi()
		this.opts.notify?.(`Forward to ${target.label} (${target.x}, ${target.y}, p${target.p})`)
	}

	private syncTravelHistoryUi(): void {
		const el = this.travelHistoryEl
		if (!el) return
		if (!this.travelHistory.hasHistory || this.travelHistoryDismissed) {
			el.classList.remove("is-visible")
			el.innerHTML = ""
			return
		}
		const back = this.travelHistory.backTarget()
		const fwd = this.travelHistory.forwardTarget()
		el.innerHTML = ""

		const backBtn = this.el("button", "v3d-th-btn") as HTMLButtonElement
		backBtn.type = "button"
		backBtn.disabled = !back
		backBtn.textContent = back ? `← ${back.label}` : "← Back"
		backBtn.title = back ? `Back to ${back.label} (Alt+←)` : "No previous transport"
		backBtn.addEventListener("click", () => this.travelBack())

		const fwdBtn = this.el("button", "v3d-th-btn v3d-th-fwd") as HTMLButtonElement
		fwdBtn.type = "button"
		fwdBtn.disabled = !fwd
		fwdBtn.textContent = fwd ? `${fwd.label} →` : "→"
		fwdBtn.title = fwd ? `Forward to ${fwd.label} (Alt+→)` : "No forward transport"
		fwdBtn.addEventListener("click", () => this.travelForward())

		const closeBtn = this.el("button", "v3d-th-close") as HTMLButtonElement
		closeBtn.type = "button"
		closeBtn.textContent = "×"
		closeBtn.title = "Hide travel history bar (Alt+← still works)"
		closeBtn.setAttribute("aria-label", "Hide travel history")
		closeBtn.addEventListener("click", () => {
			this.travelHistoryDismissed = true
			this.syncTravelHistoryUi()
		})

		el.append(backBtn, fwdBtn, closeBtn)
		el.classList.add("is-visible")
	}

	private el<K extends keyof HTMLElementTagNameMap>(
		tag: K,
		className: string
	): HTMLElementTagNameMap[K] {
		const node = document.createElement(tag)
		if (className) node.className = className
		return node
	}
}

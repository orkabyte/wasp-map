import type { ColorDebugPalette, GpuColorDebugState } from "../engine/color-debug-pass"
import type { CleanScenePixels, Osrs3DViewer } from "../engine/facade"
import { projectCuboidsToScreenMask } from "../overlays"
import { BRIGHTNESS_OPTIONS, type EntityBehavior, type RenderPreset } from "../presets"
import {
	AcaSession,
	MAX_ACA_SLOTS,
	SIMBA_1400_FORMULAS,
	SIMBA_2000_SPACES,
	compileAcaMatcher,
	defaultModsForFormula,
	fitLimitsFromExamples,
	formatAcaCode,
	formatFinderCode,
	isSimba1400Formula,
	parseAcaPaste,
	runObjectFinder,
	type AcaColorResult,
	type AcaFormula,
	type AcaGroupEntry,
	type AcaSlotSnapshot,
	type FinderBounds,
	type FinderCluster,
	type ObjectFinderOptions,
	type ObjectFinderResult
} from "../simba/aca"
import {
	bgrToCssHex,
	clusterBgrColorsByHsl,
	hexToBgr,
	rgbToBgr,
	type Cts2Color
} from "../simba/cts2"
import type { SimbaEntityDef } from "../simba/objectv2"

export type AcaTarget = "1400" | "2000"
export type AcaSubTab = "color" | "finder"
export type AcaHighlightMode = "active" | "multi"
export type FinderShowStep = "off" | "matches" | "grown" | "clusters"
export type FinderScope = "full" | "cuboid"

/** Resolves the list of ACA specs to highlight & score in the Color sub-tab. */
export function resolveColorDebugSpecs(
	session: AcaSession,
	mode: AcaHighlightMode
): AcaColorResult[] {
	if (mode === "multi" && session.slots.length > 1) {
		return session.getHighlightSpecs()
	}
	const spec = session.getEffectiveSpec()
	return spec ? [spec] : []
}

const PALETTE_STORAGE_KEY = "v3d.aca.highlightPalette"

function loadSavedHighlightPalette(): ColorDebugPalette {
	try {
		const raw = typeof localStorage !== "undefined" ? localStorage.getItem(PALETTE_STORAGE_KEY) : null
		return raw === "colorblind" ? "colorblind" : "default"
	} catch {
		return "default"
	}
}

function saveHighlightPalette(palette: ColorDebugPalette): void {
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(PALETTE_STORAGE_KEY, palette)
		}
	} catch {
		// Ignore storage restrictions
	}
}

/** Collects all unique BGRs across the top `MAX_ACA_SLOTS` HSL clusters for a dump color list. */
function getClusteredDumpBgrSet(dumpBgrs: readonly number[]): Set<number> {
	const clusters = clusterBgrColorsByHsl(dumpBgrs as number[], MAX_ACA_SLOTS)
	const set = new Set<number>()
	for (const cl of clusters) {
		for (const c of cl.bgrs) set.add(c & 0xffffff)
	}
	return set
}

/** Collects all currently checked BGR colors inside `"Dump"` groups across all ACA slots. */
function getCheckedDumpColorsInSession(session: AcaSession): Set<number> {
	const present = new Set<number>()
	for (const slot of session.slots) {
		for (const entry of slot.entries) {
			if (entry.kind !== "group" || !/^Dump\b/i.test(entry.name) || !entry.checked) continue
			for (const item of entry.colors) {
				if (item.checked) present.add(item.color & 0xffffff)
			}
		}
	}
	return present
}

/**
 * Returns true when every color from the entity's clustered dump is currently present and checked
 * in `"Dump"` groups across the session's slots. Removing a slot or even 1 color flips this to false.
 */
export function isDumpFullyLoaded(session: AcaSession, dumpBgrs: readonly number[]): boolean {
	const target = getClusteredDumpBgrSet(dumpBgrs)
	if (target.size === 0) return false
	const present = getCheckedDumpColorsInSession(session)
	for (const c of target) {
		if (!present.has(c)) return false
	}
	return true
}

export interface DumpUnloadResult {
	removedColors: number
	removedSlots: number
}

/**
 * Removes only the given entity's dump colors/slots from the session, preserving any hand-picked
 * colors and slots. Records a session-level undo point so Ctrl+Z restores everything cleanly.
 */
export function unloadDumpFromSession(
	session: AcaSession,
	dumpBgrs: readonly number[],
	defaultFormula: AcaFormula
): DumpUnloadResult {
	const target = new Set<number>()
	for (const raw of dumpBgrs) {
		if (Number.isFinite(raw)) target.add(raw & 0xffffff)
	}
	if (target.size === 0) return { removedColors: 0, removedSlots: 0 }

	// Check if anything actually matches before recording undo
	let willRemove = 0
	for (const slot of session.slots) {
		for (const entry of slot.entries) {
			if (entry.kind !== "group" || !/^Dump\b/i.test(entry.name)) continue
			for (const item of entry.colors) {
				if (target.has(item.color & 0xffffff)) willRemove++
			}
		}
	}
	if (willRemove === 0) return { removedColors: 0, removedSlots: 0 }

	session.pushSessionUndo()
	const prevSlotsLen = session.slots.length
	let removedColors = 0

	for (const slot of session.slots) {
		let slotChanged = false
		const nextEntries: typeof slot.entries = []
		for (const entry of slot.entries) {
			if (entry.kind === "group" && /^Dump\b/i.test(entry.name)) {
				const kept = entry.colors.filter((item) => {
					if (target.has(item.color & 0xffffff)) {
						removedColors++
						slotChanged = true
						return false
					}
					return true
				})
				if (kept.length > 0) {
					nextEntries.push({
						...entry,
						colors: kept,
						checked: kept.some((c) => c.checked)
					})
				}
			} else {
				nextEntries.push(entry)
			}
		}
		if (slotChanged) {
			slot.entries = nextEntries
			slot.manualOverride = null
		}
	}

	// Prune slots that became completely empty (preserving at least 1 slot and the session undo stack)
	const sessionUndo = session.getActiveSlot().undoStack.slice()
	let removedSlots = 0
	for (let i = session.slots.length - 1; i >= 0 && session.slots.length > 1; i--) {
		const s = session.slots[i]
		if (s.entries.length === 0 && s.manualOverride === null) {
			session.removeSlot(i)
			removedSlots++
		}
	}
	if (session.slots.length === 0) {
		session.resetSlots(defaultFormula, false)
	}
	if (removedSlots > 0 || prevSlotsLen !== session.slots.length) {
		session.getActiveSlot().undoStack = sessionUndo
		session.getActiveSlot().redoStack = []
	}

	return { removedColors, removedSlots }
}

export interface DumpSplitLoadResult {
	clusterCount: number
	loadedSlots: number
	restoredColors: number
	firstSlotIndex: number
}

/**
 * Splits dumped lit BGR colors into compact HSL clusters and loads each cluster into its own
 * ACA color slot (`Color 1`, `Color 2`, ...).
 * - When `replaceUntouched` is true and all slots are empty/dump-only with none of this entity's
 *   colors yet loaded, slots are replaced cleanly.
 * - When some clusters/colors are already loaded (partial reload after pruning a slot or single
 *   color inside a `Dump` group), only the missing colors/clusters are restored without duplicating
 *   existing slots or wiping hand-picked colors.
 */
export function loadDumpClustersIntoSession(
	session: AcaSession,
	dumpBgrs: number[],
	defaultFormula: AcaFormula,
	opts: { recordUndo?: boolean } = {}
): DumpSplitLoadResult {
	const clusters = clusterBgrColorsByHsl(dumpBgrs, MAX_ACA_SLOTS)
	if (clusters.length === 0) {
		return {
			clusterCount: 0,
			loadedSlots: 0,
			restoredColors: 0,
			firstSlotIndex: session.activeIndex
		}
	}

	const targetSet = getClusteredDumpBgrSet(dumpBgrs)
	let hasAnyFromThisEntity = false
	for (const slot of session.slots) {
		for (const entry of slot.entries) {
			if (entry.kind !== "group" || !/^Dump\b/i.test(entry.name)) continue
			if (entry.colors.some((item) => targetSet.has(item.color & 0xffffff))) {
				hasAnyFromThisEntity = true
				break
			}
		}
		if (hasAnyFromThisEntity) break
	}

	const allDumpOnly = session.slots.every((_, idx) => session.isSlotDumpOnly(idx))
	if (allDumpOnly && !hasAnyFromThisEntity) {
		const hadExisting =
			opts.recordUndo &&
			(session.slots.length > 1 ||
				session.slots.some((s) => s.entries.length > 0 || s.manualOverride !== null))
		if (hadExisting) session.pushSessionUndo()
		const savedUndo = hadExisting ? session.getActiveSlot().undoStack.slice() : null

		while (session.slots.length > clusters.length && session.slots.length > 1) {
			session.removeSlot(session.slots.length - 1)
		}
		while (session.slots.length < clusters.length && session.slots.length < MAX_ACA_SLOTS) {
			session.addSlot(defaultFormula)
		}
		let restoredColors = 0
		for (let i = 0; i < clusters.length; i++) {
			const slot = session.slots[i]
			slot.entries = []
			slot.manualOverride = null
			slot.undoStack = []
			slot.redoStack = []
			slot.highlightChecked = true
			slot.finderChecked = true
			restoredColors += session.addGroup("Dump", clusters[i].bgrs, i)
			slot.undoStack = [{ entries: [], manualOverride: null }]
			slot.redoStack = []
		}
		if (savedUndo) {
			session.slots[0].undoStack = savedUndo
		}
		session.selectSlot(0)
		return {
			clusterCount: clusters.length,
			loadedSlots: clusters.length,
			restoredColors,
			firstSlotIndex: 0
		}
	}

	// Partial restore or preserve hand-picked slots: restore missing colors/clusters cleanly
	if (opts.recordUndo) {
		session.pushSessionUndo()
	}
	const savedUndo = opts.recordUndo ? session.getActiveSlot().undoStack.slice() : null

	let loadedSlots = 0
	let restoredColors = 0
	let firstSlotIndex = -1

	for (const cl of clusters) {
		const clSet = new Set(cl.bgrs.map((c) => c & 0xffffff))

		// 1. Check if an existing slot already hosts a Dump group for this cluster
		let hostSlotIdx = -1
		let hostGroupIdx = -1
		for (let sIdx = 0; sIdx < session.slots.length; sIdx++) {
			const slot = session.slots[sIdx]
			for (let eIdx = 0; eIdx < slot.entries.length; eIdx++) {
				const entry = slot.entries[eIdx]
				if (entry.kind !== "group" || !/^Dump\b/i.test(entry.name)) continue
				if (entry.colors.some((item) => clSet.has(item.color & 0xffffff))) {
					hostSlotIdx = sIdx
					hostGroupIdx = eIdx
					break
				}
			}
			if (hostSlotIdx >= 0) break
		}

		if (hostSlotIdx >= 0) {
			const slot = session.slots[hostSlotIdx]
			const group = slot.entries[hostGroupIdx] as AcaGroupEntry
			const existingInGroup = new Map<number, (typeof group.colors)[number]>()
			for (const item of group.colors) {
				existingInGroup.set(item.color & 0xffffff, item)
			}
			let changed = false
			for (const bgr of cl.bgrs) {
				const clean = bgr & 0xffffff
				const found = existingInGroup.get(clean)
				if (found) {
					if (!found.checked) {
						found.checked = true
						restoredColors++
						changed = true
					}
				} else {
					group.colors.push({ color: clean, checked: true })
					restoredColors++
					changed = true
				}
			}
			if (changed) {
				group.checked = true
				slot.manualOverride = null
				if (firstSlotIndex < 0) firstSlotIndex = hostSlotIdx
				loadedSlots++
			}
			continue
		}

		// 2. Cluster has no host slot -> place into an empty slot or append a new slot
		let targetSlotIdx = session.slots.findIndex(
			(s) => s.entries.length === 0 && s.manualOverride === null
		)
		if (targetSlotIdx < 0 && session.slots.length < MAX_ACA_SLOTS) {
			targetSlotIdx = session.addSlot(defaultFormula)
		}
		if (targetSlotIdx < 0) {
			// All 8 slots are occupied -> add into active slot as fallback
			const added = session.addGroup("Dump", cl.bgrs, session.activeIndex)
			if (added > 0) {
				restoredColors += added
				if (firstSlotIndex < 0) firstSlotIndex = session.activeIndex
				loadedSlots++
			}
			continue
		}
		const added = session.addGroup("Dump", cl.bgrs, targetSlotIdx)
		if (added > 0) {
			session.slots[targetSlotIdx].highlightChecked = true
			session.slots[targetSlotIdx].finderChecked = true
			restoredColors += added
			if (firstSlotIndex < 0) firstSlotIndex = targetSlotIdx
			loadedSlots++
		}
	}

	if (firstSlotIndex >= 0) {
		session.selectSlot(firstSlotIndex)
	}
	if (savedUndo && restoredColors > 0) {
		session.getActiveSlot().undoStack = savedUndo
		session.getActiveSlot().redoStack = []
	}

	return {
		clusterCount: clusters.length,
		loadedSlots,
		restoredColors,
		firstSlotIndex: firstSlotIndex >= 0 ? firstSlotIndex : session.activeIndex
	}
}

export function formatEntityLoadLabel(
	entityName: string | null,
	colorCount: number,
	isLoaded = false
): string {
	if (colorCount <= 0) return "Load Object Colors"
	const raw = (entityName ?? "").trim()
	const shortName = !raw
		? "Object"
		: raw.length > 14
			? `${raw.slice(0, 14).trimEnd()}…`
			: raw
	if (isLoaded) return `Unload ${shortName}`
	return `Load ${shortName} (${colorCount})`
}

export interface PrecisionSummaryOptions {
	totalOutside?: number
	cuboidArea?: number
	local?: boolean
}

export function formatPrecisionSummary(
	trueHits: number,
	outsideCount: number,
	hasCuboid: boolean,
	opts: PrecisionSummaryOptions = {}
): { text: string; title: string; tier: "good" | "warn" | "bad" | "neutral" } {
	if (trueHits === 0 && outsideCount === 0 && (opts.totalOutside ?? 0) === 0) {
		return { text: "0 matching pixels in view", title: "", tier: "neutral" }
	}
	if (!hasCuboid) {
		return {
			text: `${trueHits.toLocaleString()} scene hits (inspect an object to measure precision)`,
			title: "Select an Object or NPC to measure local cuboid precision",
			tier: "neutral"
		}
	}

	const isLocal = opts.local !== false
	const denom = trueHits + outsideCount
	const pct = denom > 0 ? Math.round((trueHits / denom) * 100) : 0
	const tier: "good" | "warn" | "bad" =
		trueHits === 0 || pct < 20 ? "bad" : pct >= 75 ? "good" : "warn"

	const titleParts: string[] = []
	if (typeof opts.cuboidArea === "number" && opts.cuboidArea > 0) {
		const covPct = Math.round((trueHits / opts.cuboidArea) * 100)
		titleParts.push(
			`Cuboid coverage: ${covPct}% (${trueHits.toLocaleString()} / ${opts.cuboidArea.toLocaleString()} px)`
		)
	}
	if (isLocal) {
		titleParts.push(`Local ~48px collar outside: ${outsideCount.toLocaleString()} px`)
		if (typeof opts.totalOutside === "number") {
			titleParts.push(`Full-screen outside: ${opts.totalOutside.toLocaleString()} px`)
		}
	} else {
		titleParts.push(`Full-screen outside: ${outsideCount.toLocaleString()} px`)
	}

	return {
		text: isLocal
			? `${trueHits.toLocaleString()} hits · ${outsideCount.toLocaleString()} nearby · ${pct}% local`
			: `${trueHits.toLocaleString()} hits · ${outsideCount.toLocaleString()} outside · ${pct}% precision`,
		title: titleParts.join(" · "),
		tier
	}
}

export function formatSlotLabel(index: number, colorCount: number): string {
	return colorCount > 0 ? `Color ${index + 1} (${colorCount})` : `Color ${index + 1}`
}

export interface SavedEntityBehaviors {
	npcBehavior: EntityBehavior
	monsterBehavior: EntityBehavior
}

export interface LiveToggleTransition {
	nextLive: boolean
	presetPatch: Partial<Pick<RenderPreset, "npcBehavior" | "monsterBehavior">> | null
	savedBehaviors: SavedEntityBehaviors | null
}

/**
 * Computes the preset patch and saved-behavior state when toggling ACA's Live switch.
 * - Unchecking Live freezes any `"moving"` NPCs/monsters while preserving `"hidden"`.
 * - Re-checking Live restores behaviors that ACA froze back to `"moving"`.
 */
export function computeLiveToggleTransition(
	nextLive: boolean,
	currentNpcBehavior: EntityBehavior,
	currentMonsterBehavior: EntityBehavior,
	savedBehaviors: SavedEntityBehaviors | null
): LiveToggleTransition {
	if (!nextLive) {
		const effectiveSaved: SavedEntityBehaviors = savedBehaviors
			? { ...savedBehaviors }
			: {
					npcBehavior: currentNpcBehavior,
					monsterBehavior: currentMonsterBehavior
				}
		const patch: Partial<Pick<RenderPreset, "npcBehavior" | "monsterBehavior">> = {}
		if (currentNpcBehavior === "moving") patch.npcBehavior = "frozen"
		if (currentMonsterBehavior === "moving") patch.monsterBehavior = "frozen"
		return {
			nextLive: false,
			presetPatch: Object.keys(patch).length > 0 ? patch : null,
			savedBehaviors: effectiveSaved
		}
	}

	const patch: Partial<Pick<RenderPreset, "npcBehavior" | "monsterBehavior">> = {}
	if (savedBehaviors) {
		if (savedBehaviors.npcBehavior === "moving" && currentNpcBehavior === "frozen") {
			patch.npcBehavior = "moving"
		}
		if (savedBehaviors.monsterBehavior === "moving" && currentMonsterBehavior === "frozen") {
			patch.monsterBehavior = "moving"
		}
	}
	return {
		nextLive: true,
		presetPatch: Object.keys(patch).length > 0 ? patch : null,
		savedBehaviors: null
	}
}

export interface AcaPanelOptions {
	containerEl: HTMLElement
	canvasEl: HTMLCanvasElement
	overlay2dEl: HTMLCanvasElement
	viewer: Osrs3DViewer
	getSimbaTarget: () => AcaTarget
	isTabActive: () => boolean
	is2DView?: () => boolean
	isAcaPixelMode: () => boolean
	setAcaPickMode: (mode: "none" | "pixel") => void
	getActiveEntity: () => SimbaEntityDef
	resolveEntityWorldCenter?: (
		def: SimbaEntityDef,
		coordIdx: number
	) => { gx: number; gy: number; plane: number } | null
	onSyncEntityColors: (colors: Cts2Color[], acaSpecs?: AcaColorResult[]) => void
	onSpecsChanged?: (colors: Cts2Color[], acaSpecs: AcaColorResult[]) => void
	onRequestSimbaTarget?: (target: AcaTarget) => void
	onPresetSynced?: () => void
	onHudSyncNeeded?: () => void
	onDebugStateChanged?: (active: boolean) => void
	drawMm2msHull?: (canvas: HTMLCanvasElement) => void
	onOverlayCleared?: () => void
	notify?: (message: string) => void
}

export interface AcaShareSlot {
	f: AcaFormula
	/** Picked single colors or manual spec override */
	c?: number[]
	m?: { c: number; t: number; d: [number, number, number] }
	h?: boolean
	k?: boolean
}

export interface AcaShareState {
	slots: AcaShareSlot[]
	activeIndex: number
	highlightMode: AcaHighlightMode
	dimNonMatches?: boolean
	debugColorOn?: boolean
	finder?: {
		grow: number
		erode: number
		cluster: number
		minShort: number
		maxShort: number
		minLong: number
		maxLong: number
		scope: FinderScope
	}
}

const LOUPE_SIZE = 64
const LOUPE_CELLS = 11
const LOUPE_HALF = Math.floor(LOUPE_CELLS / 2)
const FIELD_DEBOUNCE_MS = 220
const FINDER_DEBOUNCE_MS = 140
const STATS_REFRESH_DEBOUNCE_MS = 600
const CAMERA_SETTLE_DELAY_MS = 160

function isTypingTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false
	const tag = target.tagName
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable
}

function waitAnimationFrames(count: number): Promise<void> {
	return new Promise((resolve) => {
		let left = Math.max(1, count)
		const step = () => {
			if (--left <= 0) resolve()
			else requestAnimationFrame(step)
		}
		requestAnimationFrame(step)
	})
}

function copyText(text: string, notify?: (msg: string) => void, label = "Code"): void {
	if (!navigator.clipboard) {
		notify?.(`Clipboard unavailable for ${label}`)
		return
	}
	navigator.clipboard.writeText(text).then(
		() => notify?.(`Copied ${label}`),
		() => notify?.(`Failed to copy ${label}`)
	)
}

function parseColorInput(raw: string): number | null {
	const t = raw.trim()
	if (!t) return null
	if (/^#[0-9a-fA-F]{3,6}$/.test(t)) return hexToBgr(t)
	if (/^\$[0-9a-fA-F]{1,6}$/.test(t)) return parseInt(t.slice(1), 16) & 0xffffff
	if (/^0x[0-9a-fA-F]{1,6}$/i.test(t)) return parseInt(t.slice(2), 16) & 0xffffff
	if (/^\d+$/.test(t)) {
		const n = Number(t)
		if (Number.isInteger(n) && n >= 0 && n <= 0xffffff) return n
	}
	return null
}

function buildGroupStripeCss(entry: AcaGroupEntry): string {
	const colors = entry.colors.slice(0, 4).map((c) => bgrToCssHex(c.color))
	if (colors.length === 0) return "#343750"
	if (colors.length === 1) return colors[0]
	const step = 100 / colors.length
	const stops = colors.map(
		(hex, i) => `${hex} ${(i * step).toFixed(1)}%, ${hex} ${((i + 1) * step).toFixed(1)}%`
	)
	return `linear-gradient(135deg, ${stops.join(", ")})`
}

function pointInConvexQuad(
	px: number,
	py: number,
	corners: [
		{ x: number; y: number },
		{ x: number; y: number },
		{ x: number; y: number },
		{ x: number; y: number }
	]
): boolean {
	let pos = 0
	let neg = 0
	for (let i = 0; i < 4; i++) {
		const a = corners[i]
		const b = corners[(i + 1) % 4]
		const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x)
		if (cross > 0) pos++
		else if (cross < 0) neg++
	}
	return pos === 0 || neg === 0
}

function pointToSegmentDistSq(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number
): number {
	const dx = bx - ax
	const dy = by - ay
	const lenSq = dx * dx + dy * dy
	if (lenSq <= 1e-9) return (px - ax) * (px - ax) + (py - ay) * (py - ay)
	const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
	const cx = ax + t * dx
	const cy = ay + t * dy
	return (px - cx) * (px - cx) + (py - cy) * (py - cy)
}

/** Hit-tests frame coordinates `(fx, fy)` against Finder clusters, preferring the smallest enclosing rect. */
export function hitTestFinderClusters(
	clusters: FinderCluster[],
	fx: number,
	fy: number,
	padPx = 5
): FinderCluster | null {
	const padSq = padPx * padPx
	let best: FinderCluster | null = null
	let bestScore = Infinity

	for (const cluster of clusters) {
		const c = cluster.rect.corners
		let hit = pointInConvexQuad(fx, fy, c)
		if (!hit) {
			for (let i = 0; i < 4; i++) {
				const a = c[i]
				const b = c[(i + 1) % 4]
				if (pointToSegmentDistSq(fx, fy, a.x, a.y, b.x, b.y) <= padSq) {
					hit = true
					break
				}
			}
		}
		if (!hit) continue

		const distCenter = Math.hypot(fx - cluster.center.x, fy - cluster.center.y)
		const score = cluster.rect.area + distCenter * 0.01
		if (score < bestScore) {
			bestScore = score
			best = cluster
		}
	}
	return best
}

/** Converts an `AcaColorResult` into a `Cts2Color` suitable for `SimbaEntityDef.colors`. */
export function acaSpecToEntityColor(spec: AcaColorResult): Cts2Color {
	if (spec.formula === "CTS2") {
		return {
			color: spec.color & 0xffffff,
			tol: Math.max(0, Math.round(spec.tolerance)),
			hueMod: Number(spec.mods[0].toFixed(2)),
			satMod: Number(spec.mods[1].toFixed(2))
		}
	}
	if (spec.formula === "CTS0" || spec.formula === "CTS1") {
		return {
			color: spec.color & 0xffffff,
			tol: Math.max(0, Math.round(spec.tolerance)),
			hueMod: 0.2,
			satMod: 0.2
		}
	}
	return {
		color: spec.color & 0xffffff,
		tol: Number(Math.max(0, spec.tolerance).toFixed(2)),
		hueMod: Number(spec.mods[0].toFixed(2)),
		satMod: Number(spec.mods[1].toFixed(2))
	}
}

export class AcaPanelController {
	private readonly opts: AcaPanelOptions
	private readonly cleanupFns: (() => void)[] = []
	readonly session: AcaSession

	private target: AcaTarget
	private subTab: AcaSubTab = "color"

	// Frozen scene snapshot & camera settle tracking
	private cachedFrame: CleanScenePixels | null = null
	private frameDirty = true
	private cuboidMaskDirty = true
	private metricsDirty = false
	private lastMaskVp = new Float32Array(16)
	private lastCamMotionMs = 0

	// Hover & Loupe state
	private lastHoverFrameX = -1
	private lastHoverFrameY = -1

	// Color sub-tab state
	private selectedEntries = new Set<string>()
	private debugColorOn = false
	private highlightMode: AcaHighlightMode = "active"
	private dimNonMatches = false
	private highlightPalette: ColorDebugPalette = loadSavedHighlightPalette()
	private liveModeOn = true
	private savedBehaviors: SavedEntityBehaviors | null = null
	private sweeping = false
	private fieldDebounceTimer: ReturnType<typeof setTimeout> | null = null
	private statsTimer: ReturnType<typeof setTimeout> | null = null
	private dumpLitColors: number[] = []
	private dumpEntityName: string | null = null

	// Pixel drag state (1 drag = 1 undo step)
	private pixelDragActive = false
	private pixelDragShift = false
	private pixelDragMutated = false
	private pixelDragUndoAnchor: AcaSlotSnapshot[] | null = null

	// Finder sub-tab state
	private finderShow: FinderShowStep = "off"
	private finderScope: FinderScope = "full"
	private finderGrow = 4
	private finderErode = 2
	private finderCluster = 3
	private finderMinShort = 0
	private finderMaxShort = 0
	private finderMinLong = 0
	private finderMaxLong = 0
	private finderExamples: Array<{ shortSide: number; longSide: number }> = []
	private lastFinderResult: ObjectFinderResult | null = null
	private cachedFinderImage: ImageData | null = null
	private hoveredCluster: FinderCluster | null = null
	private finderDebounceTimer: ReturnType<typeof setTimeout> | null = null

	// DOM references — Loupe header & Freeze NPCs button
	private loupeCanvas!: HTMLCanvasElement
	private loupeCtx!: CanvasRenderingContext2D | null
	private freezeBtn!: HTMLButtonElement
	private hoverSwatchEl!: HTMLSpanElement
	private hoverColorEl!: HTMLSpanElement
	private hoverPosEl!: HTMLSpanElement

	// DOM references — Sub-tabs
	private subTabBtns: Record<AcaSubTab, HTMLButtonElement> = {} as never
	private subTabPanels: Record<AcaSubTab, HTMLDivElement> = {} as never

	// DOM references — Color sub-tab
	private hintBannerEl!: HTMLDivElement
	private slotsStripEl!: HTMLDivElement
	private pickedListEl!: HTMLDivElement
	private colorSwatchEl!: HTMLSpanElement
	private colorInputEl!: HTMLInputElement
	private tolInputEl!: HTMLInputElement
	private modInputs!: [HTMLInputElement, HTMLInputElement, HTMLInputElement]
	private modFieldWraps!: [HTMLDivElement, HTMLDivElement, HTMLDivElement]
	private modLabels!: [HTMLLabelElement, HTMLLabelElement, HTMLLabelElement]
	private modsGridEl!: HTMLDivElement
	private pickPixelBtn!: HTMLButtonElement
	private formulaBarEl!: HTMLDivElement
	private debugBtn!: HTMLButtonElement
	private dimBtn!: HTMLButtonElement
	private paletteBtns: Record<ColorDebugPalette, HTMLButtonElement> = {} as never
	private highlightScopeSegEl!: HTMLDivElement
	private highlightScopeBtns: Record<AcaHighlightMode, HTMLButtonElement> = {} as never
	private qualityBarEl!: HTMLDivElement
	private codePreviewEl!: HTMLElement
	private undoBtn!: HTMLButtonElement
	private redoBtn!: HTMLButtonElement
	private clearBtn!: HTMLButtonElement
	private selectAllBtn!: HTMLButtonElement
	private clearAllBtn!: HTMLButtonElement
	private dumpBtn!: HTMLButtonElement
	private lastNotifiedSpecsKey = ""
	private sweepBtn!: HTMLButtonElement
	private syncBtn!: HTMLButtonElement
	private sweepTableEl!: HTMLTableElement
	private sweepTableBody!: HTMLTableSectionElement

	// DOM references — Finder sub-tab
	private finderColorsEl!: HTMLDivElement
	private finderInputs!: {
		grow: HTMLInputElement
		erode: HTMLInputElement
		cluster: HTMLInputElement
		minShort: HTMLInputElement
		maxShort: HTMLInputElement
		minLong: HTMLInputElement
		maxLong: HTMLInputElement
	}
	private finderScopeBtns: Record<FinderScope, HTMLButtonElement> = {} as never
	private finderShowBtns: Record<FinderShowStep, HTMLButtonElement> = {} as never
	private finderCountBadgeEl!: HTMLSpanElement
	private finderStatsEl!: HTMLDivElement
	private finderHoverEl!: HTMLDivElement
	private finderExamplesEl!: HTMLDivElement
	private fitLimitsBtn!: HTMLButtonElement
	private clearExamplesBtn!: HTMLButtonElement
	private copyFinderBtn!: HTMLButtonElement

	constructor(opts: AcaPanelOptions) {
		this.opts = opts
		this.target = opts.getSimbaTarget()
		this.session = new AcaSession(this.target === "1400" ? "CTS2" : "HSL")
		this.buildUi()
		this.bindEvents()
		this.syncAllUi()
		this.opts.viewer.setBeforeColorDebugHook(() => this.refreshCuboidMaskBeforeDraw())
	}

	destroy(): void {
		if (this.fieldDebounceTimer !== null) {
			clearTimeout(this.fieldDebounceTimer)
			this.fieldDebounceTimer = null
		}
		if (this.finderDebounceTimer !== null) {
			clearTimeout(this.finderDebounceTimer)
			this.finderDebounceTimer = null
		}
		if (this.statsTimer !== null) {
			clearTimeout(this.statsTimer)
			this.statsTimer = null
		}
		this.opts.viewer.setBeforeColorDebugHook(null)
		this.opts.viewer.setColorDebugState(null)
		for (const fn of this.cleanupFns) fn()
		this.cleanupFns.length = 0
	}

	// ---- Public API called by SimbaWorkbench ----

	isDebugColorActive(): boolean {
		return this.debugColorOn || (this.subTab === "finder" && this.finderShow === "matches")
	}

	setSimbaTarget(nextTarget: AcaTarget): void {
		if (this.target === nextTarget) return
		this.target = nextTarget
		const fallback: AcaFormula = nextTarget === "1400" ? "CTS2" : "HSL"
		for (let i = 0; i < this.session.slots.length; i++) {
			const slot = this.session.slots[i]
			const compatible =
				nextTarget === "1400" ? isSimba1400Formula(slot.formula) : !isSimba1400Formula(slot.formula)
			if (!compatible) {
				const prevManual = slot.manualOverride
				this.session.setSlotFormula(fallback, i)
				if (prevManual && slot.entries.length === 0) {
					this.session.setManualSpec(
						{
							formula: fallback,
							color: prevManual.color,
							tolerance: prevManual.tolerance,
							mods: defaultModsForFormula(fallback)
						},
						i
					)
				}
			}
		}
		this.syncAllUi()
		this.updateHoverReadoutFromLastPos()
		this.renderActiveOverlay()
	}

	/** Called when the user inspects an Object or NPC. */
	onEntityPicked(dumpColors: number[], entityName?: string): void {
		this.dumpLitColors = dumpColors.slice()
		this.dumpEntityName = entityName ?? null
		const allDumpOnly = this.session.slots.every((_, idx) => this.session.isSlotDumpOnly(idx))
		if (allDumpOnly && this.dumpLitColors.length > 0) {
			const defaultFormula: AcaFormula = this.target === "1400" ? "CTS2" : "HSL"
			loadDumpClustersIntoSession(this.session, this.dumpLitColors, defaultFormula)
			this.highlightMode = this.session.slots.length > 1 ? "multi" : "active"
		}
		this.cuboidMaskDirty = true
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) {
			this.scheduleMetricsUpdate(100)
		}
	}

	/**
	 * Opens ACA's Color tab with all of an entity's dump color clusters loaded & selected
	 * (`Multi` / `All` mode when split across multiple slots) and turns ON Highlight Matches.
	 */
	activateColorDebugForEntity(dumpColors: number[], entityName?: string): void {
		this.dumpLitColors = dumpColors.slice()
		this.dumpEntityName = entityName ?? null
		if (this.dumpLitColors.length > 0) {
			const defaultFormula: AcaFormula = this.target === "1400" ? "CTS2" : "HSL"
			if (!isDumpFullyLoaded(this.session, this.dumpLitColors)) {
				loadDumpClustersIntoSession(this.session, this.dumpLitColors, defaultFormula, {
					recordUndo: true
				})
			}
			for (let i = 0; i < this.session.slots.length; i++) {
				if (this.session.isSlotFromDump(i)) {
					this.session.setSlotHighlightChecked(true, i)
				}
			}
			this.highlightMode = this.session.slots.length > 1 ? "multi" : "active"
		}
		this.cuboidMaskDirty = true
		this.selectedEntries.clear()
		this.setSubTab("color")
		this.syncAllUi()
		if (!this.debugColorOn && this.getColorDebugSpecs().length > 0) {
			this.setDebugColor(true)
		} else {
			this.renderActiveOverlay()
		}
		if (this.debugColorOn) {
			this.scheduleMetricsUpdate(100)
		}
	}

	/** Called when the user switches the workbench tab or toggles the drawer. */
	onTabVisibilityChanged(active: boolean): void {
		if (active) {
			this.frameDirty = true
			this.cuboidMaskDirty = true
			// Auto-arm pixel picker immediately when opening ACA Color sub-tab (only when 3D is visible)
			if (this.subTab === "color" && !this.opts.isAcaPixelMode() && !this.opts.is2DView?.()) {
				this.opts.setAcaPickMode("pixel")
			}
			this.updateHintBanner()
			this.renderActiveOverlay()
		} else if (this.opts.isAcaPixelMode()) {
			// Disarm pixel picking when leaving ACA or collapsing drawer
			this.opts.setAcaPickMode("none")
		}
	}

	/** Exports current ACA slots & Finder parameters into a compact shareable object. */
	exportShareState(): AcaShareState {
		const slots: AcaShareSlot[] = this.session.slots.map((slot, i) => {
			const out: AcaShareSlot = {
				f: slot.formula,
				h: slot.highlightChecked,
				k: slot.finderChecked
			}
			const allCols = this.session.getCheckedColors(i)
			if (slot.manualOverride) {
				out.m = {
					c: slot.manualOverride.color,
					t: slot.manualOverride.tolerance,
					d: [...slot.manualOverride.mods]
				}
			} else if (allCols.length > 0) {
				out.c = allCols.slice(0, 64)
			}
			return out
		})
		return {
			slots,
			activeIndex: this.session.activeIndex,
			highlightMode: this.highlightMode,
			dimNonMatches: this.dimNonMatches,
			debugColorOn: this.debugColorOn,
			finder: {
				grow: this.finderGrow,
				erode: this.finderErode,
				cluster: this.finderCluster,
				minShort: this.finderMinShort,
				maxShort: this.finderMaxShort,
				minLong: this.finderMinLong,
				maxLong: this.finderMaxLong,
				scope: this.finderScope
			}
		}
	}

	/** Restores ACA slots & Finder parameters from a shared URL state. */
	importShareState(state: AcaShareState): void {
		this.cancelPendingFieldDebounce()
		const defaultFormula: AcaFormula = this.target === "1400" ? "CTS2" : "HSL"
		const validFormulas = new Set<string>([...SIMBA_1400_FORMULAS, ...SIMBA_2000_SPACES])
		const safeFormula = (f: unknown): AcaFormula =>
			typeof f === "string" && validFormulas.has(f) ? (f as AcaFormula) : defaultFormula
		this.session.resetSlots(defaultFormula, false)
		const incoming = Array.isArray(state.slots) ? state.slots.slice(0, MAX_ACA_SLOTS) : []
		for (let i = 0; i < incoming.length; i++) {
			const s = incoming[i]
			const f = safeFormula(s.f)
			if (i > 0) this.session.addSlot(f)
			else this.session.setSlotFormula(f, 0)
			if (s.m) {
				this.session.setManualSpec(
					{
						formula: f,
						color: s.m.c & 0xffffff,
						tolerance: Number(s.m.t) || 0,
						mods: [Number(s.m.d?.[0]) || 0, Number(s.m.d?.[1]) || 0, Number(s.m.d?.[2]) || 0]
					},
					i,
					false
				)
			} else if (Array.isArray(s.c) && s.c.length > 0) {
				const safeCols = s.c
					.slice(0, 64)
					.filter((v) => typeof v === "number" && Number.isFinite(v))
					.map((v) => Math.round(v) & 0xffffff)
				if (safeCols.length === 1) {
					this.session.addSingleColor(safeCols[0], i)
				} else if (safeCols.length > 1) {
					this.session.addGroup("Shared", safeCols, i)
				}
			}
			if (typeof s.h === "boolean") this.session.setSlotHighlightChecked(s.h, i)
			if (typeof s.k === "boolean") this.session.setSlotFinderChecked(s.k, i)
		}
		this.session.selectSlot(
			Math.max(0, Math.min(this.session.slots.length - 1, state.activeIndex | 0))
		)
		this.highlightMode =
			state.highlightMode === "multi" && this.session.slots.length > 1 ? "multi" : "active"
		this.dimNonMatches = Boolean(state.dimNonMatches)

		if (state.finder) {
			this.finderGrow = Math.max(0, state.finder.grow | 0)
			this.finderErode = Math.max(0, state.finder.erode | 0)
			this.finderCluster = Math.max(0, state.finder.cluster | 0)
			this.finderMinShort = Math.max(0, state.finder.minShort | 0)
			this.finderMaxShort = Math.max(0, state.finder.maxShort | 0)
			this.finderMinLong = Math.max(0, state.finder.minLong | 0)
			this.finderMaxLong = Math.max(0, state.finder.maxLong | 0)
			this.finderScope = state.finder.scope === "cuboid" ? "cuboid" : "full"
			if (this.finderInputs) {
				this.finderInputs.grow.value = String(this.finderGrow)
				this.finderInputs.erode.value = String(this.finderErode)
				this.finderInputs.cluster.value = String(this.finderCluster)
				this.finderInputs.minShort.value = String(this.finderMinShort)
				this.finderInputs.maxShort.value = String(this.finderMaxShort)
				this.finderInputs.minLong.value = String(this.finderMinLong)
				this.finderInputs.maxLong.value = String(this.finderMaxLong)
			}
			this.finderScopeBtns?.full.classList.toggle("is-active", this.finderScope === "full")
			this.finderScopeBtns?.cuboid.classList.toggle("is-active", this.finderScope === "cuboid")
		}

		this.selectedEntries.clear()
		this.syncAllUi()
		if (state.debugColorOn && this.getColorDebugSpecs().length > 0) {
			this.setDebugColor(true)
		} else {
			this.renderActiveOverlay()
		}
	}

	/** Called when `SimbaWorkbench.setPickMode` changes mode so the Pick Pixels button stays synced. */
	onPickModeChanged(): void {
		const isPixel = this.opts.isAcaPixelMode()
		this.pickPixelBtn?.classList.toggle("is-active", isPixel)
		this.pickPixelBtn?.setAttribute("aria-pressed", isPixel ? "true" : "false")
		this.updateHintBanner()
	}

	/** Marks the cached frame & cuboid mask dirty (e.g., on camera motion or brightness change). */
	markFrameDirty(cameraMoved = false): void {
		this.frameDirty = true
		this.cuboidMaskDirty = true
		this.metricsDirty = true
		if (cameraMoved) {
			this.lastCamMotionMs = performance.now()
		}
	}

	/**
	 * Re-projects the GPU cuboid mask right before ColorDebugPass draws whenever the camera or
	 * entity moves, keeping in-cuboid (green) vs outside (red) highlights 100% consistent with
	 * zero 1-frame lag during rotation.
	 */
	private refreshCuboidMaskBeforeDraw(): void {
		if (!this.isGpuDebugActive()) return
		const vp = this.opts.viewer.getCameraState().viewProjMatrix
		let vpChanged = false
		for (let i = 0; i < 16; i++) {
			if (Math.abs(vp[i] - this.lastMaskVp[i]) > 1e-6) {
				vpChanged = true
				break
			}
		}
		if (!this.cuboidMaskDirty && !vpChanged) return
		this.lastMaskVp.set(vp)
		this.cuboidMaskDirty = false
		if (vpChanged) {
			this.metricsDirty = true
			this.lastCamMotionMs = performance.now()
		}
		this.syncGpuColorDebug(false)
	}

	/**
	 * True when ACA currently owns the 2D overlay canvas (Finder Grown/Clusters).
	 * Note: GPU Color Debug runs natively in the WebGL2 pass and does not block the 2D overlay canvas.
	 */
	hasActiveOverlay(): boolean {
		if (
			this.subTab === "finder" &&
			(this.finderShow === "grown" || this.finderShow === "clusters")
		) {
			return true
		}
		return false
	}

	/** Called on every 3D animation frame by `SimbaWorkbench`. */
	onFrame(isMovingFast: boolean): void {
		const now = performance.now()

		// Cuboid mask stays live in `refreshCuboidMaskBeforeDraw()`; only defer heavy CPU scans
		if (isMovingFast) return

		const camSettled = now - this.lastCamMotionMs >= CAMERA_SETTLE_DELAY_MS
		if (!camSettled) return

		// Refresh cuboid mask & precision metrics once camera settles
		if (this.cuboidMaskDirty && this.isGpuDebugActive()) {
			this.cuboidMaskDirty = false
			this.syncGpuColorDebug(false)
		}
		if (this.metricsDirty && this.debugColorOn) {
			this.metricsDirty = false
			this.scheduleMetricsUpdate()
		}

		// Refresh 2D CPU overlays (Finder Grown/Clusters) once settled
		if (this.frameDirty) {
			if (
				this.subTab === "finder" &&
				(this.finderShow === "grown" || this.finderShow === "clusters")
			) {
				this.captureCleanFrame()
				this.runFinderOverlayNow()
			} else if (!this.liveModeOn && this.opts.isTabActive()) {
				this.captureCleanFrame()
				this.updateHoverReadoutFromLastPos()
			} else {
				this.frameDirty = false
			}
		}
	}

	/** Clears any selected-color fuchsia highlight; returns true if one was cleared. */
	clearSelectionHighlight(): boolean {
		if (this.selectedEntries.size === 0) return false
		this.selectedEntries.clear()
		this.renderPickedList()
		this.renderActiveOverlay()
		return true
	}

	/** Handles a non-drag left click on the 3D canvas (e.g., picking a cluster example in Finder). */
	handleCanvasClick(px: number, py: number): boolean {
		if (this.subTab !== "finder" || this.finderShow !== "clusters" || !this.lastFinderResult) {
			return false
		}
		const coords = this.cssToFrameCoords(px, py)
		if (!coords) return false
		const hit = hitTestFinderClusters(this.lastFinderResult.clusters, coords.fx, coords.fy)
		if (!hit) return false

		this.finderExamples.push({ shortSide: hit.shortSide, longSide: hit.longSide })
		this.updateFinderExamplesUi()
		this.opts.notify?.(`Added cluster example (${hit.shortSide} × ${hit.longSide})`)
		return true
	}

	// ---- Live Mode Toggle ----

	private setLiveMode(nextLive: boolean): void {
		if (this.liveModeOn === nextLive) return
		const preset = this.opts.viewer.getPreset()
		const transition = computeLiveToggleTransition(
			nextLive,
			preset.npcBehavior,
			preset.monsterBehavior,
			this.savedBehaviors
		)
		this.liveModeOn = transition.nextLive
		this.savedBehaviors = transition.savedBehaviors

		if (transition.presetPatch) {
			this.opts.viewer.setPreset(transition.presetPatch)
			this.opts.onPresetSynced?.()
			this.opts.onHudSyncNeeded?.()
		}

		this.syncLiveToggleUi()

		if (!this.liveModeOn) {
			// Capture frozen snapshot immediately for pixel-exact inspection
			this.captureCleanFrame()
			this.updateHoverReadoutFromLastPos()
			if (this.debugColorOn) {
				this.scheduleMetricsUpdate(100)
			}
		} else {
			this.cachedFrame = null
			this.frameDirty = true
			this.updateHoverReadoutFromLastPos()
		}

		this.renderActiveOverlay()
	}

	private syncLiveToggleUi(): void {
		if (!this.freezeBtn) return
		const frozen = !this.liveModeOn
		this.freezeBtn.classList.toggle("is-frozen", frozen)
		this.freezeBtn.setAttribute("aria-pressed", frozen ? "true" : "false")
		this.freezeBtn.textContent = frozen ? "NPCs Frozen" : "Freeze NPCs"
	}

	// ---- UI Construction ----

	private buildUi(): void {
		const root = this.opts.containerEl
		root.innerHTML = ""
		root.classList.add("v3d-aca-root")

		// 1. Compact Loupe + Freeze NPCs + BGR Readout Header
		const loupeCard = this.el("div", "v3d-card v3d-aca-loupe-card")
		const loupeRow = this.el("div", "v3d-aca-loupe-row")

		this.loupeCanvas = this.el("canvas", "v3d-aca-loupe") as HTMLCanvasElement
		this.loupeCanvas.width = LOUPE_SIZE
		this.loupeCanvas.height = LOUPE_SIZE
		this.loupeCtx = this.loupeCanvas.getContext("2d")

		const readout = this.el("div", "v3d-aca-readout")

		// Top readout line: Freeze NPCs button + cursor coords
		const topLine = this.el("div", "v3d-aca-live-bar")
		this.freezeBtn = this.el(
			"button",
			"v3d-btn v3d-btn-xs v3d-aca-freeze-btn"
		) as HTMLButtonElement
		this.freezeBtn.type = "button"
		this.freezeBtn.textContent = "Freeze NPCs"
		this.freezeBtn.setAttribute("aria-pressed", "false")
		this.freezeBtn.title = "Freeze wandering NPCs & monsters for precision pixel picking"
		this.freezeBtn.addEventListener("click", () => {
			this.setLiveMode(!this.liveModeOn)
		})

		this.hoverPosEl = this.el("span", "v3d-aca-pos") as HTMLSpanElement
		this.hoverPosEl.textContent = "Hover scene"
		topLine.append(this.freezeBtn, this.hoverPosEl)

		// Bottom readout line: swatch + BGR (#hex)
		const r1 = this.el("div", "v3d-aca-readout-line")
		const l1 = this.el("span", "v3d-aca-readout-lbl")
		l1.textContent = "BGR"
		this.hoverSwatchEl = this.el("span", "v3d-swatch v3d-swatch-sm") as HTMLSpanElement
		this.hoverColorEl = this.el("span", "v3d-aca-readout-val") as HTMLSpanElement
		this.hoverColorEl.textContent = "-"
		r1.append(l1, this.hoverSwatchEl, this.hoverColorEl)

		readout.append(topLine, r1)
		loupeRow.append(this.loupeCanvas, readout)
		loupeCard.appendChild(loupeRow)
		root.appendChild(loupeCard)

		// 2. Sub-tab switcher: [Color] | [Finder]
		const subBar = this.el("div", "v3d-seg v3d-aca-subtabs")
		subBar.setAttribute("role", "tablist")
		subBar.setAttribute("aria-label", "ACA modes")
		const subIcons: Record<AcaSubTab, string> = {
			color:
				'<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
			finder:
				'<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>'
		}
		for (const [id, label] of [
			["color", "Color"],
			["finder", "Finder"]
		] as [AcaSubTab, string][]) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.setAttribute("role", "tab")
			btn.setAttribute("aria-selected", id === this.subTab ? "true" : "false")
			btn.innerHTML = `${subIcons[id]}<span>${label}</span>`
			btn.classList.toggle("is-active", id === this.subTab)
			btn.addEventListener("click", () => this.setSubTab(id))
			subBar.appendChild(btn)
			this.subTabBtns[id] = btn
		}
		root.appendChild(subBar)

		// Sub-tab containers
		this.subTabPanels.color = this.el("div", "v3d-aca-subpanel is-active") as HTMLDivElement
		this.subTabPanels.finder = this.el("div", "v3d-aca-subpanel") as HTMLDivElement
		root.append(this.subTabPanels.color, this.subTabPanels.finder)

		this.buildColorSubTab(this.subTabPanels.color)
		this.buildFinderSubTab(this.subTabPanels.finder)
		this.drawEmptyLoupe()
		this.syncLiveToggleUi()
	}

	private buildColorSubTab(panel: HTMLDivElement): void {
		// Card 1: 1 · Pick Colors
		const pickCard = this.el("div", "v3d-card")
		const step1Row = this.el("div", "v3d-aca-step-row")
		const step1Head = this.el("div", "v3d-aca-step-head")
		step1Head.textContent = "1 · Pick Colors"

		const step1Acts = this.el("div", "v3d-aca-inline-acts")

		this.selectAllBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
		this.selectAllBtn.type = "button"
		this.selectAllBtn.textContent = "Select All"
		this.selectAllBtn.title = "Select or deselect all color slots for simultaneous highlighting"
		this.selectAllBtn.addEventListener("click", () => {
			const populatedIndices: number[] = []
			for (let i = 0; i < this.session.slots.length; i++) {
				if (this.session.getEffectiveSpec(i) !== null) populatedIndices.push(i)
			}
			const allChecked =
				this.highlightMode === "multi" &&
				populatedIndices.length > 0 &&
				populatedIndices.every((i) => this.session.slots[i].highlightChecked)
			if (allChecked) {
				for (let i = 0; i < this.session.slots.length; i++) {
					this.session.setSlotHighlightChecked(false, i)
				}
				this.highlightMode = "multi"
			} else {
				for (let i = 0; i < this.session.slots.length; i++) {
					this.session.setSlotHighlightChecked(true, i)
				}
				this.highlightMode = "multi"
			}
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) this.scheduleMetricsUpdate()
		})

		this.clearAllBtn = this.el("button", "v3d-btn v3d-btn-xs is-danger") as HTMLButtonElement
		this.clearAllBtn.type = "button"
		this.clearAllBtn.textContent = "Clear All"
		this.clearAllBtn.title = "Clear all picked colors and remove all extra color slots"
		this.clearAllBtn.addEventListener("click", () => {
			this.cancelPendingFieldDebounce()
			const defaultFormula: AcaFormula = this.target === "1400" ? "CTS2" : "HSL"
			if (!this.session.resetSlots(defaultFormula, true)) return
			this.highlightMode = "active"
			this.selectedEntries.clear()
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) {
				const summary = formatPrecisionSummary(0, 0, false)
				this.setQualityBar(true, summary.text, summary.tier, summary.title)
			}
			this.opts.notify?.("Cleared all color slots (Ctrl+Z to undo)")
		})
		step1Acts.append(this.selectAllBtn, this.clearAllBtn)
		step1Row.append(step1Head, step1Acts)
		pickCard.appendChild(step1Row)

		// Multi-slot pills strip (up to 8 slots)
		this.slotsStripEl = this.el("div", "v3d-aca-slots") as HTMLDivElement
		this.slotsStripEl.setAttribute("role", "tablist")
		this.slotsStripEl.setAttribute("aria-label", "Color slots")
		pickCard.appendChild(this.slotsStripEl)

		// Action row: [Pick Pixels] + [Load <Entity> (N)]
		const actionRow = this.el("div", "v3d-aca-action-row")
		this.pickPixelBtn = this.el("button", "v3d-btn v3d-aca-pick-btn") as HTMLButtonElement
		this.pickPixelBtn.type = "button"
		this.pickPixelBtn.textContent = "Pick Pixels"
		this.pickPixelBtn.setAttribute("aria-pressed", "false")
		this.pickPixelBtn.title = "Click or drag pixels on the 3D scene · Shift+click to remove"
		this.pickPixelBtn.addEventListener("click", () => {
			this.opts.setAcaPickMode(this.opts.isAcaPixelMode() ? "none" : "pixel")
		})

		this.dumpBtn = this.el("button", "v3d-btn v3d-aca-load-btn") as HTMLButtonElement
		this.dumpBtn.type = "button"
		this.dumpBtn.textContent = formatEntityLoadLabel(this.dumpEntityName, this.dumpLitColors.length)
		this.dumpBtn.title = "Click any object or NPC in 3D first"
		this.dumpBtn.addEventListener("click", () => this.toggleEntityDumpLoad())

		actionRow.append(this.pickPixelBtn, this.dumpBtn)
		pickCard.appendChild(actionRow)

		// Friendly 1-line empty hint (shown only when active slot has no colors yet)
		this.hintBannerEl = this.el("div", "v3d-aca-hint-banner") as HTMLDivElement
		this.hintBannerEl.textContent = "Click or drag pixels on the 3D scene · Shift+click to remove"
		pickCard.appendChild(this.hintBannerEl)

		// Picked Colors sub-header with inline Undo / Clear
		const listHeader = this.el("div", "v3d-aca-list-head")
		const listLbl = this.el("span", "v3d-card-title")
		listLbl.textContent = "Picked Colors"
		const listActs = this.el("div", "v3d-aca-inline-acts")

		this.undoBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
		this.undoBtn.type = "button"
		this.undoBtn.textContent = "Undo"
		this.undoBtn.title = "Undo last color change (Ctrl+Z)"
		this.undoBtn.addEventListener("click", () => this.performUndo())

		this.redoBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
		this.redoBtn.type = "button"
		this.redoBtn.textContent = "Redo"
		this.redoBtn.title = "Redo color change (Ctrl+Shift+Z / Ctrl+Y)"
		this.redoBtn.addEventListener("click", () => this.performRedo())

		this.clearBtn = this.el("button", "v3d-btn v3d-btn-xs is-danger") as HTMLButtonElement
		this.clearBtn.type = "button"
		this.clearBtn.textContent = "Clear"
		this.clearBtn.title = "Clear all colors in active slot"
		this.clearBtn.addEventListener("click", () => {
			if (this.session.clearColors()) {
				this.selectedEntries.clear()
				this.syncAllUi()
				this.renderActiveOverlay()
				if (this.debugColorOn) this.scheduleMetricsUpdate()
			}
		})

		listActs.append(this.undoBtn, this.redoBtn, this.clearBtn)
		listHeader.append(listLbl, listActs)
		pickCard.appendChild(listHeader)

		this.pickedListEl = this.el("div", "v3d-aca-picked-chips") as HTMLDivElement
		pickCard.appendChild(this.pickedListEl)
		panel.appendChild(pickCard)

		// Card 2: 2 · Preview & Copy
		const previewCard = this.el("div", "v3d-card")
		const step2Row = this.el("div", "v3d-aca-step-row")
		const step2Head = this.el("div", "v3d-aca-step-head")
		step2Head.textContent = "2 · Preview & Copy"

		this.highlightScopeSegEl = this.el("div", "v3d-seg v3d-aca-scope-seg") as HTMLDivElement
		const activeScopeBtn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
		activeScopeBtn.type = "button"
		activeScopeBtn.textContent = "Active"
		activeScopeBtn.title = "Highlight only the currently selected color slot"
		activeScopeBtn.addEventListener("click", () => {
			this.highlightMode = "active"
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) this.scheduleMetricsUpdate()
		})

		const multiScopeBtn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
		multiScopeBtn.type = "button"
		multiScopeBtn.textContent = "Multi"
		multiScopeBtn.title =
			"Highlight all checked color slots together (Ctrl+Click pills or use Select All)"
		multiScopeBtn.addEventListener("click", () => {
			if (this.highlightMode !== "multi") {
				const anyChecked = this.session.slots.some((s) => s.highlightChecked)
				if (!anyChecked) {
					for (let i = 0; i < this.session.slots.length; i++) {
						this.session.setSlotHighlightChecked(true, i)
					}
				}
			}
			this.highlightMode = "multi"
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) this.scheduleMetricsUpdate()
		})

		const step2Controls = this.el("div", "v3d-aca-step2-ctrls")

		this.dimBtn = this.el("button", "v3d-btn v3d-btn-xs v3d-aca-dim-btn") as HTMLButtonElement
		this.dimBtn.type = "button"
		this.dimBtn.textContent = "Dim"
		this.dimBtn.setAttribute("aria-pressed", "false")
		this.dimBtn.title = "Dim non-matching scene pixels so highlighted matches stand out"
		this.dimBtn.addEventListener("click", () => {
			this.dimNonMatches = !this.dimNonMatches
			this.syncDebugBtnUi()
			this.renderActiveOverlay()
		})

		this.highlightScopeBtns = { active: activeScopeBtn, multi: multiScopeBtn }
		this.highlightScopeSegEl.append(activeScopeBtn, multiScopeBtn)
		step2Controls.append(this.dimBtn, this.highlightScopeSegEl)
		step2Row.append(step2Head, step2Controls)

		this.debugBtn = this.el("button", "v3d-btn v3d-aca-highlight-btn") as HTMLButtonElement
		this.debugBtn.type = "button"
		this.debugBtn.textContent = "Highlight Matches"
		this.debugBtn.setAttribute("aria-pressed", "false")
		this.debugBtn.title = "Toggle live 60 FPS GPU highlight of matching pixels on the 3D scene (H)"
		this.debugBtn.addEventListener("click", () => {
			this.setDebugColor(!this.debugColorOn)
		})

		// Conditional 1-line quality bar (hidden when Highlight Matches is OFF)
		this.qualityBarEl = this.el("div", "v3d-aca-quality-bar") as HTMLDivElement
		this.qualityBarEl.setAttribute("role", "status")
		this.qualityBarEl.setAttribute("aria-live", "polite")

		// Inline Code Preview Bar + Copy / Paste
		const codeBar = this.el("div", "v3d-aca-code-bar")
		this.codePreviewEl = this.el("code", "v3d-aca-code-preview")
		this.codePreviewEl.textContent = "Pick or paste a color..."

		const copyBtn = this.el("button", "v3d-btn v3d-btn-xs is-primary") as HTMLButtonElement
		copyBtn.type = "button"
		copyBtn.textContent = "Copy"
		copyBtn.addEventListener("click", () => {
			const specs = this.getColorDebugSpecs()
			if (specs.length === 0) {
				this.opts.notify?.("No color in active slot to copy")
				return
			}
			const code =
				specs.length === 1
					? formatAcaCode(specs[0])
					: `[${specs.map((s) => formatAcaCode(s)).join(", ")}]`
			copyText(code, this.opts.notify, specs.length === 1 ? code : `${specs.length} colors`)
		})

		const pasteBtn = this.el("button", "v3d-btn v3d-btn-xs") as HTMLButtonElement
		pasteBtn.type = "button"
		pasteBtn.textContent = "Paste"
		pasteBtn.title = "Paste CTS2 / Simba 2.0 formula or BGR color list"
		pasteBtn.addEventListener("click", () => {
			void this.handlePasteFromClipboard()
		})

		codeBar.append(this.codePreviewEl, copyBtn, pasteBtn)
		previewCard.append(step2Row, this.debugBtn, this.qualityBarEl, codeBar)
		panel.appendChild(previewCard)

		// Card 3: Fine-tune & Tools (collapsed by default)
		const detailsEl = this.el("details", "v3d-aca-details") as HTMLDetailsElement
		const detailsSummary = document.createElement("summary")
		detailsSummary.textContent = "Fine-tune & Tools"
		detailsEl.appendChild(detailsSummary)

		const detailsBody = this.el("div", "v3d-aca-details-body")

		this.formulaBarEl = this.el("div", "v3d-aca-formula-bar") as HTMLDivElement

		const paramGrid = this.el("div", "v3d-aca-param-grid")

		// Color field
		const colorWrap = this.el("div", "v3d-field")
		const colorLbl = document.createElement("label")
		colorLbl.textContent = "Color (BGR)"
		const colorBox = this.el("div", "v3d-aca-color-input-wrap")
		this.colorSwatchEl = this.el("span", "v3d-swatch v3d-swatch-sm") as HTMLSpanElement
		this.colorInputEl = this.el("input", "v3d-input v3d-aca-num") as HTMLInputElement
		this.colorInputEl.type = "text"
		this.colorInputEl.placeholder = "0"
		this.colorInputEl.addEventListener("input", () => this.scheduleManualFieldApply())
		this.colorInputEl.addEventListener("paste", (e) => {
			const txt = e.clipboardData?.getData("text") ?? ""
			if (txt && /CTS[012]|EColorSpace|ColorTolerance|,|\[/i.test(txt)) {
				e.preventDefault()
				this.applyPastedText(txt)
			}
		})
		colorBox.append(this.colorSwatchEl, this.colorInputEl)
		colorWrap.append(colorLbl, colorBox)

		// Tolerance field
		const tolWrap = this.el("div", "v3d-field v3d-wheel-field")
		const tolLbl = document.createElement("label")
		tolLbl.textContent = "Tolerance"
		this.tolInputEl = this.el("input", "v3d-input v3d-aca-num") as HTMLInputElement
		this.tolInputEl.type = "number"
		this.tolInputEl.step = "any"
		this.tolInputEl.min = "0"
		this.tolInputEl.addEventListener("input", () => this.scheduleManualFieldApply())
		tolWrap.append(tolLbl, this.tolInputEl)
		this.bindWheelStep(
			this.tolInputEl,
			1,
			5,
			0,
			() => (this.target === "2000" ? 100 : 255),
			() => {
				this.applyManualFieldsNow()
			},
			tolWrap
		)

		paramGrid.append(colorWrap, tolWrap)

		// Modifier inputs (Hue/Sat for CTS2, hidden for CTS0/1; M0/M1/M2 for 2000)
		this.modsGridEl = this.el("div", "v3d-aca-mods-grid") as HTMLDivElement
		const modInputs: HTMLInputElement[] = []
		const modWraps: HTMLDivElement[] = []
		const modLabels: HTMLLabelElement[] = []

		for (let i = 0; i < 3; i++) {
			const wrap = this.el("div", "v3d-field v3d-wheel-field") as HTMLDivElement
			const lbl = document.createElement("label")
			lbl.textContent = i === 0 ? "Hue" : i === 1 ? "Sat" : "M2"
			const inp = this.el("input", "v3d-input v3d-aca-num") as HTMLInputElement
			inp.type = "number"
			inp.step = "0.01"
			inp.min = "0"
			inp.addEventListener("input", () => this.scheduleManualFieldApply())
			wrap.append(lbl, inp)
			this.bindWheelStep(
				inp,
				0.01,
				0.05,
				0,
				() => 100,
				() => {
					this.applyManualFieldsNow()
				},
				wrap
			)
			this.modsGridEl.appendChild(wrap)
			modInputs.push(inp)
			modWraps.push(wrap)
			modLabels.push(lbl)
		}

		this.modInputs = modInputs as [HTMLInputElement, HTMLInputElement, HTMLInputElement]
		this.modFieldWraps = modWraps as [HTMLDivElement, HTMLDivElement, HTMLDivElement]
		this.modLabels = modLabels as [HTMLLabelElement, HTMLLabelElement, HTMLLabelElement]

		// Secondary tools row
		const toolsRow = this.el("div", "v3d-aca-sec-row")

		this.syncBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.syncBtn.type = "button"
		this.syncBtn.textContent = "Sync to ObjectV2"
		this.syncBtn.title = "Push active ACA slot color(s) into the ObjectV2/NPCV2 Pascal snippet"
		this.syncBtn.addEventListener("click", () => this.syncColorsToEntitySnippet())

		this.sweepBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.sweepBtn.type = "button"
		this.sweepBtn.textContent = "4-Brightness Sweep"
		this.sweepBtn.addEventListener("click", () => {
			void this.runFourBrightnessSweep()
		})

		const refreshBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		refreshBtn.type = "button"
		refreshBtn.textContent = "Refresh Snapshot"
		refreshBtn.title = "Capture a fresh clean pre-overlay snapshot from the 3D scene"
		refreshBtn.addEventListener("click", () => {
			this.captureCleanFrame()
			this.updateHoverReadoutFromLastPos()
			this.renderActiveOverlay()
			this.scheduleMetricsUpdate(0)
			this.opts.notify?.("Refreshed clean 3D snapshot")
		})

		toolsRow.append(this.syncBtn, this.sweepBtn, refreshBtn)

		// Colorblind-safe Highlight Palette row (persisted in localStorage)
		const paletteRow = this.el("div", "v3d-aca-palette-row")
		const paletteLbl = this.el("span", "v3d-hud-label")
		paletteLbl.textContent = "Highlight Colors"
		const paletteSeg = this.el("div", "v3d-seg")
		for (const [pal, label] of [
			["default", "Green / Red"],
			["colorblind", "Cyan / Orange"]
		] as [ColorDebugPalette, string][]) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.textContent = label
			btn.title =
				pal === "colorblind"
					? "Colorblind-safe high-contrast palette (Cyan inside cuboid, Orange outside)"
					: "Standard highlight palette (Green inside cuboid, Red outside)"
			btn.classList.toggle("is-active", pal === this.highlightPalette)
			btn.setAttribute("aria-pressed", pal === this.highlightPalette ? "true" : "false")
			btn.addEventListener("click", () => {
				this.highlightPalette = pal
				saveHighlightPalette(pal)
				this.syncDebugBtnUi()
				this.renderActiveOverlay()
			})
			paletteSeg.appendChild(btn)
			this.paletteBtns[pal] = btn
		}
		paletteRow.append(paletteLbl, paletteSeg)

		// Sweep table (hidden until sweep runs)
		this.sweepTableEl = this.el("table", "v3d-table v3d-aca-sweep-table") as HTMLTableElement
		this.sweepTableEl.style.display = "none"
		const thead = document.createElement("thead")
		const htr = document.createElement("tr")
		for (const h of ["Bright", "Hits", "Outside", "Precision"]) {
			const th = document.createElement("th")
			th.textContent = h
			htr.appendChild(th)
		}
		thead.appendChild(htr)
		this.sweepTableBody = document.createElement("tbody")
		this.sweepTableEl.append(thead, this.sweepTableBody)

		detailsBody.append(
			this.formulaBarEl,
			paramGrid,
			this.modsGridEl,
			paletteRow,
			toolsRow,
			this.sweepTableEl
		)
		detailsEl.appendChild(detailsBody)
		panel.appendChild(detailsEl)
	}

	private buildFinderSubTab(panel: HTMLDivElement): void {
		// Card 1: 1 · Colors & Area
		const colorsCard = this.el("div", "v3d-card")
		const step1Head = this.el("div", "v3d-aca-step-head")
		step1Head.textContent = "1 · Colors & Area"

		this.finderColorsEl = this.el("div", "v3d-aca-finder-colors") as HTMLDivElement

		const scopeRow = this.el("div", "v3d-aca-scope-row")
		const scopeLbl = this.el("span", "v3d-hud-label")
		scopeLbl.textContent = "Area"
		const scopeSeg = this.el("div", "v3d-seg")
		for (const [scope, label] of [
			["full", "Full Screen"],
			["cuboid", "Object Cuboid"]
		] as [FinderScope, string][]) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.textContent = label
			btn.classList.toggle("is-active", scope === this.finderScope)
			btn.addEventListener("click", () => {
				this.finderScope = scope
				this.finderScopeBtns.full.classList.toggle("is-active", scope === "full")
				this.finderScopeBtns.cuboid.classList.toggle("is-active", scope === "cuboid")
				this.cuboidMaskDirty = true
				if (this.finderShow !== "off") this.runFinderOverlayNow()
			})
			scopeSeg.appendChild(btn)
			this.finderScopeBtns[scope] = btn
		}
		scopeRow.append(scopeLbl, scopeSeg)
		colorsCard.append(step1Head, this.finderColorsEl, scopeRow)
		panel.appendChild(colorsCard)

		// Card 2: 2 · Preview
		const showCard = this.el("div", "v3d-card")
		const step2Row = this.el("div", "v3d-aca-step-row")
		const step2Head = this.el("div", "v3d-aca-step-head")
		step2Head.textContent = "2 · Preview"

		this.finderCountBadgeEl = this.el("span", "v3d-aca-cluster-badge") as HTMLSpanElement
		this.finderCountBadgeEl.textContent = "Off"
		step2Row.append(step2Head, this.finderCountBadgeEl)

		const showStrip = this.el("div", "v3d-seg v3d-aca-show-strip")
		for (const [step, label] of [
			["off", "Off"],
			["matches", "Matches"],
			["grown", "Grown"],
			["clusters", "Clusters"]
		] as [FinderShowStep, string][]) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.textContent = label
			btn.classList.toggle("is-active", step === this.finderShow)
			btn.addEventListener("click", () => this.setFinderShow(step))
			showStrip.appendChild(btn)
			this.finderShowBtns[step] = btn
		}

		this.finderStatsEl = this.el("div", "v3d-meta") as HTMLDivElement
		this.finderStatsEl.setAttribute("aria-live", "polite")
		this.finderStatsEl.textContent = "Choose a preview mode to test your color finder."

		this.finderHoverEl = this.el("div", "v3d-aca-cluster-readout") as HTMLDivElement
		this.finderHoverEl.textContent = "Hover any green box to inspect its size."
		this.finderHoverEl.style.display = "none"

		showCard.append(step2Row, showStrip, this.finderStatsEl, this.finderHoverEl)
		panel.appendChild(showCard)

		// Card 3: 3 · Examples & Copy + collapsed Grow / Erode / Size Limits
		const exCard = this.el("div", "v3d-card")
		const step3Head = this.el("div", "v3d-aca-step-head")
		step3Head.textContent = "3 · Examples & Copy"

		this.finderExamplesEl = this.el("div", "v3d-meta") as HTMLDivElement
		this.updateFinderExamplesUi()

		const exBtns = this.el("div", "v3d-row")
		this.fitLimitsBtn = this.el("button", "v3d-btn") as HTMLButtonElement
		this.fitLimitsBtn.type = "button"
		this.fitLimitsBtn.textContent = "Fit Size Limits"
		this.fitLimitsBtn.title = "Fit Min/Max short & long limits from examples with 20% margin"
		this.fitLimitsBtn.addEventListener("click", () => this.applyFitLimits())

		this.clearExamplesBtn = this.el("button", "v3d-btn is-danger") as HTMLButtonElement
		this.clearExamplesBtn.type = "button"
		this.clearExamplesBtn.textContent = "Clear"
		this.clearExamplesBtn.addEventListener("click", () => {
			this.finderExamples = []
			this.updateFinderExamplesUi()
		})

		this.copyFinderBtn = this.el("button", "v3d-btn is-primary") as HTMLButtonElement
		this.copyFinderBtn.type = "button"
		this.copyFinderBtn.textContent = "Copy Finder"
		this.copyFinderBtn.addEventListener("click", () => this.copyFinderSnippet())

		exBtns.append(this.fitLimitsBtn, this.clearExamplesBtn, this.copyFinderBtn)
		exCard.append(step3Head, this.finderExamplesEl, exBtns)
		panel.appendChild(exCard)

		// Collapsible Grow / Erode / Size Limits
		const paramsDetails = this.el("details", "v3d-aca-details") as HTMLDetailsElement
		const paramsSummary = document.createElement("summary")
		paramsSummary.textContent = "Adjust Grow / Erode / Size Limits"
		paramsDetails.appendChild(paramsSummary)

		const paramsBody = this.el("div", "v3d-aca-details-body")
		const top3 = this.el("div", "v3d-aca-finder-row3")
		const mkFinderNum = (
			label: string,
			initial: number,
			onVal: (v: number) => void
		): HTMLInputElement => {
			const wrap = this.el("div", "v3d-field v3d-wheel-field")
			const lbl = document.createElement("label")
			lbl.textContent = label
			const inp = this.el("input", "v3d-input v3d-aca-num") as HTMLInputElement
			inp.type = "number"
			inp.min = "0"
			inp.step = "1"
			inp.value = String(initial)
			inp.addEventListener("input", () => {
				const n = Math.max(0, Math.floor(Number(inp.value) || 0))
				onVal(n)
				this.scheduleFinderRun()
			})
			wrap.append(lbl, inp)
			this.bindWheelStep(
				inp,
				1,
				5,
				0,
				() => 2000,
				(n) => {
					onVal(Math.round(n))
					this.runFinderOverlayNow()
				},
				wrap
			)
			return inp
		}

		const growInp = mkFinderNum("Grow", this.finderGrow, (v) => (this.finderGrow = v))
		const erodeInp = mkFinderNum("Erode", this.finderErode, (v) => (this.finderErode = v))
		const clusterInp = mkFinderNum("Max Dist", this.finderCluster, (v) => (this.finderCluster = v))
		top3.append(growInp.parentElement!, erodeInp.parentElement!, clusterInp.parentElement!)

		const sizeGrid = this.el("div", "v3d-grid-2")
		const minShortInp = mkFinderNum(
			"Min short",
			this.finderMinShort,
			(v) => (this.finderMinShort = v)
		)
		const maxShortInp = mkFinderNum(
			"Max short",
			this.finderMaxShort,
			(v) => (this.finderMaxShort = v)
		)
		const minLongInp = mkFinderNum("Min long", this.finderMinLong, (v) => (this.finderMinLong = v))
		const maxLongInp = mkFinderNum("Max long", this.finderMaxLong, (v) => (this.finderMaxLong = v))
		sizeGrid.append(
			minShortInp.parentElement!,
			maxShortInp.parentElement!,
			minLongInp.parentElement!,
			maxLongInp.parentElement!
		)

		this.finderInputs = {
			grow: growInp,
			erode: erodeInp,
			cluster: clusterInp,
			minShort: minShortInp,
			maxShort: maxShortInp,
			minLong: minLongInp,
			maxLong: maxLongInp
		}

		paramsBody.append(top3, sizeGrid)
		paramsDetails.appendChild(paramsBody)
		panel.appendChild(paramsDetails)
	}

	private getColorDebugSpecs(): AcaColorResult[] {
		return resolveColorDebugSpecs(this.session, this.highlightMode)
	}

	private setDebugColor(on: boolean): void {
		this.debugColorOn = on
		this.syncDebugBtnUi()
		this.opts.onDebugStateChanged?.(this.isDebugColorActive())
		this.renderActiveOverlay()
		if (on) {
			const specs = this.getColorDebugSpecs()
			if (specs.length === 0) {
				const summary = formatPrecisionSummary(0, 0, false)
				this.setQualityBar(true, summary.text, summary.tier)
			} else {
				this.setQualityBar(true, "Measuring matches...", "neutral")
				this.scheduleMetricsUpdate(120)
			}
		} else {
			this.clearMetricsReadout()
		}
	}

	private syncDebugBtnUi(): void {
		const multiAvailable = this.session.slots.length > 1
		if (this.highlightScopeSegEl) {
			this.highlightScopeSegEl.style.display = multiAvailable ? "" : "none"
			if (multiAvailable) {
				const populated = this.session.slots.filter(
					(_, i) => this.session.getEffectiveSpec(i) !== null
				).length
				const checked = this.session.getHighlightSpecs().length
				this.highlightScopeBtns.active.classList.toggle("is-active", this.highlightMode === "active")
				this.highlightScopeBtns.multi.classList.toggle("is-active", this.highlightMode === "multi")
				this.highlightScopeBtns.multi.textContent =
					this.highlightMode === "multi" && populated > 0
						? `Multi (${checked}/${populated})`
						: "Multi"
			}
		}
		if (this.dimBtn) {
			this.dimBtn.classList.toggle("is-active", this.dimNonMatches)
			this.dimBtn.setAttribute("aria-pressed", this.dimNonMatches ? "true" : "false")
		}
		for (const pal of ["default", "colorblind"] as ColorDebugPalette[]) {
			const btn = this.paletteBtns[pal]
			if (!btn) continue
			btn.classList.toggle("is-active", pal === this.highlightPalette)
			btn.setAttribute("aria-pressed", pal === this.highlightPalette ? "true" : "false")
		}
		if (!this.debugBtn) return
		const specs = this.getColorDebugSpecs()
		this.debugBtn.classList.toggle("is-active", this.debugColorOn)
		if (!this.debugColorOn) {
			this.debugBtn.textContent = "Highlight Matches"
		} else if (this.highlightMode === "multi" && specs.length > 1) {
			this.debugBtn.textContent = `Highlight Matches: ON (${specs.length} colors)`
		} else {
			this.debugBtn.textContent = "Highlight Matches: ON"
		}
		this.debugBtn.setAttribute("aria-pressed", this.debugColorOn ? "true" : "false")
	}

	private setSubTab(tab: AcaSubTab): void {
		this.subTab = tab
		this.subTabBtns.color.classList.toggle("is-active", tab === "color")
		this.subTabBtns.finder.classList.toggle("is-active", tab === "finder")
		this.subTabBtns.color.setAttribute("aria-selected", tab === "color" ? "true" : "false")
		this.subTabBtns.finder.setAttribute("aria-selected", tab === "finder" ? "true" : "false")
		this.subTabPanels.color.classList.toggle("is-active", tab === "color")
		this.subTabPanels.finder.classList.toggle("is-active", tab === "finder")
		if (tab === "finder") {
			this.renderFinderChecklist()
			if (this.opts.isAcaPixelMode()) {
				this.opts.setAcaPickMode("none")
			}
		} else if (this.opts.isTabActive() && !this.opts.isAcaPixelMode()) {
			this.opts.setAcaPickMode("pixel")
		}
		this.opts.onDebugStateChanged?.(this.isDebugColorActive())
		this.renderActiveOverlay()
	}

	private setFinderShow(step: FinderShowStep): void {
		this.finderShow = step
		for (const k of ["off", "matches", "grown", "clusters"] as FinderShowStep[]) {
			this.finderShowBtns[k].classList.toggle("is-active", k === step)
		}
		this.hoveredCluster = null
		if (this.finderHoverEl) {
			this.finderHoverEl.style.display = step === "clusters" ? "" : "none"
		}
		this.opts.onDebugStateChanged?.(this.isDebugColorActive())
		if (step === "off") {
			this.lastFinderResult = null
			this.cachedFinderImage = null
			this.finderCountBadgeEl.textContent = "Off"
			this.finderStatsEl.textContent = "Choose a preview mode to test your color finder."
			this.finderHoverEl.textContent = "Hover any green box to inspect its size."
			this.renderActiveOverlay()
			return
		}
		if (step === "matches") {
			// GPU 60 FPS matches pass!
			this.lastFinderResult = null
			this.cachedFinderImage = null
			this.renderActiveOverlay()
			return
		}
		this.ensureCleanFrame(false)
		this.runFinderOverlayNow()
	}

	// ---- Event Wiring ----

	private bindEvents(): void {
		const canvas = this.opts.canvasEl

		const onCanvasPointerDown = (e: PointerEvent) => {
			if (e.button !== 0 || e.altKey) return
			if (this.opts.isAcaPixelMode()) {
				e.stopImmediatePropagation()
				e.preventDefault()
				if (!this.liveModeOn) this.ensureCleanFrame(false)
				this.pixelDragActive = true
				this.pixelDragShift = e.shiftKey
				this.pixelDragMutated = false
				this.pixelDragUndoAnchor = null
				const rect = canvas.getBoundingClientRect()
				this.samplePixelAtCss(e.clientX - rect.left, e.clientY - rect.top, e.shiftKey)
			}
		}

		const onCanvasPointerMove = (e: PointerEvent) => {
			const rect = canvas.getBoundingClientRect()
			if (rect.width <= 0 || rect.height <= 0) return
			const px = e.clientX - rect.left
			const py = e.clientY - rect.top

			if (this.pixelDragActive && this.opts.isAcaPixelMode()) {
				this.samplePixelAtCss(px, py, this.pixelDragShift || e.shiftKey)
				return
			}

			const tabActive = this.opts.isTabActive()
			const isFinderClusters = this.subTab === "finder" && this.finderShow === "clusters"

			if (!tabActive && !isFinderClusters) return

			if (e.buttons !== 0) {
				// User is dragging camera (right/middle drag)
				return
			}

			if (!this.liveModeOn) {
				this.ensureCleanFrame(false)
			}
			const coords = this.cssToFrameCoords(px, py)
			if (!coords) return
			this.lastHoverFrameX = coords.fx
			this.lastHoverFrameY = coords.fy

			if (tabActive) {
				this.updateHoverReadout(coords.fx, coords.fy)
			}

			if (isFinderClusters && this.lastFinderResult) {
				const hit = hitTestFinderClusters(this.lastFinderResult.clusters, coords.fx, coords.fy)
				if (hit !== this.hoveredCluster) {
					this.hoveredCluster = hit
					this.updateFinderHoverReadout()
					this.redrawFinderClustersOverlay()
				}
			}
		}

		const onCanvasPointerLeave = () => {
			if (this.hoveredCluster) {
				this.hoveredCluster = null
				this.updateFinderHoverReadout()
				if (this.subTab === "finder" && this.finderShow === "clusters") {
					this.redrawFinderClustersOverlay()
				}
			}
		}

		const onWindowPointerUp = () => {
			if (this.pixelDragActive) {
				this.pixelDragActive = false
				this.pixelDragMutated = false
				this.pixelDragUndoAnchor = null
			}
		}

		const onWindowKeyDown = (e: KeyboardEvent) => {
			if (!this.opts.isTabActive() || this.opts.is2DView?.()) return
			if (isTypingTarget(e.target)) return

			const isMod = (e.ctrlKey || e.metaKey) && !e.altKey
			const key = e.key.toLowerCase()

			// Ctrl+Z / Cmd+Z -> Undo
			if (isMod && !e.shiftKey && key === "z") {
				if (this.subTab === "color") {
					e.preventDefault()
					e.stopImmediatePropagation()
					this.performUndo()
				}
				return
			}

			// Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y -> Redo
			if (isMod && ((e.shiftKey && key === "z") || (!e.shiftKey && key === "y"))) {
				if (this.subTab === "color") {
					e.preventDefault()
					e.stopImmediatePropagation()
					this.performRedo()
				}
				return
			}

			// Delete / Backspace -> remove all selected picked colors or groups
			if (
				(e.key === "Delete" || e.key === "Backspace") &&
				this.subTab === "color" &&
				this.selectedEntries.size > 0
			) {
				e.preventDefault()
				e.stopImmediatePropagation()
				this.deleteSelectedEntries()
				return
			}

			// Non-modifier / Shift-only ACA shortcuts (avoiding WASD / QE / C / Space / Ctrl camera keys)
			if (e.ctrlKey || e.metaKey || e.altKey) return

			// 1..8 -> select slot; Shift+1..8 -> toggle multi-highlight on slot
			const digitMatch = /^Digit([1-8])$/.exec(e.code)
			if (digitMatch && this.subTab === "color") {
				const slotIdx = Number(digitMatch[1]) - 1
				if (slotIdx < this.session.slots.length) {
					e.preventDefault()
					e.stopImmediatePropagation()
					if (e.shiftKey) {
						this.toggleSlotHighlight(slotIdx)
					} else if (this.session.activeIndex !== slotIdx) {
						this.cancelPendingFieldDebounce()
						this.session.selectSlot(slotIdx)
						this.selectedEntries.clear()
						this.syncAllUi()
						this.renderActiveOverlay()
						if (this.debugColorOn) this.scheduleMetricsUpdate()
					}
				}
				return
			}

			if (e.shiftKey) return

			if (key === "h" && this.subTab === "color") {
				e.preventDefault()
				e.stopImmediatePropagation()
				this.setDebugColor(!this.debugColorOn)
				return
			}

			if (key === "f") {
				e.preventDefault()
				e.stopImmediatePropagation()
				this.setLiveMode(!this.liveModeOn)
				return
			}

			if (key === "p" && this.subTab === "color") {
				e.preventDefault()
				e.stopImmediatePropagation()
				this.opts.setAcaPickMode(this.opts.isAcaPixelMode() ? "none" : "pixel")
			}
		}

		canvas.addEventListener("pointerdown", onCanvasPointerDown, { capture: true })
		canvas.addEventListener("pointermove", onCanvasPointerMove)
		canvas.addEventListener("pointerleave", onCanvasPointerLeave)
		window.addEventListener("pointerup", onWindowPointerUp)
		window.addEventListener("keydown", onWindowKeyDown, { capture: true })

		this.cleanupFns.push(() => {
			canvas.removeEventListener("pointerdown", onCanvasPointerDown, { capture: true })
			canvas.removeEventListener("pointermove", onCanvasPointerMove)
			canvas.removeEventListener("pointerleave", onCanvasPointerLeave)
			window.removeEventListener("pointerup", onWindowPointerUp)
			window.removeEventListener("keydown", onWindowKeyDown, { capture: true })
		})
	}

	private bindWheelStep(
		input: HTMLInputElement,
		step: number,
		shiftStep: number,
		min: number,
		getMax: () => number,
		onApplied: (val: number) => void,
		targetEl: HTMLElement = input
	): void {
		const hint = `Scroll: ±${step} · Shift+Scroll: ±${shiftStep} · Type exact value`
		input.title = hint
		if (targetEl !== input) targetEl.title = hint
		targetEl.addEventListener(
			"wheel",
			(e) => {
				if (input.disabled) return
				e.preventDefault()
				e.stopPropagation()
				const dir = e.deltaY < 0 ? 1 : -1
				const delta = (e.shiftKey ? shiftStep : step) * dir
				const cur = Number(input.value)
				const base = Number.isFinite(cur) ? cur : 0
				const raw = Math.max(min, Math.min(getMax(), base + delta))
				const next = step < 1 ? Number(raw.toFixed(2)) : Math.round(raw)
				if (next === base && input.value !== "") return
				input.value = step < 1 ? next.toFixed(2) : String(next)
				onApplied(next)
			},
			{ passive: false }
		)
	}

	// ---- Clean Frame & Ultra-Fast 60 FPS Loupe ----

	private captureCleanFrame(): CleanScenePixels | null {
		const frame = this.opts.viewer.readCleanScenePixels()
		if (frame.width === 0 || frame.height === 0) return null
		this.cachedFrame = frame
		this.frameDirty = false
		return frame
	}

	private ensureCleanFrame(force: boolean): CleanScenePixels | null {
		if (force || !this.cachedFrame || this.frameDirty) {
			return this.captureCleanFrame()
		}
		return this.cachedFrame
	}

	private getFrameDimensions(): { width: number; height: number } | null {
		if (
			!this.liveModeOn &&
			this.cachedFrame &&
			this.cachedFrame.width > 0 &&
			this.cachedFrame.height > 0
		) {
			return { width: this.cachedFrame.width, height: this.cachedFrame.height }
		}
		const cam = this.opts.viewer.getCameraState()
		if (cam.width > 0 && cam.height > 0) {
			return { width: cam.width, height: cam.height }
		}
		return null
	}

	private cssToFrameCoords(px: number, py: number): { fx: number; fy: number } | null {
		const dims = this.getFrameDimensions()
		if (!dims) return null
		const rect = this.opts.canvasEl.getBoundingClientRect()
		if (rect.width <= 0 || rect.height <= 0) return null
		const fx = Math.max(0, Math.min(dims.width - 1, Math.round((px / rect.width) * dims.width)))
		const fy = Math.max(0, Math.min(dims.height - 1, Math.round((py / rect.height) * dims.height)))
		return { fx, fy }
	}

	private drawEmptyLoupe(): void {
		const ctx = this.loupeCtx
		if (!ctx) return
		ctx.fillStyle = "#12131f"
		ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE)
		this.drawLoupeCrosshair(ctx)
	}

	private drawLoupeCrosshair(ctx: CanvasRenderingContext2D): void {
		const x0 = Math.floor((LOUPE_HALF * LOUPE_SIZE) / LOUPE_CELLS)
		const y0 = Math.floor((LOUPE_HALF * LOUPE_SIZE) / LOUPE_CELLS)
		const x1 = Math.floor(((LOUPE_HALF + 1) * LOUPE_SIZE) / LOUPE_CELLS)
		const y1 = Math.floor(((LOUPE_HALF + 1) * LOUPE_SIZE) / LOUPE_CELLS)
		const w = x1 - x0
		const h = y1 - y0

		ctx.strokeStyle = "#000000"
		ctx.lineWidth = 1
		ctx.strokeRect(x0 - 0.5, y0 - 0.5, w + 1, h + 1)
		ctx.strokeStyle = "#ffffff"
		ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1)
	}

	private updateHoverReadoutFromLastPos(): void {
		if (this.lastHoverFrameX >= 0 && this.lastHoverFrameY >= 0) {
			this.updateHoverReadout(this.lastHoverFrameX, this.lastHoverFrameY)
		}
	}

	private updateHoverReadout(fx: number, fy: number): void {
		const ctx = this.loupeCtx
		if (!ctx) return

		let rgba: Uint8ClampedArray
		let bufW: number
		let bufH: number
		let originX: number
		let originY: number

		if (this.liveModeOn) {
			// Ultra-fast 11x11 GPU patch readback (~0.02ms)
			const reqX = fx - LOUPE_HALF
			const reqY = fy - LOUPE_HALF
			const patch = this.opts.viewer.readScenePatch(reqX, reqY, LOUPE_CELLS, LOUPE_CELLS)
			if (patch.width === 0 || patch.height === 0) return
			rgba = patch.rgba
			bufW = patch.width
			bufH = patch.height
			originX = Math.max(0, reqX)
			originY = Math.max(0, reqY)
		} else {
			const frame = this.cachedFrame
			if (!frame || frame.width === 0 || frame.height === 0) return
			rgba = frame.rgba
			bufW = frame.width
			bufH = frame.height
			originX = 0
			originY = 0
		}

		ctx.fillStyle = "#0b0c14"
		ctx.fillRect(0, 0, LOUPE_SIZE, LOUPE_SIZE)

		for (let dy = -LOUPE_HALF; dy <= LOUPE_HALF; dy++) {
			const sy = fy + dy - originY
			if (sy < 0 || sy >= bufH) continue
			const cellY = dy + LOUPE_HALF
			const py0 = Math.floor((cellY * LOUPE_SIZE) / LOUPE_CELLS)
			const py1 = Math.floor(((cellY + 1) * LOUPE_SIZE) / LOUPE_CELLS)
			for (let dx = -LOUPE_HALF; dx <= LOUPE_HALF; dx++) {
				const sx = fx + dx - originX
				if (sx < 0 || sx >= bufW) continue
				const off = (sy * bufW + sx) * 4
				const cellX = dx + LOUPE_HALF
				const px0 = Math.floor((cellX * LOUPE_SIZE) / LOUPE_CELLS)
				const px1 = Math.floor(((cellX + 1) * LOUPE_SIZE) / LOUPE_CELLS)
				ctx.fillStyle = `rgb(${rgba[off]},${rgba[off + 1]},${rgba[off + 2]})`
				ctx.fillRect(px0, py0, px1 - px0, py1 - py0)
			}
		}

		this.drawLoupeCrosshair(ctx)

		const cx = fx - originX
		const cy = fy - originY
		if (cx < 0 || cx >= bufW || cy < 0 || cy >= bufH) return
		const cOff = (cy * bufW + cx) * 4
		const r = rgba[cOff]
		const g = rgba[cOff + 1]
		const b = rgba[cOff + 2]
		const bgr = rgbToBgr(r, g, b)

		this.hoverSwatchEl.style.backgroundColor = bgrToCssHex(bgr)
		this.hoverColorEl.textContent = `${bgr} (${bgrToCssHex(bgr)})`
		this.hoverColorEl.title = `$${bgr.toString(16).toUpperCase().padStart(6, "0")} · ${bgrToCssHex(bgr)}`
		this.hoverPosEl.textContent = `${fx}, ${fy}`
	}

	// ---- Pixel Sampling ----

	private maybeAutoEnableDebug(wasSlotEmpty: boolean): void {
		if (wasSlotEmpty && !this.debugColorOn) {
			this.debugColorOn = true
			this.syncDebugBtnUi()
			this.opts.onDebugStateChanged?.(this.isDebugColorActive())
		}
	}

	private samplePixelAtCss(px: number, py: number, removeMode: boolean): void {
		const coords = this.cssToFrameCoords(px, py)
		if (!coords) return

		this.lastHoverFrameX = coords.fx
		this.lastHoverFrameY = coords.fy

		let r: number
		let g: number
		let b: number

		if (this.liveModeOn) {
			const patch = this.opts.viewer.readScenePatch(coords.fx, coords.fy, 1, 1)
			if (patch.width === 0 || patch.height === 0) return
			r = patch.rgba[0]
			g = patch.rgba[1]
			b = patch.rgba[2]
			this.updateHoverReadout(coords.fx, coords.fy)
		} else {
			const frame = this.cachedFrame
			if (!frame || frame.width === 0 || frame.height === 0) return
			const off = (coords.fy * frame.width + coords.fx) * 4
			r = frame.rgba[off]
			g = frame.rgba[off + 1]
			b = frame.rgba[off + 2]
			this.updateHoverReadout(coords.fx, coords.fy)
		}

		const bgr = rgbToBgr(r, g, b)
		const slot = this.session.getActiveSlot()
		const wasEmpty = slot.entries.length === 0 && slot.manualOverride === null

		let changed = false
		if (removeMode) {
			changed = this.session.removeColors([bgr]) > 0
		} else {
			changed = this.session.addSingleColor(bgr)
		}

		if (!changed) return

		// Collapse all pixels added/removed in one drag gesture into a single Undo step
		if (this.pixelDragActive) {
			if (!this.pixelDragMutated) {
				this.pixelDragMutated = true
				this.pixelDragUndoAnchor = slot.undoStack.slice()
			} else if (this.pixelDragUndoAnchor) {
				slot.undoStack = this.pixelDragUndoAnchor.slice()
			}
		}

		if (!removeMode) {
			this.maybeAutoEnableDebug(wasEmpty)
		}

		this.selectedEntries.clear()
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) {
			this.scheduleMetricsUpdate()
		}
	}

	private updateHintBanner(): void {
		if (!this.hintBannerEl) return
		const slot = this.session.getActiveSlot()
		const isEmpty = slot.entries.length === 0 && slot.manualOverride === null
		this.hintBannerEl.style.display = isEmpty ? "block" : "none"
	}

	private cancelPendingFieldDebounce(): void {
		if (this.fieldDebounceTimer !== null) {
			clearTimeout(this.fieldDebounceTimer)
			this.fieldDebounceTimer = null
		}
	}

	private notifySpecsIfChanged(): void {
		if (!this.opts.onSpecsChanged) return
		const specs = this.getSyncableSpecs()
		const key = specs.map((s) => formatAcaCode(s)).join("|")
		if (key === this.lastNotifiedSpecsKey) return
		this.lastNotifiedSpecsKey = key
		this.opts.onSpecsChanged(
			specs.map((s) => acaSpecToEntityColor(s)),
			specs
		)
	}

	getSyncableSpecs(): AcaColorResult[] {
		const specs = this.session.getFinderSpecs()
		if (specs.length > 0) return specs
		const activeSpec = this.session.getEffectiveSpec()
		return activeSpec ? [activeSpec] : []
	}

	// ---- Slot, Entry & Field Sync ----

	private syncAllUi(): void {
		this.syncDebugBtnUi()
		this.updateHintBanner()
		this.renderSlotsStrip()
		this.renderFormulaBar()
		this.renderPickedList()
		this.syncParameterFieldsFromSlot()
		this.updateActionButtonsState()
		this.renderFinderChecklist()
		this.notifySpecsIfChanged()
	}

	private toggleSlotHighlight(slotIdx: number, explicitChecked?: boolean): void {
		if (slotIdx < 0 || slotIdx >= this.session.slots.length) return
		if (this.session.slots.length <= 1) return

		if (this.highlightMode !== "multi") {
			// Smoothly transition Active -> Multi: preserve currently active slot checked, then toggle target
			const activeIdx = this.session.activeIndex
			for (let j = 0; j < this.session.slots.length; j++) {
				this.session.setSlotHighlightChecked(j === activeIdx, j)
			}
			const nextVal = explicitChecked ?? !(slotIdx === activeIdx)
			this.session.setSlotHighlightChecked(nextVal, slotIdx)
			this.highlightMode = "multi"
		} else {
			const nextVal = explicitChecked ?? !this.session.slots[slotIdx].highlightChecked
			this.session.setSlotHighlightChecked(nextVal, slotIdx)
		}

		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) this.scheduleMetricsUpdate()
	}

	private renderSlotsStrip(): void {
		if (!this.slotsStripEl) return
		this.slotsStripEl.innerHTML = ""

		const slots = this.session.slots
		const canRemove = slots.length > 1
		const showHighlightChecks = slots.length > 1

		for (let i = 0; i < slots.length; i++) {
			const slot = slots[i]
			const spec = this.session.getEffectiveSpec(i)
			const count = slot.entries.reduce(
				(acc, e) => acc + (e.kind === "single" ? 1 : e.colors.length),
				0
			)
			const fromDump = this.session.isSlotFromDump(i)
			const isActive = i === this.session.activeIndex
			const isHighlighted =
				this.highlightMode === "multi" ? slot.highlightChecked && spec !== null : isActive

			const pill = this.el("div", "v3d-aca-slot-tab")
			pill.tabIndex = 0
			pill.setAttribute("role", "tab")
			pill.setAttribute("aria-selected", isActive ? "true" : "false")
			pill.classList.toggle("is-active", isActive)
			pill.classList.toggle("is-from-dump", fromDump)
			pill.classList.toggle("is-highlighted", this.highlightMode === "multi" && isHighlighted)

			const titleParts = [formatSlotLabel(i, count)]
			if (fromDump) titleParts.push("from cache dump")
			if (showHighlightChecks) titleParts.push("Ctrl+Click to toggle highlight")
			if (canRemove) titleParts.push("right-click to remove")
			pill.title = titleParts.join(" · ")

			if (showHighlightChecks) {
				const cb = document.createElement("input")
				cb.type = "checkbox"
				cb.className = "v3d-aca-slot-cb"
				cb.checked = this.highlightMode === "multi" ? slot.highlightChecked : isActive
				cb.title = "Include this color slot in Highlight Matches (Ctrl+Click pill or Shift+1–8)"
				cb.setAttribute("aria-label", `Highlight Color ${i + 1}`)
				cb.addEventListener("click", (e) => e.stopPropagation())
				cb.addEventListener("change", (e) => {
					e.stopPropagation()
					this.toggleSlotHighlight(i, cb.checked)
				})
				pill.appendChild(cb)
			}

			const dot = this.el("span", "v3d-aca-slot-dot")
			if (spec) {
				dot.style.backgroundColor = bgrToCssHex(spec.color)
			} else {
				dot.classList.add("is-empty")
			}

			const lbl = document.createElement("span")
			lbl.textContent = formatSlotLabel(i, count)

			pill.append(dot, lbl)

			if (fromDump) {
				const dumpMark = this.el("span", "v3d-aca-dump-mark")
				dumpMark.title = "Loaded from cache dump"
				dumpMark.setAttribute("aria-label", "Loaded from cache dump")
				dumpMark.innerHTML =
					'<svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="3.5" rx="5.5" ry="2"/><path d="M2.5 3.5v9c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2v-9"/><path d="M2.5 8c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2"/></svg>'
				pill.appendChild(dumpMark)
			}

			pill.addEventListener("click", (e) => {
				if ((e.ctrlKey || e.metaKey) && showHighlightChecks) {
					e.preventDefault()
					this.toggleSlotHighlight(i)
					return
				}
				if (this.session.activeIndex !== i) {
					this.cancelPendingFieldDebounce()
					this.session.selectSlot(i)
					this.selectedEntries.clear()
					this.syncAllUi()
					this.renderActiveOverlay()
					if (this.debugColorOn) this.scheduleMetricsUpdate()
				}
			})

			pill.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault()
					if ((e.ctrlKey || e.metaKey || e.shiftKey) && showHighlightChecks) {
						this.toggleSlotHighlight(i)
					} else if (this.session.activeIndex !== i) {
						this.cancelPendingFieldDebounce()
						this.session.selectSlot(i)
						this.selectedEntries.clear()
						this.syncAllUi()
						this.renderActiveOverlay()
						if (this.debugColorOn) this.scheduleMetricsUpdate()
					}
				}
			})

			pill.addEventListener("contextmenu", (e) => {
				e.preventDefault()
				this.cancelPendingFieldDebounce()
				if (this.session.removeSlot(i, true)) {
					if (this.session.slots.length <= 1) this.highlightMode = "active"
					this.selectedEntries.clear()
					this.syncAllUi()
					this.renderActiveOverlay()
					if (this.debugColorOn) this.scheduleMetricsUpdate()
				}
			})

			if (canRemove) {
				const close = this.el("button", "v3d-aca-slot-rm") as HTMLButtonElement
				close.type = "button"
				close.textContent = "×"
				close.title = `Remove Color ${i + 1}`
				close.setAttribute("aria-label", `Remove Color ${i + 1}`)
				close.addEventListener("click", (e) => {
					e.stopPropagation()
					this.cancelPendingFieldDebounce()
					if (this.session.removeSlot(i, true)) {
						if (this.session.slots.length <= 1) this.highlightMode = "active"
						this.selectedEntries.clear()
						this.syncAllUi()
						this.renderActiveOverlay()
						if (this.debugColorOn) this.scheduleMetricsUpdate()
					}
				})
				pill.appendChild(close)
			}

			this.slotsStripEl.appendChild(pill)
		}

		if (slots.length < MAX_ACA_SLOTS) {
			const addBtn = this.el("button", "v3d-aca-slot-add") as HTMLButtonElement
			addBtn.type = "button"
			addBtn.textContent = "+ Add"
			addBtn.title = "Add color slot (up to 8)"
			addBtn.addEventListener("click", () => {
				this.cancelPendingFieldDebounce()
				const defaultFormula: AcaFormula = this.target === "1400" ? "CTS2" : "HSL"
				this.session.addSlot(defaultFormula)
				this.selectedEntries.clear()
				this.syncAllUi()
				this.renderActiveOverlay()
			})
			this.slotsStripEl.appendChild(addBtn)
		}
	}

	private renderFormulaBar(): void {
		if (!this.formulaBarEl) return
		this.formulaBarEl.innerHTML = ""
		const formulas: readonly AcaFormula[] =
			this.target === "1400" ? SIMBA_1400_FORMULAS : SIMBA_2000_SPACES
		const activeFormula = this.session.getActiveSlot().formula

		const seg = this.el("div", "v3d-seg v3d-aca-formula-seg")
		for (const f of formulas) {
			const btn = this.el("button", "v3d-seg-btn") as HTMLButtonElement
			btn.type = "button"
			btn.textContent = f === "CTS0" ? "CTS 0" : f === "CTS1" ? "CTS 1" : f === "CTS2" ? "CTS 2" : f
			btn.classList.toggle("is-active", f === activeFormula)
			btn.addEventListener("click", () => {
				this.session.setSlotFormula(f)
				this.syncAllUi()
				this.renderActiveOverlay()
				if (this.debugColorOn) this.scheduleMetricsUpdate()
			})
			seg.appendChild(btn)
		}
		this.formulaBarEl.appendChild(seg)
	}

	private chipKey(entryIdx: number, subIdx?: number): string {
		return subIdx === undefined ? `${entryIdx}` : `${entryIdx}:${subIdx}`
	}

	private renderPickedList(): void {
		if (!this.pickedListEl) return
		this.pickedListEl.innerHTML = ""
		const slot = this.session.getActiveSlot()

		if (slot.entries.length === 0) {
			if (slot.manualOverride !== null) {
				this.pickedListEl.style.display = ""
				const empty = this.el("div", "v3d-meta v3d-aca-empty")
				empty.textContent = "Manual formula active · pick pixels to add."
				this.pickedListEl.appendChild(empty)
			} else {
				this.pickedListEl.style.display = "none"
			}
			return
		}

		this.pickedListEl.style.display = ""
		slot.entries.forEach((entry, entryIdx) => {
			if (entry.kind === "single") {
				const key = this.chipKey(entryIdx)
				const chip = this.el("div", "v3d-aca-chip")
				const isSelected = this.selectedEntries.has(key)
				chip.tabIndex = 0
				chip.setAttribute("role", "button")
				chip.setAttribute("aria-pressed", isSelected ? "true" : "false")
				chip.classList.toggle("is-selected", isSelected)
				const hex = bgrToCssHex(entry.color)
				chip.title = `${entry.color} (${hex}) · Click to highlight · Ctrl+Click multi-select · Del to remove`

				const sw = this.el("span", "v3d-swatch v3d-swatch-xs")
				sw.style.backgroundColor = hex

				const lbl = this.el("span", "v3d-aca-chip-label")
				lbl.textContent = hex

				const del = this.el("button", "v3d-aca-chip-del") as HTMLButtonElement
				del.type = "button"
				del.textContent = "×"
				del.title = "Remove color"
				del.setAttribute("aria-label", `Remove ${hex}`)
				del.addEventListener("click", (e) => {
					e.stopPropagation()
					this.session.removeColors([entry.color])
					this.selectedEntries.clear()
					this.syncAllUi()
					this.renderActiveOverlay()
					if (this.debugColorOn) this.scheduleMetricsUpdate()
				})

				chip.addEventListener("click", (e) => {
					this.toggleEntrySelection(entryIdx, undefined, e.ctrlKey || e.metaKey)
				})
				chip.addEventListener("keydown", (e) => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault()
						this.toggleEntrySelection(entryIdx, undefined, e.ctrlKey || e.metaKey)
					}
				})

				chip.append(sw, lbl, del)
				this.pickedListEl.appendChild(chip)
			} else {
				const key = this.chipKey(entryIdx)
				const chip = this.el("div", "v3d-aca-chip is-group")
				const isSelected = this.selectedEntries.has(key)
				chip.tabIndex = 0
				chip.setAttribute("role", "button")
				chip.setAttribute("aria-pressed", isSelected ? "true" : "false")
				chip.classList.toggle("is-selected", isSelected)
				const checkedCount = entry.colors.filter((c) => c.checked).length
				const groupLabel = entry.name === "Dump Lit" ? "Dump" : entry.name
				const countLabel =
					checkedCount < entry.colors.length
						? `${checkedCount}/${entry.colors.length}`
						: `${entry.colors.length}`
				chip.title = `${groupLabel} (${countLabel} colors) · Click to highlight · Ctrl+Click multi-select`

				const expBtn = this.el("button", "v3d-aca-chip-exp") as HTMLButtonElement
				expBtn.type = "button"
				expBtn.textContent = entry.expanded ? "▾" : "▸"
				expBtn.title = entry.expanded ? "Collapse colors" : "Expand to inspect or remove individual colors"
				expBtn.setAttribute("aria-expanded", entry.expanded ? "true" : "false")
				expBtn.setAttribute("aria-label", `${entry.expanded ? "Collapse" : "Expand"} ${groupLabel}`)
				expBtn.addEventListener("click", (e) => {
					e.stopPropagation()
					this.session.toggleGroupExpanded(entryIdx)
					this.renderPickedList()
				})

				const sw = this.el("span", "v3d-swatch v3d-swatch-xs is-striped")
				sw.style.background = buildGroupStripeCss(entry)

				const lbl = this.el("span", "v3d-aca-chip-label")
				lbl.textContent = `${groupLabel} (${countLabel})`

				const del = this.el("button", "v3d-aca-chip-del") as HTMLButtonElement
				del.type = "button"
				del.textContent = "×"
				del.title = "Remove group"
				del.setAttribute("aria-label", `Remove ${groupLabel}`)
				del.addEventListener("click", (e) => {
					e.stopPropagation()
					this.session.removeColors(entry.colors.map((c) => c.color))
					this.selectedEntries.clear()
					this.syncAllUi()
					this.renderActiveOverlay()
					if (this.debugColorOn) this.scheduleMetricsUpdate()
				})

				chip.addEventListener("click", (e) => {
					this.toggleEntrySelection(entryIdx, undefined, e.ctrlKey || e.metaKey)
				})
				chip.addEventListener("keydown", (e) => {
					if (e.key === "Enter" || e.key === " ") {
						e.preventDefault()
						this.toggleEntrySelection(entryIdx, undefined, e.ctrlKey || e.metaKey)
					}
				})

				chip.append(expBtn, sw, lbl, del)
				this.pickedListEl.appendChild(chip)

				if (entry.expanded) {
					const tray = this.el("div", "v3d-aca-group-children")
					entry.colors.forEach((sub, subIdx) => {
						const subKey = this.chipKey(entryIdx, subIdx)
						const subChip = this.el("div", "v3d-aca-chip v3d-aca-chip-sub")
						const subSel = this.selectedEntries.has(subKey)
						subChip.tabIndex = 0
						subChip.setAttribute("role", "button")
						subChip.setAttribute("aria-pressed", subSel ? "true" : "false")
						subChip.classList.toggle("is-selected", subSel)
						subChip.classList.toggle("is-unchecked", !sub.checked)
						const hex = bgrToCssHex(sub.color)
						subChip.title = `${sub.color} (${hex}) · Click to highlight · Ctrl+Click multi-select`

						const subCb = document.createElement("input")
						subCb.type = "checkbox"
						subCb.className = "v3d-aca-sub-cb"
						subCb.checked = sub.checked
						subCb.title = "Include this color in the fitted formula"
						subCb.setAttribute("aria-label", `Include ${hex}`)
						subCb.addEventListener("click", (e) => e.stopPropagation())
						subCb.addEventListener("change", (e) => {
							e.stopPropagation()
							this.session.toggleEntryChecked(entryIdx, subIdx)
							this.syncAllUi()
							this.renderActiveOverlay()
							if (this.debugColorOn) this.scheduleMetricsUpdate()
						})

						const subSw = this.el("span", "v3d-swatch v3d-swatch-xs")
						subSw.style.backgroundColor = hex

						const subLbl = this.el("span", "v3d-aca-chip-label")
						subLbl.textContent = hex

						const subDel = this.el("button", "v3d-aca-chip-del") as HTMLButtonElement
						subDel.type = "button"
						subDel.textContent = "×"
						subDel.title = "Remove color from group"
						subDel.setAttribute("aria-label", `Remove ${hex}`)
						subDel.addEventListener("click", (e) => {
							e.stopPropagation()
							this.session.removeColors([sub.color])
							this.selectedEntries.clear()
							this.syncAllUi()
							this.renderActiveOverlay()
							if (this.debugColorOn) this.scheduleMetricsUpdate()
						})

						subChip.addEventListener("click", (e) => {
							this.toggleEntrySelection(entryIdx, subIdx, e.ctrlKey || e.metaKey)
						})
						subChip.addEventListener("keydown", (e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault()
								this.toggleEntrySelection(entryIdx, subIdx, e.ctrlKey || e.metaKey)
							}
						})

						subChip.append(subCb, subSw, subLbl, subDel)
						tray.appendChild(subChip)
					})
					this.pickedListEl.appendChild(tray)
				}
			}
		})
	}

	private toggleEntrySelection(entryIdx: number, subIdx?: number, multi = false): void {
		const key = this.chipKey(entryIdx, subIdx)
		if (multi) {
			if (this.selectedEntries.has(key)) {
				this.selectedEntries.delete(key)
			} else {
				this.selectedEntries.add(key)
			}
		} else if (this.selectedEntries.size === 1 && this.selectedEntries.has(key)) {
			this.selectedEntries.clear()
		} else {
			this.selectedEntries.clear()
			this.selectedEntries.add(key)
		}
		this.renderPickedList()
		this.renderActiveOverlay()
	}

	private deleteSelectedEntries(): void {
		if (this.selectedEntries.size === 0) return
		const slot = this.session.getActiveSlot()
		const toRemove: number[] = []
		for (const key of this.selectedEntries) {
			const [eStr, sStr] = key.split(":")
			const entry = slot.entries[Number(eStr)]
			if (!entry) continue
			if (entry.kind === "single") {
				toRemove.push(entry.color)
			} else if (sStr !== undefined) {
				const sub = entry.colors[Number(sStr)]
				if (sub) toRemove.push(sub.color)
			} else {
				for (const sub of entry.colors) toRemove.push(sub.color)
			}
		}
		this.selectedEntries.clear()
		if (toRemove.length > 0) {
			this.session.removeColors(toRemove)
		}
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) this.scheduleMetricsUpdate()
	}

	private syncParameterFieldsFromSlot(): void {
		const slot = this.session.getActiveSlot()
		const spec = this.session.getEffectiveSpec()
		const is1400 = this.target === "1400"

		// Show only applicable modifier inputs
		if (is1400) {
			const isCts2 = slot.formula === "CTS2"
			this.modsGridEl.style.display = isCts2 ? "" : "none"
			this.modLabels[0].textContent = "Hue"
			this.modLabels[1].textContent = "Sat"
			this.modFieldWraps[0].style.display = ""
			this.modFieldWraps[1].style.display = ""
			this.modFieldWraps[2].style.display = "none"
			this.modInputs[0].disabled = !isCts2
			this.modInputs[1].disabled = !isCts2
		} else {
			this.modsGridEl.style.display = ""
			this.modLabels[0].textContent = "M0"
			this.modLabels[1].textContent = "M1"
			this.modLabels[2].textContent = "M2"
			for (let i = 0; i < 3; i++) {
				this.modFieldWraps[i].style.display = ""
				this.modInputs[i].disabled = false
			}
		}

		const highlightedSpecs = this.getColorDebugSpecs()

		const setIfUnfocused = (inp: HTMLInputElement, val: string) => {
			if (document.activeElement !== inp) {
				inp.value = val
			}
		}

		if (!spec) {
			this.colorSwatchEl.style.backgroundColor = "transparent"
			setIfUnfocused(this.colorInputEl, "")
			setIfUnfocused(this.tolInputEl, "")
			const defs = defaultModsForFormula(slot.formula)
			setIfUnfocused(this.modInputs[0], defs[0].toFixed(2))
			setIfUnfocused(this.modInputs[1], defs[1].toFixed(2))
			setIfUnfocused(this.modInputs[2], defs[2].toFixed(2))
		} else {
			this.colorSwatchEl.style.backgroundColor = bgrToCssHex(spec.color)
			setIfUnfocused(this.colorInputEl, String(spec.color))
			setIfUnfocused(
				this.tolInputEl,
				is1400 ? String(Math.round(spec.tolerance)) : spec.tolerance.toFixed(2)
			)
			setIfUnfocused(this.modInputs[0], spec.mods[0].toFixed(2))
			setIfUnfocused(this.modInputs[1], spec.mods[1].toFixed(2))
			setIfUnfocused(this.modInputs[2], spec.mods[2].toFixed(2))
		}

		if (highlightedSpecs.length === 0) {
			this.codePreviewEl.textContent = "Pick or paste a color..."
			this.codePreviewEl.title = ""
		} else if (highlightedSpecs.length === 1) {
			const code = formatAcaCode(highlightedSpecs[0])
			this.codePreviewEl.textContent = code
			this.codePreviewEl.title = code
		} else {
			const joined = `[${highlightedSpecs.map((s) => formatAcaCode(s)).join(", ")}]`
			this.codePreviewEl.textContent = `${highlightedSpecs.length} colors · ${joined}`
			this.codePreviewEl.title = joined
		}
	}

	private scheduleManualFieldApply(): void {
		if (this.fieldDebounceTimer !== null) {
			clearTimeout(this.fieldDebounceTimer)
		}
		this.fieldDebounceTimer = setTimeout(() => {
			this.fieldDebounceTimer = null
			this.applyManualFieldsNow()
		}, FIELD_DEBOUNCE_MS)
	}

	private applyManualFieldsNow(): void {
		const color = parseColorInput(this.colorInputEl.value)
		if (color === null) return
		const slot = this.session.getActiveSlot()
		const rawTol = Number(this.tolInputEl.value)
		const tol = Number.isFinite(rawTol) ? Math.max(0, rawTol) : 0
		const m0 = Number(this.modInputs[0].value)
		const m1 = Number(this.modInputs[1].value)
		const m2 = Number(this.modInputs[2].value)
		const defMods = defaultModsForFormula(slot.formula)

		const mods: [number, number, number] =
			slot.formula === "CTS2"
				? [
						Number.isFinite(m0) ? Math.max(0, m0) : defMods[0],
						Number.isFinite(m1) ? Math.max(0, m1) : defMods[1],
						0
					]
				: slot.formula === "CTS0" || slot.formula === "CTS1"
					? [0, 0, 0]
					: [
							Number.isFinite(m0) ? Math.max(0, m0) : defMods[0],
							Number.isFinite(m1) ? Math.max(0, m1) : defMods[1],
							Number.isFinite(m2) ? Math.max(0, m2) : defMods[2]
						]

		const nextSpec: AcaColorResult = {
			formula: slot.formula,
			color,
			tolerance: this.target === "1400" ? Math.round(tol) : Number(tol.toFixed(2)),
			mods
		}
		this.session.setManualSpec(nextSpec, undefined, true)
		this.colorSwatchEl.style.backgroundColor = bgrToCssHex(color)
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) {
			this.scheduleMetricsUpdate()
		}
	}

	private updateActionButtonsState(): void {
		const slot = this.session.getActiveSlot()
		if (this.undoBtn) {
			this.undoBtn.disabled = !this.session.canUndo()
		}
		if (this.redoBtn) {
			this.redoBtn.disabled = !this.session.canRedo()
		}
		if (this.clearBtn) {
			this.clearBtn.disabled = slot.entries.length === 0 && slot.manualOverride === null
		}
		if (this.selectAllBtn) {
			const showSelectAll = this.session.slots.length > 1
			this.selectAllBtn.style.display = showSelectAll ? "" : "none"
			if (showSelectAll) {
				const populatedIndices: number[] = []
				for (let i = 0; i < this.session.slots.length; i++) {
					if (this.session.getEffectiveSpec(i) !== null) populatedIndices.push(i)
				}
				const allChecked =
					this.highlightMode === "multi" &&
					populatedIndices.length > 0 &&
					populatedIndices.every((i) => this.session.slots[i].highlightChecked)
				this.selectAllBtn.textContent = allChecked ? "Deselect All" : "Select All"
				this.selectAllBtn.disabled = populatedIndices.length === 0
			}
		}
		if (this.clearAllBtn) {
			const hasAnything =
				this.session.slots.length > 1 ||
				this.session.slots.some((s) => s.entries.length > 0 || s.manualOverride !== null)
			this.clearAllBtn.disabled = !hasAnything
		}
		if (this.dumpBtn) {
			const hasColors = this.dumpLitColors.length > 0
			const isLoaded = hasColors && isDumpFullyLoaded(this.session, this.dumpLitColors)
			this.dumpBtn.disabled = !hasColors
			this.dumpBtn.classList.toggle("is-loaded", isLoaded)
			this.dumpBtn.textContent = formatEntityLoadLabel(
				this.dumpEntityName,
				this.dumpLitColors.length,
				isLoaded
			)
			this.dumpBtn.title = !hasColors
				? "Click any object or NPC in 3D first"
				: isLoaded
					? `Unload ${this.dumpEntityName ?? "object"} dump colors (keeps hand-picked slots)`
					: `Load or restore missing dump colors from ${this.dumpEntityName ?? "object"} into color slots`
		}
	}

	// ---- Actions: Undo, Redo, Paste, Dump Lit, Sync, Sweep ----

	private performUndo(): void {
		this.cancelPendingFieldDebounce()
		if (!this.session.undo()) return
		if (this.session.slots.length <= 1) this.highlightMode = "active"
		this.selectedEntries.clear()
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) this.scheduleMetricsUpdate()
	}

	private performRedo(): void {
		this.cancelPendingFieldDebounce()
		if (!this.session.redo()) return
		if (this.session.slots.length <= 1) this.highlightMode = "active"
		this.selectedEntries.clear()
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) this.scheduleMetricsUpdate()
	}

	private async handlePasteFromClipboard(): Promise<void> {
		if (!navigator.clipboard || typeof navigator.clipboard.readText !== "function") {
			this.opts.notify?.("Clipboard read unavailable (paste directly into Color field)")
			return
		}
		try {
			const text = await navigator.clipboard.readText()
			this.applyPastedText(text)
		} catch {
			this.opts.notify?.("Clipboard permission denied (paste directly into Color field)")
		}
	}

	private applyPastedText(text: string): void {
		const parsed = parseAcaPaste(text)
		if (parsed.kind === "empty") {
			this.opts.notify?.("No recognized ACA formula or color list in clipboard")
			return
		}

		const slot = this.session.getActiveSlot()
		const wasEmpty = slot.entries.length === 0 && slot.manualOverride === null

		if (parsed.kind === "specs") {
			this.cancelPendingFieldDebounce()
			const firstIs1400 = isSimba1400Formula(parsed.specs[0].formula)
			const neededTarget: AcaTarget = firstIs1400 ? "1400" : "2000"
			if (neededTarget !== this.target && this.opts.onRequestSimbaTarget) {
				this.opts.onRequestSimbaTarget(neededTarget)
			}
			const toLoad = parsed.specs.slice(0, MAX_ACA_SLOTS)
			this.session.pushSessionUndo()
			const savedUndo = this.session.getActiveSlot().undoStack.slice()

			while (this.session.slots.length > toLoad.length && this.session.slots.length > 1) {
				this.session.removeSlot(this.session.slots.length - 1)
			}
			while (this.session.slots.length < toLoad.length && this.session.slots.length < MAX_ACA_SLOTS) {
				this.session.addSlot(toLoad[this.session.slots.length].formula)
			}
			for (let i = 0; i < toLoad.length; i++) {
				this.session.slots[i].entries = []
				this.session.setManualSpec(toLoad[i], i, false)
				this.session.setSlotHighlightChecked(true, i)
				this.session.setSlotFinderChecked(true, i)
			}
			this.session.selectSlot(0)
			this.session.slots[0].undoStack = savedUndo
			this.session.slots[0].redoStack = []
			if (toLoad.length > 1) this.highlightMode = "multi"
			this.maybeAutoEnableDebug(wasEmpty)
			this.selectedEntries.clear()
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) this.scheduleMetricsUpdate()
			this.opts.notify?.(`Pasted ${toLoad.length} colors into slots`)
			return
		}

		if (parsed.kind === "spec") {
			const specIs1400 = isSimba1400Formula(parsed.spec.formula)
			const neededTarget: AcaTarget = specIs1400 ? "1400" : "2000"
			if (neededTarget !== this.target && this.opts.onRequestSimbaTarget) {
				this.opts.onRequestSimbaTarget(neededTarget)
			}
			this.session.setManualSpec(parsed.spec, undefined, true)
			this.maybeAutoEnableDebug(wasEmpty)
			this.selectedEntries.clear()
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) this.scheduleMetricsUpdate()
			this.opts.notify?.(`Pasted ${formatAcaCode(parsed.spec)}`)
			return
		}

		if (parsed.colors.length === 1) {
			const added = this.session.addSingleColor(parsed.colors[0])
			if (added) this.maybeAutoEnableDebug(wasEmpty)
			this.opts.notify?.(
				added ? `Added color ${parsed.colors[0]}` : `Color ${parsed.colors[0]} already in slot`
			)
		} else {
			const added = this.session.addGroup("Pasted", parsed.colors)
			if (added > 0) this.maybeAutoEnableDebug(wasEmpty)
			this.opts.notify?.(`Pasted ${added} color(s)`)
		}
		this.selectedEntries.clear()
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) this.scheduleMetricsUpdate()
	}

	private toggleEntityDumpLoad(): void {
		if (this.dumpLitColors.length === 0) {
			this.opts.notify?.("No dump lit colors available (click an Object or NPC first)")
			return
		}
		const defaultFormula: AcaFormula = this.target === "1400" ? "CTS2" : "HSL"

		if (isDumpFullyLoaded(this.session, this.dumpLitColors)) {
			const res = unloadDumpFromSession(this.session, this.dumpLitColors, defaultFormula)
			if (this.session.slots.length <= 1) this.highlightMode = "active"
			this.selectedEntries.clear()
			this.syncAllUi()
			this.renderActiveOverlay()
			if (this.debugColorOn) this.scheduleMetricsUpdate(100)
			this.opts.notify?.(
				`Unloaded ${this.dumpEntityName ?? "object"} (${res.removedColors} colors · Ctrl+Z to undo)`
			)
			return
		}

		const res = loadDumpClustersIntoSession(this.session, this.dumpLitColors, defaultFormula, {
			recordUndo: true
		})
		for (let i = 0; i < this.session.slots.length; i++) {
			if (this.session.isSlotFromDump(i)) {
				this.session.setSlotHighlightChecked(true, i)
			}
		}
		if (this.session.slots.length > 1) {
			this.highlightMode = "multi"
		}
		if (!this.debugColorOn && this.getColorDebugSpecs().length > 0) {
			this.debugColorOn = true
			this.syncDebugBtnUi()
			this.opts.onDebugStateChanged?.(this.isDebugColorActive())
		}
		this.selectedEntries.clear()
		this.syncAllUi()
		this.renderActiveOverlay()
		if (this.debugColorOn) this.scheduleMetricsUpdate(100)
		this.opts.notify?.(
			res.loadedSlots > 1
				? `Loaded ${this.dumpEntityName ?? "object"} into ${res.loadedSlots} color slots`
				: res.restoredColors > 0
					? `Restored ${res.restoredColors} ${this.dumpEntityName ?? "object"} dump color(s)`
					: "All dump lit colors are already loaded"
		)
	}

	private syncColorsToEntitySnippet(): void {
		const source = this.getSyncableSpecs()
		if (source.length === 0) {
			this.opts.notify?.("No ACA colors to sync")
			return
		}
		const converted = source.map((s) => acaSpecToEntityColor(s))
		this.opts.onSyncEntityColors(converted, source)
		this.opts.notify?.(`Synced ${converted.length} color(s) to ObjectV2 snippet`)
	}

	private async runFourBrightnessSweep(): Promise<void> {
		if (this.sweeping) return
		const activeSpec = this.session.getEffectiveSpec()
		const specs = activeSpec ? [activeSpec] : this.session.getFinderSpecs()
		if (specs.length === 0) {
			this.opts.notify?.("Add at least one color before running 4-Brightness Sweep")
			return
		}

		this.sweeping = true
		this.sweepBtn.disabled = true
		this.sweepBtn.textContent = "Sweeping..."
		this.sweepTableEl.style.display = ""
		this.sweepTableBody.innerHTML = ""

		const origBrightness = this.opts.viewer.getPreset().brightness
		const entity = this.opts.getActiveEntity()
		const hasCuboid = entity.coordinates.length > 0
		const maskRes = hasCuboid
			? projectCuboidsToScreenMask(
					[entity],
					this.opts.viewer,
					null,
					false,
					this.opts.resolveEntityWorldCenter
				)
			: null
		const matchers = specs.map((s) => compileAcaMatcher(s))

		try {
			for (const opt of BRIGHTNESS_OPTIONS) {
				this.opts.viewer.setPreset({ brightness: opt.value })
				await waitAnimationFrames(2)
				const clean = this.opts.viewer.readCleanScenePixels()
				if (clean.width === 0 || clean.height === 0) continue

				let trueHits = 0
				let falsePositives = 0
				const total = clean.width * clean.height
				const inside =
					maskRes && maskRes.width === clean.width && maskRes.height === clean.height
						? maskRes.insideMask
						: null

				for (let i = 0; i < total; i++) {
					const o = i * 4
					const r = clean.rgba[o]
					const g = clean.rgba[o + 1]
					const b = clean.rgba[o + 2]
					let matched = false
					for (let m = 0; m < matchers.length; m++) {
						if (matchers[m](r, g, b)) {
							matched = true
							break
						}
					}
					if (!matched) continue
					if (!inside || inside[i] === 1) trueHits++
					else falsePositives++
				}

				const denom = trueHits + falsePositives
				const precText = inside
					? `${(denom === 0 ? 0 : (trueHits / denom) * 100).toFixed(1)}%`
					: "-"
				const tr = document.createElement("tr")
				const cells = [
					`${opt.label} (${opt.value.toFixed(1)})`,
					String(trueHits),
					inside ? String(falsePositives) : "-",
					precText
				]
				for (const text of cells) {
					const td = document.createElement("td")
					td.textContent = text
					tr.appendChild(td)
				}
				this.sweepTableBody.appendChild(tr)
			}
		} finally {
			this.opts.viewer.setPreset({ brightness: origBrightness })
			await waitAnimationFrames(1)
			if (!this.liveModeOn) this.captureCleanFrame()
			this.opts.onPresetSynced?.()
			this.opts.onHudSyncNeeded?.()
			this.sweeping = false
			this.sweepBtn.disabled = false
			this.sweepBtn.textContent = "4-Brightness Sweep"
			this.renderActiveOverlay()
		}
	}

	// ---- Lightweight Asynchronous Precision Stats ----

	private setQualityBar(
		visible: boolean,
		text = "",
		tier: "good" | "warn" | "bad" | "neutral" = "neutral",
		title = ""
	): void {
		if (!this.qualityBarEl) return
		this.qualityBarEl.classList.toggle("is-visible", visible)
		this.qualityBarEl.classList.remove("is-good", "is-warn", "is-bad", "is-neutral")
		if (visible) {
			this.qualityBarEl.classList.add(`is-${tier}`)
			this.qualityBarEl.textContent = text
			this.qualityBarEl.title = title
		} else {
			this.qualityBarEl.textContent = ""
			this.qualityBarEl.title = ""
		}
	}

	private clearMetricsReadout(): void {
		if (this.statsTimer !== null) {
			clearTimeout(this.statsTimer)
			this.statsTimer = null
		}
		this.setQualityBar(false)
	}

	private scheduleMetricsUpdate(delayMs = STATS_REFRESH_DEBOUNCE_MS): void {
		if (!this.debugColorOn) {
			this.clearMetricsReadout()
			return
		}
		if (this.statsTimer !== null) {
			clearTimeout(this.statsTimer)
		}
		this.statsTimer = setTimeout(() => {
			this.statsTimer = null
			this.computeMetricsSnapshot()
		}, delayMs)
	}

	private computeMetricsSnapshot(): void {
		if (!this.debugColorOn || !this.opts.isTabActive()) return
		if (this.opts.viewer.isCameraMoving()) return

		const specs = this.getColorDebugSpecs()
		if (specs.length === 0) {
			const summary = formatPrecisionSummary(0, 0, false)
			this.setQualityBar(true, summary.text, summary.tier)
			return
		}

		const frame =
			!this.liveModeOn && this.cachedFrame
				? this.cachedFrame
				: this.opts.viewer.readCleanScenePixels()
		if (!frame || frame.width === 0 || frame.height === 0) return

		const matchers = specs.map((s) => compileAcaMatcher(s))
		const entity = this.opts.getActiveEntity()
		const hasCuboid = entity.coordinates.length > 0
		const maskRes = hasCuboid
			? projectCuboidsToScreenMask(
					[entity],
					this.opts.viewer,
					null,
					false,
					this.opts.resolveEntityWorldCenter
				)
			: null
		const inside =
			maskRes && maskRes.width === frame.width && maskRes.height === frame.height
				? maskRes.insideMask
				: null
		const collar =
			maskRes && maskRes.width === frame.width && maskRes.height === frame.height
				? maskRes.collarMask
				: null

		let trueHits = 0
		let nearbyOutside = 0
		let totalOutside = 0
		let cuboidArea = 0
		const total = frame.width * frame.height
		const rgba = frame.rgba
		for (let i = 0; i < total; i++) {
			const isInside = inside ? inside[i] === 1 : false
			if (isInside) cuboidArea++
			const o = i * 4
			const r = rgba[o]
			const g = rgba[o + 1]
			const b = rgba[o + 2]
			let matched = false
			for (let m = 0; m < matchers.length; m++) {
				if (matchers[m](r, g, b)) {
					matched = true
					break
				}
			}
			if (!matched) continue
			if (!inside || isInside) {
				trueHits++
			} else {
				totalOutside++
				if (collar && collar[i] === 1) nearbyOutside++
			}
		}

		const summary = formatPrecisionSummary(trueHits, nearbyOutside, Boolean(inside), {
			totalOutside,
			cuboidArea,
			local: true
		})
		this.setQualityBar(true, summary.text, summary.tier, summary.title)
	}

	// ---- Finder Sub-tab ----

	private renderFinderChecklist(): void {
		if (!this.finderColorsEl) return
		this.finderColorsEl.innerHTML = ""

		let populated = 0
		for (let i = 0; i < this.session.slots.length; i++) {
			const spec = this.session.getEffectiveSpec(i)
			if (!spec) continue
			populated++

			const row = this.el("label", "v3d-aca-finder-color-row")
			const cb = document.createElement("input")
			cb.type = "checkbox"
			cb.checked = this.session.slots[i].finderChecked
			cb.addEventListener("change", () => {
				this.session.setSlotFinderChecked(cb.checked, i)
				if (this.subTab === "finder" && this.finderShow !== "off") {
					this.renderActiveOverlay()
				}
			})

			const dot = this.el("span", "v3d-aca-slot-dot")
			dot.style.backgroundColor = bgrToCssHex(spec.color)

			const code = this.el("span", "v3d-aca-finder-code")
			code.textContent = `Color ${i + 1} · ${formatAcaCode(spec)}`

			row.append(cb, dot, code)
			this.finderColorsEl.appendChild(row)
		}

		if (populated === 0) {
			const empty = this.el("div", "v3d-meta v3d-aca-empty")
			empty.textContent = "Pick at least 1 color in the Color tab first."
			this.finderColorsEl.appendChild(empty)
		}
	}

	private getFinderOptions(bounds?: FinderBounds, insideMask?: Uint8Array): ObjectFinderOptions {
		return {
			grow: this.finderGrow,
			erode: this.finderErode,
			clusterDistance: this.finderCluster,
			minShort: this.finderMinShort,
			maxShort: this.finderMaxShort,
			minLong: this.finderMinLong,
			maxLong: this.finderMaxLong,
			bounds,
			insideMask
		}
	}

	private resolveFinderScope(
		width: number,
		height: number
	): { bounds?: FinderBounds; insideMask?: Uint8Array } {
		if (this.finderScope !== "cuboid") return {}
		const entity = this.opts.getActiveEntity()
		if (entity.coordinates.length === 0) return {}
		const maskRes = projectCuboidsToScreenMask(
			[entity],
			this.opts.viewer,
			null,
			false,
			this.opts.resolveEntityWorldCenter
		)
		if (maskRes.hulls.length === 0) {
			return { bounds: { x1: 1, y1: 1, x2: 0, y2: 0 } }
		}
		let minX = width
		let minY = height
		let maxX = 0
		let maxY = 0
		for (const hull of maskRes.hulls) {
			for (const [hx, hy] of hull) {
				if (hx < minX) minX = hx
				if (hy < minY) minY = hy
				if (hx > maxX) maxX = hx
				if (hy > maxY) maxY = hy
			}
		}
		return {
			bounds: {
				x1: Math.max(0, Math.floor(minX)),
				y1: Math.max(0, Math.floor(minY)),
				x2: Math.min(width - 1, Math.ceil(maxX)),
				y2: Math.min(height - 1, Math.ceil(maxY))
			},
			insideMask:
				maskRes.width === width && maskRes.height === height ? maskRes.insideMask : undefined
		}
	}

	private scheduleFinderRun(): void {
		if (this.finderShow === "off") return
		if (this.finderShow === "matches") {
			this.renderActiveOverlay()
			return
		}
		if (this.finderDebounceTimer !== null) {
			clearTimeout(this.finderDebounceTimer)
		}
		this.finderDebounceTimer = setTimeout(() => {
			this.finderDebounceTimer = null
			this.runFinderOverlayNow()
		}, FINDER_DEBOUNCE_MS)
	}

	private runFinderOverlayNow(): void {
		if (this.subTab !== "finder" || this.finderShow === "off") return

		const specs = this.session.getFinderSpecs()
		if (specs.length === 0) {
			this.lastFinderResult = null
			this.cachedFinderImage = null
			this.finderCountBadgeEl.textContent = "0 colors"
			this.finderStatsEl.textContent = "Check at least one color slot above."
			this.opts.viewer.setBeforeColorDebugHook(null)
		this.opts.viewer.setColorDebugState(null)
			this.clearOverlayAndRestoreHull()
			return
		}

		// Finder "Matches" runs at 60 FPS directly on the GPU!
		if (this.finderShow === "matches") {
			this.syncGpuColorDebug(false)
			this.clearOverlayAndRestoreHull()
			this.finderCountBadgeEl.textContent = "GPU 60fps"
			this.finderStatsEl.textContent = `Showing live GPU color hits (${specs.length} color${specs.length === 1 ? "" : "s"}).`
			return
		}

		// Grown / Clusters run on clean frame & draw crisp 2D vector overlay; disable GPU debug pass
		this.opts.viewer.setBeforeColorDebugHook(null)
		this.opts.viewer.setColorDebugState(null)

		const frame = this.ensureCleanFrame(false)
		if (!frame || frame.width === 0 || frame.height === 0) return

		const scope = this.resolveFinderScope(frame.width, frame.height)
		const result = runObjectFinder(
			frame.rgba,
			frame.width,
			frame.height,
			specs,
			this.getFinderOptions(scope.bounds, scope.insideMask)
		)
		this.lastFinderResult = result
		this.hoveredCluster = null

		const canvas2d = this.opts.overlay2dEl
		if (canvas2d.width !== frame.width || canvas2d.height !== frame.height) {
			canvas2d.width = frame.width
			canvas2d.height = frame.height
		}
		const ctx = canvas2d.getContext("2d")
		if (!ctx) return

		const overlay = new Uint8ClampedArray(frame.width * frame.height * 4)

		if (this.finderShow === "grown") {
			for (const cl of result.clusters) {
				const pts = cl.points
				for (let i = 0; i < pts.length; i += 2) {
					const x = pts[i]
					const y = pts[i + 1]
					const o = (y * frame.width + x) * 4
					overlay[o] = 56
					overlay[o + 1] = 232
					overlay[o + 2] = 255
					overlay[o + 3] = 200
				}
			}
			const img = new ImageData(overlay, frame.width, frame.height)
			this.cachedFinderImage = img
			ctx.putImageData(img, 0, 0)
			this.opts.drawMm2msHull?.(canvas2d)
			this.finderCountBadgeEl.textContent = `${result.clusters.length} blobs`
			this.finderStatsEl.textContent = `Showing grown/eroded mask before clustering (${result.morphedMatchCount.toLocaleString()} px).`
			return
		}

		// Clusters step: green pixels for kept, dotted aqua pixels for filtered
		for (const cl of result.clusters) {
			const pts = cl.points
			if (cl.kept) {
				for (let i = 0; i < pts.length; i += 2) {
					const x = pts[i]
					const y = pts[i + 1]
					const o = (y * frame.width + x) * 4
					overlay[o] = 40
					overlay[o + 1] = 235
					overlay[o + 2] = 100
					overlay[o + 3] = 175
				}
			} else {
				for (let i = 0; i < pts.length; i += 2) {
					const x = pts[i]
					const y = pts[i + 1]
					if (((x + y) & 1) !== 0) continue
					const o = (y * frame.width + x) * 4
					overlay[o] = 0
					overlay[o + 1] = 225
					overlay[o + 2] = 255
					overlay[o + 3] = 170
				}
			}
		}

		this.cachedFinderImage = new ImageData(overlay, frame.width, frame.height)
		this.finderCountBadgeEl.textContent = `${result.kept.length} kept`
		this.finderStatsEl.textContent =
			result.filtered.length > 0
				? `Click any green box on the scene to add a size example (${result.kept.length} kept · ${result.filtered.length} filtered).`
				: "Click any green box on the scene to add a size example."
		this.updateFinderHoverReadout()
		this.redrawFinderClustersOverlay()
	}

	private redrawFinderClustersOverlay(): void {
		const result = this.lastFinderResult
		const baseImg = this.cachedFinderImage
		if (!result || !baseImg) return

		const canvas2d = this.opts.overlay2dEl
		if (canvas2d.width !== baseImg.width || canvas2d.height !== baseImg.height) {
			canvas2d.width = baseImg.width
			canvas2d.height = baseImg.height
		}
		const ctx = canvas2d.getContext("2d")
		if (!ctx) return

		ctx.putImageData(baseImg, 0, 0)

		const drawRect = (
			corners: FinderCluster["rect"]["corners"],
			stroke: string,
			lineWidth: number,
			dash: number[],
			fill?: string
		) => {
			ctx.save()
			ctx.strokeStyle = stroke
			ctx.lineWidth = lineWidth
			ctx.setLineDash(dash)
			ctx.beginPath()
			ctx.moveTo(corners[0].x, corners[0].y)
			ctx.lineTo(corners[1].x, corners[1].y)
			ctx.lineTo(corners[2].x, corners[2].y)
			ctx.lineTo(corners[3].x, corners[3].y)
			ctx.closePath()
			if (fill) {
				ctx.fillStyle = fill
				ctx.fill()
			}
			ctx.stroke()
			ctx.restore()
		}

		// Filtered clusters first (dashed aqua)
		for (const cl of result.filtered) {
			if (cl === this.hoveredCluster) continue
			drawRect(cl.rect.corners, "rgba(0, 225, 255, 0.85)", 1.25, [4, 4])
		}
		// Kept clusters (solid green + crisp centroid dot)
		for (const cl of result.kept) {
			if (cl === this.hoveredCluster) continue
			drawRect(cl.rect.corners, "#38f57a", 2, [])
			ctx.fillStyle = "#38f57a"
			ctx.fillRect(cl.center.x - 2, cl.center.y - 2, 4, 4)
		}
		// Hovered cluster on top (fuchsia)
		if (this.hoveredCluster) {
			drawRect(this.hoveredCluster.rect.corners, "#ff00ff", 2.5, [], "rgba(255, 0, 255, 0.14)")
		}

		this.opts.drawMm2msHull?.(canvas2d)
	}

	private updateFinderHoverReadout(): void {
		if (!this.finderHoverEl) return
		const c = this.hoveredCluster
		if (!c) {
			this.finderHoverEl.textContent = "Hover any green box to inspect its size."
			return
		}
		const status = c.kept ? "kept" : (c.filterReason ?? "filtered")
		this.finderHoverEl.textContent = `Box: short ${c.shortSide}, long ${c.longSide} · ${c.pointCount.toLocaleString()} px (${status})`
	}

	private updateFinderExamplesUi(): void {
		if (!this.finderExamplesEl) return
		const n = this.finderExamples.length
		if (n === 0) {
			this.finderExamplesEl.textContent = "Examples: 0 (click green boxes in Clusters preview)"
			return
		}
		let minS = Infinity
		let maxS = -Infinity
		let minL = Infinity
		let maxL = -Infinity
		for (const ex of this.finderExamples) {
			if (ex.shortSide < minS) minS = ex.shortSide
			if (ex.shortSide > maxS) maxS = ex.shortSide
			if (ex.longSide < minL) minL = ex.longSide
			if (ex.longSide > maxL) maxL = ex.longSide
		}
		this.finderExamplesEl.textContent = `Examples: ${n}, short ${minS}..${maxS}, long ${minL}..${maxL}`
	}

	private applyFitLimits(): void {
		if (this.finderExamples.length === 0) {
			this.opts.notify?.("Click at least one cluster in Clusters view first")
			return
		}
		const limits = fitLimitsFromExamples(this.finderExamples, 0.2)
		this.finderMinShort = limits.minShort
		this.finderMaxShort = limits.maxShort
		this.finderMinLong = limits.minLong
		this.finderMaxLong = limits.maxLong
		this.finderInputs.minShort.value = String(limits.minShort)
		this.finderInputs.maxShort.value = String(limits.maxShort)
		this.finderInputs.minLong.value = String(limits.minLong)
		this.finderInputs.maxLong.value = String(limits.maxLong)
		this.opts.notify?.(
			`Fit limits (20% margin): short ${limits.minShort}..${limits.maxShort}, long ${limits.minLong}..${limits.maxLong}`
		)
		if (this.finderShow !== "off") {
			this.runFinderOverlayNow()
		}
	}

	private copyFinderSnippet(): void {
		const specs = this.session.getFinderSpecs()
		if (specs.length === 0) {
			this.opts.notify?.("No checked color slots for Finder")
			return
		}
		const code = formatFinderCode(this.target, specs, this.getFinderOptions())
		copyText(code, this.opts.notify, `Simba ${this.target === "1400" ? "1.4" : "2.0"} Finder code`)
	}

	// ---- Master GPU + 2D Overlay Coordinator ----

	private clearOverlayAndRestoreHull(): void {
		const c = this.opts.overlay2dEl
		const ctx = c.getContext("2d")
		if (ctx) ctx.clearRect(0, 0, c.width, c.height)
		this.opts.onOverlayCleared?.()
	}

	private getSelectedColorsList(): number[] {
		if (this.selectedEntries.size === 0) return []
		const slot = this.session.getActiveSlot()
		const out: number[] = []
		for (const key of this.selectedEntries) {
			const [eStr, sStr] = key.split(":")
			const entry = slot.entries[Number(eStr)]
			if (!entry) continue
			if (entry.kind === "single") {
				out.push(entry.color)
			} else if (sStr !== undefined) {
				const sub = entry.colors[Number(sStr)]
				if (sub) out.push(sub.color)
			} else {
				let addedChecked = false
				for (const sub of entry.colors) {
					if (sub.checked) {
						out.push(sub.color)
						addedChecked = true
					}
				}
				if (!addedChecked) {
					for (const sub of entry.colors) out.push(sub.color)
				}
			}
		}
		return out
	}

	private isGpuDebugActive(): boolean {
		if (this.subTab === "finder") {
			if (this.finderShow === "matches") return this.session.getFinderSpecs().length > 0
			if (this.finderShow === "grown" || this.finderShow === "clusters") return false
		}
		if (this.debugColorOn && (this.getColorDebugSpecs().length > 0 || this.dimNonMatches)) {
			return true
		}
		if (this.selectedEntries.size > 0 && this.getSelectedColorsList().length > 0) return true
		return false
	}

	private syncGpuColorDebug(skipCuboidMask: boolean): void {
		// Finder Grown / Clusters own 2D overlay -> GPU pass OFF
		if (
			this.subTab === "finder" &&
			(this.finderShow === "grown" || this.finderShow === "clusters")
		) {
			this.opts.viewer.setBeforeColorDebugHook(null)
		this.opts.viewer.setColorDebugState(null)
			return
		}

		// Finder Matches -> 60 FPS GPU pass over checked finder specs
		if (this.subTab === "finder" && this.finderShow === "matches") {
			const specs = this.session.getFinderSpecs()
			if (specs.length === 0) {
				this.opts.viewer.setBeforeColorDebugHook(null)
		this.opts.viewer.setColorDebugState(null)
				return
			}
			let cuboidMask: GpuColorDebugState["cuboidMask"] = null
			if (!skipCuboidMask && this.finderScope === "cuboid") {
				const entity = this.opts.getActiveEntity()
				if (entity.coordinates.length > 0) {
					const maskRes = projectCuboidsToScreenMask(
						[entity],
						this.opts.viewer,
						null,
						false,
						this.opts.resolveEntityWorldCenter,
						false
					)
					if (maskRes.width > 0 && maskRes.height > 0) {
						cuboidMask = { data: maskRes.insideMask, width: maskRes.width, height: maskRes.height }
					}
				}
			}
			this.opts.viewer.setColorDebugState({
				enabled: true,
				specs,
				cuboidMask,
				dimNonMatches: this.dimNonMatches,
				palette: this.highlightPalette
			})
			return
		}

		// Color sub-tab (or persisting across workbench tabs while Debug Color is ON)
		const specs = this.debugColorOn ? this.getColorDebugSpecs() : []
		const exactHighlightBgrs = this.subTab === "color" ? this.getSelectedColorsList() : []
		if (specs.length === 0 && exactHighlightBgrs.length === 0) {
			this.opts.viewer.setBeforeColorDebugHook(null)
		this.opts.viewer.setColorDebugState(null)
			return
		}

		let cuboidMask: GpuColorDebugState["cuboidMask"] = null
		if (!skipCuboidMask && specs.length > 0) {
			const entity = this.opts.getActiveEntity()
			if (entity.coordinates.length > 0) {
				const maskRes = projectCuboidsToScreenMask(
					[entity],
					this.opts.viewer,
					null,
					false,
					this.opts.resolveEntityWorldCenter,
					false
				)
				if (maskRes.width > 0 && maskRes.height > 0) {
					cuboidMask = { data: maskRes.insideMask, width: maskRes.width, height: maskRes.height }
				}
			}
		}

		this.opts.viewer.setColorDebugState({
			enabled: true,
			specs,
			exactHighlightBgrs: exactHighlightBgrs.length > 0 ? exactHighlightBgrs : undefined,
			cuboidMask,
			dimNonMatches: this.debugColorOn && this.dimNonMatches,
			palette: this.highlightPalette
		})
	}

	renderActiveOverlay(): void {
		// Finder sub-tab owns overlay when Show step is active
		if (this.subTab === "finder" && this.finderShow !== "off") {
			this.runFinderOverlayNow()
			return
		}

		// Push 60 FPS GPU Color Debug state (Highlight Matches + exact fuchsia selection)
		this.cuboidMaskDirty = false
		this.syncGpuColorDebug(false)

		if (!this.debugColorOn) {
			this.clearMetricsReadout()
		}

		this.clearOverlayAndRestoreHull()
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

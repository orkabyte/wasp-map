import { describe, expect, test } from "bun:test"
import { AcaSession, type FinderCluster } from "../simba/aca"
import { rgbToBgr } from "../simba/cts2"
import {
	acaSpecToEntityColor,
	computeLiveToggleTransition,
	formatEntityLoadLabel,
	formatPrecisionSummary,
	formatSlotLabel,
	hitTestFinderClusters,
	isDumpFullyLoaded,
	loadDumpClustersIntoSession,
	resolveColorDebugSpecs,
	unloadDumpFromSession
} from "./aca-panel"

function makeCluster(
	id: number,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	kept = true
): FinderCluster {
	const w = Math.abs(x2 - x1)
	const h = Math.abs(y2 - y1)
	return {
		id,
		points: new Int32Array([x1, y1, x2, y2]),
		pointCount: 2,
		rect: {
			corners: [
				{ x: x1, y: y1 },
				{ x: x2, y: y1 },
				{ x: x2, y: y2 },
				{ x: x1, y: y2 }
			],
			center: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
			shortSide: Math.min(w, h),
			longSide: Math.max(w, h),
			area: w * h,
			angle: 0
		},
		shortSide: Math.min(w, h),
		longSide: Math.max(w, h),
		center: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
		kept,
		filterReason: kept ? null : "short side under Min short 10"
	}
}

describe("aca-panel helpers", () => {
	test("hitTestFinderClusters selects smallest enclosing cluster and handles edge padding", () => {
		const big = makeCluster(0, 10, 10, 100, 100)
		const small = makeCluster(1, 30, 30, 50, 50)
		const thin = makeCluster(2, 150, 20, 150, 60)

		expect(hitTestFinderClusters([big, small, thin], 40, 40)?.id).toBe(1)
		expect(hitTestFinderClusters([big, small, thin], 15, 15)?.id).toBe(0)
		expect(hitTestFinderClusters([big, small, thin], 152, 40)?.id).toBe(2)
		expect(hitTestFinderClusters([big, small, thin], 200, 200)).toBeNull()
	})

	test("acaSpecToEntityColor converts CTS0/1/2 and Simba 2.0 specs cleanly", () => {
		expect(
			acaSpecToEntityColor({
				formula: "CTS2",
				color: 4539717,
				tolerance: 12.4,
				mods: [0.25, 0.4, 0]
			})
		).toEqual({ color: 4539717, tol: 12, hueMod: 0.25, satMod: 0.4 })

		expect(
			acaSpecToEntityColor({
				formula: "CTS0",
				color: 123456,
				tolerance: 8,
				mods: [0, 0, 0]
			})
		).toEqual({ color: 123456, tol: 8, hueMod: 0.2, satMod: 0.2 })

		expect(
			acaSpecToEntityColor({
				formula: "HSL",
				color: 65280,
				tolerance: 5.37,
				mods: [1.1, 0.9, 1.0]
			})
		).toEqual({ color: 65280, tol: 5.37, hueMod: 1.1, satMod: 0.9 })
	})

	test("computeLiveToggleTransition freezes moving NPCs/monsters while preserving hidden state", () => {
		// Pause from moving/moving -> freeze both and save originals
		const pauseBoth = computeLiveToggleTransition(false, "moving", "moving", null)
		expect(pauseBoth).toEqual({
			nextLive: false,
			presetPatch: { npcBehavior: "frozen", monsterBehavior: "frozen" },
			savedBehaviors: { npcBehavior: "moving", monsterBehavior: "moving" }
		})

		// Pause when monsters are hidden -> only freeze moving NPCs, keep monsters hidden
		const pausePartial = computeLiveToggleTransition(false, "moving", "hidden", null)
		expect(pausePartial).toEqual({
			nextLive: false,
			presetPatch: { npcBehavior: "frozen" },
			savedBehaviors: { npcBehavior: "moving", monsterBehavior: "hidden" }
		})

		// Repeated pause call preserves original saved behaviors (never overwrites with frozen)
		const pauseRepeat = computeLiveToggleTransition(
			false,
			"frozen",
			"frozen",
			pauseBoth.savedBehaviors
		)
		expect(pauseRepeat).toEqual({
			nextLive: false,
			presetPatch: null,
			savedBehaviors: { npcBehavior: "moving", monsterBehavior: "moving" }
		})

		// Resume restores moving entities and clears savedBehaviors
		const resumeBoth = computeLiveToggleTransition(
			true,
			"frozen",
			"frozen",
			pauseBoth.savedBehaviors
		)
		expect(resumeBoth).toEqual({
			nextLive: true,
			presetPatch: { npcBehavior: "moving", monsterBehavior: "moving" },
			savedBehaviors: null
		})

		// Resume respects user manually switching monsters to hidden while frozen
		const resumeRespectHidden = computeLiveToggleTransition(
			true,
			"frozen",
			"hidden",
			pauseBoth.savedBehaviors
		)
		expect(resumeRespectHidden).toEqual({
			nextLive: true,
			presetPatch: { npcBehavior: "moving" },
			savedBehaviors: null
		})

		// Resume when nothing was saved is a no-op patch
		const resumeNone = computeLiveToggleTransition(true, "frozen", "hidden", null)
		expect(resumeNone).toEqual({
			nextLive: true,
			presetPatch: null,
			savedBehaviors: null
		})
	})

	test("formatEntityLoadLabel returns Load or Unload label with entity name and count", () => {
		expect(formatEntityLoadLabel("Tree", 29)).toBe("Load Tree (29)")
		expect(formatEntityLoadLabel("Tree", 29, true)).toBe("Unload Tree")
		expect(formatEntityLoadLabel("Grand Exchange Clerk", 32)).toBe("Load Grand Exchange… (32)")
		expect(formatEntityLoadLabel("Grand Exchange Clerk", 32, true)).toBe("Unload Grand Exchange…")
		expect(formatEntityLoadLabel(null, 12)).toBe("Load Object (12)")
		expect(formatEntityLoadLabel(null, 12, true)).toBe("Unload Object")
		expect(formatEntityLoadLabel("Tree", 0)).toBe("Load Object Colors")
	})

	test("formatPrecisionSummary formats concise 1-line quality text and quality tier", () => {
		expect(
			formatPrecisionSummary(410, 35, true, { cuboidArea: 500, totalOutside: 120, local: true })
		).toEqual({
			text: "410 hits · 35 nearby · 92% local",
			title: "Cuboid coverage: 82% (410 / 500 px) · Local ~48px collar outside: 35 px · Full-screen outside: 120 px",
			tier: "good"
		})
		expect(formatPrecisionSummary(80, 50, true)).toEqual({
			text: "80 hits · 50 nearby · 62% local",
			title: "Local ~48px collar outside: 50 px",
			tier: "warn"
		})
		expect(formatPrecisionSummary(10, 90, true)).toEqual({
			text: "10 hits · 90 nearby · 10% local",
			title: "Local ~48px collar outside: 90 px",
			tier: "bad"
		})
		expect(formatPrecisionSummary(250, 0, false)).toEqual({
			text: "250 scene hits (inspect an object to measure precision)",
			title: "Select an Object or NPC to measure local cuboid precision",
			tier: "neutral"
		})
		expect(formatPrecisionSummary(0, 0, false)).toEqual({
			text: "0 matching pixels in view",
			title: "",
			tier: "neutral"
		})
	})

	test("formatSlotLabel formats beginner-friendly multi-slot labels", () => {
		expect(formatSlotLabel(0, 0)).toBe("Color 1")
		expect(formatSlotLabel(1, 5)).toBe("Color 2 (5)")
	})

	test("loadDumpClustersIntoSession auto-splits distinct HSL clusters across slots and preserves hand-picked slots", () => {
		const session = new AcaSession("CTS2")
		// Warm stone + cool grey + blue water (like Fountain #879)
		const dumpColors = [
			rgbToBgr(130, 123, 107),
			rgbToBgr(122, 116, 101),
			rgbToBgr(147, 138, 138),
			rgbToBgr(69, 80, 93)
		]

		const res = loadDumpClustersIntoSession(session, dumpColors, "CTS2")
		expect(res.clusterCount).toBe(3)
		expect(res.loadedSlots).toBe(3)
		expect(session.slots.length).toBe(3)
		expect(session.isSlotFromDump(0)).toBe(true)
		expect(session.isSlotFromDump(1)).toBe(true)
		expect(session.isSlotFromDump(2)).toBe(true)

		// Active mode highlights only the active slot; multi mode highlights checked subset/all
		expect(resolveColorDebugSpecs(session, "active").length).toBe(1)
		expect(resolveColorDebugSpecs(session, "multi").length).toBe(3)
		session.setSlotHighlightChecked(false, 1)
		expect(resolveColorDebugSpecs(session, "multi").length).toBe(2)

		// Hand-picked slot is preserved when loading a new dump
		const manualSession = new AcaSession("CTS2")
		manualSession.addSingleColor(rgbToBgr(220, 40, 40), 0)
		const res2 = loadDumpClustersIntoSession(manualSession, dumpColors, "CTS2")
		expect(res2.loadedSlots).toBe(3)
		expect(manualSession.slots.length).toBe(4)
		expect(manualSession.isSlotFromDump(0)).toBe(false)
		expect(manualSession.isSlotFromDump(1)).toBe(true)
	})

	test("isDumpFullyLoaded, partial restore, and unloadDumpFromSession handle slot/color removal cleanly", () => {
		const session = new AcaSession("CTS2")
		const cWarm1 = rgbToBgr(130, 123, 107)
		const cWarm2 = rgbToBgr(122, 116, 101)
		const cCool = rgbToBgr(147, 138, 138)
		const cWater = rgbToBgr(69, 80, 93)
		const dumpColors = [cWarm1, cWarm2, cCool, cWater]
		const handPicked = rgbToBgr(230, 30, 30)

		// Add hand-picked Color 1, then load dump into Colors 2..4
		session.addSingleColor(handPicked, 0)
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(false)
		loadDumpClustersIntoSession(session, dumpColors, "CTS2", { recordUndo: true })
		expect(session.slots.length).toBe(4)
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(true)

		// Remove 1 single color inside the warm cluster -> flips back to Load, restoring adds ONLY that color back
		session.removeColors([cWarm2], 1)
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(false)
		const partial1 = loadDumpClustersIntoSession(session, dumpColors, "CTS2", { recordUndo: true })
		expect(partial1.restoredColors).toBe(1)
		expect(session.slots.length).toBe(4) // no duplicate slots created!
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(true)

		// Remove an entire dump cluster slot -> flips back to Load, restoring recreates ONLY that slot
		session.removeSlot(3)
		expect(session.slots.length).toBe(3)
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(false)
		const partial2 = loadDumpClustersIntoSession(session, dumpColors, "CTS2", { recordUndo: true })
		expect(partial2.restoredColors).toBe(1)
		expect(session.slots.length).toBe(4)
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(true)

		// Unload removes ONLY dump slots and preserves the hand-picked slot, and is undoable via Ctrl+Z
		const unloaded = unloadDumpFromSession(session, dumpColors, "CTS2")
		expect(unloaded.removedColors).toBe(4)
		expect(session.slots.length).toBe(1)
		expect(session.getAllColors(0)).toEqual([handPicked])
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(false)

		expect(session.undo()).toBe(true)
		expect(session.slots.length).toBe(4)
		expect(isDumpFullyLoaded(session, dumpColors)).toBe(true)
	})
})

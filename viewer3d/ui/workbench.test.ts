import { describe, expect, test } from "bun:test"
import { npcCenterToSwTile, scoreAabbAgainstRay } from "../engine/facade"
import { CollisionFlag } from "../simba/collision"
import {
	DEFAULT_COLLISION_RADIUS,
	ENTITY_BEHAVIOR_BUTTONS,
	WORKBENCH_TABS,
	applySharedLayerUpdate,
	buildOsrsContextMenu,
	computeEntityWalkerCoord,
	computeLoadingBarState,
	describeCollisionFlags,
	findMatchingNpcDumpEntry,
	findMatchingObjectDumpEntry,
	highlightPascalHtml,
	isHitMatchingSelectedEntity,
	isUnnamedDecorativeLoc,
	parseTypedSliderValue,
	resolveHoverDimensions,
	resolveRouteTesterDisplay,
	stepSliderByWheel,
	type SharedLayerState
} from "./workbench"

describe("workbench helpers", () => {
	test("describeCollisionFlags classifies walkable, wall, low obstacle, high blocker, and floor tiles", () => {
		expect(describeCollisionFlags(0)).toEqual({ label: "Walkable", blocked: false })

		expect(describeCollisionFlags(CollisionFlag.OBJECT_PROJECTILE_BLOCKER)).toEqual({
			label: "Blocked (High Object)",
			blocked: true
		})

		expect(describeCollisionFlags(CollisionFlag.OBJECT)).toEqual({
			label: "Blocked (Low Object)",
			blocked: true
		})

		expect(describeCollisionFlags(CollisionFlag.FLOOR)).toEqual({
			label: "Blocked (Floor)",
			blocked: true
		})

		expect(
			describeCollisionFlags(CollisionFlag.WALL_NORTH | CollisionFlag.WALL_EAST_PROJECTILE)
		).toEqual({
			label: "Walkable · Wall N/E",
			blocked: false
		})
	})

	test("applySharedLayerUpdate reports changes and stays idempotent on duplicate updates", () => {
		const initial: SharedLayerState = { collision: false, walker: false, transports: false }

		const enableWalker = applySharedLayerUpdate(initial, "walker", true)
		expect(enableWalker.changed).toBe(true)
		expect(enableWalker.next).toEqual({ collision: false, walker: true, transports: false })

		const repeatWalker = applySharedLayerUpdate(enableWalker.next, "walker", true)
		expect(repeatWalker.changed).toBe(false)
		expect(repeatWalker.next).toBe(enableWalker.next)

		const enableCollision = applySharedLayerUpdate(enableWalker.next, "collision", true)
		expect(enableCollision.changed).toBe(true)
		expect(enableCollision.next).toEqual({ collision: true, walker: true, transports: false })

		const enableTransports = applySharedLayerUpdate(enableCollision.next, "transports", true)
		expect(enableTransports.changed).toBe(true)
		expect(enableTransports.next).toEqual({ collision: true, walker: true, transports: true })

		const disableWalker = applySharedLayerUpdate(enableTransports.next, "walker", false)
		expect(disableWalker.changed).toBe(true)
		expect(disableWalker.next).toEqual({ collision: true, walker: false, transports: true })
	})

	test("ENTITY_BEHAVIOR_BUTTONS defines Move, Freeze, and Hide segments in order", () => {
		expect(ENTITY_BEHAVIOR_BUTTONS).toEqual([
			{ value: "moving", label: "Move", activeClass: "" },
			{ value: "frozen", label: "Freeze", activeClass: "is-frozen" },
			{ value: "hidden", label: "Hide", activeClass: "is-hidden" }
		])
	})

	test("WORKBENCH_TABS exposes Entity and ACA and defaults collision radius to 24", () => {
		expect(WORKBENCH_TABS).toEqual([
			{ id: "entity", label: "Entity" },
			{ id: "aca", label: "ACA" }
		])
		expect(DEFAULT_COLLISION_RADIUS).toBe(24)
	})

	test("resolveRouteTesterDisplay opens when WaspWeb Graph is active and hides when off", () => {
		expect(resolveRouteTesterDisplay(false, false)).toBe("hidden")
		expect(resolveRouteTesterDisplay(false, true)).toBe("hidden")
		expect(resolveRouteTesterDisplay(true, false)).toBe("open")
		expect(resolveRouteTesterDisplay(true, true)).toBe("minimized")
	})

	test("computeLoadingBarState progresses through initial bootstrap, streaming, ready, and teleport waves", () => {
		const s1 = computeLoadingBarState({
			phase: "bootstrapping",
			message: "Fetching cache metadata & reference tables...",
			loadedMaps: 0,
			pendingMaps: 0
		})
		expect(s1.mode).toBe("initial")
		expect(s1.percent).toBe(34)

		const s2 = computeLoadingBarState(
			{
				phase: "streaming",
				message: "Streaming nearby map squares...",
				loadedMaps: 0,
				pendingMaps: 4
			},
			s1
		)
		expect(s2.mode).toBe("initial")
		expect(s2.percent).toBe(78)

		// Once first map loads, switches to non-blocking top streaming bar
		const s3 = computeLoadingBarState(
			{
				phase: "streaming",
				message: "Streaming (2 loaded, 2 pending)...",
				loadedMaps: 2,
				pendingMaps: 2
			},
			s2
		)
		expect(s3.mode).toBe("streaming")
		expect(s3.percent).toBe(50)
		expect(s3.label).toBe("Loading location (2/4)...")

		const s4 = computeLoadingBarState(
			{
				phase: "ready",
				message: "Loaded 4 maps",
				loadedMaps: 4,
				pendingMaps: 0
			},
			s3
		)
		expect(s4.mode).toBe("hidden")
		expect(s4.percent).toBe(100)
		expect(s4.batchTotal).toBe(0)

		// Teleporting to a new area starts a fresh streaming wave without re-blocking the viewport
		const s5 = computeLoadingBarState(
			{
				phase: "streaming",
				message: "Streaming (4 loaded, 6 pending)...",
				loadedMaps: 4,
				pendingMaps: 6
			},
			s4
		)
		expect(s5.mode).toBe("streaming")
		expect(s5.batchTotal).toBe(6)
		expect(s5.label).toBe("Loading location (0/6)...")

		const sErr = computeLoadingBarState(
			{ phase: "error", message: "Network offline", loadedMaps: 0, pendingMaps: 0 },
			s1
		)
		expect(sErr.mode).toBe("error")
		expect(sErr.label).toBe("Network offline")
	})

	test("buildOsrsContextMenu builds OSRS options for objects, NPCs with combat levels, and bare tiles", () => {
		const locItems = buildOsrsContextMenu({
			gx: 3222,
			gy: 3218,
			plane: 0,
			locId: 1276,
			locType: {
				name: "<col=00ffff>Tree</col>",
				actions: ["Chop down", null as never, "Hidden", ""]
			} as never
		})
		expect(locItems).toEqual([
			{ action: "Chop down", target: "Tree", targetClass: "is-loc", kind: "action" },
			{ action: "Examine", target: "Tree", targetClass: "is-loc", kind: "examine" },
			{ action: "Walk here", kind: "walk" },
			{ action: "Cancel", kind: "cancel" }
		])

		const npcItems = buildOsrsContextMenu({
			gx: 3221,
			gy: 3238,
			plane: 0,
			npcId: 6583,
			npcType: {
				name: "Guard",
				combatLevel: 21,
				actions: ["Talk-to", "Attack", "Pickpocket"]
			} as never
		})
		expect(npcItems).toEqual([
			{
				action: "Talk-to",
				target: "Guard",
				targetClass: "is-npc",
				levelText: "(level-21)",
				levelClass: "is-lvl-low",
				kind: "action"
			},
			{
				action: "Attack",
				target: "Guard",
				targetClass: "is-npc",
				levelText: "(level-21)",
				levelClass: "is-lvl-low",
				kind: "action"
			},
			{
				action: "Pickpocket",
				target: "Guard",
				targetClass: "is-npc",
				levelText: "(level-21)",
				levelClass: "is-lvl-low",
				kind: "action"
			},
			{
				action: "Examine",
				target: "Guard",
				targetClass: "is-npc",
				levelText: "(level-21)",
				levelClass: "is-lvl-low",
				kind: "examine"
			},
			{ action: "Walk here", kind: "walk" },
			{ action: "Cancel", kind: "cancel" }
		])

		expect(buildOsrsContextMenu({ gx: 3222, gy: 3218, plane: 0 })).toEqual([
			{ action: "Walk here", kind: "walk" },
			{ action: "Cancel", kind: "cancel" }
		])
	})

	test("resolveHoverDimensions prefers exact dump dimensions over LocType/NpcType scale estimates", () => {
		const treeHit = {
			gx: 3168,
			gy: 3430,
			plane: 0,
			locId: 1278,
			locType: { sizeX: 2, sizeY: 2, modelSizeHeight: 128 } as never
		}
		expect(resolveHoverDimensions(treeHit, { size: [2, 2, 422] })).toEqual([2, 2, 3.3])
		expect(resolveHoverDimensions(treeHit)).toEqual([2, 2, 1.8])

		const npcHit = {
			gx: 3221,
			gy: 3238,
			plane: 0,
			npcId: 6583,
			npcType: { size: 1, heightScale: 128 } as never
		}
		expect(resolveHoverDimensions(npcHit, undefined, { size: [1, 1, 196] })).toEqual([1, 1, 1.53])
		expect(resolveHoverDimensions(npcHit)).toEqual([1, 1, 1.8])
	})

	test("npcCenterToSwTile decodes 1x1, 2x2, and 3x3 animated NPCs back to their exact SW tile", () => {
		// 1x1 NPC at local SW tile 10 -> center = 10 * 128 + 64 = 1344
		expect(npcCenterToSwTile(3200, 10 * 128 + 64, 1)).toBe(3210)
		// 2x2 Cow at local SW tile 10 -> center = 10 * 128 + 128 = 1408 (must NOT shift to 3211!)
		expect(npcCenterToSwTile(3200, 10 * 128 + 128, 2)).toBe(3210)
		// 3x3 Dragon at local SW tile 10 -> center = 10 * 128 + 192 = 1472
		expect(npcCenterToSwTile(3200, 10 * 128 + 192, 3)).toBe(3210)
	})

	test("scoreAabbAgainstRay prefers the closer tall object intersected by the cursor ray", () => {
		// Camera at (3200, 6, 3200) looking along (+0, -0.3, +1) normalized toward two trees in a line
		const len = Math.hypot(0, -0.3, 1)
		const orig = [3200.5, 6, 3200]
		const dir = [0, -0.3 / len, 1 / len]
		// Front tall tree at z = 3210..3213, y = 0..4 (ray passes through y ≈ 3.0 at z=3210)
		const frontScore = scoreAabbAgainstRay(orig, dir, 3199, 0, 3210, 3202, 4, 3213, 0)
		// Back tree at z = 3218..3221, y = 0..4 (ground ray hits near z=3220, behind front tree)
		const backScore = scoreAabbAgainstRay(orig, dir, 3199, 0, 3218, 3202, 4, 3221, 0)
		expect(frontScore).toBeLessThan(backScore)
		expect(frontScore).toBeLessThan(100)
	})

	test("computeEntityWalkerCoord matches Simba dump centers for 1x1, 2x2, 3x3, and rotated objects/NPCs", () => {
		// 3x3 Oak tree at SW tile (3213, 3238) -> center (3214, 3239) -> [8760, 37474]
		expect(
			computeEntityWalkerCoord({
				gx: 3213,
				gy: 3238,
				plane: 0,
				locId: 10820,
				rotation: 0,
				locType: { sizeX: 3, sizeY: 3 } as never
			})
		).toEqual([8760, 37474])

		// 2x2 Tree at SW tile (3217, 3241) -> [8774, 37464]
		expect(
			computeEntityWalkerCoord({
				gx: 3217,
				gy: 3241,
				plane: 0,
				locId: 1276,
				rotation: 0,
				locType: { sizeX: 2, sizeY: 2 } as never
			})
		).toEqual([8774, 37464])

		// 1x1 Bank booth at (3200, 3217) -> [8704, 37562]
		expect(
			computeEntityWalkerCoord({
				gx: 3200,
				gy: 3217,
				plane: 0,
				locId: 10355,
				rotation: 0,
				locType: { sizeX: 1, sizeY: 1 } as never
			})
		).toEqual([8704, 37562])

		// 1x1 NPC Hans spawned at (3207, 3233), currently standing at (3207, 3235) -> [8732, 37496]
		expect(
			computeEntityWalkerCoord({
				gx: 3207,
				gy: 3235,
				spawnGx: 3207,
				spawnGy: 3233,
				plane: 0,
				npcId: 3105,
				size: 1
			})
		).toEqual([8732, 37496])
	})

	test("isUnnamedDecorativeLoc detects unnamed no-action scenery and preserves named or actionable objects", () => {
		expect(
			isUnnamedDecorativeLoc({
				gx: 3209,
				gy: 3234,
				plane: 0,
				locId: 4735,
				locType: { name: "null", actions: [null, null, null, null, null] } as never
			})
		).toBe(true)

		expect(
			isUnnamedDecorativeLoc({
				gx: 3213,
				gy: 3238,
				plane: 0,
				locId: 10820,
				locType: { name: "Oak tree", actions: ["Chop down"] } as never
			})
		).toBe(false)

		expect(
			isUnnamedDecorativeLoc({
				gx: 3207,
				gy: 3235,
				plane: 0,
				npcId: 3105,
				npcType: { name: "null", actions: [] } as never
			})
		).toBe(false)
	})

	test("isHitMatchingSelectedEntity suppresses duplicate hover boxes over already-selected objects and NPCs", () => {
		const oakHit = {
			gx: 3213,
			gy: 3238,
			plane: 0,
			locId: 10820,
			rotation: 0,
			locType: { sizeX: 3, sizeY: 3 } as never
		}
		expect(
			isHitMatchingSelectedEntity(
				oakHit,
				{ id: 10820, kind: "object", plane: 0 },
				{ kind: "object", coordinates: [[8760, 37474]], size: [3, 3, 3.4] },
				null
			)
		).toBe(true)

		// Different oak tree of the same ID is NOT suppressed
		expect(
			isHitMatchingSelectedEntity(
				{ ...oakHit, gx: 3203, gy: 3246 },
				{ id: 10820, kind: "object", plane: 0 },
				{ kind: "object", coordinates: [[8760, 37474]], size: [3, 3, 3.4] },
				null
			)
		).toBe(false)

		// Different NPC ID variant (e.g. Guard #3011 added via Shift+Click alongside Guard #3010) IS matched by spawn tile
		expect(
			isHitMatchingSelectedEntity(
				{ gx: 3175, gy: 3429, spawnGx: 3175, spawnGy: 3429, plane: 0, npcId: 3011, size: 1 },
				{ id: 3010, kind: "npc", plane: 0 },
				{ kind: "npc", coordinates: [[8596, 36712], [8604, 36712]], size: [1, 1, 1.55] },
				null
			)
		).toBe(true)
	})

	test("stepSliderByWheel increments on scroll-up, decrements on scroll-down, clamps, and avoids float drift", () => {
		expect(stepSliderByWheel(0.2, -3, 3, 0.1, -100)).toBe(0.3)
		expect(stepSliderByWheel(0.3, -3, 3, 0.1, 100)).toBe(0.2)
		expect(stepSliderByWheel(3, -3, 3, 0.1, -100)).toBe(3)
		expect(stepSliderByWheel(-3, -3, 3, 0.1, 100)).toBe(-3)
		expect(stepSliderByWheel(30, 4, 120, 2, -120)).toBe(32)
		expect(stepSliderByWheel(30, 4, 120, 2, 120)).toBe(28)
		expect(stepSliderByWheel(1.5, 0.25, 10, 0.25, 0)).toBe(1.5)
	})

	test("parseTypedSliderValue parses exact decimals, clamps bounds, and ignores incomplete input", () => {
		expect(parseTypedSliderValue("1.63", 0.25, 12)).toBe(1.63)
		expect(parseTypedSliderValue("-0.35", -5, 5)).toBe(-0.35)
		expect(parseTypedSliderValue("1,25", 0.25, 16)).toBe(1.25)
		expect(parseTypedSliderValue("99", 0.25, 12)).toBe(12)
		expect(parseTypedSliderValue("-9", -5, 5)).toBe(-5)
		expect(parseTypedSliderValue("2.7", 0, 3, true)).toBe(3)
		expect(parseTypedSliderValue("", -5, 5)).toBeNull()
		expect(parseTypedSliderValue("-", -5, 5)).toBeNull()
		expect(parseTypedSliderValue(".", -5, 5)).toBeNull()
		expect(parseTypedSliderValue("abc", -5, 5)).toBeNull()
	})

	test("findMatchingNpcDumpEntry resolves morphed NPCs like Perdu (#7456 -> #7458) via transforms or name+coord", () => {
		const chunkNpcs = [
			{
				id: 7458,
				name: "Perdu",
				size: [1, 1, 154] as [number, number, number],
				coordinates: [[8796, 37548]] as [number, number][],
				colors: [1450019, 1776416]
			},
			{
				id: 7457,
				name: "Perdu",
				size: [1, 1, 154] as [number, number, number],
				coordinates: [[8824, 37568]] as [number, number][],
				colors: [1450019]
			}
		]

		// Transform list match picks closest spawn (#7458 at tile 3223, 3220 -> walker [8796, 37548])
		const viaTransform = findMatchingNpcDumpEntry(chunkNpcs, {
			gx: 3223,
			gy: 3220,
			spawnGx: 3223,
			spawnGy: 3220,
			plane: 0,
			npcId: 7456,
			size: 1,
			npcType: { name: "Perdu", transforms: [7457, 7458, -1] } as never
		})
		expect(viaTransform?.id).toBe(7458)
		expect(viaTransform?.colors?.length).toBe(2)

		// Name + coordinate fallback works even without transforms array
		const viaNameCoord = findMatchingNpcDumpEntry(chunkNpcs, {
			gx: 3223,
			gy: 3220,
			spawnGx: 3223,
			spawnGy: 3220,
			plane: 0,
			npcId: 7456,
			size: 1,
			npcType: { name: "Perdu" } as never
		})
		expect(viaNameCoord?.id).toBe(7458)

		// Far-away same-name NPC does not falsely match
		const farAway = findMatchingNpcDumpEntry(chunkNpcs, {
			gx: 3200,
			gy: 3200,
			spawnGx: 3200,
			spawnGy: 3200,
			plane: 0,
			npcId: 9999,
			size: 1,
			npcType: { name: "Perdu" } as never
		})
		expect(farAway).toBeUndefined()
	})

	test("findMatchingObjectDumpEntry resolves morphed objects via transforms or name+coord", () => {
		const chunkObjs = [
			{
				id: 880,
				name: "Fountain",
				size: [2, 2, 352] as [number, number, number],
				coordinates: [[8790, 37524]] as [number, number][],
				colors: [6115397]
			}
		]

		const matched = findMatchingObjectDumpEntry(chunkObjs, {
			gx: 3221,
			gy: 3226,
			plane: 0,
			locId: 879,
			rotation: 0,
			locType: { name: "Fountain", sizeX: 2, sizeY: 2, transforms: [880, -1] } as never
		})
		expect(matched?.id).toBe(880)
	})

	test("highlightPascalHtml colorizes Simba Pascal tokens and safely escapes HTML", () => {
		const code = `Perdu.SetupUpText(['Perdu <script>']);\nPerdu.Finder.Colors += CTS2(4539717, 12, 0.20, 0.40);`
		const html = highlightPascalHtml(code)
		expect(html).not.toContain("<script>")
		expect(html).toContain("&lt;script&gt;")
		expect(html).toContain(`<span class="v3d-hl-kw">SetupUpText</span>`)
		expect(html).toContain(`<span class="v3d-hl-kw">CTS2</span>`)
		expect(html).toContain(`<span class="v3d-hl-str">'Perdu &lt;script&gt;'</span>`)
		expect(html).toContain(`<span class="v3d-hl-num">4539717</span>`)
	})
})

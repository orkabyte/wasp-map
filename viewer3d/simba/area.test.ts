import { describe, expect, test } from "bun:test"
import {
	areaSelectionCentroid,
	closestPointOnSegment2D,
	computeAreaTiles,
	formatAreaSnippets,
	pointInAreaSelection
} from "./area"
import { CollisionFlag, isTileWalkableBlocked } from "./collision"

describe("area selection math & snippets", () => {
	test("computeAreaTiles includes all integer tiles inside a box", () => {
		const res = computeAreaTiles({
			mode: "box",
			vertices: [
				[3200, 3200],
				[3203, 3200],
				[3203, 3202],
				[3200, 3202]
			],
			bounds: { minX: 3200, minY: 3200, maxX: 3203, maxY: 3202 }
		})
		expect(res.truncated).toBe(false)
		expect(res.included.length).toBe(6)
		expect(res.excluded.length).toBe(0)
	})

	test("computeAreaTiles separates fully included tiles from excluded partial border tiles in a diagonal polygon", () => {
		// Right triangle from (0,0) -> (4,0) -> (0,4): diagonal cuts tiles along x + y = 3
		const res = computeAreaTiles({
			mode: "poly",
			vertices: [
				[0, 0],
				[4, 0],
				[0, 4]
			],
			bounds: { minX: 0, minY: 0, maxX: 4, maxY: 4 }
		})
		expect(res.truncated).toBe(false)
		// Fully inside tiles: (0,0), (1,0), (2,0), (0,1), (1,1), (0,2) = 6 tiles
		expect(res.included.length).toBe(6)
		// Diagonal partial border tiles: (3,0), (2,1), (1,2), (0,3) = 4 tiles
		expect(res.excluded.length).toBe(4)
		expect(res.excluded).toContainEqual([3, 0])
		expect(res.excluded).toContainEqual([0, 3])
	})

	test("pointInAreaSelection and areaSelectionCentroid handle boxes and polygons", () => {
		const box = {
			mode: "box" as const,
			vertices: [
				[10, 20],
				[14, 20],
				[14, 26],
				[10, 26]
			] as [number, number][],
			bounds: { minX: 10, minY: 20, maxX: 14, maxY: 26 }
		}
		expect(pointInAreaSelection(12, 23, box)).toBe(true)
		expect(pointInAreaSelection(9.5, 23, box)).toBe(false)
		expect(areaSelectionCentroid(box)).toEqual([12, 23])

		const seg = closestPointOnSegment2D(5, 3, 0, 0, 10, 0)
		expect(seg.x).toBeCloseTo(5)
		expect(seg.y).toBeCloseTo(0)
		expect(seg.distSq).toBeCloseTo(9)
	})

	test("formatAreaSnippets emits accurate Simba 1.4 and Simba 2.0 coordinates", () => {
		const sel = {
			mode: "box" as const,
			plane: 2,
			vertices: [
				[3208, 3220],
				[3210, 3220],
				[3210, 3222],
				[3208, 3222]
			] as [number, number][],
			bounds: { minX: 3208, minY: 3220, maxX: 3210, maxY: 3222 }
		}
		const s14 = formatAreaSnippets(sel, "1.4")
		const s20 = formatAreaSnippets(sel, "2.0")
		// Tile (3208, 3222, p2): 1.4 X = 3208*4 - 4096 + 2*13056 = 34848, Y = 50430 - 3222*4 = 37542
		expect(s14.box).toBe("Box(34848, 37542, 34856, 37550)")
		// Simba 2.0 X = 3208*4 + 2*25600 = 64032, Y = 37542
		expect(s20.box).toBe("Box(64032, 37542, 64040, 37550)")
		expect(s14.includedCount).toBe(4)
		expect(s14.excludedCount).toBe(0)
	})

	test("circle selection computes included/excluded tiles and formats Simba 1.4 & 2.0 TCircle snippets", () => {
		const sel = {
			mode: "circle" as const,
			plane: 0,
			center: [3210, 3220] as [number, number],
			radiusTiles: 3,
			vertices: [] as [number, number][],
			bounds: { minX: 3207, minY: 3217, maxX: 3213, maxY: 3223 }
		}
		expect(pointInAreaSelection(3210, 3220, sel)).toBe(true)
		expect(pointInAreaSelection(3212.5, 3220, sel)).toBe(true)
		expect(pointInAreaSelection(3213.5, 3220, sel)).toBe(false)
		expect(areaSelectionCentroid(sel)).toEqual([3210, 3220])

		const tiles = computeAreaTiles(sel)
		expect(tiles.truncated).toBe(false)
		expect(tiles.included.length).toBeGreaterThan(10)
		expect(tiles.excluded.length).toBeGreaterThan(0)

		const s14 = formatAreaSnippets(sel, "1.4")
		const s20 = formatAreaSnippets(sel, "2.0")
		// Tile (3210, 3220, p0): 1.4 X = 3210*4 - 4096 = 8744, Y = 50430 - 3220*4 = 37550, r = 3*4 = 12
		expect(s14.circle).toBe("[8744, 37550, 12]")
		expect(s14.center).toBe("[8744, 37550]")
		// Simba 2.0 X = 3210*4 = 12840
		expect(s20.circle).toBe("TCircle.Create(12840, 37550, 12)")
		expect(s20.center).toBe("[12840, 37550]")
	})

	test("computeAreaTiles separates included and excluded partial border tiles for 1-px fine-tuned boxes", () => {
		// Box nudged by +1 px (0.25 tiles) on West edge: [3200.25 .. 3203] x [3200 .. 3202]
		const sel = {
			mode: "box" as const,
			plane: 0,
			vertices: [
				[3200.25, 3200],
				[3203, 3200],
				[3203, 3202],
				[3200.25, 3202]
			] as [number, number][],
			bounds: { minX: 3200.25, minY: 3200, maxX: 3203, maxY: 3202 }
		}
		const tiles = computeAreaTiles(sel)
		expect(tiles.truncated).toBe(false)
		// Columns 3201 and 3202 across 2 rows => 4 full tiles included
		expect(tiles.included.length).toBe(4)
		// Column 3200 across 2 rows is only 3/4 inside => 2 partial border tiles excluded
		expect(tiles.excluded.length).toBe(2)
		expect(tiles.excluded).toContainEqual([3200, 3200])
		expect(tiles.excluded).toContainEqual([3200, 3201])

		const s14 = formatAreaSnippets(sel, "1.4")
		// 3200.25 * 4 - 4096 = 8705 (1 px off 8704!)
		expect(s14.box).toBe("Box(8705, 37622, 8716, 37630)")
		expect(s14.includedCount).toBe(4)
		expect(s14.excludedCount).toBe(2)
	})

	test("isTileWalkableBlocked flags solid objects & blocked floor while keeping directional edge walls walkable", () => {
		expect(isTileWalkableBlocked(0)).toBe(false)
		// Directional edge walls alone do not prevent standing on the tile
		expect(
			isTileWalkableBlocked(
				CollisionFlag.WALL_NORTH |
					CollisionFlag.WALL_EAST |
					CollisionFlag.WALL_SOUTH |
					CollisionFlag.WALL_WEST |
					CollisionFlag.WALL_NORTH_PROJECTILE
			)
		).toBe(false)
		// Solid objects, projectile blockers, floor, and floor decoration block standing on the tile
		expect(isTileWalkableBlocked(CollisionFlag.OBJECT)).toBe(true)
		expect(isTileWalkableBlocked(CollisionFlag.OBJECT_PROJECTILE_BLOCKER)).toBe(true)
		expect(isTileWalkableBlocked(CollisionFlag.FLOOR)).toBe(true)
		expect(isTileWalkableBlocked(CollisionFlag.FLOOR_DECORATION)).toBe(true)
		expect(isTileWalkableBlocked(CollisionFlag.WALL_NORTH | CollisionFlag.OBJECT)).toBe(true)
	})

	test("formatAreaSnippets supports native OSRS mode across plain, runelite, json, and lua formats", () => {
		const sel = {
			mode: "box" as const,
			plane: 2,
			vertices: [
				[3208, 3218],
				[3210, 3218],
				[3210, 3220],
				[3208, 3220]
			] as [number, number][],
			bounds: { minX: 3208, minY: 3218, maxX: 3210, maxY: 3220 }
		}

		const plain = formatAreaSnippets(sel, "osrs", "plain")
		expect(plain.box).toBe("3208, 3218, 3209, 3219, 2")
		expect(plain.chunk14).toBe("Region 12850 (50, 50, plane 2)")
		expect(plain.includedCount).toBe(4)

		const rl = formatAreaSnippets(sel, "osrs", "runelite")
		expect(rl.box).toBe("new WorldArea(3208, 3218, 2, 2, 2)")
		expect(rl.center).toBe("new WorldPoint(3209, 3219, 2)")
		expect(rl.coords).toContain("new WorldPoint(3208, 3218, 2)")

		const js = formatAreaSnippets(sel, "osrs", "json")
		expect(JSON.parse(js.box!)).toEqual({ x1: 3208, y1: 3218, x2: 3209, y2: 3219, plane: 2 })

		const lua = formatAreaSnippets(sel, "osrs", "lua")
		expect(lua.box).toBe("{ x1 = 3208, y1 = 3218, x2 = 3209, y2 = 3219, plane = 2 }")
	})
})

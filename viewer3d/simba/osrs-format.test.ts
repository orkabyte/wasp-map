import { describe, expect, test } from "bun:test"
import {
	formatOsrsBox,
	formatOsrsCircle,
	formatOsrsEntity,
	formatOsrsRegionSummary,
	formatOsrsTile,
	formatOsrsTileList,
	normalizeCoordMode,
	normalizeOsrsFormat,
	tileToRegionId
} from "./osrs-format"

describe("osrs-format", () => {
	test("normalizes coord modes and export formats with safe fallbacks", () => {
		expect(normalizeCoordMode("1.4")).toBe("1.4")
		expect(normalizeCoordMode("2.0")).toBe("2.0")
		expect(normalizeCoordMode("osrs")).toBe("osrs")
		expect(normalizeCoordMode("invalid")).toBe("1.4")
		expect(normalizeCoordMode(null)).toBe("1.4")

		expect(normalizeOsrsFormat("plain")).toBe("plain")
		expect(normalizeOsrsFormat("runelite")).toBe("runelite")
		expect(normalizeOsrsFormat("json")).toBe("json")
		expect(normalizeOsrsFormat("lua")).toBe("lua")
		expect(normalizeOsrsFormat("unknown")).toBe("plain")
	})

	test("computes OSRS region IDs from native world tiles", () => {
		// Lumbridge Castle Courtyard (3222, 3218) -> region (50, 50) = (50 << 8) | 50 = 12850
		expect(tileToRegionId(3222, 3218)).toBe(12850)
		// Varrock West Bank (3185, 3436) -> region (49, 53) = (49 << 8) | 53 = 12597
		expect(tileToRegionId(3185, 3436)).toBe(12597)
	})

	test("formats single tiles across all 4 export formats", () => {
		expect(formatOsrsTile(3222, 3218, 0, "plain")).toBe("3222, 3218, 0")
		expect(formatOsrsTile(3208, 3220, 2, "runelite")).toBe("new WorldPoint(3208, 3220, 2)")
		expect(formatOsrsTile(3208, 3220, 2, "json")).toBe('{"x":3208,"y":3220,"plane":2}')
		expect(formatOsrsTile(3208, 3220, 2, "lua")).toBe("{ x = 3208, y = 3220, plane = 2 }")
	})

	test("formats boxes (WorldArea width/height inclusive) across all 4 export formats", () => {
		expect(formatOsrsBox(3220, 3215, 3224, 3219, 0, "plain")).toBe("3220, 3215, 3224, 3219, 0")
		expect(formatOsrsBox(3220, 3215, 3224, 3219, 0, "runelite")).toBe(
			"new WorldArea(3220, 3215, 5, 5, 0)"
		)
		expect(formatOsrsBox(3220, 3215, 3224, 3219, 1, "json")).toBe(
			'{"x1":3220,"y1":3215,"x2":3224,"y2":3219,"plane":1}'
		)
		expect(formatOsrsBox(3220, 3215, 3224, 3219, 1, "lua")).toBe(
			"{ x1 = 3220, y1 = 3215, x2 = 3224, y2 = 3219, plane = 1 }"
		)
	})

	test("formats circles and tile lists across all 4 export formats", () => {
		expect(formatOsrsCircle(3222, 3218, 6, 0, "plain")).toBe("3222, 3218, 6, 0")
		expect(formatOsrsCircle(3222, 3218, 6, 0, "runelite")).toBe(
			"new WorldPoint(3222, 3218, 0) /* radius = 6 */"
		)
		expect(formatOsrsCircle(3222, 3218, 6, 0, "json")).toBe(
			'{"x":3222,"y":3218,"radius":6,"plane":0}'
		)
		expect(formatOsrsCircle(3222, 3218, 6, 0, "lua")).toBe(
			"{ x = 3222, y = 3218, radius = 6, plane = 0 }"
		)

		const tiles: [number, number][] = [
			[3222, 3218],
			[3223, 3218],
			[3224, 3219]
		]
		expect(formatOsrsTileList(tiles, 0, "plain")).toBe("3222, 3218, 0\n3223, 3218, 0\n3224, 3219, 0")
		expect(formatOsrsTileList(tiles, 0, "runelite")).toContain("new WorldPoint(3222, 3218, 0)")
		expect(JSON.parse(formatOsrsTileList(tiles, 0, "json"))).toEqual([
			{ x: 3222, y: 3218, plane: 0 },
			{ x: 3223, y: 3218, plane: 0 },
			{ x: 3224, y: 3219, plane: 0 }
		])
		expect(formatOsrsTileList(tiles, 0, "lua")).toContain("{ x = 3222, y = 3218, plane = 0 }")
	})

	test("formats region summaries and entity metadata cleanly", () => {
		expect(formatOsrsRegionSummary({ minX: 3210, maxX: 3230, minY: 3210, maxY: 3230 }, 0)).toBe(
			"Region 12850 (50, 50, plane 0)"
		)
		const entity = {
			kind: "object" as const,
			name: "Bank booth",
			id: 18491,
			plane: 2,
			tiles: [[3208, 3220] as [number, number]],
			sizeX: 1,
			sizeY: 1,
			orientation: 1,
			actions: ["Bank", "Collect"]
		}
		expect(formatOsrsEntity(entity, "plain")).toContain("Tile: 3208, 3220, 2")
		expect(formatOsrsEntity(entity, "runelite")).toContain("final int OBJECT_ID = 18491;")
		expect(formatOsrsEntity(entity, "runelite")).toContain("new WorldPoint(3208, 3220, 2)")
		const parsedJson = JSON.parse(formatOsrsEntity(entity, "json"))
		expect(parsedJson.id).toBe(18491)
		expect(parsedJson.tile).toEqual({ x: 3208, y: 3220, plane: 2 })
		expect(parsedJson.regionId).toBe(12850)
		expect(formatOsrsEntity(entity, "lua")).toContain("tile = { x = 3208, y = 3220, plane = 2 }")
	})
})

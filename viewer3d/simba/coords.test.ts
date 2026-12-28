import { describe, expect, test } from "bun:test"
import {
	PLANE_X_OFFSET,
	SIMBA2_PLANE_X_OFFSET,
	gameTileToWalker1400,
	walker1400ToGameTile,
	objectWalkerToGameTile,
	gameTileToSimba2000,
	simba2000ToGameTile,
	walker1400CoordToSimba2000,
	simba2000CoordToWalker1400,
	leafletToGameTile,
	gameTileToLeaflet
} from "./coords"

describe("coords", () => {
	test("plane 0 tile <-> Simba 1.4 normalized walker coordinate round-trip (matches SRL-T RSTranslator.Normalize)", () => {
		const w = gameTileToWalker1400(3200, 3238, 0)
		expect(w).toEqual({ x: 8704, y: 37478, plane: 0 })
		expect(walker1400ToGameTile(w.x, w.y)).toEqual({ gx: 3200, gy: 3238, plane: 0 })
	})

	test("Simba 1.4 upper planes add 13056 per plane to walker X and decode back", () => {
		const w = gameTileToWalker1400(3208, 3220, 2)
		expect(w.x).toBe(3208 * 4 - 4096 + 2 * PLANE_X_OFFSET)
		expect(w.y).toBe(50430 - 3220 * 4)
		expect(walker1400ToGameTile(w.x, w.y)).toEqual({ gx: 3208, gy: 3220, plane: 2 })
	})

	test("objects1400 half-tile center decodes accurately", () => {
		expect(objectWalkerToGameTile(8704, 37562)).toEqual({ gx: 3200, gy: 3217 })
		expect(objectWalkerToGameTile(8722, 37600)).toEqual({ gx: 3204.5, gy: 3207.5 })
	})

	test("Simba 2.0 matches WaspLib-2000 RSTranslator (Scope X1=0, MapWidth=25600, top=50430)", () => {
		// Plane 0: Varrock West Bank Booth (3186, 3436) -> X = 3186*4 = 12744, Y = 50430 - 3436*4 = 36686
		const p0 = gameTileToSimba2000(3186, 3436, 0)
		expect(p0).toEqual({ x: 12744, y: 36686, plane: 0 })
		expect(simba2000ToGameTile(p0.x, p0.y)).toEqual({ gx: 3186, gy: 3436, plane: 0 })

		// Plane 2: Lumbridge Bank (3208, 3220, p2) -> X = 3208*4 + 2*25600 = 64032, Y = 37550
		const p2 = gameTileToSimba2000(3208, 3220, 2)
		expect(p2).toEqual({ x: 3208 * 4 + 2 * SIMBA2_PLANE_X_OFFSET, y: 37550, plane: 2 })
		expect(simba2000ToGameTile(p2.x, p2.y)).toEqual({ gx: 3208, gy: 3220, plane: 2 })
	})

	test("Simba 1.4 <-> Simba 2.0 entity coordinate conversion matches SRL-T and WaspLib-2000 across planes & sizes", () => {
		// 2x1 Lumbridge staircase at (3204, 3207, p0): 1.4 [8722, 37602] <-> 2.0 [12818, 37602]
		expect(walker1400CoordToSimba2000(8722, 37602, "object")).toEqual([12818, 37602])
		expect(simba2000CoordToWalker1400(12818, 37602, "object")).toEqual([8722, 37602])

		// Plane 2 object at (3208, 3220, p2): 1.4 [34848, 37550] <-> 2.0 [64032, 37550]
		expect(walker1400CoordToSimba2000(34848, 37550, "object")).toEqual([64032, 37550])
		expect(simba2000CoordToWalker1400(64032, 37550, "object")).toEqual([34848, 37550])

		// 1x1 NPC Perdu at (3223, 3220, p0): 1.4 dump [8796, 37548] <-> 2.0 TMapObjects.Coordinate [12892, 37550]
		expect(walker1400CoordToSimba2000(8796, 37548, "npc")).toEqual([12892, 37550])
		expect(simba2000CoordToWalker1400(12892, 37550, "npc")).toEqual([8796, 37548])
	})

	test("Leaflet lat/lng maps 1:1 to OSRS tile center", () => {
		const ll = gameTileToLeaflet(3222, 3218)
		expect(ll).toEqual({ lat: 3218.5, lng: 3222.5 })
		expect(leafletToGameTile(ll.lat, ll.lng)).toEqual({ gx: 3222, gy: 3218 })
	})
})

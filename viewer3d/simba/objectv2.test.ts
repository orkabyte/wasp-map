import { describe, expect, test } from "bun:test"
import {
	parseSimbaEntitySnippet,
	formatSimba1400,
	formatSimba2000,
	cuboidCornersWorld
} from "./objectv2"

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

	test("formatSimba2000 outputs WaspLib-2000 TObject.Create with Simba 2.0 global coords and round-trips", () => {
		const code = formatSimba2000({
			kind: "object",
			varName: "BankBooth",
			size: [1, 1, 5],
			coordinates: [[8704, 37562]],
			rotations: [2],
			offset: [0, 0, 0],
			colors: [],
			upText: ["Bank booth"]
		})
		// 1.4 [8704, 37562] (tile 3200, 3217, p0) -> 2.0 [12800, 37562]
		expect(code).toContain(
			"BankBooth := TObject.Create(Map.Walker, [1, 1, 5], [[12800, 37562]], ['Bank booth']);"
		)
		expect(code).toContain("BankBooth.Rotations := [2];")

		const reparsed = parseSimbaEntitySnippet(code)
		expect(reparsed.kind).toBe("object")
		expect(reparsed.varName).toBe("BankBooth")
		expect(reparsed.size).toEqual([1, 1, 5])
		expect(reparsed.coordinates).toEqual([[8704, 37562]])
		expect(reparsed.rotations).toEqual([2])
		expect(reparsed.upText).toEqual(["Bank booth"])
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

	test("formats and round-trips Simba 1.4 TRSNPCV2 with radius and SetupUpText", () => {
		const def = {
			kind: "npc" as const,
			varName: "Hans",
			size: [1, 1, 1.63] as [number, number, number],
			coordinates: [[8732, 37496]] as [number, number][],
			rotations: [0],
			radius: 36,
			offset: [0, 0, 0] as [number, number, number],
			colors: [{ color: 2374218, tol: 12, hueMod: 0.21, satMod: 0.82 }],
			upText: ["Hans"]
		}
		const code = formatSimba1400(def)
		expect(code).toContain("Hans.SetupEx(36, [1, 1, 1.63], [[8732, 37496]]);")
		expect(code).toContain("Hans.SetupUpText(['Hans']);")
		expect(code).not.toContain(".Rotations")

		const reparsed = parseSimbaEntitySnippet(code)
		expect(reparsed.kind).toBe("npc")
		expect(reparsed.varName).toBe("Hans")
		expect(reparsed.radius).toBe(36)
		expect(reparsed.size).toEqual([1, 1, 1.63])
		expect(reparsed.coordinates).toEqual([[8732, 37496]])
		expect(reparsed.upText).toEqual(["Hans"])
	})

	test("formats and parses Simba 2.0 TEntity.Create for NPCs with WaspLib-2000 global coords and radius", () => {
		const code = formatSimba2000({
			kind: "npc",
			varName: "Goblin",
			size: [1, 1, 1.37],
			coordinates: [[8816, 37444]],
			rotations: [0],
			radius: 40,
			offset: [0, 0, 0],
			colors: [],
			upText: ["Goblin"]
		})
		// 1.4 NPC [8816, 37444] -> 2.0 [8816 + 4096, 37444 + 2] = [12912, 37446]
		expect(code).toContain(
			"Goblin := TEntity.Create(Map.Walker, [1, 1, 1.37], 40, [[12912, 37446]], ['Goblin'], [EDot.NPC]);"
		)
		const parsed = parseSimbaEntitySnippet(code)
		expect(parsed.kind).toBe("npc")
		expect(parsed.varName).toBe("Goblin")
		expect(parsed.radius).toBe(40)
		expect(parsed.coordinates).toEqual([[8816, 37444]])
		expect(parsed.upText).toEqual(["Goblin"])
	})
})

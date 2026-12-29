import { describe, expect, test } from "bun:test"
import {
	buildShareUrl,
	decodeShareState,
	encodeShareState,
	extractShareTokenFromHash,
	type WorkbenchSharePayload
} from "./share-state"

describe("stateless shareable URL state", () => {
	test("round-trips full workbench state (camera, entity, ACA slots, Finder, route) compactly", () => {
		const payload: WorkbenchSharePayload = {
			v: 1,
			view: "3d",
			sv: "1.4",
			dr: true,
			tab: "aca",
			cam: {
				gx: 3222.456,
				gy: 3218.123,
				p: 0,
				yaw: 1.23456,
				pitch: 0.56789,
				z: 58,
				m: "orbit",
				b: 0.6,
				r: true,
				d: 96,
				nb: "frozen",
				mb: "moving"
			},
			ent: {
				k: "npc",
				id: 7456,
				n: "Perdu",
				dn: "Perdu",
				s: [1, 1, 1.8],
				c: [[8796, 37556]],
				rad: 30,
				o: [0, 0.2, 0],
				u: ["Perdu"],
				col: [{ color: 4539717, tol: 12, hueMod: 0.2, satMod: 0.4 }],
				acaCol: [{ formula: "CTS2", color: 4539717, tolerance: 12, mods: [0.2, 0.4, 0] }],
				dump: [4539717, 3219742]
			},
			aca: {
				slots: [
					{ f: "CTS2", c: [4539717, 3219742], h: true, k: true },
					{ f: "CTS2", m: { c: 1234567, t: 10, d: [0.15, 0.35, 0] }, h: true, k: false }
				],
				activeIndex: 0,
				highlightMode: "multi",
				dimNonMatches: true,
				debugColorOn: true,
				finder: {
					grow: 2,
					erode: 1,
					cluster: 6,
					minShort: 4,
					maxShort: 80,
					minLong: 6,
					maxLong: 120,
					scope: "cuboid"
				}
			},
			rt: {
				s: [8796, 37556],
				e: [8840, 37520],
				p: 0
			}
		}

		const token = encodeShareState(payload)
		expect(token).toMatch(/^[A-Za-z0-9_-]+$/)
		expect(token.length).toBeLessThan(650)

		const decoded = decodeShareState(token)
		expect(decoded).not.toBeNull()
		expect(decoded!.view).toBe("3d")
		expect(decoded!.cam.gx).toBeCloseTo(3222.46, 2)
		expect(decoded!.cam.yaw).toBeCloseTo(1.2346, 4)
		expect(decoded!.ent?.n).toBe("Perdu")
		expect(decoded!.ent?.acaCol?.[0]?.formula).toBe("CTS2")
		expect(decoded!.aca?.slots.length).toBe(2)
		expect(decoded!.aca?.finder?.scope).toBe("cuboid")
		expect(decoded!.rt?.e).toEqual([8840, 37520])
	})

	test("buildShareUrl and extractShareTokenFromHash preserve origin/path and encode #wb=", () => {
		const url = buildShareUrl("https://map.orkascripts.com/?x=3222&y=3218&z=5", {
			v: 1,
			view: "split",
			cam: { gx: 3222, gy: 3218, p: 0, yaw: 0, pitch: 0.4 }
		})
		const parsed = new URL(url)
		expect(parsed.searchParams.get("view")).toBe("split")
		const token = extractShareTokenFromHash(parsed.hash)
		expect(token).not.toBeNull()
		expect(decodeShareState(token!)?.cam.gx).toBe(3222)
	})

	test("decodeShareState rejects malformed or tampered tokens cleanly", () => {
		expect(decodeShareState("")).toBeNull()
		expect(decodeShareState("not!valid@base64")).toBeNull()
		expect(decodeShareState("AAAAAA")).toBeNull()
	})

	test("decodeShareState sanitizes hostile XSS and Pascal injection payloads and caps arrays", () => {
		const hostile = {
			v: 1,
			view: "3d",
			tab: "evil",
			cam: { gx: 3222, gy: 3218, p: 9, yaw: 0, pitch: 0.4, nb: "pwned" },
			ent: {
				k: "object",
				id: 999,
				n: "Obj.Find; WriteLn('pwn'); Obj",
				dn: "<img src=x onerror=alert(1)>\nline2",
				s: [1, 1, 1],
				c: Array.from({ length: 400 }, (_, i) => [8000 + i, 37000]),
				u: ["Bank\nbooth\t#1"]
			},
			aca: {
				slots: [
					{ f: "<img src=x onerror=alert(1)>", c: [12345] },
					{ f: "CTS2", c: [0x112233] }
				],
				activeIndex: 99,
				highlightMode: "evil"
			}
		} as unknown as WorkbenchSharePayload

		const token = encodeShareState(hostile)
		const decoded = decodeShareState(token)
		expect(decoded).not.toBeNull()
		expect(decoded!.tab).toBeUndefined()
		expect(decoded!.cam.p).toBe(3)
		expect(decoded!.cam.nb).toBeUndefined()
		// Pascal identifier strictly sanitized (no semicolons, quotes, dots, or spaces)
		expect(decoded!.ent!.n).toMatch(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)
		expect(decoded!.ent!.n).not.toContain(";")
		expect(decoded!.ent!.n).not.toContain("'")
		// Control chars & newlines stripped
		expect(decoded!.ent!.dn).not.toContain("\n")
		expect(decoded!.ent!.u?.[0]).toBe("Bank booth #1")
		// Coordinates array capped at 256
		expect(decoded!.ent!.c.length).toBe(256)
		// Invalid ACA formula slot dropped; valid CTS2 slot kept
		expect(decoded!.aca!.slots.length).toBe(1)
		expect(decoded!.aca!.slots[0].f).toBe("CTS2")
		expect(decoded!.aca!.activeIndex).toBe(0)
		expect(decoded!.aca!.highlightMode).toBe("active")
	})

	test("decodeShareState drops entity when numeric size tuple contains injected strings", () => {
		const hostile = {
			v: 1,
			cam: { gx: 3222, gy: 3218, p: 0, yaw: 0, pitch: 0.4 },
			ent: {
				k: "object",
				n: "Tree",
				s: ["1]; WriteLn('pwn'); [1", 1, 1],
				c: [[8000, 37000]]
			}
		} as unknown as WorkbenchSharePayload
		const decoded = decodeShareState(encodeShareState(hostile))
		expect(decoded).not.toBeNull()
		expect(decoded!.ent).toBeUndefined()
	})

	test("encodeShareState / decodeShareState round-trips OSRS coord mode and export format", () => {
		const payload: WorkbenchSharePayload = {
			v: 1,
			view: "3d",
			sv: "osrs",
			of: "runelite",
			cam: { gx: 3208, gy: 3220, p: 2, yaw: 0.5, pitch: 0.6 }
		}
		const decoded = decodeShareState(encodeShareState(payload))
		expect(decoded).not.toBeNull()
		expect(decoded!.sv).toBe("osrs")
		expect(decoded!.of).toBe("runelite")

		const badFmt = { ...payload, of: "evil" } as unknown as WorkbenchSharePayload
		const decodedBad = decodeShareState(encodeShareState(badFmt))
		expect(decodedBad!.of).toBeUndefined()
	})
})

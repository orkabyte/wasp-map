import { describe, expect, test } from "bun:test"
import {
	formatTransportTooltipSummary,
	TransportIndex,
	TravelHistory,
	type TransportDataset
} from "./transports"

const SAMPLE_DATA: TransportDataset = {
	version: 1,
	networks: {
		fairy_ring: {
			label: "Fairy Ring",
			destinations: [
				{ x: 2412, y: 4434, p: 0, name: "Zanaris", code: "ZANARIS" },
				{ x: 2996, y: 3114, p: 0, name: "Mudskipper Point", code: "AIQ" },
				{ x: 1651, y: 3010, p: 0, name: "Avium Savannah", code: "AJP", req: "Children of the Sun" }
			]
		}
	},
	links: [
		{
			id: 20790,
			k: "t",
			opt: "Climb-down",
			name: "Entrance",
			x: 3081,
			y: 3421,
			p: 0,
			dx: 1859,
			dy: 5243,
			dp: 0,
			dest: "Stronghold of Security"
		},
		{
			id: 16672,
			k: "t",
			opt: "Climb-up",
			name: "Staircase",
			x: 3205,
			y: 3209,
			p: 1,
			dx: 3205,
			dy: 3209,
			dp: 2,
			dest: "Lumbridge Castle"
		},
		{
			id: 16672,
			k: "t",
			opt: "Climb-down",
			name: "Staircase",
			x: 3205,
			y: 3209,
			p: 1,
			dx: 3205,
			dy: 3209,
			dp: 0,
			dest: "Lumbridge Castle"
		},
		{
			id: 7789,
			k: "n",
			e: "npc",
			opt: "Travel",
			name: "Holgart",
			x: 2720,
			y: 3301,
			p: 0,
			dx: 2782,
			dy: 3273,
			dp: 0,
			dest: "Fishing Platform",
			req: "Sea Slug"
		},
		{
			id: 29495,
			k: "h",
			e: "obj",
			opt: "Configure",
			name: "Fairy ring",
			x: 2996,
			y: 3114,
			p: 0,
			net: "fairy_ring",
			code: "AIQ",
			dest: "Mudskipper Point"
		}
	]
}

describe("TransportIndex", () => {
	const index = new TransportIndex(SAMPLE_DATA)

	test("matches Barbarian Village Entrance (#20790) 1 tile adjacent to standing tile", () => {
		const res = index.findForEntity({ locId: 20790, gx: 3081, gy: 3420, plane: 0 })
		expect(res).not.toBeNull()
		expect(res!.destinations.length).toBe(1)
		expect(res!.destinations[0]).toMatchObject({
			x: 1859,
			y: 5243,
			p: 0,
			name: "Stronghold of Security",
			opt: "Climb-down"
		})
		const summary = formatTransportTooltipSummary(res!)
		expect(summary.primary).toContain("Climb-down → Stronghold of Security (1859, 5243)")
	})

	test("matches wandering NPC transports within 12 tiles and respects entity hint", () => {
		const npcHit = index.findForEntity({ npcId: 7789, gx: 2726, gy: 3305, plane: 0 })
		expect(npcHit).not.toBeNull()
		expect(npcHit!.destinations[0].name).toBe("Fishing Platform")
		expect(npcHit!.destinations[0].req).toBe("Sea Slug")

		// Same numeric ID on an object must not match an npc-only entry
		const objMismatch = index.findForEntity({ locId: 7789, gx: 2720, gy: 3301, plane: 0 })
		expect(objMismatch).toBeNull()
	})

	test("matches multi-option staircases and resolves right-click option independently", () => {
		const res = index.findForEntity({ locId: 16672, gx: 3204, gy: 3209, plane: 1, sizeX: 2, sizeY: 2 })
		expect(res).not.toBeNull()
		expect(res!.destinations.length).toBe(2)

		const up = index.findDestinationsForOption(res!, "Climb-up")
		expect(up.length).toBe(1)
		expect(up[0].p).toBe(2)

		const down = index.findDestinationsForOption(res!, "Climb-down")
		expect(down.length).toBe(1)
		expect(down[0].p).toBe(0)
	})

	test("expands hub networks and excludes self-destination", () => {
		const res = index.findForEntity({ locId: 29495, gx: 2996, gy: 3114, plane: 0 })
		expect(res).not.toBeNull()
		expect(res!.networkId).toBe("fairy_ring")
		expect(res!.code).toBe("AIQ")
		expect(res!.destinations.map((d) => d.code)).toEqual(["AJP", "ZANARIS"])
		expect(res!.destinations[0].req).toBe("Children of the Sun")
	})

	test("returns nearby overlay nodes on active plane", () => {
		const nodes = index.getNearbyNodes(3080, 3420, 0, 20)
		expect(nodes.length).toBe(1)
		expect(nodes[0].id).toBe(20790)
	})
})

describe("TravelHistory", () => {
	test("tracks back/forward transitions and truncates forward branch on new jump", () => {
		const hist = new TravelHistory()
		expect(hist.hasHistory).toBe(false)

		hist.pushTransition(
			{ x: 3081, y: 3421, p: 0, label: "Barbarian Village" },
			{ x: 1859, y: 5243, p: 0, label: "Stronghold of Security" }
		)
		expect(hist.canBack()).toBe(true)
		expect(hist.canForward()).toBe(false)
		expect(hist.backTarget()?.label).toBe("Barbarian Village")

		hist.pushTransition(
			{ x: 1860, y: 5242, p: 0, label: "Stronghold of Security" },
			{ x: 2042, y: 5245, p: 0, label: "Vault of War" }
		)
		expect(hist.backTarget()?.label).toBe("Stronghold of Security")

		const b1 = hist.goBack()
		expect(b1?.label).toBe("Stronghold of Security")
		expect(hist.canForward()).toBe(true)
		expect(hist.forwardTarget()?.label).toBe("Vault of War")

		// Jumping somewhere new from middle clears forward history
		hist.pushTransition(
			{ x: 1860, y: 5242, p: 0, label: "Stronghold of Security" },
			{ x: 3222, y: 3218, p: 0, label: "Lumbridge" }
		)
		expect(hist.canForward()).toBe(false)
		expect(hist.backTarget()?.label).toBe("Stronghold of Security")
	})
})

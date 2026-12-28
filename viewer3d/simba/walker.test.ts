import { describe, expect, test } from "bun:test"
import { WalkerGraphIndex } from "./walker"

describe("WalkerGraphIndex", () => {
	test("finds shortest path across chunk border links and reports traversed doors", () => {
		const graph = new WalkerGraphIndex()
		graph.addChunk(0, "50-50", {
			nodes: [
				[8700, 37500],
				[8740, 37500]
			],
			edges: [[0, 1]],
			links: [[1, 8780, 37500]],
			doors: [[8740, 37500]]
		})
		graph.addChunk(0, "51-50", {
			nodes: [
				[8780, 37500],
				[8820, 37500]
			],
			edges: [[0, 1]],
			links: [[0, 8740, 37500]]
		})

		const route = graph.findPath(0, [8702, 37501], [8818, 37499])
		expect(route.found).toBe(true)
		expect(route.points).toEqual([
			[8700, 37500],
			[8740, 37500],
			[8780, 37500],
			[8820, 37500]
		])
		expect(route.doors).toEqual([[8740, 37500]])
	})

	test("returns found=false for disconnected islands", () => {
		const graph = new WalkerGraphIndex()
		graph.addChunk(0, "50-50", {
			nodes: [
				[8700, 37500],
				[8900, 37500]
			],
			edges: []
		})
		const route = graph.findPath(0, [8700, 37500], [8900, 37500])
		expect(route.found).toBe(false)
		expect(route.points).toEqual([])
	})
})

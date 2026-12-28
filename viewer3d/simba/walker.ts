export interface GraphChunkJson {
	nodes: [number, number][]
	edges: [number, number][]
	links?: [number, number, number][]
	doors?: [number, number][]
}

export type WalkerRouteFailureReason = "unloaded" | "too-far" | "unreachable"

export interface WalkerRouteResult {
	found: boolean
	points: [number, number][]
	doors: [number, number][]
	distance: number
	reason?: WalkerRouteFailureReason
}

const DEFAULT_MAX_SNAP_PX = 48 // 12 OSRS tiles (4 walker px/tile)
const DOOR_PROXIMITY_PX = 12 // 3 OSRS tiles — real walker graph doors sit between adjacent doorway nodes

const keyOf = (plane: number, x: number, y: number) => `${plane}:${x},${y}`

function pointToSegmentDistSq(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number
): number {
	const abx = bx - ax
	const aby = by - ay
	const lenSq = abx * abx + aby * aby
	if (lenSq <= 1e-9) {
		const dx = px - ax
		const dy = py - ay
		return dx * dx + dy * dy
	}
	const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq))
	const cx = ax + t * abx
	const cy = ay + t * aby
	const dx = px - cx
	const dy = py - cy
	return dx * dx + dy * dy
}

/**
 * Computes all chunk coordinates `(cx, cy)` covering the bounding box between two tiles,
 * padded by 1 chunk if small and capped to `maxChunks` total chunks so cross-world routes stay fast.
 */
export function getRouteChunkNames(
	startGx: number,
	startGy: number,
	goalGx: number,
	goalGy: number,
	maxChunks = 25
): string[] {
	const minCx = Math.floor(Math.min(startGx, goalGx) / 64)
	const maxCx = Math.floor(Math.max(startGx, goalGx) / 64)
	const minCy = Math.floor(Math.min(startGy, goalGy) / 64)
	const maxCy = Math.floor(Math.max(startGy, goalGy) / 64)

	const names: string[] = []
	const spanX = maxCx - minCx + 1
	const spanY = maxCy - minCy + 1
	if (spanX * spanY <= maxChunks) {
		for (let cx = minCx; cx <= maxCx; cx++) {
			for (let cy = minCy; cy <= maxCy; cy++) {
				names.push(`${cx}-${cy}`)
			}
		}
		return names
	}

	// Fallback for very long routes: sample chunks along the connecting line (Bresenham-style)
	const seen = new Set<string>()
	const steps = Math.max(1, Math.min(maxChunks, Math.max(spanX, spanY) * 2))
	for (let i = 0; i <= steps && seen.size < maxChunks; i++) {
		const t = i / steps
		const cx = Math.floor((startGx + (goalGx - startGx) * t) / 64)
		const cy = Math.floor((startGy + (goalGy - startGy) * t) / 64)
		const tag = `${cx}-${cy}`
		if (!seen.has(tag)) {
			seen.add(tag)
			names.push(tag)
		}
	}
	return names
}

export class WalkerGraphIndex {
	private nodes = new Map<string, { plane: number; x: number; y: number }>()
	private adj = new Map<string, Set<string>>()
	private doors = new Set<string>()
	private doorsByPlane = new Map<number, [number, number][]>()
	private loadedChunks = new Set<string>()

	hasChunk(plane: number, chunkName: string): boolean {
		return this.loadedChunks.has(`${plane}/${chunkName}`)
	}

	hasAnyNodes(plane: number): boolean {
		for (const n of this.nodes.values()) {
			if (n.plane === plane) return true
		}
		return false
	}

	addChunk(plane: number, chunkName: string, data: GraphChunkJson): void {
		const tag = `${plane}/${chunkName}`
		if (this.loadedChunks.has(tag)) return
		this.loadedChunks.add(tag)

		const keys = data.nodes.map(([x, y]) => {
			const k = keyOf(plane, x, y)
			this.nodes.set(k, { plane, x, y })
			if (!this.adj.has(k)) this.adj.set(k, new Set())
			return k
		})

		for (const [a, b] of data.edges ?? []) {
			const ka = keys[a]
			const kb = keys[b]
			if (!ka || !kb) continue
			this.adj.get(ka)!.add(kb)
			this.adj.get(kb)!.add(ka)
		}

		for (const [a, tx, ty] of data.links ?? []) {
			const ka = keys[a]
			if (!ka) continue
			const kb = keyOf(plane, tx, ty)
			if (!this.nodes.has(kb)) this.nodes.set(kb, { plane, x: tx, y: ty })
			if (!this.adj.has(kb)) this.adj.set(kb, new Set())
			this.adj.get(ka)!.add(kb)
			this.adj.get(kb)!.add(ka)
		}

		if (data.doors && data.doors.length > 0) {
			let list = this.doorsByPlane.get(plane)
			if (!list) {
				list = []
				this.doorsByPlane.set(plane, list)
			}
			for (const [dx, dy] of data.doors) {
				const dk = keyOf(plane, dx, dy)
				if (!this.doors.has(dk)) {
					this.doors.add(dk)
					list.push([dx, dy])
				}
			}
		}
	}

	nearestNode(plane: number, x: number, y: number, maxSnapPx = DEFAULT_MAX_SNAP_PX): string | null {
		let bestKey: string | null = null
		let bestDist = maxSnapPx
		for (const [k, n] of this.nodes) {
			if (n.plane !== plane) continue
			const d = Math.hypot(n.x - x, n.y - y)
			if (d <= bestDist) {
				bestDist = d
				bestKey = k
			}
		}
		return bestKey
	}

	findPath(
		plane: number,
		start: [number, number],
		goal: [number, number],
		maxSnapPx = DEFAULT_MAX_SNAP_PX
	): WalkerRouteResult {
		if (!this.hasAnyNodes(plane)) {
			return { found: false, points: [], doors: [], distance: 0, reason: "unloaded" }
		}

		const startKey = this.nearestNode(plane, start[0], start[1], maxSnapPx)
		const goalKey = this.nearestNode(plane, goal[0], goal[1], maxSnapPx)
		if (!startKey || !goalKey) {
			return { found: false, points: [], doors: [], distance: 0, reason: "too-far" }
		}

		const goalNode = this.nodes.get(goalKey)!
		const gScore = new Map<string, number>([[startKey, 0]])
		const fScore = new Map<string, number>([
			[
				startKey,
				Math.hypot(
					this.nodes.get(startKey)!.x - goalNode.x,
					this.nodes.get(startKey)!.y - goalNode.y
				)
			]
		])
		const cameFrom = new Map<string, string>()
		const open = new Set<string>([startKey])
		const closed = new Set<string>()

		while (open.size > 0) {
			let current: string | null = null
			let bestF = Infinity
			for (const k of open) {
				const f = fScore.get(k) ?? Infinity
				if (f < bestF) {
					bestF = f
					current = k
				}
			}
			if (!current) break
			if (current === goalKey) {
				const points: [number, number][] = []
				const seenDoors = new Set<string>()
				const doors: [number, number][] = []
				let cur: string | undefined = current
				while (cur) {
					const n = this.nodes.get(cur)!
					points.push([n.x, n.y])
					cur = cameFrom.get(cur)
				}
				points.reverse()

				// Detect traversed doors both at exact nodes and along path segments (real OSRS
				// walker graphs place door markers on the doorway between adjacent nodes).
				const planeDoors = this.doorsByPlane.get(plane) ?? []
				const threshSq = DOOR_PROXIMITY_PX * DOOR_PROXIMITY_PX
				for (let i = 0; i < points.length; i++) {
					const [ax, ay] = points[i]
					const exactKey = keyOf(plane, ax, ay)
					if (this.doors.has(exactKey) && !seenDoors.has(exactKey)) {
						seenDoors.add(exactKey)
						doors.push([ax, ay])
					}
					if (i + 1 < points.length && planeDoors.length > 0) {
						const [bx, by] = points[i + 1]
						const minX = Math.min(ax, bx) - DOOR_PROXIMITY_PX
						const maxX = Math.max(ax, bx) + DOOR_PROXIMITY_PX
						const minY = Math.min(ay, by) - DOOR_PROXIMITY_PX
						const maxY = Math.max(ay, by) + DOOR_PROXIMITY_PX
						for (const [dx, dy] of planeDoors) {
							if (dx < minX || dx > maxX || dy < minY || dy > maxY) continue
							const dk = keyOf(plane, dx, dy)
							if (seenDoors.has(dk)) continue
							if (pointToSegmentDistSq(dx, dy, ax, ay, bx, by) <= threshSq) {
								seenDoors.add(dk)
								doors.push([dx, dy])
							}
						}
					}
				}

				return { found: true, points, doors, distance: gScore.get(goalKey) ?? 0 }
			}

			open.delete(current)
			closed.add(current)
			const cn = this.nodes.get(current)!
			const cg = gScore.get(current) ?? Infinity

			for (const nb of this.adj.get(current) ?? []) {
				if (closed.has(nb)) continue
				const nn = this.nodes.get(nb)
				if (!nn) continue
				const tentative = cg + Math.hypot(nn.x - cn.x, nn.y - cn.y)
				if (tentative < (gScore.get(nb) ?? Infinity)) {
					cameFrom.set(nb, current)
					gScore.set(nb, tentative)
					fScore.set(nb, tentative + Math.hypot(nn.x - goalNode.x, nn.y - goalNode.y))
					open.add(nb)
				}
			}
		}

		return { found: false, points: [], doors: [], distance: 0, reason: "unreachable" }
	}
}

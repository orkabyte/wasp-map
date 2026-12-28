/**
 * Runtime index, entity matching, and Back/Forward travel history for OSRS world-anchored transports.
 * Data schema matches `data_osrs/transports.json` (compiled from Skretzo/shortest-path, BSD-2-Clause).
 */

export type TransportKind = "t" | "a" | "n" | "h"

export interface TransportNetworkDest {
	x: number
	y: number
	p: number
	name: string
	code?: string
	req?: string
}

export interface TransportNetwork {
	label: string
	destinations: TransportNetworkDest[]
}

export interface TransportLink {
	id: number
	k: TransportKind
	opt: string
	name: string
	x: number
	y: number
	p: number
	dx?: number
	dy?: number
	dp?: number
	net?: string
	e?: "obj" | "npc"
	code?: string
	from?: string
	dest?: string
	req?: string
}

export interface TransportDataset {
	version: number
	source?: string
	license?: string
	generatedAt?: string
	networks: Record<string, TransportNetwork>
	links: TransportLink[]
}

export interface ResolvedTransportDest {
	x: number
	y: number
	p: number
	name: string
	opt: string
	code?: string
	req?: string
}

export interface ResolvedTransport {
	id: number
	kind: TransportKind
	entityType: "obj" | "npc" | "any"
	name: string
	opt: string
	origin: { x: number; y: number; p: number }
	originLabel: string
	code?: string
	networkId?: string
	networkLabel?: string
	destinations: ResolvedTransportDest[]
}

export interface TransportEntityQuery {
	locId?: number
	npcId?: number
	gx: number
	gy: number
	plane: number
	sizeX?: number
	sizeY?: number
}

export interface TransportOverlayNode {
	id: number
	kind: TransportKind
	entityType: "obj" | "npc" | "any"
	name: string
	opt: string
	x: number
	y: number
	p: number
	isHub: boolean
	summary: string
	resolved: ResolvedTransport
}

export interface TravelPoint {
	x: number
	y: number
	p: number
	label: string
}

function mergeReqs(a?: string, b?: string): string | undefined {
	const parts: string[] = []
	for (const raw of [a, b]) {
		if (!raw) continue
		for (const item of raw.split(" · ")) {
			const trimmed = item.trim()
			if (trimmed && !parts.includes(trimmed)) parts.push(trimmed)
		}
	}
	return parts.length > 0 ? parts.join(" · ") : undefined
}

function footprintChebyshev(
	px: number,
	py: number,
	gx: number,
	gy: number,
	sizeX = 1,
	sizeY = 1
): number {
	const minX = gx
	const maxX = gx + Math.max(1, sizeX) - 1
	const minY = gy
	const maxY = gy + Math.max(1, sizeY) - 1
	const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0
	const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0
	return Math.max(dx, dy)
}

export function formatTransportDestTitle(dest: ResolvedTransportDest): string {
	if (dest.code && dest.name && dest.name.toUpperCase() !== dest.code.toUpperCase()) {
		return `${dest.code} · ${dest.name}`
	}
	return dest.code || dest.name || `(${dest.x}, ${dest.y}, p${dest.p})`
}

export function formatTransportTooltipSummary(resolved: ResolvedTransport): {
	primary: string
	req?: string
} {
	if (resolved.networkLabel) {
		const count = resolved.destinations.length
		const prefix = resolved.code ? `${resolved.networkLabel} (${resolved.code})` : resolved.networkLabel
		return {
			primary: `${resolved.opt || "Use"} → ${prefix} · ${count} destinations`,
			req: resolved.destinations.length > 0 ? undefined : undefined
		}
	}
	if (resolved.destinations.length === 1) {
		const d = resolved.destinations[0]
		const label = formatTransportDestTitle(d)
		const planeNote = d.p !== resolved.origin.p ? ` · p${d.p}` : ""
		const opt = d.opt || resolved.opt || "Travel"
		return {
			primary: `${opt} → ${label} (${d.x}, ${d.y}${planeNote})`,
			req: d.req
		}
	}
	const opts = [...new Set(resolved.destinations.map((d) => d.opt).filter(Boolean))]
	const verb = opts.length === 1 ? opts[0] : resolved.opt || "Travel"
	return {
		primary: `${verb} → ${resolved.destinations.length} destinations`
	}
}

export class TransportIndex {
	readonly networks: Record<string, TransportNetwork>
	readonly links: TransportLink[]
	private readonly byId = new Map<number, TransportLink[]>()
	private readonly nodesBySquare = new Map<string, TransportOverlayNode[]>()

	constructor(data: TransportDataset) {
		this.networks = data.networks ?? {}
		this.links = Array.isArray(data.links) ? data.links : []

		for (const link of this.links) {
			let list = this.byId.get(link.id)
			if (!list) {
				list = []
				this.byId.set(link.id, list)
			}
			list.push(link)
		}

		this.buildOverlayNodes()
	}

	private buildOverlayNodes(): void {
		// Group links that belong to the same physical object/NPC at the same spot (e.g. Charter Crewmember with 16 dests)
		const groups = new Map<string, TransportLink[]>()
		for (const link of this.links) {
			const key = `${link.p}|${link.id}|${link.e ?? "any"}|${Math.round(link.x / 2)}|${Math.round(link.y / 2)}`
			let list = groups.get(key)
			if (!list) {
				list = []
				groups.set(key, list)
			}
			list.push(link)
		}

		for (const group of groups.values()) {
			const first = group[0]
			const resolved = this.resolveGroup(group, first.e ?? "any")
			if (!resolved || resolved.destinations.length === 0) continue
			const summary = formatTransportTooltipSummary(resolved).primary
			const node: TransportOverlayNode = {
				id: first.id,
				kind: first.k,
				entityType: first.e ?? "any",
				name: first.name,
				opt: first.opt,
				x: first.x,
				y: first.y,
				p: first.p,
				isHub: Boolean(resolved.networkId) || resolved.destinations.length > 1,
				summary,
				resolved
			}
			const sqKey = `${first.p}:${first.x >> 6}:${first.y >> 6}`
			let bucket = this.nodesBySquare.get(sqKey)
			if (!bucket) {
				bucket = []
				this.nodesBySquare.set(sqKey, bucket)
			}
			bucket.push(node)
		}
	}

	private resolveGroup(
		links: TransportLink[],
		entityType: "obj" | "npc" | "any"
	): ResolvedTransport | null {
		if (links.length === 0) return null
		const first = links[0]
		const hubLink = links.find((l) => l.net && this.networks[l.net])

		if (hubLink && hubLink.net) {
			const net = this.networks[hubLink.net]
			const dests: ResolvedTransportDest[] = []
			for (const d of net.destinations) {
				// Skip self-destination (already standing at this hub node)
				if (d.p === hubLink.p && Math.hypot(d.x - hubLink.x, d.y - hubLink.y) <= 4) continue
				dests.push({
					x: d.x,
					y: d.y,
					p: d.p,
					name: d.name,
					opt: hubLink.opt || "Travel",
					code: d.code,
					req: mergeReqs(hubLink.req, d.req)
				})
			}
			dests.sort((a, b) => {
				if (a.code && b.code) return a.code.localeCompare(b.code)
				return a.name.localeCompare(b.name)
			})
			return {
				id: hubLink.id,
				kind: hubLink.k,
				entityType,
				name: hubLink.name || net.label,
				opt: hubLink.opt || "Travel",
				origin: { x: hubLink.x, y: hubLink.y, p: hubLink.p },
				originLabel: hubLink.code
					? `${hubLink.code}${hubLink.dest ? ` · ${hubLink.dest}` : ""}`
					: hubLink.dest || net.label,
				code: hubLink.code,
				networkId: hubLink.net,
				networkLabel: net.label,
				destinations: dests
			}
		}

		const seen = new Set<string>()
		const dests: ResolvedTransportDest[] = []
		for (const l of links) {
			if (l.dx === undefined || l.dy === undefined || l.dp === undefined) continue
			const key = `${l.dx},${l.dy},${l.dp}|${(l.opt || "").toLowerCase()}`
			if (seen.has(key)) continue
			seen.add(key)
			dests.push({
				x: l.dx,
				y: l.dy,
				p: l.dp,
				name: l.dest || `(${l.dx}, ${l.dy}, p${l.dp})`,
				opt: l.opt || first.opt || "Travel",
				req: l.req
			})
		}
		if (dests.length === 0) return null
		dests.sort((a, b) => a.name.localeCompare(b.name))
		return {
			id: first.id,
			kind: first.k,
			entityType,
			name: first.name,
			opt: first.opt,
			origin: { x: first.x, y: first.y, p: first.p },
			originLabel: first.from || first.name || `(${first.x}, ${first.y}, p${first.p})`,
			destinations: dests
		}
	}

	/**
	 * Matches a hovered or clicked 3D object/NPC to its transport link(s), if any.
	 */
	findForEntity(query: TransportEntityQuery): ResolvedTransport | null {
		const isNpc = query.npcId !== undefined
		const id = isNpc ? query.npcId : query.locId
		if (id === undefined) return null

		const candidates = this.byId.get(id)
		if (!candidates || candidates.length === 0) return null

		const maxDist = isNpc ? 12 : 4
		const matched: { link: TransportLink; dist: number }[] = []

		for (const link of candidates) {
			if (link.p !== query.plane) continue
			if (isNpc && link.e === "obj") continue
			if (!isNpc && link.e === "npc") continue
			const dist = footprintChebyshev(
				link.x,
				link.y,
				query.gx,
				query.gy,
				query.sizeX ?? 1,
				query.sizeY ?? 1
			)
			if (dist <= maxDist) {
				matched.push({ link, dist })
			}
		}

		if (matched.length === 0) return null

		// Anchor to the closest matching cluster so two nearby copies of the same ladder ID don't merge
		matched.sort((a, b) => a.dist - b.dist)
		const anchor = matched[0].link
		const cluster = matched
			.filter(
				(m) =>
					Math.max(Math.abs(m.link.x - anchor.x), Math.abs(m.link.y - anchor.y)) <= 4
			)
			.map((m) => m.link)

		return this.resolveGroup(cluster, isNpc ? "npc" : "obj")
	}

	/**
	 * Filters destinations matching a specific OSRS right-click menu option (e.g. "Climb-up" vs "Climb-down").
	 */
	findDestinationsForOption(
		resolved: ResolvedTransport,
		menuOption: string
	): ResolvedTransportDest[] {
		const needle = menuOption.trim().toLowerCase()
		if (!needle) return resolved.destinations
		const exact = resolved.destinations.filter((d) => d.opt.trim().toLowerCase() === needle)
		if (exact.length > 0) return exact
		// Partial prefix fallback (e.g. "Climb" matching "Climb-up" / "Climb-down", or "Travel" matching hub)
		const partial = resolved.destinations.filter(
			(d) =>
				d.opt.trim().toLowerCase().startsWith(needle) ||
				needle.startsWith(d.opt.trim().toLowerCase())
		)
		return partial.length > 0 ? partial : []
	}

	/**
	 * Returns nearby transport nodes on the given plane within `radiusTiles` of `(gx, gy)` for 3D overlay markers.
	 */
	getNearbyNodes(gx: number, gy: number, plane: number, radiusTiles = 72): TransportOverlayNode[] {
		const minMx = (gx - radiusTiles) >> 6
		const maxMx = (gx + radiusTiles) >> 6
		const minMy = (gy - radiusTiles) >> 6
		const maxMy = (gy + radiusTiles) >> 6
		const r2 = radiusTiles * radiusTiles
		const out: TransportOverlayNode[] = []

		for (let mx = minMx; mx <= maxMx; mx++) {
			for (let my = minMy; my <= maxMy; my++) {
				const bucket = this.nodesBySquare.get(`${plane}:${mx}:${my}`)
				if (!bucket) continue
				for (const node of bucket) {
					const dx = node.x - gx
					const dy = node.y - gy
					if (dx * dx + dy * dy <= r2) out.push(node)
				}
			}
		}
		return out
	}

	/**
	 * Best-effort nearby area name derived from known transport labels near `(gx, gy, plane)`.
	 */
	guessAreaLabel(gx: number, gy: number, plane: number): string {
		let best = ""
		let bestDist = 48
		const nodes = this.getNearbyNodes(gx, gy, plane, 48)
		for (const n of nodes) {
			const label = n.resolved.originLabel
			if (!label || label.startsWith("(") || label === n.name) continue
			const d = Math.hypot(n.x - gx, n.y - gy)
			if (d < bestDist) {
				bestDist = d
				best = label
			}
		}
		return best || `(${Math.round(gx)}, ${Math.round(gy)}, p${plane})`
	}
}

export class TravelHistory {
	private entries: TravelPoint[] = []
	private cursor = -1
	private readonly maxEntries: number

	constructor(maxEntries = 30) {
		this.maxEntries = maxEntries
	}

	pushTransition(from: TravelPoint, to: TravelPoint): void {
		// Drop any redo entries ahead of cursor
		if (this.cursor < this.entries.length - 1) {
			this.entries = this.entries.slice(0, this.cursor + 1)
		}
		const current = this.entries[this.cursor]
		const sameAsCurrent =
			current &&
			current.p === from.p &&
			Math.hypot(current.x - from.x, current.y - from.y) <= 8
		if (!sameAsCurrent) {
			this.entries.push(from)
		}
		this.entries.push(to)
		if (this.entries.length > this.maxEntries) {
			const overflow = this.entries.length - this.maxEntries
			this.entries.splice(0, overflow)
		}
		this.cursor = this.entries.length - 1
	}

	canBack(): boolean {
		return this.cursor > 0
	}

	canForward(): boolean {
		return this.cursor >= 0 && this.cursor < this.entries.length - 1
	}

	get hasHistory(): boolean {
		return this.entries.length > 1
	}

	backTarget(): TravelPoint | null {
		return this.canBack() ? this.entries[this.cursor - 1] : null
	}

	forwardTarget(): TravelPoint | null {
		return this.canForward() ? this.entries[this.cursor + 1] : null
	}

	current(): TravelPoint | null {
		return this.cursor >= 0 ? this.entries[this.cursor] : null
	}

	goBack(): TravelPoint | null {
		if (!this.canBack()) return null
		this.cursor -= 1
		return this.entries[this.cursor]
	}

	goForward(): TravelPoint | null {
		if (!this.canForward()) return null
		this.cursor += 1
		return this.entries[this.cursor]
	}

	clear(): void {
		this.entries = []
		this.cursor = -1
	}
}

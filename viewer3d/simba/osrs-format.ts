// Shared native OSRS coordinate & export formatters (Plain, RuneLite, JSON, Lua).

export type CoordMode = "1.4" | "2.0" | "osrs"
export type OsrsExportFormat = "plain" | "runelite" | "json" | "lua"

export const OSRS_FORMATS: readonly OsrsExportFormat[] = ["plain", "runelite", "json", "lua"]

export const OSRS_FORMAT_LABELS: Record<OsrsExportFormat, string> = {
	plain: "Plain",
	runelite: "RuneLite",
	json: "JSON",
	lua: "Lua"
}

export function normalizeCoordMode(value: unknown): CoordMode {
	if (value === "2.0" || value === "osrs") return value
	return "1.4"
}

export function normalizeOsrsFormat(value: unknown): OsrsExportFormat {
	if (value === "runelite" || value === "json" || value === "lua") return value
	return "plain"
}

export function tileToRegionId(gx: number, gy: number): number {
	const rx = Math.floor(gx) >> 6
	const ry = Math.floor(gy) >> 6
	return (rx << 8) | (ry & 0xff)
}

function escapeStr(value: string): string {
	return String(value)
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
}

export function formatOsrsTile(
	x: number,
	y: number,
	plane: number,
	format: OsrsExportFormat = "plain"
): string {
	const gx = Math.floor(x)
	const gy = Math.floor(y)
	const p = Math.max(0, Math.min(3, Math.round(plane || 0)))
	const fmt = normalizeOsrsFormat(format)
	if (fmt === "runelite") return `new WorldPoint(${gx}, ${gy}, ${p})`
	if (fmt === "json") return JSON.stringify({ x: gx, y: gy, plane: p })
	if (fmt === "lua") return `{ x = ${gx}, y = ${gy}, plane = ${p} }`
	return `${gx}, ${gy}, ${p}`
}

export function formatOsrsBox(
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	plane: number,
	format: OsrsExportFormat = "plain"
): string {
	const minX = Math.min(Math.round(x1), Math.round(x2))
	const maxX = Math.max(Math.round(x1), Math.round(x2))
	const minY = Math.min(Math.round(y1), Math.round(y2))
	const maxY = Math.max(Math.round(y1), Math.round(y2))
	const width = Math.max(1, maxX - minX + 1)
	const height = Math.max(1, maxY - minY + 1)
	const p = Math.max(0, Math.min(3, Math.round(plane || 0)))
	const fmt = normalizeOsrsFormat(format)
	if (fmt === "runelite") return `new WorldArea(${minX}, ${minY}, ${width}, ${height}, ${p})`
	if (fmt === "json") {
		return JSON.stringify({ x1: minX, y1: minY, x2: maxX, y2: maxY, plane: p })
	}
	if (fmt === "lua") {
		return `{ x1 = ${minX}, y1 = ${minY}, x2 = ${maxX}, y2 = ${maxY}, plane = ${p} }`
	}
	return `${minX}, ${minY}, ${maxX}, ${maxY}, ${p}`
}

export function formatOsrsCircle(
	cx: number,
	cy: number,
	radiusTiles: number,
	plane: number,
	format: OsrsExportFormat = "plain"
): string {
	const gx = Math.round(cx)
	const gy = Math.round(cy)
	const r = Math.max(1, Math.round(radiusTiles))
	const p = Math.max(0, Math.min(3, Math.round(plane || 0)))
	const fmt = normalizeOsrsFormat(format)
	if (fmt === "runelite") return `new WorldPoint(${gx}, ${gy}, ${p}) /* radius = ${r} */`
	if (fmt === "json") return JSON.stringify({ x: gx, y: gy, radius: r, plane: p })
	if (fmt === "lua") return `{ x = ${gx}, y = ${gy}, radius = ${r}, plane = ${p} }`
	return `${gx}, ${gy}, ${r}, ${p}`
}

export function formatOsrsTileList(
	tiles: readonly [number, number][],
	plane: number,
	format: OsrsExportFormat = "plain"
): string {
	const p = Math.max(0, Math.min(3, Math.round(plane || 0)))
	const fmt = normalizeOsrsFormat(format)
	if (tiles.length === 0) {
		if (fmt === "runelite") return "List.of()"
		if (fmt === "json") return "[]"
		if (fmt === "lua") return "{}"
		return ""
	}
	if (fmt === "runelite") {
		const items = tiles.map(([x, y]) => `new WorldPoint(${Math.floor(x)}, ${Math.floor(y)}, ${p})`)
		if (items.length <= 2) return `List.of(${items.join(", ")})`
		return `List.of(\n\t${items.join(",\n\t")}\n)`
	}
	if (fmt === "json") {
		return JSON.stringify(tiles.map(([x, y]) => ({ x: Math.floor(x), y: Math.floor(y), plane: p })))
	}
	if (fmt === "lua") {
		const items = tiles.map(
			([x, y]) => `{ x = ${Math.floor(x)}, y = ${Math.floor(y)}, plane = ${p} }`
		)
		if (items.length <= 2) return `{ ${items.join(", ")} }`
		return `{\n\t${items.join(",\n\t")}\n}`
	}
	return tiles.map(([x, y]) => `${Math.floor(x)}, ${Math.floor(y)}, ${p}`).join("\n")
}

export function formatOsrsRegionSummary(
	bounds: { minX: number; maxX: number; minY: number; maxY: number },
	plane: number
): string {
	const p = Math.max(0, Math.min(3, Math.round(plane || 0)))
	const rx1 = Math.floor(bounds.minX) >> 6
	const ry1 = Math.floor(bounds.minY) >> 6
	const rx2 = Math.floor(bounds.maxX) >> 6
	const ry2 = Math.floor(bounds.maxY) >> 6
	const regions: number[] = []
	for (let rx = Math.min(rx1, rx2); rx <= Math.max(rx1, rx2); rx++) {
		for (let ry = Math.min(ry1, ry2); ry <= Math.max(ry1, ry2); ry++) {
			regions.push((rx << 8) | (ry & 0xff))
		}
	}
	if (regions.length === 1) {
		return `Region ${regions[0]} (${rx1}, ${ry1}, plane ${p})`
	}
	return `Regions [${regions.join(", ")}] (plane ${p})`
}

export interface OsrsEntityInfo {
	kind: "object" | "npc"
	name: string
	id?: number
	plane: number
	tiles: [number, number][]
	sizeX?: number
	sizeY?: number
	orientation?: number
	actions?: string[]
	combatLevel?: number
}

export function formatOsrsEntity(info: OsrsEntityInfo, format: OsrsExportFormat = "plain"): string {
	const fmt = normalizeOsrsFormat(format)
	const name = String(info.name || "Unknown")
	const id = typeof info.id === "number" && Number.isFinite(info.id) ? Math.round(info.id) : null
	const kind = info.kind === "npc" ? "npc" : "object"
	const plane = Math.max(0, Math.min(3, Math.round(info.plane || 0)))
	const tiles = info.tiles.map(([x, y]): [number, number] => [Math.floor(x), Math.floor(y)])
	const first = tiles[0] ?? [0, 0]
	const regionId = tileToRegionId(first[0], first[1])
	const sizeX = typeof info.sizeX === "number" && info.sizeX > 0 ? Math.round(info.sizeX) : null
	const sizeY = typeof info.sizeY === "number" && info.sizeY > 0 ? Math.round(info.sizeY) : null
	const orientation =
		typeof info.orientation === "number" && Number.isFinite(info.orientation)
			? ((Math.round(info.orientation) % 4) + 4) % 4
			: null
	const actions = (info.actions ?? []).filter(
		(a) => typeof a === "string" && a.trim().length > 0 && a !== "null" && a !== "Hidden"
	)

	if (fmt === "json") {
		const obj = {
			name,
			...(id !== null ? { id } : {}),
			kind,
			...(tiles.length <= 1
				? { tile: { x: first[0], y: first[1], plane } }
				: { tiles: tiles.map(([x, y]) => ({ x, y, plane })) }),
			regionId,
			...(sizeX !== null && sizeY !== null ? { size: { x: sizeX, y: sizeY } } : {}),
			...(orientation !== null ? { orientation } : {}),
			...(actions.length > 0 ? { actions } : {})
		}
		return JSON.stringify(obj, null, 2)
	}

	if (fmt === "runelite") {
		const meta = [
			`${name}${id !== null ? ` (#${id})` : ""}`,
			`Region ${regionId}`,
			...(sizeX !== null && sizeY !== null ? [`Size ${sizeX}x${sizeY}`] : []),
			...(orientation !== null ? [`Orient ${orientation}`] : []),
			...(actions.length > 0 ? [`Actions: ${actions.join(", ")}`] : [])
		]
		const lines = [`// ${meta.join(" | ")}`]
		if (id !== null) {
			lines.push(`final int ${kind === "npc" ? "NPC_ID" : "OBJECT_ID"} = ${id};`)
		}
		if (tiles.length <= 1) {
			lines.push(`WorldPoint tile = new WorldPoint(${first[0]}, ${first[1]}, ${plane});`)
		} else {
			lines.push(`List<WorldPoint> tiles = ${formatOsrsTileList(tiles, plane, "runelite")};`)
		}
		return lines.join("\n")
	}

	if (fmt === "lua") {
		const lines = ["{"]
		lines.push(`\tname = "${escapeStr(name)}",`)
		if (id !== null) lines.push(`\tid = ${id},`)
		lines.push(`\tkind = "${kind}",`)
		if (tiles.length <= 1) {
			lines.push(`\ttile = { x = ${first[0]}, y = ${first[1]}, plane = ${plane} },`)
		} else {
			const inner = tiles
				.map(([x, y]) => `\t\t{ x = ${x}, y = ${y}, plane = ${plane} }`)
				.join(",\n")
			lines.push(`\ttiles = {\n${inner}\n\t},`)
		}
		lines.push(`\tregion = ${regionId},`)
		if (sizeX !== null && sizeY !== null) {
			lines.push(`\tsize = { x = ${sizeX}, y = ${sizeY} },`)
		}
		if (orientation !== null) {
			lines.push(`\torientation = ${orientation},`)
		}
		if (actions.length > 0) {
			lines.push(`\tactions = { ${actions.map((a) => `"${escapeStr(a)}"`).join(", ")} },`)
		}
		lines.push("}")
		return lines.join("\n")
	}

	const lines = [`Name: ${name}${id !== null ? ` (#${id})` : ""}`]
	if (tiles.length <= 1) {
		lines.push(`Tile: ${first[0]}, ${first[1]}, ${plane}`)
	} else {
		lines.push(`Tiles (${tiles.length}):`)
		for (const [x, y] of tiles) {
			lines.push(`  ${x}, ${y}, ${plane}`)
		}
	}
	lines.push(`Region: ${regionId} (${first[0] >> 6}, ${first[1] >> 6})`)
	if (sizeX !== null && sizeY !== null) {
		lines.push(`Size: ${sizeX}x${sizeY}${orientation !== null ? ` (orientation ${orientation})` : ""}`)
	} else if (orientation !== null) {
		lines.push(`Orientation: ${orientation}`)
	}
	if (actions.length > 0) {
		lines.push(`Actions: ${actions.join(", ")}`)
	}
	return lines.join("\n")
}

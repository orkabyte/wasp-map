import {
	formatAcaCode,
	isSimba1400Formula,
	isSimba2000Space,
	type AcaColorResult,
	type Simba2000Space
} from "./aca"
import {
	OBJECT_ORIGIN_Y,
	PLANE_X_OFFSET,
	WALKER_ORIGIN_X,
	simba2000CoordToWalker1400,
	walker1400CoordToSimba2000
} from "./coords"
import type { Cts2Color } from "./cts2"

export const DEFAULT_NPC_RADIUS_PX = 30 // SRL-T TRSNPCV2 default DotFilter radius (30 walker px = 7.5 tiles)

export interface SimbaEntityDef {
	kind: "object" | "npc"
	varName: string
	size: [number, number, number] // [sizeX, sizeY, height in tiles]
	coordinates: [number, number][] // Simba 1.4 walker coords
	rotations: number[]
	/** NPC DotFilter wandering radius in walker pixels (1 tile = 4 px; default 30). */
	radius?: number
	offset: [number, number, number]
	colors: Cts2Color[]
	/** Optional full ACA color specs (preserves CTS0/CTS1/CTS2 and Simba 2.0 RGB/HSL/HSV/LAB/LCH/DELTAE). */
	acaColors?: AcaColorResult[]
	upText: string[]
}

export interface ParsedSimbaEntityResult {
	valid: boolean
	def: SimbaEntityDef
	error?: string
}

function parsePascalStringList(inner: string): string[] {
	const out: string[] = []
	const re = /'((?:''|[^'])*)'/g
	let m: RegExpExecArray | null
	while ((m = re.exec(inner)) !== null) {
		out.push(m[1].replace(/''/g, "'"))
	}
	return out
}

function parsePascalColorLiteral(raw: string): number {
	const t = raw.trim()
	if (t.startsWith("$")) return parseInt(t.slice(1), 16) & 0xffffff
	if (/^0x/i.test(t)) return parseInt(t.slice(2), 16) & 0xffffff
	return Number(t) & 0xffffff
}

function toCts2Compat(spec: AcaColorResult): Cts2Color {
	if (spec.formula === "CTS2") {
		return {
			color: spec.color & 0xffffff,
			tol: Math.max(1, Math.round(spec.tolerance)),
			hueMod: Math.max(0.01, Number(spec.mods[0].toFixed(2))),
			satMod: Math.max(0.01, Number(spec.mods[1].toFixed(2)))
		}
	}
	if (spec.formula === "CTS0" || spec.formula === "CTS1") {
		return {
			color: spec.color & 0xffffff,
			tol: Math.max(1, Math.round(spec.tolerance)),
			hueMod: 0.2,
			satMod: 0.2
		}
	}
	return {
		color: spec.color & 0xffffff,
		tol: Math.max(1, Math.round(spec.tolerance)),
		hueMod: Math.max(0.01, Number((spec.mods[0] || 0.2).toFixed(2))),
		satMod: Math.max(0.01, Number((spec.mods[1] || 0.2).toFixed(2)))
	}
}

function formatColorFor1400(spec: AcaColorResult): string {
	if (isSimba1400Formula(spec.formula)) {
		return formatAcaCode(spec)
	}
	const c = toCts2Compat(spec)
	return `CTS2(${c.color}, ${c.tol}, ${c.hueMod.toFixed(2)}, ${c.satMod.toFixed(2)})`
}

function formatColorFor2000(spec: AcaColorResult): string {
	if (isSimba2000Space(spec.formula)) {
		return formatAcaCode(spec)
	}
	const color = spec.color & 0xffffff
	const tol = Math.max(0, Number(spec.tolerance)).toFixed(2)
	if (spec.formula === "CTS2") {
		const m0 = Math.max(0.01, Number(spec.mods[0] || 1)).toFixed(2)
		const m1 = Math.max(0.01, Number(spec.mods[1] || 1)).toFixed(2)
		return `[${color}, ${tol}, EColorSpace.HSL, [${m0}, ${m1}, 1.00]]`
	}
	return `[${color}, ${tol}, EColorSpace.RGB]`
}

function parseColorSpecsFromSnippet(code: string): {
	colors: Cts2Color[]
	acaColors: AcaColorResult[]
} {
	const matches: Array<{ index: number; spec: AcaColorResult }> = []

	// 1. CTS0 / CTS1 / CTS2(...)
	const ctsRe =
		/\bCTS([012])\s*\(\s*(\$[0-9a-fA-F]{1,6}|0x[0-9a-fA-F]{1,6}|\d+)\s*,\s*([-\d.]+)(?:\s*,\s*([-\d.]+)\s*,\s*([-\d.]+))?\s*\)/gi
	for (const m of code.matchAll(ctsRe)) {
		const idx = m.index ?? 0
		const mode = m[1]
		const color = parsePascalColorLiteral(m[2])
		const tol = Number(m[3])
		if (!Number.isFinite(tol)) continue
		if (mode === "0") {
			matches.push({ index: idx, spec: { formula: "CTS0", color, tolerance: tol, mods: [0, 0, 0] } })
		} else if (mode === "1") {
			matches.push({ index: idx, spec: { formula: "CTS1", color, tolerance: tol, mods: [0, 0, 0] } })
		} else {
			const hueMod = m[4] !== undefined ? Number(m[4]) : 0.2
			const satMod = m[5] !== undefined ? Number(m[5]) : 0.2
			matches.push({
				index: idx,
				spec: {
					formula: "CTS2",
					color,
					tolerance: tol,
					mods: [Number.isFinite(hueMod) ? hueMod : 0.2, Number.isFinite(satMod) ? satMod : 0.2, 0]
				}
			})
		}
	}

	// 2. Simba 2.0 [color, tol, EColorSpace.X] or [color, tol, EColorSpace.X, [m0, m1(, m2)]]
	const s2kRe =
		/(?:\[|ColorTolerance\s*\()\s*(\$[0-9a-fA-F]{1,6}|0x[0-9a-fA-F]{1,6}|\d+)\s*,\s*([-\d.]+)\s*,\s*(?:EColorSpace\.)?(RGB|HSL|HSV|LAB|LCH|DELTAE)(?:\s*,\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)(?:\s*,\s*([-\d.]+))?\s*\])?\s*[\])]/gi
	for (const m of code.matchAll(s2kRe)) {
		const idx = m.index ?? 0
		const color = parsePascalColorLiteral(m[1])
		const tol = Number(m[2])
		const space = m[3].toUpperCase() as Simba2000Space
		if (!Number.isFinite(tol)) continue
		const m0 = m[4] !== undefined ? Number(m[4]) : 1
		const m1 = m[5] !== undefined ? Number(m[5]) : 1
		const m2 = m[6] !== undefined ? Number(m[6]) : 1
		matches.push({
			index: idx,
			spec: {
				formula: space,
				color,
				tolerance: tol,
				mods: [
					Number.isFinite(m0) ? m0 : 1,
					Number.isFinite(m1) ? m1 : 1,
					Number.isFinite(m2) ? m2 : 1
				]
			}
		})
	}

	matches.sort((a, b) => a.index - b.index)
	const acaColors = matches.map((m) => m.spec)
	const colors = acaColors.map(toCts2Compat)
	return { colors, acaColors }
}

/**
 * Parses a Simba 1.4 (`TRSObjectV2` / `TRSNPCV2`) or Simba 2.0 (`Setup` / `TEntity.Create`)
 * snippet and reports whether the snippet contains a recognizable entity definition.
 */
export function parseSimbaEntitySnippetDetailed(
	code: string,
	defaultPlane = 0
): ParsedSimbaEntityResult {
	const trimmed = code.trim()

	const tEntityCreate = code.match(
		/(\w+)\s*:=\s*TEntity\.Create\s*\(\s*[^,]+,\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]\s*,\s*([-\d.]+)\s*,\s*\[(\s*(?:\[\s*[-\d.]+\s*,\s*[-\d.]+\s*\]\s*,?\s*)*)\](?:\s*,\s*\[((?:[^\]']|'(?:''|[^'])*')*)\])?/i
	)
	const tObjectCreate = !tEntityCreate
		? code.match(
				/(\w+)\s*:=\s*TObject\.Create\s*\(\s*[^,]+,\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]\s*,\s*\[(\s*(?:\[\s*[-\d.]+\s*,\s*[-\d.]+\s*\]\s*,?\s*)*)\](?:\s*,\s*\[((?:[^\]']|'(?:''|[^'])*')*)\])?/i
			)
		: null
	const npcSetupEx = code.match(
		/(\w+)\.SetupEx\s*\(\s*(\d+)\s*,\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]\s*,\s*\[([\s\S]*?)\]\s*\)/i
	)
	const objSetupEx = !npcSetupEx
		? code.match(
				/(\w+)\.SetupEx\s*\(\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]\s*,\s*\[([\s\S]*?)\]\s*\)/i
			)
		: null
	const objSetup2000 =
		!npcSetupEx && !objSetupEx && !tObjectCreate
			? code.match(
					/(\w+)\.Setup\s*\(\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]\s*,\s*\[([\s\S]*?)\]\s*\)/i
				)
			: null

	const nameMatch =
		tEntityCreate ??
		tObjectCreate ??
		npcSetupEx ??
		objSetupEx ??
		objSetup2000 ??
		code.match(/(\w+)\.(?:SetupEx|SetupUpText|Setup|Coordinates|Size|Finder)/i)
	const varName = nameMatch ? nameMatch[1] : "Obj"
	const isNpc = Boolean(
		tEntityCreate ||
			npcSetupEx ||
			(!tObjectCreate && (/EDot\.NPC|TRSNPC/i.test(code) || /npc/i.test(varName)))
	)
	const kind: "object" | "npc" = isNpc ? "npc" : "object"

	let size: [number, number, number] = [1, 1, 4]
	let radius: number | undefined = isNpc ? DEFAULT_NPC_RADIUS_PX : undefined
	let coordsSource = ""
	let coordSpace: "walker1400" | "walker2000" | "tiles" = "walker1400"

	if (tEntityCreate) {
		size = [Number(tEntityCreate[2]), Number(tEntityCreate[3]), Number(tEntityCreate[4])]
		radius = Math.max(4, Math.round(Number(tEntityCreate[5]) || DEFAULT_NPC_RADIUS_PX))
		coordsSource = tEntityCreate[6]
		coordSpace = "walker2000"
	} else if (tObjectCreate) {
		size = [Number(tObjectCreate[2]), Number(tObjectCreate[3]), Number(tObjectCreate[4])]
		coordsSource = tObjectCreate[5]
		coordSpace = "walker2000"
	} else if (npcSetupEx) {
		radius = Math.max(4, Math.round(Number(npcSetupEx[2]) || DEFAULT_NPC_RADIUS_PX))
		size = [Number(npcSetupEx[3]), Number(npcSetupEx[4]), Number(npcSetupEx[5])]
		coordsSource = npcSetupEx[6]
	} else if (objSetupEx) {
		size = [Number(objSetupEx[2]), Number(objSetupEx[3]), Number(objSetupEx[4])]
		coordsSource = objSetupEx[5]
	} else if (objSetup2000) {
		size = [Number(objSetup2000[2]), Number(objSetup2000[3]), Number(objSetup2000[4])]
		coordsSource = objSetup2000[5]
		coordSpace = "tiles"
	} else {
		const sizeAssign = code.match(
			/\.Size\s*:=\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/i
		)
		if (sizeAssign) size = [Number(sizeAssign[1]), Number(sizeAssign[2]), Number(sizeAssign[3])]
		coordsSource = code.match(/\.Coordinates\s*:=\s*\[([\s\S]*?)\]\s*;/i)?.[1] ?? ""
	}

	const coordinates: [number, number][] = []
	for (const m of coordsSource.matchAll(/\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/g)) {
		const rawX = Number(m[1])
		const rawY = Number(m[2])
		if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue
		if (coordSpace === "tiles") {
			const wx = Math.round(rawX * 4 - WALKER_ORIGIN_X + defaultPlane * PLANE_X_OFFSET)
			const wy = Math.round(OBJECT_ORIGIN_Y - rawY * 4)
			coordinates.push([wx, wy])
		} else if (coordSpace === "walker2000") {
			coordinates.push(simba2000CoordToWalker1400(rawX, rawY, kind))
		} else {
			coordinates.push([rawX, rawY])
		}
	}

	const rotations: number[] = []
	const rotMatch = code.match(/\.Rotations\s*:=\s*\[([^\]]*)\]/i)
	if (rotMatch) {
		for (const n of rotMatch[1].matchAll(/[-\d.]+/g)) rotations.push(Number(n[0]))
	}

	let offset: [number, number, number] = [0, 0, 0]
	const offMatch = code.match(
		/\.Offset\s*:=\s*\[\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\]/i
	)
	if (offMatch) offset = [Number(offMatch[1]), Number(offMatch[2]), Number(offMatch[3])]

	const { colors, acaColors } = parseColorSpecsFromSnippet(code)

	const upText: string[] = []
	const utMatch =
		code.match(/\.SetupUpText\s*\(\s*\[((?:[^\]']|'(?:''|[^'])*')*)\]\s*\)/i) ??
		code.match(/\.UpText\s*:=\s*\[((?:[^\]']|'(?:''|[^'])*')*)\]/i)
	if (utMatch) {
		upText.push(...parsePascalStringList(utMatch[1]))
	} else if (tEntityCreate?.[7]) {
		upText.push(...parsePascalStringList(tEntityCreate[7]))
	} else if (tObjectCreate?.[6]) {
		upText.push(...parsePascalStringList(tObjectCreate[6]))
	}

	const def: SimbaEntityDef = {
		kind,
		varName,
		size,
		coordinates,
		rotations,
		radius,
		offset,
		colors,
		...(acaColors.length > 0 ? { acaColors } : {}),
		upText
	}

	// Validate bracket balance & minimum structure so mid-edit typing doesn't wipe the scene
	if (!trimmed) {
		return { valid: false, def, error: "Snippet is empty" }
	}
	const sizeValid = size.every((n) => Number.isFinite(n) && n > 0)
	if (!sizeValid) {
		return { valid: false, def, error: "Size values must be positive numbers" }
	}
	const hasSetup = Boolean(tEntityCreate || tObjectCreate || npcSetupEx || objSetupEx || objSetup2000)
	if (!hasSetup && coordinates.length === 0 && colors.length === 0 && upText.length === 0) {
		return {
			valid: false,
			def,
			error: "Expected SetupEx(...), TObject.Create(...), TEntity.Create(...), or Coordinates"
		}
	}
	if (hasSetup && coordinates.length === 0) {
		return { valid: false, def, error: "No valid [x, y] coordinates parsed" }
	}

	return { valid: true, def }
}

export function parseSimbaEntitySnippet(code: string): SimbaEntityDef {
	return parseSimbaEntitySnippetDetailed(code).def
}

function safeVarIdent(raw: string, kind: "object" | "npc"): string {
	const trimmed = String(raw || "").trim()
	if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(trimmed)) return trimmed
	const cleaned = trimmed
		.replace(/[^A-Za-z0-9_]/g, "")
		.replace(/^[0-9]+/, "")
		.slice(0, 64)
	return cleaned || (kind === "npc" ? "NpcTarget" : "ObjTarget")
}

function safeFinite(n: number, fallback = 0): number {
	return typeof n === "number" && Number.isFinite(n) ? n : fallback
}

function safePascalLit(raw: string): string {
	return String(raw || "")
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/'/g, "''")
}

export function formatSimba1400(def: SimbaEntityDef): string {
	const varName = safeVarIdent(def.varName, def.kind)
	const s0 = safeFinite(def.size[0], 1)
	const s1 = safeFinite(def.size[1], 1)
	const s2 = safeFinite(def.size[2], 1)
	const coords = def.coordinates
		.map(([x, y]) => `[${safeFinite(x)}, ${safeFinite(y)}]`)
		.join(", ")
	const lines: string[] = []
	if (def.kind === "npc") {
		const radius = Math.max(
			4,
			Math.round(safeFinite(def.radius ?? DEFAULT_NPC_RADIUS_PX, DEFAULT_NPC_RADIUS_PX))
		)
		lines.push(`${varName}.SetupEx(${radius}, [${s0}, ${s1}, ${s2}], [${coords}]);`)
	} else {
		lines.push(`${varName}.SetupEx([${s0}, ${s1}, ${s2}], [${coords}]);`)
		const rots = def.rotations.map((r) => safeFinite(r, 0))
		if (rots.some((r) => r !== 0)) {
			lines.push(`${varName}.Rotations := [${rots.join(", ")}];`)
		}
	}
	const o0 = safeFinite(def.offset[0], 0)
	const o1 = safeFinite(def.offset[1], 0)
	const o2 = safeFinite(def.offset[2], 0)
	if (o0 !== 0 || o1 !== 0 || o2 !== 0) {
		lines.push(`${varName}.Offset := [${o0}, ${o1}, ${o2}];`)
	}
	if (def.upText.length > 0) {
		const upTextList = def.upText.map((t) => `'${safePascalLit(t)}'`).join(", ")
		lines.push(
			def.kind === "npc"
				? `${varName}.SetupUpText([${upTextList}]);`
				: `${varName}.UpText := [${upTextList}];`
		)
	}
	if (def.acaColors && def.acaColors.length > 0) {
		for (const spec of def.acaColors) {
			lines.push(`${varName}.Finder.Colors += ${formatColorFor1400(spec)};`)
		}
	} else {
		for (const c of def.colors) {
			lines.push(
				`${varName}.Finder.Colors += CTS2(${Math.round(safeFinite(c.color)) & 0xffffff}, ${safeFinite(c.tol)}, ${safeFinite(c.hueMod).toFixed(2)}, ${safeFinite(c.satMod).toFixed(2)});`
			)
		}
	}
	return lines.join("\n")
}

export function formatSimba2000(def: SimbaEntityDef): string {
	const varName = safeVarIdent(def.varName, def.kind)
	const s0 = safeFinite(def.size[0], 1)
	const s1 = safeFinite(def.size[1], 1)
	const s2 = safeFinite(def.size[2], 1)
	const o0 = safeFinite(def.offset[0], 0)
	const o1 = safeFinite(def.offset[1], 0)
	const o2 = safeFinite(def.offset[2], 0)
	const formatColorLines = (): string[] => {
		if (def.acaColors && def.acaColors.length > 0) {
			return def.acaColors.map((spec) => `${varName}.Finder.Colors += ${formatColorFor2000(spec)};`)
		}
		return def.colors.map(
			(c) =>
				`${varName}.Finder.Colors += [${Math.round(safeFinite(c.color)) & 0xffffff}, ${safeFinite(c.tol).toFixed(2)}, EColorSpace.HSL, [${safeFinite(c.hueMod).toFixed(2)}, ${safeFinite(c.satMod).toFixed(2)}, 1.00]];`
		)
	}

	if (def.kind === "npc") {
		const coords = def.coordinates
			.map(([x, y]) => {
				const [x2, y2] = walker1400CoordToSimba2000(safeFinite(x), safeFinite(y), "npc")
				return `[${x2}, ${y2}]`
			})
			.join(", ")
		const radius = Math.max(
			4,
			Math.round(safeFinite(def.radius ?? DEFAULT_NPC_RADIUS_PX, DEFAULT_NPC_RADIUS_PX))
		)
		const upTextList = def.upText.map((t) => `'${safePascalLit(t)}'`).join(", ")
		const lines = [
			`// Simba 2.0 TEntity (WaspLib-2000 global coords + DotFilter radius in px)`,
			`${varName} := TEntity.Create(Map.Walker, [${s0}, ${s1}, ${s2}], ${radius}, [${coords}], [${upTextList}], [EDot.NPC]);`
		]
		if (o0 !== 0 || o1 !== 0 || o2 !== 0) {
			lines.push(`${varName}.Offset := [${o0}, ${o1}, ${o2}];`)
		}
		lines.push(...formatColorLines())
		return lines.join("\n")
	}

	const coords = def.coordinates
		.map(([x, y]) => {
			const [x2, y2] = walker1400CoordToSimba2000(safeFinite(x), safeFinite(y), "object")
			return `[${x2}, ${y2}]`
		})
		.join(", ")
	const upTextList = def.upText.map((t) => `'${safePascalLit(t)}'`).join(", ")
	const lines = [
		`// Simba 2.0 TObject (WaspLib-2000 global coords)`,
		`${varName} := TObject.Create(Map.Walker, [${s0}, ${s1}, ${s2}], [${coords}]${upTextList ? `, [${upTextList}]` : ""});`
	]
	const rots = def.rotations.map((r) => safeFinite(r, 0))
	if (rots.some((r) => r !== 0)) {
		lines.push(`${varName}.Rotations := [${rots.join(", ")}];`)
	}
	if (o0 !== 0 || o1 !== 0 || o2 !== 0) {
		lines.push(`${varName}.Offset := [${o0}, ${o1}, ${o2}];`)
	}
	lines.push(...formatColorLines())
	return lines.join("\n")
}

/** Returns 8 [x, yHeight, z] world corners for a Simba cuboid anchored at terrain height `baseY`. */
export function cuboidCornersWorld(
	centerTileX: number,
	centerTileZ: number,
	baseY: number,
	size: [number, number, number],
	rotation: number,
	offset: [number, number, number]
): [number, number, number][] {
	const swapped = rotation === 1 || rotation === 3
	const halfX = (swapped ? size[1] : size[0]) / 2
	const halfZ = (swapped ? size[0] : size[1]) / 2
	const cx = centerTileX + offset[0]
	const cz = centerTileZ + offset[1]
	const y0 = baseY + offset[2]
	const y1 = y0 + size[2]

	return [
		[cx - halfX, y0, cz - halfZ],
		[cx + halfX, y0, cz - halfZ],
		[cx + halfX, y0, cz + halfZ],
		[cx - halfX, y0, cz + halfZ],
		[cx - halfX, y1, cz - halfZ],
		[cx + halfX, y1, cz - halfZ],
		[cx + halfX, y1, cz + halfZ],
		[cx - halfX, y1, cz + halfZ]
	]
}

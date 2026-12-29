import { deflateRaw, inflateRaw } from "pako"
import {
	MAX_ACA_SLOTS,
	SIMBA_1400_FORMULAS,
	SIMBA_2000_SPACES,
	type AcaColorResult,
	type AcaFormula
} from "./simba/aca"
import type { Cts2Color } from "./simba/cts2"
import type { AcaShareSlot, AcaShareState, FinderScope } from "./ui/aca-panel"

export interface ShareCameraState {
	gx: number
	gy: number
	p: number
	yaw: number
	pitch: number
	z?: number
	m?: "orbit" | "freecam"
	b?: 0.6 | 0.7 | 0.8 | 0.9
	r?: boolean
	d?: number
	nb?: "moving" | "frozen" | "hidden"
	mb?: "moving" | "frozen" | "hidden"
}

export interface ShareEntityState {
	k: "object" | "npc"
	id?: number
	n: string
	dn?: string
	s: [number, number, number]
	c: [number, number][]
	rot?: number[]
	rad?: number
	o?: [number, number, number]
	u?: string[]
	col?: Cts2Color[]
	acaCol?: AcaColorResult[]
	dump?: number[]
}

export interface ShareRouteState {
	s?: [number, number] | null
	e?: [number, number] | null
	p?: number
}

export interface WorkbenchSharePayload {
	v: 1
	view?: "split" | "3d"
	sv?: "1.4" | "2.0" | "osrs"
	of?: "plain" | "runelite" | "json" | "lua"
	dr?: boolean
	tab?: "entity" | "aca"
	cam: ShareCameraState
	ent?: ShareEntityState
	aca?: AcaShareState
	rt?: ShareRouteState
}

const MAX_TOKEN_LENGTH = 16_384
const MAX_DECOMPRESSED_BYTES = 131_072
const MAX_ENTITY_COORDS = 256
const MAX_ENTITY_UPTEXT = 8
const MAX_ENTITY_COLORS = 16
const MAX_ENTITY_DUMP = 128
const MAX_SLOT_COLORS = 64
const MAX_LABEL_LENGTH = 80
const MAX_IDENT_LENGTH = 64

const VALID_ACA_FORMULAS = new Set<string>([...SIMBA_1400_FORMULAS, ...SIMBA_2000_SPACES])
const VALID_BRIGHTNESS = new Set<number>([0.6, 0.7, 0.8, 0.9])
const VALID_BEHAVIORS = new Set<string>(["moving", "frozen", "hidden"])

function isRecord(v: unknown): v is Record<string, unknown> {
	return Boolean(v) && typeof v === "object" && !Array.isArray(v)
}

function finiteNum(v: unknown, min: number, max: number): number | null {
	if (typeof v !== "number" || !Number.isFinite(v)) return null
	return Math.max(min, Math.min(max, v))
}

function finiteInt(v: unknown, min: number, max: number): number | null {
	const n = finiteNum(v, min, max)
	return n === null ? null : Math.round(n)
}

function sanitizePlainText(v: unknown, maxLen = MAX_LABEL_LENGTH): string | null {
	if (typeof v !== "string") return null
	const cleaned = v
		.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, maxLen)
	return cleaned.length > 0 ? cleaned : null
}

function sanitizeIdentifier(v: unknown, kind: "object" | "npc"): string {
	if (typeof v === "string") {
		const trimmed = v.trim()
		if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(trimmed)) {
			return trimmed
		}
		const rebuilt = trimmed
			.replace(/[^A-Za-z0-9_]/g, "")
			.replace(/^[0-9]+/, "")
			.slice(0, MAX_IDENT_LENGTH)
		if (rebuilt.length > 0) return rebuilt
	}
	return kind === "npc" ? "NpcTarget" : "ObjTarget"
}

function parseTuple3(
	v: unknown,
	min: number,
	max: number
): [number, number, number] | null {
	if (!Array.isArray(v) || v.length !== 3) return null
	const a = finiteNum(v[0], min, max)
	const b = finiteNum(v[1], min, max)
	const c = finiteNum(v[2], min, max)
	if (a === null || b === null || c === null) return null
	return [a, b, c]
}

function parsePair(v: unknown, min = -200_000, max = 200_000): [number, number] | null {
	if (!Array.isArray(v) || v.length !== 2) return null
	const a = finiteNum(v[0], min, max)
	const b = finiteNum(v[1], min, max)
	if (a === null || b === null) return null
	return [a, b]
}

function parseAcaFormula(v: unknown): AcaFormula | null {
	return typeof v === "string" && VALID_ACA_FORMULAS.has(v) ? (v as AcaFormula) : null
}

function sanitizeCamera(raw: unknown): ShareCameraState | null {
	if (!isRecord(raw)) return null
	const gx = finiteNum(raw.gx, 0, 16_384)
	const gy = finiteNum(raw.gy, 0, 16_384)
	if (gx === null || gy === null) return null
	const p = finiteInt(raw.p, 0, 3) ?? 0
	const yaw = finiteNum(raw.yaw, -100, 100) ?? 0
	const pitch = finiteNum(raw.pitch, -10, 10) ?? 0.55

	const cam: ShareCameraState = { gx, gy, p, yaw, pitch }
	const z = finiteNum(raw.z, -100, 100)
	if (z !== null) cam.z = z
	if (raw.m === "orbit" || raw.m === "freecam") cam.m = raw.m
	if (typeof raw.b === "number" && VALID_BRIGHTNESS.has(raw.b)) {
		cam.b = raw.b as 0.6 | 0.7 | 0.8 | 0.9
	}
	if (typeof raw.r === "boolean") cam.r = raw.r
	const d = finiteNum(raw.d, 10, 200)
	if (d !== null) cam.d = d
	if (typeof raw.nb === "string" && VALID_BEHAVIORS.has(raw.nb)) {
		cam.nb = raw.nb as ShareCameraState["nb"]
	}
	if (typeof raw.mb === "string" && VALID_BEHAVIORS.has(raw.mb)) {
		cam.mb = raw.mb as ShareCameraState["mb"]
	}
	return cam
}

function sanitizeEntity(raw: unknown): ShareEntityState | undefined {
	if (!isRecord(raw)) return undefined
	if (raw.k !== "object" && raw.k !== "npc") return undefined
	const kind = raw.k
	const size = parseTuple3(raw.s, 0.05, 32)
	if (!size) return undefined
	if (!Array.isArray(raw.c)) return undefined
	const coords: [number, number][] = []
	for (const item of raw.c.slice(0, MAX_ENTITY_COORDS)) {
		const pair = parsePair(item)
		if (pair) coords.push(pair)
	}
	if (coords.length === 0) return undefined

	const ent: ShareEntityState = {
		k: kind,
		n: sanitizeIdentifier(raw.n, kind),
		s: size,
		c: coords
	}
	const id = finiteInt(raw.id, 0, 1_000_000)
	if (id !== null) ent.id = id
	const dn = sanitizePlainText(raw.dn)
	if (dn) ent.dn = dn

	if (Array.isArray(raw.rot)) {
		const rots: number[] = []
		for (let i = 0; i < coords.length; i++) {
			const r = finiteNum(raw.rot[i], -360, 360) ?? 0
			rots.push(r)
		}
		ent.rot = rots
	}
	const rad = finiteNum(raw.rad, 4, 128)
	if (rad !== null) ent.rad = rad
	const offset = parseTuple3(raw.o, -32, 32)
	if (offset) ent.o = offset

	if (Array.isArray(raw.u)) {
		const upText: string[] = []
		for (const item of raw.u.slice(0, MAX_ENTITY_UPTEXT)) {
			const clean = sanitizePlainText(item)
			if (clean) upText.push(clean)
		}
		if (upText.length > 0) ent.u = upText
	}

	if (Array.isArray(raw.col)) {
		const cols: Cts2Color[] = []
		for (const item of raw.col.slice(0, MAX_ENTITY_COLORS)) {
			if (!isRecord(item)) continue
			const color = finiteInt(item.color, 0, 0xffffff)
			const tol = finiteNum(item.tol, 0, 255)
			const hueMod = finiteNum(item.hueMod, 0, 20)
			const satMod = finiteNum(item.satMod, 0, 20)
			if (color !== null && tol !== null && hueMod !== null && satMod !== null) {
				cols.push({ color, tol, hueMod, satMod })
			}
		}
		if (cols.length > 0) ent.col = cols
	}

	if (Array.isArray(raw.acaCol)) {
		const specs: AcaColorResult[] = []
		for (const item of raw.acaCol.slice(0, MAX_ACA_SLOTS)) {
			if (!isRecord(item)) continue
			const formula = parseAcaFormula(item.formula)
			const color = finiteInt(item.color, 0, 0xffffff)
			const tolerance = finiteNum(item.tolerance, 0, 255)
			const mods = parseTuple3(item.mods, 0, 20)
			if (formula && color !== null && tolerance !== null && mods) {
				specs.push({ formula, color, tolerance, mods })
			}
		}
		if (specs.length > 0) ent.acaCol = specs
	}

	if (Array.isArray(raw.dump)) {
		const dump: number[] = []
		for (const item of raw.dump.slice(0, MAX_ENTITY_DUMP)) {
			const c = finiteInt(item, 0, 0xffffff)
			if (c !== null) dump.push(c)
		}
		if (dump.length > 0) ent.dump = dump
	}

	return ent
}

function sanitizeAca(raw: unknown): AcaShareState | undefined {
	if (!isRecord(raw) || !Array.isArray(raw.slots)) return undefined
	const slots: AcaShareSlot[] = []
	for (const item of raw.slots.slice(0, MAX_ACA_SLOTS)) {
		if (!isRecord(item)) continue
		const f = parseAcaFormula(item.f)
		if (!f) continue
		const slot: AcaShareSlot = { f }
		if (typeof item.h === "boolean") slot.h = item.h
		if (typeof item.k === "boolean") slot.k = item.k
		if (isRecord(item.m)) {
			const c = finiteInt(item.m.c, 0, 0xffffff)
			const t = finiteNum(item.m.t, 0, 255)
			const d = parseTuple3(item.m.d, 0, 20)
			if (c !== null && t !== null && d) {
				slot.m = { c, t, d }
			}
		} else if (Array.isArray(item.c)) {
			const cols: number[] = []
			for (const entry of item.c.slice(0, MAX_SLOT_COLORS)) {
				const c = finiteInt(entry, 0, 0xffffff)
				if (c !== null) cols.push(c)
			}
			if (cols.length > 0) slot.c = cols
		}
		slots.push(slot)
	}
	if (slots.length === 0) return undefined

	const activeIndex = finiteInt(raw.activeIndex, 0, slots.length - 1) ?? 0
	const highlightMode = raw.highlightMode === "multi" ? "multi" : "active"
	const out: AcaShareState = {
		slots,
		activeIndex,
		highlightMode
	}
	if (typeof raw.dimNonMatches === "boolean") out.dimNonMatches = raw.dimNonMatches
	if (typeof raw.debugColorOn === "boolean") out.debugColorOn = raw.debugColorOn

	if (isRecord(raw.finder)) {
		const scope: FinderScope = raw.finder.scope === "cuboid" ? "cuboid" : "full"
		out.finder = {
			grow: finiteInt(raw.finder.grow, 0, 64) ?? 0,
			erode: finiteInt(raw.finder.erode, 0, 64) ?? 0,
			cluster: finiteInt(raw.finder.cluster, 0, 128) ?? 4,
			minShort: finiteInt(raw.finder.minShort, 0, 4096) ?? 0,
			maxShort: finiteInt(raw.finder.maxShort, 0, 4096) ?? 0,
			minLong: finiteInt(raw.finder.minLong, 0, 4096) ?? 0,
			maxLong: finiteInt(raw.finder.maxLong, 0, 4096) ?? 0,
			scope
		}
	}
	return out
}

function sanitizeRoute(raw: unknown): ShareRouteState | undefined {
	if (!isRecord(raw)) return undefined
	const s = raw.s === null ? null : (parsePair(raw.s) ?? undefined)
	const e = raw.e === null ? null : (parsePair(raw.e) ?? undefined)
	const p = finiteInt(raw.p, 0, 3) ?? undefined
	if (s === undefined && e === undefined) return undefined
	const out: ShareRouteState = {}
	if (s !== undefined) out.s = s
	if (e !== undefined) out.e = e
	if (p !== undefined) out.p = p
	return out
}

function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = ""
	const chunkSize = 0x8000
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

function base64UrlToBytes(token: string): Uint8Array | null {
	if (!token || token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) {
		return null
	}
	const padded = token.replace(/-/g, "+").replace(/_/g, "/")
	const padLen = (4 - (padded.length % 4)) % 4
	try {
		const binary = atob(padded + "=".repeat(padLen))
		const out = new Uint8Array(binary.length)
		for (let i = 0; i < binary.length; i++) {
			out[i] = binary.charCodeAt(i)
		}
		return out
	} catch {
		return null
	}
}

function roundNum(n: number, decimals = 2): number {
	const f = 10 ** decimals
	return Math.round(n * f) / f
}

/**
 * Compresses a workbench state payload into a compact URL-safe `#wb=<token>` string
 * (deflateRaw + base64url, zero server/database needed).
 */
export function encodeShareState(payload: WorkbenchSharePayload): string {
	const compact: WorkbenchSharePayload = {
		...payload,
		v: 1,
		cam: {
			...payload.cam,
			gx: roundNum(payload.cam.gx, 2),
			gy: roundNum(payload.cam.gy, 2),
			p: Math.max(0, Math.min(3, payload.cam.p | 0)),
			yaw: roundNum(payload.cam.yaw, 4),
			pitch: roundNum(payload.cam.pitch, 4)
		}
	}
	const json = JSON.stringify(compact)
	const utf8 = new TextEncoder().encode(json)
	const compressed = deflateRaw(utf8, { level: 9 })
	return bytesToBase64Url(compressed)
}

/** Decodes a `#wb=<token>` string back into a strictly validated workbench payload, or null on failure. */
export function decodeShareState(token: string): WorkbenchSharePayload | null {
	const bytes = base64UrlToBytes(token.trim())
	if (!bytes) return null
	try {
		const inflated = inflateRaw(bytes)
		if (inflated.byteLength > MAX_DECOMPRESSED_BYTES) return null
		const json = new TextDecoder().decode(inflated)
		const parsed: unknown = JSON.parse(json)
		if (!isRecord(parsed) || parsed.v !== 1) return null
		const cam = sanitizeCamera(parsed.cam)
		if (!cam) return null

		const result: WorkbenchSharePayload = { v: 1, cam }
		if (parsed.view === "split" || parsed.view === "3d") result.view = parsed.view
		if (parsed.sv === "1.4" || parsed.sv === "2.0" || parsed.sv === "osrs") result.sv = parsed.sv
		if (
			parsed.of === "plain" ||
			parsed.of === "runelite" ||
			parsed.of === "json" ||
			parsed.of === "lua"
		) {
			result.of = parsed.of
		}
		if (typeof parsed.dr === "boolean") result.dr = parsed.dr
		if (parsed.tab === "entity" || parsed.tab === "aca") result.tab = parsed.tab

		const ent = sanitizeEntity(parsed.ent)
		if (ent) result.ent = ent
		const aca = sanitizeAca(parsed.aca)
		if (aca) result.aca = aca
		const rt = sanitizeRoute(parsed.rt)
		if (rt) result.rt = rt

		return result
	} catch {
		return null
	}
}

/** Builds a full shareable URL placing the compressed state in the URL hash (`#wb=<token>`). */
export function buildShareUrl(currentHref: string, payload: WorkbenchSharePayload): string {
	const url = new URL(currentHref)
	if (payload.view === "3d" || payload.view === "split") {
		url.searchParams.set("view", payload.view)
	}
	const token = encodeShareState(payload)
	url.hash = `wb=${token}`
	return url.toString()
}

/** Extracts the `wb=` token from a URL hash string (e.g. `#wb=...` or `#foo=1&wb=...`). */
export function extractShareTokenFromHash(hash: string): string | null {
	const m = (hash || "").match(/(?:^#|&)wb=([A-Za-z0-9_-]+)/)
	return m ? m[1] : null
}

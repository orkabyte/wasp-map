import { bgrToRgb, rgbToBgr } from "./cts2"

export type Simba1400Formula = "CTS0" | "CTS1" | "CTS2"
export type Simba2000Space = "RGB" | "HSL" | "HSV" | "LAB" | "LCH" | "DELTAE"
export type AcaFormula = Simba1400Formula | Simba2000Space

export const SIMBA_1400_FORMULAS: readonly Simba1400Formula[] = ["CTS0", "CTS1", "CTS2"]
export const SIMBA_2000_SPACES: readonly Simba2000Space[] = [
	"RGB",
	"HSL",
	"HSV",
	"LAB",
	"LCH",
	"DELTAE"
]

export const MAX_ACA_SLOTS = 8
export const MAX_UNDO_STEPS = 50

export interface AcaColorResult {
	formula: AcaFormula
	color: number // decimal BGR ($BBGGRR)
	tolerance: number
	// For CTS2: [hueMod, satMod, 0]; for Simba 2000 spaces: [m0, m1, m2] (default [1, 1, 1])
	mods: [number, number, number]
}

export type AcaPasteResult =
	| { kind: "spec"; spec: AcaColorResult }
	| { kind: "specs"; specs: AcaColorResult[] }
	| { kind: "colors"; colors: number[] }
	| { kind: "empty" }

export interface AcaSingleEntry {
	kind: "single"
	color: number
	checked: boolean
}

export interface AcaGroupColor {
	color: number
	checked: boolean
}

export interface AcaGroupEntry {
	kind: "group"
	name: string
	colors: AcaGroupColor[]
	checked: boolean
	expanded: boolean
}

export type AcaPickEntry = AcaSingleEntry | AcaGroupEntry

export interface AcaSessionStateSnapshot {
	slots: AcaSlot[]
	activeIndex: number
}

export interface AcaSlotSnapshot {
	entries: AcaPickEntry[]
	manualOverride: AcaColorResult | null
	sessionRestore?: AcaSessionStateSnapshot
}

export interface AcaSlot {
	formula: AcaFormula
	entries: AcaPickEntry[]
	manualOverride: AcaColorResult | null
	finderChecked: boolean
	highlightChecked: boolean
	undoStack: AcaSlotSnapshot[]
	redoStack: AcaSlotSnapshot[]
}

export interface FinderBounds {
	x1: number
	y1: number
	x2: number
	y2: number
}

export interface FinderSizeLimits {
	minShort: number
	maxShort: number
	minLong: number
	maxLong: number
}

export interface ObjectFinderOptions {
	grow?: number
	erode?: number
	clusterDistance?: number
	minShort?: number
	maxShort?: number
	minLong?: number
	maxLong?: number
	bounds?: FinderBounds
	/** Optional per-pixel binary mask (length `width * height`, 1 = allowed, 0 = excluded). */
	insideMask?: Uint8Array
}

export interface Point2D {
	x: number
	y: number
}

export interface MinAreaRectResult {
	corners: [Point2D, Point2D, Point2D, Point2D]
	center: Point2D
	shortSide: number
	longSide: number
	area: number
	angle: number
}

export interface FinderCluster {
	id: number
	points: Int32Array
	pointCount: number
	rect: MinAreaRectResult
	shortSide: number
	longSide: number
	center: Point2D
	kept: boolean
	filterReason: string | null
}

export interface ObjectFinderResult {
	rawMatchCount: number
	morphedMatchCount: number
	clusters: FinderCluster[]
	kept: FinderCluster[]
	filtered: FinderCluster[]
}

const ONE_DIV_THREE = 1 / 3
const TWO_DIV_THREE = 2 / 3
const D65_INV_X = 1 / 0.95047
const D65_INV_Y = 1 / 1.0
const D65_INV_Z = 1 / 1.08883
const LAB_EPS = 0.008856
const LAB_OFFSET = 16 / 116
const COLOR_FITTING_ACCURACY = 1.0

// Precomputed sRGB byte (0..255) -> linear light (0..1) lookup table
const SRGB_TO_LINEAR = new Float64Array(256)
for (let i = 0; i < 256; i++) {
	const c = i / 255
	SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

export function isSimba1400Formula(formula: AcaFormula): formula is Simba1400Formula {
	return formula === "CTS0" || formula === "CTS1" || formula === "CTS2"
}

export function isSimba2000Space(formula: AcaFormula): formula is Simba2000Space {
	return !isSimba1400Formula(formula)
}

export function defaultModsForFormula(formula: AcaFormula): [number, number, number] {
	if (formula === "CTS2") return [0.2, 0.2, 0]
	if (formula === "CTS0" || formula === "CTS1") return [0, 0, 0]
	return [1, 1, 1]
}

function clampByte(v: number): number {
	const r = Math.round(v)
	return r < 0 ? 0 : r > 255 ? 255 : r
}

function ceilTo(v: number, decimals: number): number {
	const factor = Math.pow(10, decimals)
	return Math.ceil(v * factor - 1e-12) / factor
}

function hue2RgbComponent(t1: number, t2: number, th: number): number {
	let h = th
	if (h < 0) h += 1
	else if (h > 1) h -= 1
	if (6 * h < 1) return clampByte(255 * (t1 + (t2 - t1) * 6 * h))
	if (2 * h < 1) return clampByte(255 * t2)
	if (3 * h < 2) return clampByte(255 * (t1 + (t2 - t1) * (TWO_DIV_THREE - h) * 6))
	return clampByte(255 * t1)
}

/** Simba 1400 RGB -> HSL (H, S, L each on 0..100 scale). */
export function rgbToHsl1400(r: number, g: number, b: number): [number, number, number] {
	const rf = r / 255
	const gf = g / 255
	const bf = b / 255
	const cMin = Math.min(rf, gf, bf)
	const cMax = Math.max(rf, gf, bf)
	const l = 0.5 * (cMax + cMin)
	if (cMax === cMin) {
		return [0, 0, l * 100]
	}
	const d = cMax - cMin
	const s = l < 0.5 ? d / (cMax + cMin) : d / (2 - cMax - cMin)
	let h: number
	if (rf === cMax) h = (gf - bf) / d
	else if (gf === cMax) h = 2 + (bf - rf) / d
	else h = 4 + (rf - gf) / d
	h /= 6
	if (h < 0) h += 1
	return [h * 100, s * 100, l * 100]
}

/** Simba 1400 HSL (0..100 scale) -> RGB (0..255). */
export function hsl1400ToRgb(h: number, s: number, l: number): [number, number, number] {
	const hn = (((h % 100) + 100) % 100) / 100
	const sn = Math.max(0, Math.min(100, s)) / 100
	const ln = Math.max(0, Math.min(100, l)) / 100
	if (sn === 0) {
		const gray = clampByte(ln * 255)
		return [gray, gray, gray]
	}
	const t2 = ln < 0.5 ? ln * (1 + sn) : ln + sn - sn * ln
	const t1 = 2 * ln - t2
	return [
		hue2RgbComponent(t1, t2, hn + ONE_DIV_THREE),
		hue2RgbComponent(t1, t2, hn),
		hue2RgbComponent(t1, t2, hn - ONE_DIV_THREE)
	]
}

/** Simba 2000 RGB -> HSL (H 0..360, S 0..100, L 0..100). */
export function rgbToHsl2000(r: number, g: number, b: number): [number, number, number] {
	const rf = r / 255
	const gf = g / 255
	const bf = b / 255
	const cMin = Math.min(rf, gf, bf)
	const cMax = Math.max(rf, gf, bf)
	const deltaC = cMax - cMin
	const l = (cMax + cMin) * 0.5
	if (deltaC === 0) {
		return [0, 0, l * 100]
	}
	const s = l < 0.5 ? deltaC / (cMax + cMin) : deltaC / (2 - cMax - cMin)
	let h: number
	if (rf === cMax) h = ((gf - bf) / deltaC) * 60
	else if (gf === cMax) h = (2 + (bf - rf) / deltaC) * 60
	else h = (4 + (rf - gf) / deltaC) * 60
	if (h < 0) h += 360
	return [h, s * 100, l * 100]
}

/** Simba 2000 HSL (H 0..360, S/L 0..100) -> RGB (0..255). */
export function hsl2000ToRgb(h: number, s: number, l: number): [number, number, number] {
	const hn = (((h % 360) + 360) % 360) / 360
	const sn = Math.max(0, Math.min(100, s)) / 100
	const ln = Math.max(0, Math.min(100, l)) / 100
	if (sn === 0) {
		const gray = clampByte(ln * 255)
		return [gray, gray, gray]
	}
	const t2 = ln < 0.5 ? ln * (1 + sn) : ln + sn - sn * ln
	const t1 = 2 * ln - t2
	return [
		hue2RgbComponent(t1, t2, hn + ONE_DIV_THREE),
		hue2RgbComponent(t1, t2, hn),
		hue2RgbComponent(t1, t2, hn - ONE_DIV_THREE)
	]
}

/** Simba 2000 RGB -> HSV (H 0..360, S 0..100, V 0..100). */
export function rgbToHsv2000(r: number, g: number, b: number): [number, number, number] {
	const rf = r / 255
	const gf = g / 255
	const bf = b / 255
	const cMax = Math.max(rf, gf, bf)
	const cMin = Math.min(rf, gf, bf)
	const chroma = cMax - cMin
	const v = cMax * 100
	const s = cMax === 0 ? 0 : (chroma / cMax) * 100
	if (s < 1e-10 || chroma === 0) {
		return [0, s, v]
	}
	let h: number
	if (rf === cMax) h = ((gf - bf) / chroma) * 60
	else if (gf === cMax) h = (2 + (bf - rf) / chroma) * 60
	else h = (4 + (rf - gf) / chroma) * 60
	if (h < 0) h += 360
	return [h, s, v]
}

/** Simba 2000 HSV (H 0..360, S/V 0..100) -> RGB (0..255). */
export function hsv2000ToRgb(h: number, s: number, v: number): [number, number, number] {
	const hn = (((h % 360) + 360) % 360) / 360
	const sn = Math.max(0, Math.min(100, s)) / 100
	const vn = Math.max(0, Math.min(100, v)) / 100
	if (sn === 0) {
		const gray = clampByte(vn * 255)
		return [gray, gray, gray]
	}
	const sector = Math.floor(hn * 6)
	const f = hn * 6 - sector
	const p = vn * (1 - sn)
	const q = vn * (1 - sn * f)
	const t = vn * (1 - sn * (1 - f))
	let r = 0
	let g = 0
	let b = 0
	switch (sector % 6) {
		case 0:
			r = vn
			g = t
			b = p
			break
		case 1:
			r = q
			g = vn
			b = p
			break
		case 2:
			r = p
			g = vn
			b = t
			break
		case 3:
			r = p
			g = q
			b = vn
			break
		case 4:
			r = t
			g = p
			b = vn
			break
		default:
			r = vn
			g = p
			b = q
			break
	}
	return [clampByte(r * 255), clampByte(g * 255), clampByte(b * 255)]
}

/** D65 sRGB -> CIELAB (L 0..100, a, b). */
export function rgbToLab2000(r: number, g: number, b: number): [number, number, number] {
	const vR = SRGB_TO_LINEAR[r & 0xff]
	const vG = SRGB_TO_LINEAR[g & 0xff]
	const vB = SRGB_TO_LINEAR[b & 0xff]

	let x = (vR * 0.4124 + vG * 0.3576 + vB * 0.1805) * D65_INV_X
	let y = (vR * 0.2126 + vG * 0.7152 + vB * 0.0722) * D65_INV_Y
	let z = (vR * 0.0193 + vG * 0.1192 + vB * 0.9505) * D65_INV_Z

	x = x > LAB_EPS ? Math.cbrt(x) : 7.787 * x + LAB_OFFSET
	y = y > LAB_EPS ? Math.cbrt(y) : 7.787 * y + LAB_OFFSET
	z = z > LAB_EPS ? Math.cbrt(z) : 7.787 * z + LAB_OFFSET

	return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

/** D65 CIELAB -> sRGB (0..255). */
export function lab2000ToRgb(l: number, a: number, b: number): [number, number, number] {
	let vy = (l + 16) / 116
	let vx = a / 500 + vy
	let vz = vy - b / 200

	const vx3 = vx * vx * vx
	const vy3 = vy * vy * vy
	const vz3 = vz * vz * vz
	vx = vx3 > LAB_EPS ? vx3 : (vx - LAB_OFFSET) / 7.787
	vy = vy3 > LAB_EPS ? vy3 : (vy - LAB_OFFSET) / 7.787
	vz = vz3 > LAB_EPS ? vz3 : (vz - LAB_OFFSET) / 7.787

	const x = vx * 0.95047
	const y = vy * 1.0
	const z = vz * 1.08883

	let vR = x * 3.2406 + y * -1.5372 + z * -0.4986
	let vG = x * -0.9689 + y * 1.8758 + z * 0.0415
	let vB = x * 0.0557 + y * -0.204 + z * 1.057

	vR = vR > 0.0031308 ? 1.055 * Math.pow(vR, 1 / 2.4) - 0.055 : 12.92 * vR
	vG = vG > 0.0031308 ? 1.055 * Math.pow(vG, 1 / 2.4) - 0.055 : 12.92 * vG
	vB = vB > 0.0031308 ? 1.055 * Math.pow(vB, 1 / 2.4) - 0.055 : 12.92 * vB

	return [clampByte(vR * 255), clampByte(vG * 255), clampByte(vB * 255)]
}

/** D65 sRGB -> CIELCH (L 0..100, C >= 0, H 0..360). */
export function rgbToLch2000(r: number, g: number, b: number): [number, number, number] {
	const [l, a, bb] = rgbToLab2000(r, g, b)
	const c = Math.hypot(a, bb)
	let h = (Math.atan2(bb, a) / Math.PI) * 180
	if (h < 0) h += 360
	if (h >= 360) h = 0
	return [l, c, h]
}

/** D65 CIELCH -> sRGB (0..255). */
export function lch2000ToRgb(l: number, c: number, h: number): [number, number, number] {
	const rad = (h * Math.PI) / 180
	return lab2000ToRgb(l, Math.cos(rad) * c, Math.sin(rad) * c)
}

function distanceDeltaERaw(
	l1: number,
	a1: number,
	b1: number,
	l2: number,
	a2: number,
	b2: number,
	m0: number,
	m1: number,
	m2: number
): number {
	const c1 = Math.hypot(a1, b1)
	const c2 = Math.hypot(a2, b2)
	const dl = l2 - l1
	const dc = c2 - c1
	const de = Math.hypot(l1 - l2, a1 - a2, b1 - b2)
	const dh =
		Math.sqrt(de) > Math.sqrt(Math.abs(dl)) + Math.sqrt(Math.abs(dc))
			? Math.sqrt(Math.max(0, de * de - dl * dl - dc * dc))
			: 0
	const cAvg = (c1 + c2) * 0.5
	const sc = 1 + 0.045 * cAvg
	const sh = 1 + 0.015 * cAvg
	const ndc = dc / sc
	const ndh = dh / sh
	return Math.hypot(dl * m0, ndc * m1, ndh * m2)
}

function distanceMax2000(space: Simba2000Space, m0: number, m1: number, m2: number): number {
	switch (space) {
		case "RGB":
			return Math.hypot(255 * m0, 255 * m1, 255 * m2)
		case "HSL":
		case "HSV":
			return Math.hypot(180 * m0, 100 * m1, 100 * m2)
		case "LAB":
			return Math.hypot(100 * m0, 200 * m1, 200 * m2)
		case "LCH":
			return Math.hypot(100 * m0, 142 * m1, 180 * m2)
		case "DELTAE":
			return distanceDeltaERaw(0, -92, -113, 100, 92, 92, m0, m1, m2)
	}
}

/** Pre-compiles a fast pixel matcher for repeated image scans against one AcaColorResult. */
export function compileAcaMatcher(
	spec: AcaColorResult
): (r: number, g: number, b: number) => boolean {
	const [tr, tg, tb] = bgrToRgb(spec.color)
	const tol = Math.max(0, spec.tolerance)
	const [m0, m1, m2] = spec.mods

	switch (spec.formula) {
		case "CTS0":
			return (r, g, b) =>
				Math.abs(r - tr) <= tol && Math.abs(g - tg) <= tol && Math.abs(b - tb) <= tol

		case "CTS1": {
			const tolSq = tol * tol
			return (r, g, b) => {
				const dr = r - tr
				const dg = g - tg
				const db = b - tb
				return dr * dr + dg * dg + db * db <= tolSq
			}
		}

		case "CTS2": {
			const [h1, s1, l1] = rgbToHsl1400(tr, tg, tb)
			const hueLim = tol * m0
			const satLim = tol * m1
			return (r, g, b) => {
				const [h2, s2, l2] = rgbToHsl1400(r, g, b)
				if (Math.abs(l2 - l1) > tol) return false
				if (r === g && g === b) {
					return s1 <= satLim
				}
				if (Math.abs(s2 - s1) > satLim) return false
				let dh = Math.abs(h2 - h1)
				if (dh > 50) dh = 100 - dh
				return dh <= hueLim
			}
		}

		case "RGB": {
			const maxDistSq = 255 * m0 * (255 * m0) + 255 * m1 * (255 * m1) + 255 * m2 * (255 * m2)
			if (maxDistSq <= 0) return (r, g, b) => r === tr && g === tg && b === tb
			const t = tol / 100
			const limitSq = t * t * maxDistSq * (1 + 1e-12)
			return (r, g, b) => {
				const dr = (tr - r) * m0
				const dg = (tg - g) * m1
				const db = (tb - b) * m2
				return dr * dr + dg * dg + db * db <= limitSq
			}
		}

		case "HSL": {
			const maxDistSq = 180 * m0 * (180 * m0) + 100 * m1 * (100 * m1) + 100 * m2 * (100 * m2)
			if (maxDistSq <= 0) return (r, g, b) => r === tr && g === tg && b === tb
			const [h1, s1, l1] = rgbToHsl2000(tr, tg, tb)
			const t = tol / 100
			const limitSq = t * t * maxDistSq * (1 + 1e-12)
			return (r, g, b) => {
				const [h2, s2, l2] = rgbToHsl2000(r, g, b)
				let dh = 0
				if (s1 >= 1e-10 && s2 >= 1e-10) {
					dh = Math.abs(h1 - h2)
					if (dh >= 180) dh = 360 - dh
					dh *= Math.max(s1, s2) / 100
				}
				const a = dh * m0
				const b1 = (s1 - s2) * m1
				const c = (l1 - l2) * m2
				return a * a + b1 * b1 + c * c <= limitSq
			}
		}

		case "HSV": {
			const maxDistSq = 180 * m0 * (180 * m0) + 100 * m1 * (100 * m1) + 100 * m2 * (100 * m2)
			if (maxDistSq <= 0) return (r, g, b) => r === tr && g === tg && b === tb
			const [h1, s1, v1] = rgbToHsv2000(tr, tg, tb)
			const t = tol / 100
			const limitSq = t * t * maxDistSq * (1 + 1e-12)
			return (r, g, b) => {
				const [h2, s2, v2] = rgbToHsv2000(r, g, b)
				let dh = 0
				if (s1 >= 1e-10 && s2 >= 1e-10) {
					dh = Math.abs(h1 - h2)
					if (dh >= 180) dh = 360 - dh
					dh *= Math.max(s1, s2) / 100
				}
				const a = dh * m0
				const b1 = (s1 - s2) * m1
				const c = (v1 - v2) * m2
				return a * a + b1 * b1 + c * c <= limitSq
			}
		}

		case "LAB": {
			const maxDistSq = 100 * m0 * (100 * m0) + 200 * m1 * (200 * m1) + 200 * m2 * (200 * m2)
			if (maxDistSq <= 0) return (r, g, b) => r === tr && g === tg && b === tb
			const [l1, a1, b1] = rgbToLab2000(tr, tg, tb)
			const t = tol / 100
			const limitSq = t * t * maxDistSq * (1 + 1e-12)
			return (r, g, b) => {
				const [l2, a2, b2] = rgbToLab2000(r, g, b)
				const dl = (l1 - l2) * m0
				const da = (a1 - a2) * m1
				const db = (b1 - b2) * m2
				return dl * dl + da * da + db * db <= limitSq
			}
		}

		case "LCH": {
			const maxDistSq = 100 * m0 * (100 * m0) + 142 * m1 * (142 * m1) + 180 * m2 * (180 * m2)
			if (maxDistSq <= 0) return (r, g, b) => r === tr && g === tg && b === tb
			const [l1, c1, h1] = rgbToLch2000(tr, tg, tb)
			const t = tol / 100
			const limitSq = t * t * maxDistSq * (1 + 1e-12)
			return (r, g, b) => {
				const [l2, c2, h2] = rgbToLch2000(r, g, b)
				let dh = 0
				if (c1 >= 0.4 && c2 >= 0.4) {
					dh = Math.abs(h1 - h2)
					if (dh >= 180) dh = 360 - dh
					dh *= Math.max(c1, c2) / 142
				}
				const dl = (l1 - l2) * m0
				const dc = (c1 - c2) * m1
				const dhm = dh * m2
				return dl * dl + dc * dc + dhm * dhm <= limitSq
			}
		}

		case "DELTAE": {
			const maxDist = distanceMax2000("DELTAE", m0, m1, m2)
			if (maxDist <= 0) return (r, g, b) => r === tr && g === tg && b === tb
			const [l1, a1, b1] = rgbToLab2000(tr, tg, tb)
			const limit = (tol / 100) * maxDist * (1 + 1e-12)
			return (r, g, b) => {
				const [l2, a2, b2] = rgbToLab2000(r, g, b)
				return distanceDeltaERaw(l1, a1, b1, l2, a2, b2, m0, m1, m2) <= limit
			}
		}
	}
}

/** Tests whether an RGB pixel matches an AcaColorResult under its formula. */
export function matchesAcaFormula(r: number, g: number, b: number, spec: AcaColorResult): boolean {
	return compileAcaMatcher(spec)(r, g, b)
}

function colorDistancePercent2000(
	space: Simba2000Space,
	r1: number,
	g1: number,
	b1: number,
	r2: number,
	g2: number,
	b2: number,
	mods: [number, number, number]
): number {
	const [m0, m1, m2] = mods
	const maxDist = distanceMax2000(space, m0, m1, m2)
	if (maxDist <= 0) return r1 === r2 && g1 === g2 && b1 === b2 ? 0 : 100

	let dist = 0
	switch (space) {
		case "RGB":
			dist = Math.hypot((r1 - r2) * m0, (g1 - g2) * m1, (b1 - b2) * m2)
			break
		case "HSL": {
			const [h1, s1, l1] = rgbToHsl2000(r1, g1, b1)
			const [h2, s2, l2] = rgbToHsl2000(r2, g2, b2)
			let dh = 0
			if (s1 >= 1e-10 && s2 >= 1e-10) {
				dh = Math.abs(h1 - h2)
				if (dh >= 180) dh = 360 - dh
				dh *= Math.max(s1, s2) / 100
			}
			dist = Math.hypot(dh * m0, (s1 - s2) * m1, (l1 - l2) * m2)
			break
		}
		case "HSV": {
			const [h1, s1, v1] = rgbToHsv2000(r1, g1, b1)
			const [h2, s2, v2] = rgbToHsv2000(r2, g2, b2)
			let dh = 0
			if (s1 >= 1e-10 && s2 >= 1e-10) {
				dh = Math.abs(h1 - h2)
				if (dh >= 180) dh = 360 - dh
				dh *= Math.max(s1, s2) / 100
			}
			dist = Math.hypot(dh * m0, (s1 - s2) * m1, (v1 - v2) * m2)
			break
		}
		case "LAB": {
			const [l1, a1, bb1] = rgbToLab2000(r1, g1, b1)
			const [l2, a2, bb2] = rgbToLab2000(r2, g2, b2)
			dist = Math.hypot((l1 - l2) * m0, (a1 - a2) * m1, (bb1 - bb2) * m2)
			break
		}
		case "LCH": {
			const [l1, c1, h1] = rgbToLch2000(r1, g1, b1)
			const [l2, c2, h2] = rgbToLch2000(r2, g2, b2)
			let dh = 0
			if (c1 >= 0.4 && c2 >= 0.4) {
				dh = Math.abs(h1 - h2)
				if (dh >= 180) dh = 360 - dh
				dh *= Math.max(c1, c2) / 142
			}
			dist = Math.hypot((l1 - l2) * m0, (c1 - c2) * m1, dh * m2)
			break
		}
		case "DELTAE": {
			const [l1, a1, bb1] = rgbToLab2000(r1, g1, b1)
			const [l2, a2, bb2] = rgbToLab2000(r2, g2, b2)
			dist = distanceDeltaERaw(l1, a1, bb1, l2, a2, bb2, m0, m1, m2)
			break
		}
	}
	return (dist / maxDist) * 100
}

/** Finds the shortest circular arc enclosing all angles on [0, period). */
function minimalCircularArc(
	angles: number[],
	period: number
): { center: number; halfSpan: number } {
	if (angles.length === 0) return { center: 0, halfSpan: 0 }
	if (angles.length === 1) return { center: ((angles[0] % period) + period) % period, halfSpan: 0 }

	const sorted = angles.map((a) => ((a % period) + period) % period).sort((a, b) => a - b)
	let maxGap = -1
	let arcStart = sorted[0]
	for (let i = 0; i < sorted.length; i++) {
		const cur = sorted[i]
		const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + period
		const gap = next - cur
		if (gap > maxGap) {
			maxGap = gap
			arcStart = i + 1 < sorted.length ? sorted[i + 1] : sorted[0]
		}
	}
	const span = Math.max(0, period - maxGap)
	return {
		center: (arcStart + span * 0.5) % period,
		halfSpan: span * 0.5
	}
}

/**
 * Fits the tightest ACA color specification enclosing every color in `bgrColors`
 * for the requested Simba 1400 or Simba 2000 formula.
 */
export function computeBestAcaColor(
	formula: AcaFormula,
	bgrColors: number[]
): AcaColorResult | null {
	const unique: number[] = []
	const seen = new Set<number>()
	for (const raw of bgrColors) {
		if (!Number.isFinite(raw)) continue
		const bgr = raw & 0xffffff
		if (seen.has(bgr)) continue
		seen.add(bgr)
		unique.push(bgr)
	}
	if (unique.length === 0) return null

	const rgbs = unique.map((c) => bgrToRgb(c))

	if (formula === "CTS0" || formula === "CTS1") {
		let r1 = 255
		let g1 = 255
		let b1 = 255
		let r2 = 0
		let g2 = 0
		let b2 = 0
		for (const [r, g, b] of rgbs) {
			if (r < r1) r1 = r
			if (r > r2) r2 = r
			if (g < g1) g1 = g
			if (g > g2) g2 = g
			if (b < b1) b1 = b
			if (b > b2) b2 = b
		}
		const r = Math.ceil((r1 + r2) / 2)
		const g = Math.ceil((g1 + g2) / 2)
		const b = Math.ceil((b1 + b2) / 2)
		const color = rgbToBgr(r, g, b)
		const tolerance =
			formula === "CTS0"
				? Math.max(Math.abs(r - r1), Math.abs(g - g1), Math.abs(b - b1))
				: Math.ceil(Math.hypot(r - r1, g - g1, b - b1))
		return { formula, color, tolerance, mods: [0, 0, 0] }
	}

	if (formula === "CTS2") {
		if (unique.length === 1) {
			return { formula: "CTS2", color: unique[0], tolerance: 1, mods: [0.01, 0.01, 0] }
		}

		const hsls = rgbs.map(([r, g, b]) => rgbToHsl1400(r, g, b))
		let minS = Infinity
		let maxS = -Infinity
		let minL = Infinity
		let maxL = -Infinity
		const chromaticHues: number[] = []

		for (let i = 0; i < hsls.length; i++) {
			const [h, s, l] = hsls[i]
			const [r, g, b] = rgbs[i]
			if (s < minS) minS = s
			if (s > maxS) maxS = s
			if (l < minL) minL = l
			if (l > maxL) maxL = l
			if (!(r === g && g === b)) {
				chromaticHues.push(h)
			}
		}

		const { center: centerH } = minimalCircularArc(chromaticHues, 100)
		const centerS = (minS + maxS) * 0.5
		const centerL = (minL + maxL) * 0.5
		const [cr, cg, cb] = hsl1400ToRgb(centerH, centerS, centerL)
		const color = rgbToBgr(cr, cg, cb)
		const [ch, cs, cl] = rgbToHsl1400(cr, cg, cb)

		let maxDl = 0
		let maxDs = 0
		let maxDh = 0
		for (let i = 0; i < hsls.length; i++) {
			const [h, s, l] = hsls[i]
			const [r, g, b] = rgbs[i]
			const dl = Math.abs(l - cl)
			if (dl > maxDl) maxDl = dl
			const ds = Math.abs(s - cs)
			if (ds > maxDs) maxDs = ds
			if (!(r === g && g === b)) {
				let dh = Math.abs(h - ch)
				if (dh > 50) dh = 100 - dh
				if (dh > maxDh) maxDh = dh
			}
		}

		const tolerance = Math.max(1, Math.ceil(maxDl + 1e-10))
		const hueMod = maxDh === 0 ? 0.01 : ceilTo((maxDh + 1e-9) / tolerance, 2)
		const satMod = maxDs === 0 ? 0.01 : ceilTo((maxDs + 1e-9) / tolerance, 2)
		return { formula: "CTS2", color, tolerance, mods: [hueMod, satMod, 0] }
	}

	// Simba 2000 color spaces: RGB, HSL, HSV, LAB, LCH, DELTAE
	if (unique.length === 1) {
		return { formula, color: unique[0], tolerance: 0, mods: [1, 1, 1] }
	}

	const conv: [number, number, number][] = rgbs.map(([r, g, b]) => {
		switch (formula) {
			case "RGB":
				return [r, g, b]
			case "HSL":
				return rgbToHsl2000(r, g, b)
			case "HSV":
				return rgbToHsv2000(r, g, b)
			case "LAB":
				return rgbToLab2000(r, g, b)
			case "LCH":
			case "DELTAE":
				return rgbToLch2000(r, g, b)
		}
	})

	let a1 = Infinity
	let b1 = Infinity
	let c1 = Infinity
	let a2 = -Infinity
	let b2 = -Infinity
	let c2 = -Infinity
	const chromaticHues: number[] = []

	for (const [a, b, c] of conv) {
		if (a < a1) a1 = a
		if (a > a2) a2 = a
		if (b < b1) b1 = b
		if (b > b2) b2 = b
		if (c < c1) c1 = c
		if (c > c2) c2 = c
		if ((formula === "HSL" || formula === "HSV") && b >= 1e-10) {
			chromaticHues.push(a)
		} else if ((formula === "LCH" || formula === "DELTAE") && b >= 0.4) {
			chromaticHues.push(c)
		}
	}

	let centerA: number
	let delA: number
	const centerB = (b1 + b2) * 0.5
	const delB = (b2 - b1) * 0.5
	let centerC: number
	let delC: number

	if (formula === "HSL" || formula === "HSV") {
		const arc = minimalCircularArc(chromaticHues, 360)
		centerA = arc.center
		delA = arc.halfSpan
		centerC = (c1 + c2) * 0.5
		delC = (c2 - c1) * 0.5
	} else if (formula === "LCH" || formula === "DELTAE") {
		const arc = minimalCircularArc(chromaticHues, 360)
		centerA = (a1 + a2) * 0.5
		delA = (a2 - a1) * 0.5
		centerC = arc.center
		delC = arc.halfSpan
	} else {
		centerA = (a1 + a2) * 0.5
		delA = (a2 - a1) * 0.5
		centerC = (c1 + c2) * 0.5
		delC = (c2 - c1) * 0.5
	}

	const rawM0 = 1 / Math.max(COLOR_FITTING_ACCURACY, delA)
	const rawM1 = 1 / Math.max(COLOR_FITTING_ACCURACY, delB)
	const rawM2 = 1 / Math.max(COLOR_FITTING_ACCURACY, delC)
	const meanM = (rawM0 + rawM1 + rawM2) / 3
	const mods: [number, number, number] =
		meanM > 0
			? [
					Math.max(0.01, ceilTo(rawM0 / meanM, 2)),
					Math.max(0.01, ceilTo(rawM1 / meanM, 2)),
					Math.max(0.01, ceilTo(rawM2 / meanM, 2))
				]
			: [1, 1, 1]

	let centerRgb: [number, number, number]
	switch (formula) {
		case "RGB":
			centerRgb = [clampByte(centerA), clampByte(centerB), clampByte(centerC)]
			break
		case "HSL":
			centerRgb = hsl2000ToRgb(centerA, centerB, centerC)
			break
		case "HSV":
			centerRgb = hsv2000ToRgb(centerA, centerB, centerC)
			break
		case "LAB":
			centerRgb = lab2000ToRgb(centerA, centerB, centerC)
			break
		case "LCH":
		case "DELTAE":
			centerRgb = lch2000ToRgb(centerA, centerB, centerC)
			break
	}

	const color = rgbToBgr(centerRgb[0], centerRgb[1], centerRgb[2])
	let maxTol = 0
	for (const [r, g, b] of rgbs) {
		const d = colorDistancePercent2000(
			formula,
			centerRgb[0],
			centerRgb[1],
			centerRgb[2],
			r,
			g,
			b,
			mods
		)
		if (d > maxTol) maxTol = d
	}

	const tolerance = maxTol === 0 ? 0 : ceilTo(maxTol + 1e-6, 2)
	return { formula, color, tolerance, mods }
}

/** Formats an AcaColorResult into Simba 1400 or Simba 2000 Pascal code. */
export function formatAcaCode(spec: AcaColorResult): string {
	const color = spec.color & 0xffffff
	if (spec.formula === "CTS0") {
		return `CTS0(${color}, ${Math.round(spec.tolerance)})`
	}
	if (spec.formula === "CTS1") {
		return `CTS1(${color}, ${Math.round(spec.tolerance)})`
	}
	if (spec.formula === "CTS2") {
		return `CTS2(${color}, ${Math.round(spec.tolerance)}, ${spec.mods[0].toFixed(2)}, ${spec.mods[1].toFixed(2)})`
	}

	const [m0, m1, m2] = spec.mods
	const isDefaultMods =
		Math.abs(m0 - 1) < 0.005 && Math.abs(m1 - 1) < 0.005 && Math.abs(m2 - 1) < 0.005
	const tolStr = spec.tolerance.toFixed(2)
	if (isDefaultMods) {
		return `[${color}, ${tolStr}, EColorSpace.${spec.formula}]`
	}
	return `[${color}, ${tolStr}, EColorSpace.${spec.formula}, [${m0.toFixed(2)}, ${m1.toFixed(2)}, ${m2.toFixed(2)}]]`
}

function parseColorLiteral(token: string): number | null {
	const t = token.trim()
	if (/^\$[0-9a-fA-F]{1,6}$/.test(t)) {
		return parseInt(t.slice(1), 16) & 0xffffff
	}
	if (/^0x[0-9a-fA-F]{1,6}$/i.test(t)) {
		return parseInt(t.slice(2), 16) & 0xffffff
	}
	if (/^\d+$/.test(t)) {
		const n = Number(t)
		if (Number.isInteger(n) && n >= 0 && n <= 0xffffff) return n
	}
	return null
}

function normalizeSpaceName(raw: string): Simba2000Space | null {
	const upper = raw.trim().toUpperCase()
	if (
		upper === "RGB" ||
		upper === "HSL" ||
		upper === "HSV" ||
		upper === "LAB" ||
		upper === "LCH" ||
		upper === "DELTAE"
	) {
		return upper
	}
	return null
}

/**
 * Parses pasted CTS0/1/2(...), Simba 2000 [color, tol, EColorSpace.X, [...]],
 * bracketed color groups [c1, c2, ...], or loose decimal/$HEX BGR color lists.
 */
export function parseAcaPaste(text: string): AcaPasteResult {
	const trimmed = text.trim()
	if (!trimmed) return { kind: "empty" }

	// Collect all CTS0/1/2 and Simba 2000 specs in order so multi-color pastes load into separate slots
	const foundSpecs: Array<{ index: number; spec: AcaColorResult }> = []

	// 1. CTS0 / CTS1 / CTS2(...)
	const ctsRe =
		/\bCTS([012])\s*\(\s*(\$[0-9a-fA-F]{1,6}|0x[0-9a-fA-F]{1,6}|\d+)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?))?\s*\)/gi
	for (const ctsMatch of trimmed.matchAll(ctsRe)) {
		const idx = ctsMatch.index ?? 0
		const mode = ctsMatch[1]
		const color = parseColorLiteral(ctsMatch[2])
		const tol = Number(ctsMatch[3])
		if (color === null || !Number.isFinite(tol)) continue
		if (mode === "0") {
			foundSpecs.push({
				index: idx,
				spec: { formula: "CTS0", color, tolerance: tol, mods: [0, 0, 0] }
			})
		} else if (mode === "1") {
			foundSpecs.push({
				index: idx,
				spec: { formula: "CTS1", color, tolerance: tol, mods: [0, 0, 0] }
			})
		} else {
			const hueMod = ctsMatch[4] !== undefined ? Number(ctsMatch[4]) : 0.2
			const satMod = ctsMatch[5] !== undefined ? Number(ctsMatch[5]) : 0.2
			foundSpecs.push({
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

	// 2. Simba 2000 [color, tol, EColorSpace.X, [m0, m1, m2]] or ColorTolerance(...)
	const s2kRe =
		/(?:\[|ColorTolerance\s*\()\s*(\$[0-9a-fA-F]{1,6}|0x[0-9a-fA-F]{1,6}|\d+)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*(?:EColorSpace\.)?(RGB|HSL|HSV|LAB|LCH|DELTAE)(?:\s*,\s*\[\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)(?:\s*,\s*([+-]?\d+(?:\.\d+)?))?\s*\])?\s*[\])]/gi
	for (const s2kMatch of trimmed.matchAll(s2kRe)) {
		const idx = s2kMatch.index ?? 0
		const color = parseColorLiteral(s2kMatch[1])
		const tol = Number(s2kMatch[2])
		const space = normalizeSpaceName(s2kMatch[3])
		if (color === null || !Number.isFinite(tol) || space === null) continue
		const m0 = s2kMatch[4] !== undefined ? Number(s2kMatch[4]) : 1
		const m1 = s2kMatch[5] !== undefined ? Number(s2kMatch[5]) : 1
		const m2 = s2kMatch[6] !== undefined ? Number(s2kMatch[6]) : 1
		foundSpecs.push({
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

	if (foundSpecs.length === 1) {
		return { kind: "spec", spec: foundSpecs[0].spec }
	}
	if (foundSpecs.length > 1) {
		foundSpecs.sort((a, b) => a.index - b.index)
		return { kind: "specs", specs: foundSpecs.map((f) => f.spec) }
	}

	// 3. Bracketed or loose list of BGR color literals
	const tokens = trimmed.match(/\$[0-9a-fA-F]{1,6}|0x[0-9a-fA-F]{1,6}|\b\d+\b/gi)
	if (!tokens || tokens.length === 0) return { kind: "empty" }

	const colors: number[] = []
	const seen = new Set<number>()
	for (const tok of tokens) {
		const col = parseColorLiteral(tok)
		if (col === null || seen.has(col)) continue
		seen.add(col)
		colors.push(col)
	}
	return colors.length > 0 ? { kind: "colors", colors } : { kind: "empty" }
}

function cloneEntries(entries: AcaPickEntry[]): AcaPickEntry[] {
	return entries.map((entry) =>
		entry.kind === "single"
			? { kind: "single", color: entry.color, checked: entry.checked }
			: {
					kind: "group",
					name: entry.name,
					colors: entry.colors.map((c) => ({ color: c.color, checked: c.checked })),
					checked: entry.checked,
					expanded: entry.expanded
				}
	)
}

function cloneSpec(spec: AcaColorResult | null): AcaColorResult | null {
	if (!spec) return null
	return {
		formula: spec.formula,
		color: spec.color & 0xffffff,
		tolerance: spec.tolerance,
		mods: [spec.mods[0], spec.mods[1], spec.mods[2]]
	}
}

function cloneSlotSnapshotShallow(snap: AcaSlotSnapshot): AcaSlotSnapshot {
	return {
		entries: cloneEntries(snap.entries),
		manualOverride: cloneSpec(snap.manualOverride),
		sessionRestore: snap.sessionRestore
	}
}

function cloneSlots(slots: readonly AcaSlot[]): AcaSlot[] {
	return slots.map((slot) => ({
		formula: slot.formula,
		entries: cloneEntries(slot.entries),
		manualOverride: cloneSpec(slot.manualOverride),
		finderChecked: slot.finderChecked,
		highlightChecked: slot.highlightChecked,
		undoStack: slot.undoStack.map(cloneSlotSnapshotShallow),
		redoStack: slot.redoStack.map(cloneSlotSnapshotShallow)
	}))
}

function createEmptySlot(formula: AcaFormula): AcaSlot {
	return {
		formula,
		entries: [],
		manualOverride: null,
		finderChecked: true,
		highlightChecked: true,
		undoStack: [],
		redoStack: []
	}
}

/**
 * Multi-slot ACA state manager with up to 8 independent slots, collapsible color groups,
 * per-item checkmarks, manual override trials, and 50-step per-slot undo/redo history.
 */
export class AcaSession {
	slots: AcaSlot[]
	activeIndex: number

	constructor(defaultFormula: AcaFormula = "CTS2") {
		this.slots = [createEmptySlot(defaultFormula)]
		this.activeIndex = 0
	}

	private resolveSlot(slotIdx?: number): AcaSlot | null {
		const idx = slotIdx === undefined ? this.activeIndex : slotIdx
		if (idx < 0 || idx >= this.slots.length) return null
		return this.slots[idx]
	}

	private captureSnapshot(slot: AcaSlot): AcaSlotSnapshot {
		return {
			entries: cloneEntries(slot.entries),
			manualOverride: cloneSpec(slot.manualOverride)
		}
	}

	private pushUndo(slot: AcaSlot): void {
		slot.undoStack.push(this.captureSnapshot(slot))
		if (slot.undoStack.length > MAX_UNDO_STEPS) {
			slot.undoStack.shift()
		}
		slot.redoStack.length = 0
	}

	private existingColorSet(slot: AcaSlot): Set<number> {
		const set = new Set<number>()
		for (const entry of slot.entries) {
			if (entry.kind === "single") {
				set.add(entry.color)
			} else {
				for (const item of entry.colors) {
					set.add(item.color)
				}
			}
		}
		return set
	}

	getActiveSlot(): AcaSlot {
		return this.slots[this.activeIndex]
	}

	addSlot(formula?: AcaFormula): number {
		if (this.slots.length >= MAX_ACA_SLOTS) return -1
		const f = formula ?? this.getActiveSlot().formula
		this.slots.push(createEmptySlot(f))
		this.activeIndex = this.slots.length - 1
		return this.activeIndex
	}

	removeSlot(idx: number, recordUndo = false): boolean {
		if (this.slots.length <= 1 || idx < 0 || idx >= this.slots.length) return false
		const prevState = recordUndo ? this.captureSessionState() : null
		this.slots.splice(idx, 1)
		if (this.activeIndex >= this.slots.length) {
			this.activeIndex = this.slots.length - 1
		} else if (this.activeIndex > idx) {
			this.activeIndex--
		}
		if (prevState) {
			const active = this.getActiveSlot()
			active.undoStack.push({
				entries: cloneEntries(active.entries),
				manualOverride: cloneSpec(active.manualOverride),
				sessionRestore: prevState
			})
			if (active.undoStack.length > MAX_UNDO_STEPS) {
				active.undoStack.shift()
			}
			active.redoStack.length = 0
		}
		return true
	}

	selectSlot(idx: number): boolean {
		if (idx < 0 || idx >= this.slots.length) return false
		this.activeIndex = idx
		return true
	}

	setSlotFormula(formula: AcaFormula, slotIdx?: number): void {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return
		if (slot.formula !== formula) {
			slot.formula = formula
			slot.manualOverride = null
		}
	}

	setSlotFinderChecked(checked: boolean, slotIdx?: number): void {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return
		slot.finderChecked = checked
	}

	setSlotHighlightChecked(checked: boolean, slotIdx?: number): void {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return
		slot.highlightChecked = checked
	}

	isSlotFromDump(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || slot.entries.length === 0) return false
		return slot.entries.some((e) => e.kind === "group" && /^Dump\b/i.test(e.name))
	}

	isSlotDumpOnly(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || slot.manualOverride !== null) return false
		if (slot.entries.length === 0) return true
		return slot.entries.every((e) => e.kind === "group" && /^Dump\b/i.test(e.name))
	}

	addSingleColor(bgr: number, slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || !Number.isFinite(bgr)) return false
		const clean = bgr & 0xffffff
		if (this.existingColorSet(slot).has(clean)) return false
		this.pushUndo(slot)
		slot.entries.push({ kind: "single", color: clean, checked: true })
		slot.manualOverride = null
		return true
	}

	addGroup(name: string, bgrColors: number[], slotIdx?: number): number {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return 0
		const existing = this.existingColorSet(slot)
		const added: AcaGroupColor[] = []
		for (const raw of bgrColors) {
			if (!Number.isFinite(raw)) continue
			const clean = raw & 0xffffff
			if (existing.has(clean)) continue
			existing.add(clean)
			added.push({ color: clean, checked: true })
		}
		if (added.length === 0) return 0
		this.pushUndo(slot)
		slot.entries.push({
			kind: "group",
			name,
			colors: added,
			checked: true,
			expanded: false
		})
		slot.manualOverride = null
		return added.length
	}

	removeColors(bgrSet: Set<number> | Iterable<number>, slotIdx?: number): number {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return 0
		const toRemove = new Set<number>()
		for (const c of bgrSet) {
			if (Number.isFinite(c)) toRemove.add(c & 0xffffff)
		}
		if (toRemove.size === 0) return 0

		let removed = 0
		const nextEntries: AcaPickEntry[] = []
		for (const entry of slot.entries) {
			if (entry.kind === "single") {
				if (toRemove.has(entry.color)) {
					removed++
				} else {
					nextEntries.push(entry)
				}
			} else {
				const keptColors = entry.colors.filter((item) => {
					if (toRemove.has(item.color)) {
						removed++
						return false
					}
					return true
				})
				if (keptColors.length > 0) {
					nextEntries.push({
						kind: "group",
						name: entry.name,
						colors: keptColors,
						checked: keptColors.some((c) => c.checked),
						expanded: entry.expanded
					})
				}
			}
		}

		if (removed === 0) return 0
		this.pushUndo(slot)
		slot.entries = nextEntries
		slot.manualOverride = null
		return removed
	}

	toggleEntryChecked(entryIdx: number, subIdx?: number, slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || entryIdx < 0 || entryIdx >= slot.entries.length) return false
		const entry = slot.entries[entryIdx]
		if (entry.kind === "single") {
			this.pushUndo(slot)
			entry.checked = !entry.checked
			slot.manualOverride = null
			return entry.checked
		}

		if (subIdx === undefined) {
			this.pushUndo(slot)
			entry.checked = !entry.checked
			for (const c of entry.colors) {
				c.checked = entry.checked
			}
			slot.manualOverride = null
			return entry.checked
		}

		if (subIdx < 0 || subIdx >= entry.colors.length) return false
		this.pushUndo(slot)
		entry.colors[subIdx].checked = !entry.colors[subIdx].checked
		entry.checked = entry.colors.some((c) => c.checked)
		slot.manualOverride = null
		return entry.colors[subIdx].checked
	}

	toggleGroupExpanded(entryIdx: number, slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || entryIdx < 0 || entryIdx >= slot.entries.length) return false
		const entry = slot.entries[entryIdx]
		if (entry.kind !== "group") return false
		entry.expanded = !entry.expanded
		return entry.expanded
	}

	canUndo(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		return Boolean(slot && slot.undoStack.length > 0)
	}

	canRedo(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		return Boolean(slot && slot.redoStack.length > 0)
	}

	private captureSessionState(): AcaSessionStateSnapshot {
		return {
			slots: cloneSlots(this.slots),
			activeIndex: this.activeIndex
		}
	}

	/** Records a whole-session undo point on the active slot (used by Clear All / Load / Unload). */
	pushSessionUndo(slotIdx?: number): void {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return
		const snap: AcaSlotSnapshot = {
			entries: cloneEntries(slot.entries),
			manualOverride: cloneSpec(slot.manualOverride),
			sessionRestore: this.captureSessionState()
		}
		slot.undoStack.push(snap)
		if (slot.undoStack.length > MAX_UNDO_STEPS) {
			slot.undoStack.shift()
		}
		slot.redoStack.length = 0
	}

	undo(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || slot.undoStack.length === 0) return false
		const prev = slot.undoStack.pop()!
		if (prev.sessionRestore) {
			const redoState = this.captureSessionState()
			this.slots = cloneSlots(prev.sessionRestore.slots)
			this.activeIndex = Math.max(
				0,
				Math.min(this.slots.length - 1, prev.sessionRestore.activeIndex)
			)
			const restoredActive = this.getActiveSlot()
			restoredActive.redoStack.push({
				entries: cloneEntries(restoredActive.entries),
				manualOverride: cloneSpec(restoredActive.manualOverride),
				sessionRestore: redoState
			})
			if (restoredActive.redoStack.length > MAX_UNDO_STEPS) {
				restoredActive.redoStack.shift()
			}
			return true
		}
		slot.redoStack.push(this.captureSnapshot(slot))
		if (slot.redoStack.length > MAX_UNDO_STEPS) {
			slot.redoStack.shift()
		}
		slot.entries = prev.entries
		slot.manualOverride = prev.manualOverride
		return true
	}

	redo(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || slot.redoStack.length === 0) return false
		const next = slot.redoStack.pop()!
		if (next.sessionRestore) {
			const undoState = this.captureSessionState()
			this.slots = cloneSlots(next.sessionRestore.slots)
			this.activeIndex = Math.max(
				0,
				Math.min(this.slots.length - 1, next.sessionRestore.activeIndex)
			)
			const restoredActive = this.getActiveSlot()
			restoredActive.undoStack.push({
				entries: cloneEntries(restoredActive.entries),
				manualOverride: cloneSpec(restoredActive.manualOverride),
				sessionRestore: undoState
			})
			if (restoredActive.undoStack.length > MAX_UNDO_STEPS) {
				restoredActive.undoStack.shift()
			}
			return true
		}
		slot.undoStack.push(this.captureSnapshot(slot))
		if (slot.undoStack.length > MAX_UNDO_STEPS) {
			slot.undoStack.shift()
		}
		slot.entries = next.entries
		slot.manualOverride = next.manualOverride
		return true
	}

	clearColors(slotIdx?: number): boolean {
		const slot = this.resolveSlot(slotIdx)
		if (!slot || (slot.entries.length === 0 && slot.manualOverride === null)) return false
		this.pushUndo(slot)
		slot.entries = []
		slot.manualOverride = null
		return true
	}

	/** Removes all extra slots and clears Color 1 back to a single empty slot (undoable via Ctrl+Z). */
	resetSlots(defaultFormula?: AcaFormula, recordUndo = true): boolean {
		const hasAnything =
			this.slots.length > 1 ||
			this.slots.some((s) => s.entries.length > 0 || s.manualOverride !== null)
		if (!hasAnything) return false
		const prevState = recordUndo ? this.captureSessionState() : null
		const f = defaultFormula ?? this.getActiveSlot().formula
		this.slots = [createEmptySlot(f)]
		this.activeIndex = 0
		if (prevState) {
			this.slots[0].undoStack.push({
				entries: [],
				manualOverride: null,
				sessionRestore: prevState
			})
		}
		return true
	}

	getCheckedColors(slotIdx?: number): number[] {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return []
		const out: number[] = []
		for (const entry of slot.entries) {
			if (entry.kind === "single") {
				if (entry.checked) out.push(entry.color)
			} else if (entry.checked) {
				for (const item of entry.colors) {
					if (item.checked) out.push(item.color)
				}
			}
		}
		return out
	}

	getAllColors(slotIdx?: number): number[] {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return []
		const out: number[] = []
		for (const entry of slot.entries) {
			if (entry.kind === "single") {
				out.push(entry.color)
			} else {
				for (const item of entry.colors) {
					out.push(item.color)
				}
			}
		}
		return out
	}

	getEffectiveSpec(slotIdx?: number): AcaColorResult | null {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return null
		if (slot.manualOverride) return slot.manualOverride
		return computeBestAcaColor(slot.formula, this.getCheckedColors(slotIdx))
	}

	setManualSpec(spec: AcaColorResult | null, slotIdx?: number, recordUndo = false): void {
		const slot = this.resolveSlot(slotIdx)
		if (!slot) return
		if (recordUndo) {
			this.pushUndo(slot)
		}
		if (!spec) {
			slot.manualOverride = null
			return
		}
		slot.formula = spec.formula
		slot.manualOverride = {
			formula: spec.formula,
			color: spec.color & 0xffffff,
			tolerance: spec.tolerance,
			mods: [spec.mods[0], spec.mods[1], spec.mods[2]]
		}
	}

	getHighlightSpecs(): AcaColorResult[] {
		const specs: AcaColorResult[] = []
		for (let i = 0; i < this.slots.length; i++) {
			if (!this.slots[i].highlightChecked) continue
			const spec = this.getEffectiveSpec(i)
			if (spec) specs.push(spec)
		}
		return specs
	}

	getFinderSpecs(): AcaColorResult[] {
		const specs: AcaColorResult[] = []
		for (let i = 0; i < this.slots.length; i++) {
			if (!this.slots[i].finderChecked) continue
			const spec = this.getEffectiveSpec(i)
			if (spec) specs.push(spec)
		}
		return specs
	}
}

function cross2D(o: Point2D, a: Point2D, b: Point2D): number {
	return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

/** Andrew's monotone chain 2D convex hull. */
export function convexHull(points: Point2D[]): Point2D[] {
	if (points.length <= 1) return points.map((p) => ({ x: p.x, y: p.y }))

	const sorted = points
		.map((p) => ({ x: p.x, y: p.y }))
		.sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x))

	// Deduplicate identical consecutive points
	const unique: Point2D[] = [sorted[0]]
	for (let i = 1; i < sorted.length; i++) {
		const prev = unique[unique.length - 1]
		if (sorted[i].x !== prev.x || sorted[i].y !== prev.y) {
			unique.push(sorted[i])
		}
	}
	if (unique.length <= 2) return unique

	const lower: Point2D[] = []
	for (const p of unique) {
		while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
			lower.pop()
		}
		lower.push(p)
	}

	const upper: Point2D[] = []
	for (let i = unique.length - 1; i >= 0; i--) {
		const p = unique[i]
		while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
			upper.pop()
		}
		upper.push(p)
	}

	lower.pop()
	upper.pop()
	return lower.concat(upper)
}

function modPositive(a: number, b: number): number {
	return a - Math.floor(a / b) * b
}

/**
 * Computes the rotated minimum-area bounding rectangle of a point set, returning
 * its 4 corner points, center, area, angle, and rounded `shortSide` / `longSide`.
 */
export function minAreaRectEx(points: Point2D[] | Int32Array): MinAreaRectResult {
	let pts: Point2D[]
	if (points instanceof Int32Array) {
		pts = new Array(points.length >> 1)
		for (let i = 0; i < pts.length; i++) {
			pts[i] = { x: points[i * 2], y: points[i * 2 + 1] }
		}
	} else {
		pts = points
	}

	if (pts.length === 0) {
		const zero = { x: 0, y: 0 }
		return {
			corners: [zero, zero, zero, zero],
			center: zero,
			shortSide: 0,
			longSide: 0,
			area: 0,
			angle: 0
		}
	}

	const hull = convexHull(pts)
	if (hull.length === 1) {
		const p = hull[0]
		return {
			corners: [p, p, p, p],
			center: { x: p.x, y: p.y },
			shortSide: 0,
			longSide: 0,
			area: 0,
			angle: 0
		}
	}

	if (hull.length === 2) {
		const a = hull[0]
		const b = hull[1]
		const len = Math.round(Math.hypot(b.x - a.x, b.y - a.y))
		return {
			corners: [a, b, b, a],
			center: { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 },
			shortSide: 0,
			longSide: len,
			area: 0,
			angle: Math.atan2(b.y - a.y, b.x - a.x)
		}
	}

	const halfPi = Math.PI / 2
	const uniqueAngles: number[] = []
	for (let i = 0; i < hull.length; i++) {
		const a = hull[i]
		const b = hull[(i + 1) % hull.length]
		const angle = Math.abs(modPositive(Math.atan2(b.y - a.y, b.x - a.x), halfPi))
		let exists = false
		for (let k = 0; k < uniqueAngles.length; k++) {
			if (Math.abs(uniqueAngles[k] - angle) < 1e-9) {
				exists = true
				break
			}
		}
		if (!exists) uniqueAngles.push(angle)
	}

	let bestArea = Infinity
	let bestAngle = 0
	let bestCorners: [Point2D, Point2D, Point2D, Point2D] = [hull[0], hull[0], hull[0], hull[0]]

	for (let i = 0; i < uniqueAngles.length; i++) {
		const angle = uniqueAngles[i]
		const cosA = Math.cos(angle)
		const cosAP = Math.cos(angle + halfPi)
		const cosAM = Math.cos(angle - halfPi)

		let xL = cosA * hull[0].x + cosAM * hull[0].y
		let yL = cosAP * hull[0].x + cosA * hull[0].y
		let xH = xL
		let yH = yL

		for (let k = 1; k < hull.length; k++) {
			const x = cosA * hull[k].x + cosAM * hull[k].y
			const y = cosAP * hull[k].x + cosA * hull[k].y
			if (x > xH) xH = x
			else if (x < xL) xL = x
			if (y > yH) yH = y
			else if (y < yL) yL = y
		}

		const area = (xH - xL) * (yH - yL)
		if (area < bestArea) {
			bestArea = area
			bestAngle = angle
			const top: Point2D = {
				x: Math.round(cosAP * yL + cosA * xL),
				y: Math.round(cosA * yL + cosAM * xL)
			}
			const right: Point2D = {
				x: Math.round(cosAP * yL + cosA * xH),
				y: Math.round(cosA * yL + cosAM * xH)
			}
			const btm: Point2D = {
				x: Math.round(cosAP * yH + cosA * xH),
				y: Math.round(cosA * yH + cosAM * xH)
			}
			const left: Point2D = {
				x: Math.round(cosAP * yH + cosA * xL),
				y: Math.round(cosA * yH + cosAM * xL)
			}
			bestCorners = [top, right, btm, left]
		}
	}

	const sideA = Math.round(
		Math.hypot(bestCorners[2].x - bestCorners[1].x, bestCorners[2].y - bestCorners[1].y)
	)
	const sideB = Math.round(
		Math.hypot(bestCorners[2].x - bestCorners[3].x, bestCorners[2].y - bestCorners[3].y)
	)
	const shortSide = Math.min(sideA, sideB)
	const longSide = Math.max(sideA, sideB)
	const center: Point2D = {
		x: (bestCorners[0].x + bestCorners[1].x + bestCorners[2].x + bestCorners[3].x) * 0.25,
		y: (bestCorners[0].y + bestCorners[1].y + bestCorners[2].y + bestCorners[3].y) * 0.25
	}

	return {
		corners: bestCorners,
		center,
		shortSide,
		longSide,
		area: bestArea,
		angle: bestAngle
	}
}

function morphGrow(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
	const r = Math.floor(radius)
	if (r <= 0) return src
	const tmp = new Uint8Array(width * height)
	const dst = new Uint8Array(width * height)

	// Horizontal sliding window
	for (let y = 0; y < height; y++) {
		const row = y * width
		let count = 0
		const initEnd = Math.min(width - 1, r)
		for (let nx = 0; nx <= initEnd; nx++) count += src[row + nx]
		tmp[row] = count > 0 ? 1 : 0
		for (let x = 1; x < width; x++) {
			if (x + r < width) count += src[row + x + r]
			if (x - r - 1 >= 0) count -= src[row + x - r - 1]
			tmp[row + x] = count > 0 ? 1 : 0
		}
	}

	// Vertical sliding window
	for (let x = 0; x < width; x++) {
		let count = 0
		const initEnd = Math.min(height - 1, r)
		for (let ny = 0; ny <= initEnd; ny++) count += tmp[ny * width + x]
		dst[x] = count > 0 ? 1 : 0
		for (let y = 1; y < height; y++) {
			if (y + r < height) count += tmp[(y + r) * width + x]
			if (y - r - 1 >= 0) count -= tmp[(y - r - 1) * width + x]
			dst[y * width + x] = count > 0 ? 1 : 0
		}
	}

	return dst
}

function morphErode(src: Uint8Array, width: number, height: number, radius: number): Uint8Array {
	const r = Math.floor(radius)
	if (r <= 0) return src
	const win = 2 * r + 1
	const dst = new Uint8Array(width * height)
	if (width < win || height < win) return dst
	const tmp = new Uint8Array(width * height)

	// Horizontal sliding window
	for (let y = 0; y < height; y++) {
		const row = y * width
		let count = 0
		for (let nx = 0; nx < win; nx++) count += src[row + nx]
		tmp[row + r] = count === win ? 1 : 0
		for (let x = r + 1; x <= width - 1 - r; x++) {
			count += src[row + x + r] - src[row + x - r - 1]
			tmp[row + x] = count === win ? 1 : 0
		}
	}

	// Vertical sliding window
	for (let x = 0; x < width; x++) {
		let count = 0
		for (let ny = 0; ny < win; ny++) count += tmp[ny * width + x]
		dst[r * width + x] = count === win ? 1 : 0
		for (let y = r + 1; y <= height - 1 - r; y++) {
			count += tmp[(y + r) * width + x] - tmp[(y - r - 1) * width + x]
			dst[y * width + x] = count === win ? 1 : 0
		}
	}

	return dst
}

function clusterPointsGridBfs(
	xs: Int32Array,
	ys: Int32Array,
	count: number,
	width: number,
	height: number,
	clusterDistance: number
): Int32Array[] {
	if (count === 0) return []
	const dist = Math.max(0, clusterDistance)
	const distSq = dist * dist
	const cellSize = Math.max(1, Math.ceil(dist))
	const cols = Math.floor(width / cellSize) + 1
	const rows = Math.floor(height / cellSize) + 1

	const cellHead = new Int32Array(cols * rows)
	cellHead.fill(-1)
	const nextInCell = new Int32Array(count)

	for (let i = 0; i < count; i++) {
		const cx = Math.floor(xs[i] / cellSize)
		const cy = Math.floor(ys[i] / cellSize)
		const cell = cy * cols + cx
		nextInCell[i] = cellHead[cell]
		cellHead[cell] = i
	}

	const visited = new Uint8Array(count)
	const queue = new Int32Array(count)
	const clusters: Int32Array[] = []

	for (let start = 0; start < count; start++) {
		if (visited[start]) continue
		visited[start] = 1
		let qHead = 0
		let qTail = 0
		queue[qTail++] = start

		while (qHead < qTail) {
			const u = queue[qHead++]
			const ux = xs[u]
			const uy = ys[u]
			const cx = Math.floor(ux / cellSize)
			const cy = Math.floor(uy / cellSize)

			const yMin = cy > 0 ? cy - 1 : 0
			const yMax = cy + 1 < rows ? cy + 1 : rows - 1
			const xMin = cx > 0 ? cx - 1 : 0
			const xMax = cx + 1 < cols ? cx + 1 : cols - 1

			for (let ny = yMin; ny <= yMax; ny++) {
				const rowOff = ny * cols
				for (let nx = xMin; nx <= xMax; nx++) {
					const cell = rowOff + nx
					let prev = -1
					let v = cellHead[cell]
					while (v !== -1) {
						const next = nextInCell[v]
						if (visited[v]) {
							// Unlink already-visited node to keep dense clusters near-O(N)
							if (prev === -1) cellHead[cell] = next
							else nextInCell[prev] = next
							v = next
							continue
						}
						const dx = ux - xs[v]
						const dy = uy - ys[v]
						if (dx * dx + dy * dy <= distSq) {
							visited[v] = 1
							queue[qTail++] = v
							if (prev === -1) cellHead[cell] = next
							else nextInCell[prev] = next
						} else {
							prev = v
						}
						v = next
					}
				}
			}
		}

		const pts = new Int32Array(qTail * 2)
		for (let i = 0; i < qTail; i++) {
			const p = queue[i]
			pts[i * 2] = xs[p]
			pts[i * 2 + 1] = ys[p]
		}
		clusters.push(pts)
	}

	return clusters
}

function classifyClusterSize(
	shortSide: number,
	longSide: number,
	minShort: number,
	maxShort: number,
	minLong: number,
	maxLong: number
): string | null {
	if (minShort > 0 && shortSide < minShort) {
		return `short side under Min short ${minShort}`
	}
	if (maxShort > 0 && shortSide > maxShort) {
		return `short side over Max short ${maxShort}`
	}
	if (minLong > 0 && longSide < minLong) {
		return `long side under Min long ${minLong}`
	}
	if (maxLong > 0 && longSide > maxLong) {
		return `long side over Max long ${maxLong}`
	}
	return null
}

/**
 * Full Object Finder pipeline:
 * 1) match pixels against all specs inside bounds,
 * 2) morphological grow (dilation) and erode (erosion),
 * 3) grid-hashed BFS clustering within `clusterDistance`,
 * 4) convex hull + rotated minimum-area bounding rectangle (`minAreaRectEx`),
 * 5) classify kept vs filtered with human-readable filter reasons.
 */
export function runObjectFinder(
	rgba: Uint8ClampedArray | Uint8Array,
	width: number,
	height: number,
	specs: AcaColorResult[],
	opts: ObjectFinderOptions = {}
): ObjectFinderResult {
	if (width <= 0 || height <= 0 || specs.length === 0) {
		return { rawMatchCount: 0, morphedMatchCount: 0, clusters: [], kept: [], filtered: [] }
	}

	const grow = Math.max(0, Math.floor(opts.grow ?? 0))
	const erode = Math.max(0, Math.floor(opts.erode ?? 0))
	const clusterDistance = Math.max(0, opts.clusterDistance ?? 10)
	const minShort = Math.max(0, Math.floor(opts.minShort ?? 0))
	const maxShort = Math.max(0, Math.floor(opts.maxShort ?? 0))
	const minLong = Math.max(0, Math.floor(opts.minLong ?? 0))
	const maxLong = Math.max(0, Math.floor(opts.maxLong ?? 0))

	const x1 = opts.bounds ? Math.max(0, Math.floor(opts.bounds.x1)) : 0
	const y1 = opts.bounds ? Math.max(0, Math.floor(opts.bounds.y1)) : 0
	const x2 = opts.bounds ? Math.min(width - 1, Math.floor(opts.bounds.x2)) : width - 1
	const y2 = opts.bounds ? Math.min(height - 1, Math.floor(opts.bounds.y2)) : height - 1

	if (x1 > x2 || y1 > y2) {
		return { rawMatchCount: 0, morphedMatchCount: 0, clusters: [], kept: [], filtered: [] }
	}

	const matchers = specs.map((s) => compileAcaMatcher(s))
	const insideMask =
		opts.insideMask && opts.insideMask.length === width * height ? opts.insideMask : null
	let mask: Uint8Array = new Uint8Array(width * height)
	let rawMatchCount = 0

	for (let y = y1; y <= y2; y++) {
		const row = y * width
		for (let x = x1; x <= x2; x++) {
			const idx = row + x
			if (insideMask && insideMask[idx] === 0) continue
			const o = idx * 4
			const r = rgba[o]
			const g = rgba[o + 1]
			const b = rgba[o + 2]
			for (let m = 0; m < matchers.length; m++) {
				if (matchers[m](r, g, b)) {
					mask[idx] = 1
					rawMatchCount++
					break
				}
			}
		}
	}

	if (rawMatchCount === 0) {
		return { rawMatchCount: 0, morphedMatchCount: 0, clusters: [], kept: [], filtered: [] }
	}

	if (grow > 0) mask = morphGrow(mask, width, height, grow)
	if (erode > 0) mask = morphErode(mask, width, height, erode)

	let morphedMatchCount = 0
	for (let i = 0; i < mask.length; i++) {
		if (mask[i] === 1) morphedMatchCount++
	}
	if (morphedMatchCount === 0) {
		return { rawMatchCount, morphedMatchCount: 0, clusters: [], kept: [], filtered: [] }
	}

	const xs = new Int32Array(morphedMatchCount)
	const ys = new Int32Array(morphedMatchCount)
	let ptr = 0
	for (let y = 0; y < height; y++) {
		const row = y * width
		for (let x = 0; x < width; x++) {
			if (mask[row + x] === 1) {
				xs[ptr] = x
				ys[ptr] = y
				ptr++
			}
		}
	}

	const rawClusters = clusterPointsGridBfs(
		xs,
		ys,
		morphedMatchCount,
		width,
		height,
		clusterDistance
	)
	const clusters: FinderCluster[] = []
	const kept: FinderCluster[] = []
	const filtered: FinderCluster[] = []

	for (let i = 0; i < rawClusters.length; i++) {
		const points = rawClusters[i]
		const rect = minAreaRectEx(points)
		const filterReason = classifyClusterSize(
			rect.shortSide,
			rect.longSide,
			minShort,
			maxShort,
			minLong,
			maxLong
		)
		const cluster: FinderCluster = {
			id: i,
			points,
			pointCount: points.length >> 1,
			rect,
			shortSide: rect.shortSide,
			longSide: rect.longSide,
			center: rect.center,
			kept: filterReason === null,
			filterReason
		}
		clusters.push(cluster)
		if (cluster.kept) kept.push(cluster)
		else filtered.push(cluster)
	}

	return { rawMatchCount, morphedMatchCount, clusters, kept, filtered }
}

/**
 * Computes rounded Min/Max short & long side limits from selected cluster examples
 * with a symmetric fractional margin (default 20%): rounded down for Min, up for Max.
 */
export function fitLimitsFromExamples(
	examples: Array<{ shortSide: number; longSide: number }>,
	margin = 0.2
): FinderSizeLimits {
	if (examples.length === 0) {
		return { minShort: 0, maxShort: 0, minLong: 0, maxLong: 0 }
	}
	const m = Math.max(0, Math.min(0.99, margin))
	let shortLo = examples[0].shortSide
	let shortHi = shortLo
	let longLo = examples[0].longSide
	let longHi = longLo

	for (let i = 1; i < examples.length; i++) {
		const ex = examples[i]
		if (ex.shortSide < shortLo) shortLo = ex.shortSide
		if (ex.shortSide > shortHi) shortHi = ex.shortSide
		if (ex.longSide < longLo) longLo = ex.longSide
		if (ex.longSide > longHi) longHi = ex.longSide
	}

	return {
		minShort: Math.max(0, Math.floor(shortLo * (1 - m) + 1e-9)),
		maxShort: Math.ceil(shortHi * (1 + m) - 1e-9),
		minLong: Math.max(0, Math.floor(longLo * (1 - m) + 1e-9)),
		maxLong: Math.ceil(longHi * (1 + m) - 1e-9)
	}
}

/**
 * Emits ready-to-paste Simba 1400 (`Finder.Colors += [...]`) or
 * Simba 2000 (`TColorFinder` with `Finder.Transformer.*`) code.
 */
export function formatFinderCode(
	target: "1400" | "2000",
	specs: AcaColorResult[],
	params: ObjectFinderOptions = {}
): string {
	if (specs.length === 0) return ""
	const colorLines = specs.map((s) => formatAcaCode(s))
	const grow = Math.max(0, Math.floor(params.grow ?? 0))
	const erode = Math.max(0, Math.floor(params.erode ?? 0))
	const clusterDistance = Math.max(0, Math.floor(params.clusterDistance ?? 0))
	const minShort = Math.max(0, Math.floor(params.minShort ?? 0))
	const maxShort = Math.max(0, Math.floor(params.maxShort ?? 0))
	const minLong = Math.max(0, Math.floor(params.minLong ?? 0))
	const maxLong = Math.max(0, Math.floor(params.maxLong ?? 0))

	const lines: string[] = []
	if (target === "1400") {
		if (colorLines.length === 1) {
			lines.push(`Finder.Colors += [${colorLines[0]}];`)
		} else {
			lines.push("Finder.Colors += [")
			for (let i = 0; i < colorLines.length; i++) {
				const comma = i < colorLines.length - 1 ? "," : ""
				lines.push(`  ${colorLines[i]}${comma}`)
			}
			lines.push("];")
		}
		lines.push(`Finder.Grow := ${grow};`)
		lines.push(`Finder.Erode := ${erode};`)
		lines.push(`Finder.ClusterDistance := ${clusterDistance};`)
		if (minShort > 0) lines.push(`Finder.MinShortSide := ${minShort};`)
		if (maxShort > 0) lines.push(`Finder.MaxShortSide := ${maxShort};`)
		if (minLong > 0) lines.push(`Finder.MinLongSide := ${minLong};`)
		if (maxLong > 0) lines.push(`Finder.MaxLongSide := ${maxLong};`)
		return lines.join("\n")
	}

	if (colorLines.length === 1) {
		lines.push(`Finder.Colors := [${colorLines[0]}];`)
	} else {
		lines.push("Finder.Colors := [")
		for (let i = 0; i < colorLines.length; i++) {
			const comma = i < colorLines.length - 1 ? "," : ""
			lines.push(`  ${colorLines[i]}${comma}`)
		}
		lines.push("];")
	}
	lines.push(`Finder.Transformer.Grow := ${grow};`)
	lines.push(`Finder.Transformer.Erode := ${erode};`)
	lines.push(`Finder.Transformer.Distance := ${clusterDistance};`)
	if (minShort > 0) lines.push(`Finder.Transformer.ShortSide.Min := ${minShort};`)
	if (maxShort > 0) lines.push(`Finder.Transformer.ShortSide.Max := ${maxShort};`)
	if (minLong > 0) lines.push(`Finder.Transformer.LongSide.Min := ${minLong};`)
	if (maxLong > 0) lines.push(`Finder.Transformer.LongSide.Max := ${maxLong};`)
	return lines.join("\n")
}

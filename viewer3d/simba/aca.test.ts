import { describe, expect, test } from "bun:test"
import { rgbToBgr, bgrToRgb } from "./cts2"
import {
	AcaSession,
	MAX_ACA_SLOTS,
	MAX_UNDO_STEPS,
	SIMBA_1400_FORMULAS,
	SIMBA_2000_SPACES,
	computeBestAcaColor,
	convexHull,
	fitLimitsFromExamples,
	formatAcaCode,
	formatFinderCode,
	hsl1400ToRgb,
	hsl2000ToRgb,
	hsv2000ToRgb,
	lab2000ToRgb,
	lch2000ToRgb,
	matchesAcaFormula,
	minAreaRectEx,
	parseAcaPaste,
	rgbToHsl1400,
	rgbToHsl2000,
	rgbToHsv2000,
	rgbToLab2000,
	rgbToLch2000,
	runObjectFinder,
	type AcaColorResult,
	type AcaFormula
} from "./aca"

const ALL_FORMULAS: AcaFormula[] = [...SIMBA_1400_FORMULAS, ...SIMBA_2000_SPACES]

function makeImage(
	width: number,
	height: number,
	fill: [number, number, number] = [0, 0, 0]
): Uint8ClampedArray {
	const rgba = new Uint8ClampedArray(width * height * 4)
	for (let i = 0; i < width * height; i++) {
		rgba[i * 4] = fill[0]
		rgba[i * 4 + 1] = fill[1]
		rgba[i * 4 + 2] = fill[2]
		rgba[i * 4 + 3] = 255
	}
	return rgba
}

function setPixel(
	rgba: Uint8ClampedArray,
	width: number,
	x: number,
	y: number,
	rgb: [number, number, number]
): void {
	const o = (y * width + x) * 4
	rgba[o] = rgb[0]
	rgba[o + 1] = rgb[1]
	rgba[o + 2] = rgb[2]
	rgba[o + 3] = 255
}

function fillRect(
	rgba: Uint8ClampedArray,
	width: number,
	x1: number,
	y1: number,
	x2: number,
	y2: number,
	rgb: [number, number, number]
): void {
	for (let y = y1; y <= y2; y++) {
		for (let x = x1; x <= x2; x++) {
			setPixel(rgba, width, x, y, rgb)
		}
	}
}

describe("aca color conversions", () => {
	test("rgbToHsl1400 and hsl1400ToRgb match 0..100 scale and round-trip", () => {
		expect(rgbToHsl1400(0, 0, 0)).toEqual([0, 0, 0])
		expect(rgbToHsl1400(255, 255, 255)).toEqual([0, 0, 100])
		expect(rgbToHsl1400(255, 0, 0)).toEqual([0, 100, 50])
		const [gh, gs, gl] = rgbToHsl1400(0, 255, 0)
		expect(gh).toBeCloseTo(100 / 3, 5)
		expect(gs).toBeCloseTo(100, 5)
		expect(gl).toBeCloseTo(50, 5)

		const samples: [number, number, number][] = [
			[140, 95, 50],
			[20, 180, 220],
			[230, 30, 140],
			[128, 128, 128],
			[0, 0, 0],
			[255, 255, 255]
		]
		for (const [r, g, b] of samples) {
			const [h, s, l] = rgbToHsl1400(r, g, b)
			const [r2, g2, b2] = hsl1400ToRgb(h, s, l)
			expect(Math.abs(r2 - r)).toBeLessThanOrEqual(1)
			expect(Math.abs(g2 - g)).toBeLessThanOrEqual(1)
			expect(Math.abs(b2 - b)).toBeLessThanOrEqual(1)
		}
	})

	test("rgbToHsl2000 and hsl2000ToRgb use 0..360 hue and 0..100 S/L", () => {
		expect(rgbToHsl2000(255, 0, 0)).toEqual([0, 100, 50])
		expect(rgbToHsl2000(0, 255, 0)).toEqual([120, 100, 50])
		expect(rgbToHsl2000(0, 0, 255)).toEqual([240, 100, 50])
		expect(rgbToHsl2000(120, 120, 120)[0]).toBe(0)
		expect(rgbToHsl2000(120, 120, 120)[1]).toBe(0)

		const [h, s, l] = rgbToHsl2000(175, 82, 43)
		const [r2, g2, b2] = hsl2000ToRgb(h, s, l)
		expect(Math.abs(r2 - 175)).toBeLessThanOrEqual(1)
		expect(Math.abs(g2 - 82)).toBeLessThanOrEqual(1)
		expect(Math.abs(b2 - 43)).toBeLessThanOrEqual(1)
	})

	test("rgbToHsv2000 and hsv2000ToRgb use 0..360 hue and 0..100 S/V", () => {
		const [rh, rs, rv] = rgbToHsv2000(255, 0, 0)
		expect(rh).toBeCloseTo(0, 4)
		expect(rs).toBeCloseTo(100, 4)
		expect(rv).toBeCloseTo(100, 4)

		const [gh, gs, gv] = rgbToHsv2000(0, 255, 0)
		expect(gh).toBeCloseTo(120, 4)
		expect(gs).toBeCloseTo(100, 4)
		expect(gv).toBeCloseTo(100, 4)

		const [bh, bs, bv] = rgbToHsv2000(0, 0, 255)
		expect(bh).toBeCloseTo(240, 4)
		expect(bs).toBeCloseTo(100, 4)
		expect(bv).toBeCloseTo(100, 4)

		const [h, s, v] = rgbToHsv2000(64, 180, 112)
		const [r2, g2, b2] = hsv2000ToRgb(h, s, v)
		expect(Math.abs(r2 - 64)).toBeLessThanOrEqual(1)
		expect(Math.abs(g2 - 180)).toBeLessThanOrEqual(1)
		expect(Math.abs(b2 - 112)).toBeLessThanOrEqual(1)
	})

	test("rgbToLab2000 and rgbToLch2000 D65 conversions and round-trips", () => {
		const [bl, ba, bb] = rgbToLab2000(0, 0, 0)
		expect(bl).toBeCloseTo(0, 3)
		expect(ba).toBeCloseTo(0, 3)
		expect(bb).toBeCloseTo(0, 3)

		const [wl, wa, wb] = rgbToLab2000(255, 255, 255)
		expect(wl).toBeCloseTo(100, 2)
		expect(Math.abs(wa)).toBeLessThan(0.1)
		expect(Math.abs(wb)).toBeLessThan(0.1)

		// Pure red has positive a* and positive b* in D65 CIELAB
		const [rl, ra, rb] = rgbToLab2000(255, 0, 0)
		expect(rl).toBeCloseTo(53.23, 1)
		expect(ra).toBeGreaterThan(75)
		expect(rb).toBeGreaterThan(60)

		const [r2, g2, b2] = lab2000ToRgb(rl, ra, rb)
		expect(Math.abs(r2 - 255)).toBeLessThanOrEqual(1)
		expect(Math.abs(g2 - 0)).toBeLessThanOrEqual(1)
		expect(Math.abs(b2 - 0)).toBeLessThanOrEqual(1)

		const [ll, lc, lh] = rgbToLch2000(70, 150, 210)
		expect(lc).toBeGreaterThan(20)
		expect(lh).toBeGreaterThanOrEqual(0)
		expect(lh).toBeLessThan(360)
		const [lr, lg, lb] = lch2000ToRgb(ll, lc, lh)
		expect(Math.abs(lr - 70)).toBeLessThanOrEqual(1)
		expect(Math.abs(lg - 150)).toBeLessThanOrEqual(1)
		expect(Math.abs(lb - 210)).toBeLessThanOrEqual(1)
	})
})

describe("aca formula matching", () => {
	test("CTS0 matches Chebyshev cube boundary", () => {
		const spec: AcaColorResult = {
			formula: "CTS0",
			color: rgbToBgr(100, 100, 100),
			tolerance: 10,
			mods: [0, 0, 0]
		}
		expect(matchesAcaFormula(110, 90, 110, spec)).toBe(true)
		expect(matchesAcaFormula(111, 100, 100, spec)).toBe(false)
		expect(matchesAcaFormula(100, 89, 100, spec)).toBe(false)
	})

	test("CTS1 matches Euclidean RGB sphere boundary", () => {
		const spec: AcaColorResult = {
			formula: "CTS1",
			color: rgbToBgr(100, 100, 100),
			tolerance: 5,
			mods: [0, 0, 0]
		}
		// 3-4-5 right triangle: distance is exactly 5
		expect(matchesAcaFormula(103, 104, 100, spec)).toBe(true)
		// distance sqrt(26) > 5
		expect(matchesAcaFormula(103, 104, 101, spec)).toBe(false)
	})

	test("CTS2 handles hue wrap-around and gray pixel saturation rule", () => {
		const redSpec: AcaColorResult = {
			formula: "CTS2",
			color: rgbToBgr(230, 15, 20),
			tolerance: 10,
			mods: [0.5, 1.0, 0]
		}
		// Orange-red on other side of 0/100 seam
		expect(matchesAcaFormula(230, 25, 15, redSpec)).toBe(true)
		// Pure green rejected
		expect(matchesAcaFormula(20, 220, 20, redSpec)).toBe(false)

		// Gray pixel ignores hue and only checks target S <= tol * satMod
		const nearGraySpec: AcaColorResult = {
			formula: "CTS2",
			color: rgbToBgr(120, 130, 128), // low saturation cyan-green
			tolerance: 10,
			mods: [0.05, 1.0, 0]
		}
		expect(matchesAcaFormula(125, 125, 125, nearGraySpec)).toBe(true)
		const highSatSpec: AcaColorResult = {
			formula: "CTS2",
			color: rgbToBgr(20, 200, 200),
			tolerance: 10,
			mods: [1.0, 0.2, 0]
		}
		expect(matchesAcaFormula(110, 110, 110, highSatSpec)).toBe(false)
	})

	test("Simba 2000 spaces match exact color at tol=0 and respect multipliers", () => {
		const target = rgbToBgr(130, 90, 55)
		for (const space of SIMBA_2000_SPACES) {
			const exactSpec: AcaColorResult = {
				formula: space,
				color: target,
				tolerance: 0,
				mods: [1, 1, 1]
			}
			expect(matchesAcaFormula(130, 90, 55, exactSpec)).toBe(true)
			expect(matchesAcaFormula(10, 240, 240, exactSpec)).toBe(false)

			const mediumSpec: AcaColorResult = {
				formula: space,
				color: target,
				tolerance: 8,
				mods: [1, 1, 1]
			}
			expect(matchesAcaFormula(134, 92, 57, mediumSpec)).toBe(true)
			expect(matchesAcaFormula(20, 220, 230, mediumSpec)).toBe(false)
		}

		// Custom RGB multipliers: down-weighting R lets larger R delta pass
		const rLoose: AcaColorResult = {
			formula: "RGB",
			color: rgbToBgr(100, 100, 100),
			tolerance: 5,
			mods: [0.1, 2.0, 2.0]
		}
		expect(matchesAcaFormula(150, 100, 100, rLoose)).toBe(true)
		expect(matchesAcaFormula(100, 150, 100, rLoose)).toBe(false)

		// Exact distance percentage boundary checks for RGB and HSL
		expect(
			matchesAcaFormula(255, 255, 255, {
				formula: "RGB",
				color: rgbToBgr(0, 0, 0),
				tolerance: 99.9,
				mods: [1, 1, 1]
			})
		).toBe(false)
		expect(
			matchesAcaFormula(255, 255, 255, {
				formula: "RGB",
				color: rgbToBgr(0, 0, 0),
				tolerance: 100,
				mods: [1, 1, 1]
			})
		).toBe(true)

		// Pure red vs pure cyan in HSL: deltaH=180, maxDist=sqrt(180^2+100^2+100^2) => 78.633%
		expect(
			matchesAcaFormula(0, 255, 255, {
				formula: "HSL",
				color: rgbToBgr(255, 0, 0),
				tolerance: 78.6,
				mods: [1, 1, 1]
			})
		).toBe(false)
		expect(
			matchesAcaFormula(0, 255, 255, {
				formula: "HSL",
				color: rgbToBgr(255, 0, 0),
				tolerance: 78.7,
				mods: [1, 1, 1]
			})
		).toBe(true)
	})
})

describe("computeBestAcaColor", () => {
	test("returns null for empty color list", () => {
		for (const formula of ALL_FORMULAS) {
			expect(computeBestAcaColor(formula, [])).toBeNull()
		}
	})

	test("single color fits and matches itself across all 9 formulas", () => {
		const bgr = rgbToBgr(145, 92, 48)
		for (const formula of ALL_FORMULAS) {
			const spec = computeBestAcaColor(formula, [bgr])
			expect(spec).not.toBeNull()
			expect(spec!.formula).toBe(formula)
			expect(matchesAcaFormula(145, 92, 48, spec!)).toBe(true)
			expect(matchesAcaFormula(10, 240, 240, spec!)).toBe(false)
		}
	})

	test("every input color matches fitted spec across all 9 formulas", () => {
		const palette = [
			rgbToBgr(140, 95, 50),
			rgbToBgr(152, 104, 56),
			rgbToBgr(128, 86, 44),
			rgbToBgr(146, 98, 52),
			rgbToBgr(135, 90, 48)
		]

		for (const formula of ALL_FORMULAS) {
			const spec = computeBestAcaColor(formula, palette)
			expect(spec).not.toBeNull()
			for (const bgr of palette) {
				const [r, g, b] = bgrToRgb(bgr)
				expect(matchesAcaFormula(r, g, b, spec!)).toBe(true)
			}
			// Distant bright cyan should be rejected
			expect(matchesAcaFormula(15, 220, 235, spec!)).toBe(false)
		}
	})

	test("circular red hue wrap-around stays tight in CTS2, HSL, HSV, LCH, DELTAE", () => {
		const redPalette = [
			rgbToBgr(230, 32, 10),
			rgbToBgr(220, 22, 12),
			rgbToBgr(230, 10, 32),
			rgbToBgr(225, 14, 24)
		]
		const hueFormulas: AcaFormula[] = ["CTS2", "HSL", "HSV", "LCH", "DELTAE"]
		for (const formula of hueFormulas) {
			const spec = computeBestAcaColor(formula, redPalette)!
			expect(spec).not.toBeNull()
			for (const bgr of redPalette) {
				const [r, g, b] = bgrToRgb(bgr)
				expect(matchesAcaFormula(r, g, b, spec)).toBe(true)
			}
			// Green and cyan must be rejected
			expect(matchesAcaFormula(20, 220, 40, spec)).toBe(false)
			expect(matchesAcaFormula(20, 200, 220, spec)).toBe(false)
		}
	})

	test("handles pure grayscale palettes across all 9 formulas", () => {
		const grays = [rgbToBgr(40, 40, 40), rgbToBgr(120, 120, 120), rgbToBgr(200, 200, 200)]
		for (const formula of ALL_FORMULAS) {
			const spec = computeBestAcaColor(formula, grays)!
			expect(spec).not.toBeNull()
			for (const bgr of grays) {
				const [r, g, b] = bgrToRgb(bgr)
				expect(matchesAcaFormula(r, g, b, spec)).toBe(true)
			}
		}
	})

	test("handles mixed gray and chromatic colors plus large >128 color sets", () => {
		const large: number[] = []
		for (let i = 0; i < 160; i++) {
			const r = 80 + (i % 40)
			const g = 110 + ((i * 3) % 35)
			const b = 60 + ((i * 7) % 30)
			large.push(rgbToBgr(r, g, b))
		}
		// Include a neutral gray close to the palette
		large.push(rgbToBgr(100, 100, 100))

		for (const formula of ALL_FORMULAS) {
			const spec = computeBestAcaColor(formula, large)!
			expect(spec).not.toBeNull()
			for (const bgr of large) {
				const [r, g, b] = bgrToRgb(bgr)
				expect(matchesAcaFormula(r, g, b, spec)).toBe(true)
			}
		}
	})
})

describe("formatAcaCode and parseAcaPaste", () => {
	test("round-trips all 9 formulas cleanly", () => {
		const palette = [rgbToBgr(140, 95, 50), rgbToBgr(158, 108, 60), rgbToBgr(126, 84, 42)]
		for (const formula of ALL_FORMULAS) {
			const spec = computeBestAcaColor(formula, palette)!
			const code = formatAcaCode(spec)
			const parsed = parseAcaPaste(code)
			expect(parsed.kind).toBe("spec")
			if (parsed.kind === "spec") {
				expect(parsed.spec.formula).toBe(spec.formula)
				expect(parsed.spec.color).toBe(spec.color)
				expect(parsed.spec.tolerance).toBeCloseTo(spec.tolerance, 2)
				expect(parsed.spec.mods[0]).toBeCloseTo(spec.mods[0], 2)
				expect(parsed.spec.mods[1]).toBeCloseTo(spec.mods[1], 2)
				expect(parsed.spec.mods[2]).toBeCloseTo(spec.mods[2], 2)
				// Parsed spec still matches all original palette colors
				for (const bgr of palette) {
					const [r, g, b] = bgrToRgb(bgr)
					expect(matchesAcaFormula(r, g, b, parsed.spec)).toBe(true)
				}
			}
		}
	})

	test("omits default [1, 1, 1] multipliers in Simba 2000 formatting and parses both forms", () => {
		const defSpec: AcaColorResult = {
			formula: "HSL",
			color: 123456,
			tolerance: 5.5,
			mods: [1, 1, 1]
		}
		expect(formatAcaCode(defSpec)).toBe("[123456, 5.50, EColorSpace.HSL]")
		const parsedDef = parseAcaPaste("[123456, 5.50, EColorSpace.HSL]")
		expect(parsedDef).toEqual({
			kind: "spec",
			spec: { formula: "HSL", color: 123456, tolerance: 5.5, mods: [1, 1, 1] }
		})

		const customSpec: AcaColorResult = {
			formula: "DELTAE",
			color: 654321,
			tolerance: 4.25,
			mods: [1.4, 0.8, 0.8]
		}
		expect(formatAcaCode(customSpec)).toBe("[654321, 4.25, EColorSpace.DELTAE, [1.40, 0.80, 0.80]]")
		const parsedCustom = parseAcaPaste("[654321, 4.25, EColorSpace.DeltaE, [1.40, 0.80, 0.80]]")
		expect(parsedCustom).toEqual({ kind: "spec", spec: customSpec })
	})

	test("parses CTS hex literals, prefixed assignments, bracketed groups, and loose BGR lists", () => {
		const p1 = parseAcaPaste("Finder.Colors += CTS2($1E240, 14, 0.25, 0.45);")
		expect(p1).toEqual({
			kind: "spec",
			spec: { formula: "CTS2", color: 0x1e240, tolerance: 14, mods: [0.25, 0.45, 0] }
		})

		const p2 = parseAcaPaste("[12345, $FF0088, 0x001122, 12345]")
		expect(p2).toEqual({
			kind: "colors",
			colors: [12345, 0xff0088, 0x001122]
		})

		const p3 = parseAcaPaste("100 200\n$00FF00, 300;")
		expect(p3).toEqual({
			kind: "colors",
			colors: [100, 200, 0x00ff00, 300]
		})

		expect(parseAcaPaste("CTS2(123456, 12)")).toEqual({
			kind: "spec",
			spec: { formula: "CTS2", color: 123456, tolerance: 12, mods: [0.2, 0.2, 0] }
		})
		expect(parseAcaPaste("ColorTolerance(123456, 4.5, EColorSpace.LAB)")).toEqual({
			kind: "spec",
			spec: { formula: "LAB", color: 123456, tolerance: 4.5, mods: [1, 1, 1] }
		})

		expect(parseAcaPaste("   ")).toEqual({ kind: "empty" })
		expect(parseAcaPaste("not a color")).toEqual({ kind: "empty" })
	})
})

describe("AcaSession", () => {
	test("manages up to 8 independent slots", () => {
		const session = new AcaSession("CTS2")
		expect(session.slots.length).toBe(1)
		expect(session.activeIndex).toBe(0)

		for (let i = 1; i < MAX_ACA_SLOTS; i++) {
			const idx = session.addSlot("HSL")
			expect(idx).toBe(i)
		}
		expect(session.slots.length).toBe(MAX_ACA_SLOTS)
		expect(session.addSlot()).toBe(-1)

		// Remove active last slot -> activeIndex shifts safely
		expect(session.removeSlot(7)).toBe(true)
		expect(session.slots.length).toBe(7)
		expect(session.activeIndex).toBe(6)

		// Cannot remove the final remaining slot
		while (session.slots.length > 1) {
			expect(session.removeSlot(0)).toBe(true)
		}
		expect(session.removeSlot(0)).toBe(false)
	})

	test("deduplicates singles and groups, toggles checkmarks, prunes empty groups, and clears manualOverride", () => {
		const session = new AcaSession("CTS2")
		const c1 = rgbToBgr(140, 95, 50)
		const c2 = rgbToBgr(150, 102, 55)
		const c3 = rgbToBgr(130, 88, 46)

		expect(session.addSingleColor(c1)).toBe(true)
		expect(session.addSingleColor(c1)).toBe(false) // duplicate single

		// Group contains c1 (already in slot), c2 (twice), and c3 -> adds only 2 new colors
		expect(session.addGroup("Wand #1", [c1, c2, c2, c3])).toBe(2)
		// Adding duplicate single already in group returns false
		expect(session.addSingleColor(c2)).toBe(false)
		// Adding group with only already-present colors returns 0
		expect(session.addGroup("Empty dup", [c1, c2, c3])).toBe(0)

		expect(session.getCheckedColors()).toEqual([c1, c2, c3])

		// Set manual override, verify it takes precedence, then verify list edit clears it
		const manual: AcaColorResult = {
			formula: "CTS2",
			color: c1,
			tolerance: 25,
			mods: [0.5, 0.5, 0]
		}
		session.setManualSpec(manual)
		expect(session.getEffectiveSpec()).toEqual(manual)

		// Uncheck whole group -> only c1 remains checked, manualOverride cleared
		session.toggleEntryChecked(1)
		expect(session.getActiveSlot().manualOverride).toBeNull()
		expect(session.getCheckedColors()).toEqual([c1])

		// Re-check single child inside group -> group becomes checked again with just that child
		session.toggleEntryChecked(1, 0)
		expect(session.getCheckedColors()).toEqual([c1, c2])
		expect(session.getActiveSlot().entries[1].checked).toBe(true)

		// Toggle group expanded without altering checked colors or undo
		expect(session.toggleGroupExpanded(1)).toBe(true)
		expect(session.toggleGroupExpanded(1)).toBe(false)
		expect(session.getAllColors()).toEqual([c1, c2, c3])

		// Remove c2 & c3 -> group becomes empty and is auto-pruned
		expect(session.removeColors([c2, c3])).toBe(2)
		expect(session.getActiveSlot().entries.length).toBe(1)
		expect(session.getCheckedColors()).toEqual([c1])

		// clearColors and undo restore entries, setSlotFormula clears manualOverride
		session.setManualSpec(manual)
		session.setSlotFormula("LAB")
		expect(session.getActiveSlot().manualOverride).toBeNull()
		expect(session.clearColors()).toBe(true)
		expect(session.getAllColors()).toEqual([])
		expect(session.clearColors()).toBe(false)
		expect(session.undo()).toBe(true)
		expect(session.getCheckedColors()).toEqual([c1])
	})

	test("supports 50-step undo history and finder slot filtering", () => {
		const session = new AcaSession("CTS1")
		// Perform 55 distinct single additions
		for (let i = 0; i < MAX_UNDO_STEPS + 5; i++) {
			expect(session.addSingleColor(rgbToBgr(i, 100, 150))).toBe(true)
		}
		expect(session.getCheckedColors().length).toBe(MAX_UNDO_STEPS + 5)

		// Undo 50 times -> succeeds
		for (let i = 0; i < MAX_UNDO_STEPS; i++) {
			expect(session.undo()).toBe(true)
		}
		// 51st undo -> stack exhausted
		expect(session.undo()).toBe(false)
		expect(session.getCheckedColors().length).toBe(5)

		// Multi-slot finderChecked filtering
		const slot2 = session.addSlot("RGB")
		session.addSingleColor(rgbToBgr(200, 50, 50), slot2)
		expect(session.getFinderSpecs().length).toBe(2)
		session.setSlotFinderChecked(false, slot2)
		expect(session.getFinderSpecs().length).toBe(1)
		expect(session.getFinderSpecs()[0].formula).toBe("CTS1")
	})

	test("supports undo/redo across entries and manual overrides, plus highlight slot selection", () => {
		const session = new AcaSession("CTS2")
		const c1 = rgbToBgr(120, 80, 40)
		const c2 = rgbToBgr(130, 88, 45)

		expect(session.canUndo()).toBe(false)
		expect(session.canRedo()).toBe(false)

		session.addSingleColor(c1)
		session.addSingleColor(c2)
		expect(session.canUndo()).toBe(true)
		expect(session.canRedo()).toBe(false)

		// Undo removes c2, Redo restores c2
		expect(session.undo()).toBe(true)
		expect(session.getCheckedColors()).toEqual([c1])
		expect(session.canRedo()).toBe(true)

		expect(session.redo()).toBe(true)
		expect(session.getCheckedColors()).toEqual([c1, c2])
		expect(session.canRedo()).toBe(false)

		// Manual override with recordUndo=true can be undone and redone
		const manual: AcaColorResult = {
			formula: "CTS2",
			color: c1,
			tolerance: 15,
			mods: [0.3, 0.3, 0]
		}
		session.setManualSpec(manual, undefined, true)
		expect(session.getEffectiveSpec()).toEqual(manual)
		expect(session.undo()).toBe(true)
		expect(session.getActiveSlot().manualOverride).toBeNull()
		expect(session.redo()).toBe(true)
		expect(session.getEffectiveSpec()).toEqual(manual)

		// New mutation after undo clears redoStack
		expect(session.undo()).toBe(true)
		expect(session.canRedo()).toBe(true)
		session.addSingleColor(rgbToBgr(140, 92, 50))
		expect(session.canRedo()).toBe(false)

		// highlightChecked controls multi-slot highlight conjunction independently
		const slot2 = session.addSlot("CTS2")
		session.addGroup("Dump", [rgbToBgr(50, 90, 140)], slot2)
		expect(session.isSlotFromDump(0)).toBe(false)
		expect(session.isSlotFromDump(slot2)).toBe(true)
		expect(session.getHighlightSpecs().length).toBe(2)

		session.setSlotHighlightChecked(false, 0)
		expect(session.getHighlightSpecs().length).toBe(1)

		// resetSlots removes all extra slots and empties Color 1, and is undoable/redoable via Ctrl+Z / Ctrl+Shift+Z
		const prevActive = session.activeIndex
		expect(session.resetSlots("CTS2")).toBe(true)
		expect(session.slots.length).toBe(1)
		expect(session.activeIndex).toBe(0)
		expect(session.getAllColors()).toEqual([])
		expect(session.resetSlots("CTS2")).toBe(false)

		// Undo restores all cleared slots & active index
		expect(session.canUndo()).toBe(true)
		expect(session.undo()).toBe(true)
		expect(session.slots.length).toBe(2)
		expect(session.activeIndex).toBe(prevActive)
		expect(session.getAllColors(0).length).toBeGreaterThan(0)
		expect(session.getAllColors(1).length).toBe(1)

		// Redo re-applies Clear All
		expect(session.canRedo()).toBe(true)
		expect(session.redo()).toBe(true)
		expect(session.slots.length).toBe(1)
		expect(session.getAllColors()).toEqual([])
	})
})

describe("object finder pipeline", () => {
	test("convexHull and minAreaRectEx handle axis-aligned and 45-degree rotated rectangles", () => {
		// Axis-aligned 21x11 box (x: 10..30, y: 20..30)
		const pts: { x: number; y: number }[] = []
		for (let y = 20; y <= 30; y++) {
			for (let x = 10; x <= 30; x++) {
				pts.push({ x, y })
			}
		}
		const hull = convexHull(pts)
		expect(hull.length).toBe(4)
		const rect = minAreaRectEx(pts)
		expect(rect.shortSide).toBe(10)
		expect(rect.longSide).toBe(20)

		// 45-degree rotated thin bar: length ~28, width ~6 (AABB would be ~24x24, area ~576)
		const rotPts: { x: number; y: number }[] = []
		const cos = Math.SQRT1_2
		const sin = Math.SQRT1_2
		for (let u = -14; u <= 14; u++) {
			for (let v = -3; v <= 3; v++) {
				rotPts.push({
					x: Math.round(50 + u * cos - v * sin),
					y: Math.round(50 + u * sin + v * cos)
				})
			}
		}
		const rotRect = minAreaRectEx(rotPts)
		expect(rotRect.shortSide).toBeGreaterThanOrEqual(5)
		expect(rotRect.shortSide).toBeLessThanOrEqual(8)
		expect(rotRect.longSide).toBeGreaterThanOrEqual(26)
		expect(rotRect.longSide).toBeLessThanOrEqual(30)
		expect(rotRect.area).toBeLessThan(260)

		// Degenerate cases
		expect(minAreaRectEx([]).longSide).toBe(0)
		expect(minAreaRectEx([{ x: 5, y: 5 }]).longSide).toBe(0)
		expect(
			minAreaRectEx([
				{ x: 0, y: 0 },
				{ x: 10, y: 0 }
			]).longSide
		).toBe(10)
	})

	test("runObjectFinder performs grow, erode, clustering, bounds, and size filtering with reasons", () => {
		const w = 80
		const h = 60
		const rgba = makeImage(w, h, [15, 15, 15])
		const objRgb: [number, number, number] = [210, 140, 40]
		const spec: AcaColorResult = {
			formula: "CTS2",
			color: rgbToBgr(...objRgb),
			tolerance: 5,
			mods: [0.2, 0.2, 0]
		}

		// Blob A (kept): two halves separated by 2px gap at x=16..17 (grow=2 merges them!)
		fillRect(rgba, w, 10, 10, 15, 22, objRgb)
		fillRect(rgba, w, 18, 10, 24, 22, objRgb)

		// Blob B (too small -> filtered): 4x4 square far away at (55..58, 10..13)
		fillRect(rgba, w, 55, 10, 58, 13, objRgb)

		// Blob C (too large -> filtered): 32x24 block at (10..41, 34..57)
		fillRect(rgba, w, 10, 34, 41, 57, objRgb)

		// Noise speck: single pixel at (70, 50) -> removed by erode=1
		setPixel(rgba, w, 70, 50, objRgb)

		// Without grow/erode and tight clusterDistance=1, Blob A stays split into 2 clusters
		const splitRes = runObjectFinder(rgba, w, h, [spec], {
			grow: 0,
			erode: 0,
			clusterDistance: 1
		})
		expect(splitRes.clusters.length).toBe(5)

		// With grow=2, erode=2 (closing), Blob A merges, noise speck survives? Wait: grow=2 expands 1px to 5x5 then erode=2 shrinks 5x5 back to 1px;
		// Test pure erode=1 removes 1px speck directly:
		const erodeOnly = runObjectFinder(rgba, w, h, [spec], {
			grow: 0,
			erode: 1,
			clusterDistance: 2
		})
		expect(erodeOnly.clusters.length).toBe(4) // 1px speck gone!

		// Full pipeline with grow=1 (merges 2px gap), clusterDistance=3, and size limits
		const full = runObjectFinder(rgba, w, h, [spec], {
			grow: 1,
			erode: 0,
			clusterDistance: 3,
			minShort: 10,
			maxShort: 20,
			minLong: 12,
			maxLong: 25
		})
		expect(full.kept.length).toBe(1)
		expect(full.kept[0].center.x).toBeGreaterThan(10)
		expect(full.kept[0].center.x).toBeLessThan(26)
		expect(full.filtered.length).toBe(3)

		const reasons = full.filtered.map((c) => c.filterReason)
		expect(reasons.some((r) => r === "short side under Min short 10")).toBe(true)
		expect(reasons.some((r) => r === "short side over Max short 20")).toBe(true)

		// Bounds restricts search area to top-left only (Blob A)
		const bounded = runObjectFinder(rgba, w, h, [spec], {
			grow: 1,
			erode: 0,
			clusterDistance: 3,
			bounds: { x1: 0, y1: 0, x2: 30, y2: 28 }
		})
		expect(bounded.clusters.length).toBe(1)

		// Long side under/over filter reasons
		const longUnder = runObjectFinder(rgba, w, h, [spec], {
			grow: 1,
			erode: 0,
			clusterDistance: 3,
			minLong: 20,
			bounds: { x1: 0, y1: 0, x2: 30, y2: 28 }
		})
		expect(longUnder.filtered[0].filterReason).toBe("long side under Min long 20")

		const longOver = runObjectFinder(rgba, w, h, [spec], {
			grow: 1,
			erode: 0,
			clusterDistance: 3,
			maxLong: 10,
			bounds: { x1: 0, y1: 0, x2: 30, y2: 28 }
		})
		expect(longOver.filtered[0].filterReason).toBe("long side over Max long 10")

		// Heavy erosion removes all pixels cleanly
		const wiped = runObjectFinder(rgba, w, h, [spec], { grow: 0, erode: 20 })
		expect(wiped.morphedMatchCount).toBe(0)
		expect(wiped.clusters).toEqual([])
		expect(formatFinderCode("1400", [])).toBe("")
	})

	test("fitLimitsFromExamples computes rounded limits with margin", () => {
		expect(fitLimitsFromExamples([])).toEqual({
			minShort: 0,
			maxShort: 0,
			minLong: 0,
			maxLong: 0
		})

		const limits = fitLimitsFromExamples(
			[
				{ shortSide: 10, longSide: 20 },
				{ shortSide: 15, longSide: 25 }
			],
			0.2
		)
		expect(limits).toEqual({
			minShort: 8,
			maxShort: 18,
			minLong: 16,
			maxLong: 30
		})
	})

	test("formatFinderCode emits ready-to-paste 1400 and 2000 finder code", () => {
		const spec1400: AcaColorResult = {
			formula: "CTS2",
			color: 123456,
			tolerance: 12,
			mods: [0.25, 0.4, 0]
		}
		const code1400 = formatFinderCode("1400", [spec1400], {
			grow: 2,
			erode: 1,
			clusterDistance: 10,
			minShort: 8,
			maxShort: 24,
			minLong: 12,
			maxLong: 40
		})
		expect(code1400).toContain("Finder.Colors += [CTS2(123456, 12, 0.25, 0.40)];")
		expect(code1400).toContain("Finder.Grow := 2;")
		expect(code1400).toContain("Finder.Erode := 1;")
		expect(code1400).toContain("Finder.ClusterDistance := 10;")
		expect(code1400).toContain("Finder.MinShortSide := 8;")
		expect(code1400).toContain("Finder.MaxLongSide := 40;")

		const spec2000A: AcaColorResult = {
			formula: "HSL",
			color: 123456,
			tolerance: 4.5,
			mods: [1, 1, 1]
		}
		const spec2000B: AcaColorResult = {
			formula: "LAB",
			color: 654321,
			tolerance: 3.25,
			mods: [1.2, 0.9, 0.9]
		}
		const code2000 = formatFinderCode("2000", [spec2000A, spec2000B], {
			grow: 2,
			erode: 1,
			clusterDistance: 8,
			minShort: 6,
			maxShort: 0,
			minLong: 10,
			maxLong: 35
		})
		expect(code2000).toContain("Finder.Colors := [")
		expect(code2000).toContain("[123456, 4.50, EColorSpace.HSL]")
		expect(code2000).toContain("[654321, 3.25, EColorSpace.LAB, [1.20, 0.90, 0.90]]")
		expect(code2000).toContain("Finder.Transformer.Grow := 2;")
		expect(code2000).toContain("Finder.Transformer.Erode := 1;")
		expect(code2000).toContain("Finder.Transformer.Distance := 8;")
		expect(code2000).toContain("Finder.Transformer.ShortSide.Min := 6;")
		expect(code2000).not.toContain("ShortSide.Max")
		expect(code2000).toContain("Finder.Transformer.LongSide.Min := 10;")
		expect(code2000).toContain("Finder.Transformer.LongSide.Max := 35;")
	})
})

import { describe, expect, test } from "bun:test"
import {
	rgbToBgr,
	bgrToRgb,
	hexToBgr,
	bgrToCssHex,
	rgbToSimbaHsl,
	matchesCts2,
	fitCts2FromSamples,
	fitCts2ClustersFromBgr,
	classifyFinderFrame
} from "./cts2"

describe("cts2", () => {
	test("rgbToBgr and bgrToRgb round-trip", () => {
		const bgr = rgbToBgr(0x3a, 0x7b, 0xc2)
		expect(bgr).toBe(0xc27b3a)
		expect(bgrToRgb(bgr)).toEqual([0x3a, 0x7b, 0xc2])
	})

	test("hexToBgr and bgrToCssHex round-trip for UI color swatches", () => {
		const bgr = hexToBgr("#3a7bc2")
		expect(bgr).toBe(0xc27b3a)
		expect(bgrToCssHex(bgr)).toBe("#3a7bc2")
		expect(hexToBgr("3A7BC2")).toBe(0xc27b3a)
		expect(hexToBgr("#f0a")).toBe(rgbToBgr(0xff, 0x00, 0xaa))
		expect(bgrToCssHex(0x00050a)).toBe("#0a0500")
	})

	test("exact color matches with tol=0 and rejects distant color", () => {
		const target = rgbToBgr(120, 80, 40)
		expect(matchesCts2(120, 80, 40, { color: target, tol: 0, hueMod: 0.2, satMod: 0.2 })).toBe(true)
		expect(matchesCts2(20, 220, 220, { color: target, tol: 5, hueMod: 0.2, satMod: 0.2 })).toBe(
			false
		)
	})

	test("fitCts2FromSamples produces a CTS2 color matching every sample", () => {
		const samples: [number, number, number][] = [
			[140, 95, 50],
			[152, 104, 56],
			[128, 86, 44],
			[146, 98, 52]
		]
		const fitted = fitCts2FromSamples(samples)
		for (const [r, g, b] of samples) {
			expect(matchesCts2(r, g, b, fitted)).toBe(true)
		}
		expect(fitted.tol).toBeGreaterThanOrEqual(1)
	})

	test("fitCts2FromSamples handles circular red hue wrap-around near hue 0 and 99", () => {
		const samples: [number, number, number][] = [
			[230, 32, 10], // orange-red, hue ~ 1.7
			[220, 22, 12], // near-red, hue ~ 0.8
			[230, 10, 32], // magenta-red, hue ~ 98.3
			[225, 14, 24] // deep red, hue ~ 99.2
		]
		const hues = samples.map(([r, g, b]) => rgbToSimbaHsl(r, g, b)[0])
		expect(Math.min(...hues)).toBeLessThan(5)
		expect(Math.max(...hues)).toBeGreaterThan(95)

		const fitted = fitCts2FromSamples(samples)
		for (const [r, g, b] of samples) {
			expect(matchesCts2(r, g, b, fitted)).toBe(true)
		}
		// Tight circular arc should keep hue span small and reject unrelated hues like green/cyan
		expect(fitted.tol * fitted.hueMod).toBeLessThan(10)
		expect(matchesCts2(20, 220, 40, fitted)).toBe(false)
		expect(matchesCts2(20, 200, 220, fitted)).toBe(false)
	})

	test("classifyFinderFrame separates in-cuboid green hits from out-of-cuboid red false positives", () => {
		// 2x1 RGBA image: pixel 0 inside cuboid, pixel 1 outside cuboid, both same matching color
		const rgba = new Uint8ClampedArray([140, 95, 50, 255, 140, 95, 50, 255])
		const insideMask = new Uint8Array([1, 0])
		const cts = { color: rgbToBgr(140, 95, 50), tol: 5, hueMod: 0.2, satMod: 0.2 }
		const out = classifyFinderFrame(rgba, 2, 1, [cts], insideMask)
		expect(out.trueHits).toBe(1)
		expect(out.falsePositives).toBe(1)
		expect(out.precision).toBeCloseTo(0.5)
		// Pixel 0 green, Pixel 1 red
		expect([out.overlay[0], out.overlay[1], out.overlay[2]]).toEqual([0, 255, 80])
		expect([out.overlay[4], out.overlay[5], out.overlay[6]]).toEqual([255, 40, 40])
	})

	test("fitCts2ClustersFromBgr clusters similar dumped BGR colors and keeps distinct families separate", () => {
		const brown1 = rgbToBgr(132, 86, 44)
		const brown2 = rgbToBgr(144, 96, 52)
		const brown3 = rgbToBgr(124, 80, 40)
		const cyan1 = rgbToBgr(30, 190, 220)
		const cyan2 = rgbToBgr(38, 200, 230)

		const fitted = fitCts2ClustersFromBgr([brown1, brown2, brown1, cyan1, brown3, cyan2], 4)
		expect(fitted.length).toBe(2)

		// Every input color matches at least one fitted CTS2 entry
		for (const bgr of [brown1, brown2, brown3, cyan1, cyan2]) {
			const [r, g, b] = bgrToRgb(bgr)
			expect(fitted.some((c) => matchesCts2(r, g, b, c))).toBe(true)
		}
		// Unrelated bright green is rejected
		expect(fitted.some((c) => matchesCts2(20, 230, 30, c))).toBe(false)
		// Respects maxColors cap
		expect(fitCts2ClustersFromBgr([brown1, cyan1], 1).length).toBe(1)
	})
})

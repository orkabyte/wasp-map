import { describe, expect, test } from "bun:test"
import {
	SIMBA_1400_FORMULAS,
	SIMBA_2000_SPACES,
	compileAcaMatcher,
	computeBestAcaColor,
	rgbToHsl1400,
	rgbToHsl2000,
	rgbToHsv2000,
	rgbToLab2000,
	rgbToLch2000,
	type AcaColorResult,
	type AcaFormula
} from "../simba/aca"
import { rgbToBgr } from "../simba/cts2"
import {
	COLOR_DEBUG_FRAG_SHADER,
	COLOR_DEBUG_VERT_SHADER,
	ColorDebugPass,
	MAX_GPU_COLOR_SPECS,
	MAX_GPU_EXACT_COLORS,
	formulaToGpuId,
	packColorDebugUniforms,
	type GpuColorDebugState,
	type PackedColorDebugUniforms
} from "./color-debug-pass"
import { Osrs3DViewer } from "./facade"

const ALL_FORMULAS: AcaFormula[] = [...SIMBA_1400_FORMULAS, ...SIMBA_2000_SPACES]

/** Float32 mirror of the GLSL fragment shader spec evaluator to verify GPU/CPU parity. */
function evalShaderSpecF32(
	r: number,
	g: number,
	b: number,
	packed: PackedColorDebugUniforms
): boolean {
	const f = Math.fround
	const pr = f(r)
	const pg = f(g)
	const pb = f(b)

	const srgbToLinear = (c: number): number =>
		c <= 0.04045 ? f(c / 12.92) : f(Math.pow((c + 0.055) / 1.055, 2.4))
	const labF = (t: number): number =>
		t > 0.008856 ? f(Math.pow(t, 0.3333333333)) : f(7.787 * t + 16.0 / 116.0)

	const toHsl1400 = (): [number, number, number] => {
		const cr = f(pr / 255)
		const cg = f(pg / 255)
		const cb = f(pb / 255)
		const cMin = Math.min(cr, cg, cb)
		const cMax = Math.max(cr, cg, cb)
		const l = f(0.5 * (cMax + cMin))
		const d = f(cMax - cMin)
		if (d < 1e-6) return [0, 0, f(l * 100)]
		const s = l < 0.5 ? f(d / (cMax + cMin)) : f(d / (2 - cMax - cMin))
		let h = 0
		if (cr === cMax) h = f((cg - cb) / d)
		else if (cg === cMax) h = f(2 + (cb - cr) / d)
		else h = f(4 + (cr - cg) / d)
		h = f(h / 6)
		if (h < 0) h = f(h + 1)
		return [f(h * 100), f(s * 100), f(l * 100)]
	}

	const toHsl2000 = (): [number, number, number] => {
		const cr = f(pr / 255)
		const cg = f(pg / 255)
		const cb = f(pb / 255)
		const cMin = Math.min(cr, cg, cb)
		const cMax = Math.max(cr, cg, cb)
		const deltaC = f(cMax - cMin)
		const l = f((cMax + cMin) * 0.5)
		if (deltaC < 1e-6) return [0, 0, f(l * 100)]
		const s = l < 0.5 ? f(deltaC / (cMax + cMin)) : f(deltaC / (2 - cMax - cMin))
		let h = 0
		if (cr === cMax) h = f(((cg - cb) / deltaC) * 60)
		else if (cg === cMax) h = f((2 + (cb - cr) / deltaC) * 60)
		else h = f((4 + (cr - cg) / deltaC) * 60)
		if (h < 0) h = f(h + 360)
		return [h, f(s * 100), f(l * 100)]
	}

	const toHsv2000 = (): [number, number, number] => {
		const cr = f(pr / 255)
		const cg = f(pg / 255)
		const cb = f(pb / 255)
		const cMax = Math.max(cr, cg, cb)
		const cMin = Math.min(cr, cg, cb)
		const chroma = f(cMax - cMin)
		const v = f(cMax * 100)
		const s = cMax < 1e-6 ? 0 : f((chroma / cMax) * 100)
		if (s < 1e-5 || chroma < 1e-6) return [0, s, v]
		let h = 0
		if (cr === cMax) h = f(((cg - cb) / chroma) * 60)
		else if (cg === cMax) h = f((2 + (cb - cr) / chroma) * 60)
		else h = f((4 + (cr - cg) / chroma) * 60)
		if (h < 0) h = f(h + 360)
		return [h, s, v]
	}

	const toLab2000 = (): [number, number, number] => {
		const vR = srgbToLinear(f(pr / 255))
		const vG = srgbToLinear(f(pg / 255))
		const vB = srgbToLinear(f(pb / 255))
		const x = labF(f((vR * 0.4124 + vG * 0.3576 + vB * 0.1805) * (1 / 0.95047)))
		const y = labF(f(vR * 0.2126 + vG * 0.7152 + vB * 0.0722))
		const z = labF(f((vR * 0.0193 + vG * 0.1192 + vB * 0.9505) * (1 / 1.08883)))
		return [f(116 * y - 16), f(500 * (x - y)), f(200 * (y - z))]
	}

	for (let i = 0; i < packed.specCount; i++) {
		const id = packed.formulas[i]
		const v3 = i * 3
		const v4 = i * 4
		const t0 = packed.targets[v3]
		const t1 = packed.targets[v3 + 1]
		const t2 = packed.targets[v3 + 2]
		const tr = packed.targetRgbs[v3]
		const tg = packed.targetRgbs[v3 + 1]
		const tb = packed.targetRgbs[v3 + 2]
		const m0 = packed.mods[v3]
		const m1 = packed.mods[v3 + 1]
		const m2 = packed.mods[v3 + 2]
		const p0 = packed.params[v4]
		const p1 = packed.params[v4 + 1]
		const p2 = packed.params[v4 + 2]

		if (Math.abs(pr - tr) < 0.5 && Math.abs(pg - tg) < 0.5 && Math.abs(pb - tb) < 0.5) {
			return true
		}

		if (id === 0) {
			if (Math.max(Math.abs(pr - t0), Math.abs(pg - t1), Math.abs(pb - t2)) <= p0 + 1e-4) {
				return true
			}
		} else if (id === 1) {
			const dr = pr - t0
			const dg = pg - t1
			const db = pb - t2
			if (dr * dr + dg * dg + db * db <= p1 + 1e-4) return true
		} else if (id === 2) {
			const [h2, s2, l2] = toHsl1400()
			if (Math.abs(l2 - t2) <= p0 + 1e-4) {
				const pixelGray = Math.abs(pr - pg) < 0.5 && Math.abs(pg - pb) < 0.5
				const targetGray = t1 < 1e-5
				if (pixelGray || targetGray) {
					if (Math.abs(s2 - t1) <= p2 + 1e-4) return true
				} else if (Math.abs(s2 - t1) <= p2 + 1e-4) {
					let dh = Math.abs(h2 - t0)
					if (dh > 50) dh = 100 - dh
					if (dh <= p1 + 1e-4) return true
				}
			}
		} else if (id === 3) {
			if (p1 >= 0) {
				const dr = f((t0 - pr) * m0)
				const dg = f((t1 - pg) * m1)
				const db = f((t2 - pb) * m2)
				if (dr * dr + dg * dg + db * db <= p1 * (1 + 1e-5)) return true
			}
		} else if (id === 4) {
			if (p1 >= 0) {
				const [h2, s2, l2] = toHsl2000()
				let dh = 0
				if (t1 >= 1e-5 && s2 >= 1e-5) {
					dh = Math.abs(t0 - h2)
					if (dh >= 180) dh = 360 - dh
					dh = f(dh * Math.max(t1, s2) * 0.01)
				}
				const a = f(dh * m0)
				const b1 = f((t1 - s2) * m1)
				const c = f((t2 - l2) * m2)
				if (a * a + b1 * b1 + c * c <= p1 * (1 + 1e-5)) return true
			}
		} else if (id === 5) {
			if (p1 >= 0) {
				const [h2, s2, v2] = toHsv2000()
				let dh = 0
				if (t1 >= 1e-5 && s2 >= 1e-5) {
					dh = Math.abs(t0 - h2)
					if (dh >= 180) dh = 360 - dh
					dh = f(dh * Math.max(t1, s2) * 0.01)
				}
				const a = f(dh * m0)
				const b1 = f((t1 - s2) * m1)
				const c = f((t2 - v2) * m2)
				if (a * a + b1 * b1 + c * c <= p1 * (1 + 1e-5)) return true
			}
		} else if (id === 6) {
			if (p1 >= 0) {
				const [l2, a2, b2] = toLab2000()
				const dl = f((t0 - l2) * m0)
				const da = f((t1 - a2) * m1)
				const db = f((t2 - b2) * m2)
				if (dl * dl + da * da + db * db <= p1 * (1 + 1e-5)) return true
			}
		} else if (id === 7) {
			if (p1 >= 0) {
				const [l2, a2, b2] = toLab2000()
				const c2 = f(Math.hypot(a2, b2))
				let h2 = c2 < 1e-6 ? 0 : f((Math.atan2(b2, a2) * 180) / Math.PI)
				if (h2 < 0) h2 = f(h2 + 360)
				if (h2 >= 360) h2 = 0
				let dh = 0
				if (t1 >= 0.4 && c2 >= 0.4) {
					dh = Math.abs(t2 - h2)
					if (dh >= 180) dh = 360 - dh
					dh = f((dh * Math.max(t1, c2)) / 142)
				}
				const dl = f((t0 - l2) * m0)
				const dc = f((t1 - c2) * m1)
				const dhm = f(dh * m2)
				if (dl * dl + dc * dc + dhm * dhm <= p1 * (1 + 1e-5)) return true
			}
		} else if (id === 8) {
			if (p1 >= 0) {
				const [l2, a2, b2] = toLab2000()
				const c1 = f(Math.hypot(t1, t2))
				const c2 = f(Math.hypot(a2, b2))
				const dl = f(l2 - t0)
				const dc = f(c2 - c1)
				const de = f(Math.hypot(t0 - l2, t1 - a2, t2 - b2))
				const dh =
					Math.sqrt(de) > Math.sqrt(Math.abs(dl)) + Math.sqrt(Math.abs(dc))
						? f(Math.sqrt(Math.max(0, de * de - dl * dl - dc * dc)))
						: 0
				const cAvg = f((c1 + c2) * 0.5)
				const sc = f(1 + 0.045 * cAvg)
				const sh = f(1 + 0.015 * cAvg)
				const dist = f(Math.hypot(f(dl * m0), f((dc / sc) * m1), f((dh / sh) * m2)))
				if (dist <= p1 * (1 + 1e-5)) return true
			}
		}
	}

	return false
}

describe("color-debug-pass uniform packing & GPU shader parity", () => {
	test("formulaToGpuId maps all 9 ACA formulas to exact sequential IDs 0..8", () => {
		expect(formulaToGpuId("CTS0")).toBe(0)
		expect(formulaToGpuId("CTS1")).toBe(1)
		expect(formulaToGpuId("CTS2")).toBe(2)
		expect(formulaToGpuId("RGB")).toBe(3)
		expect(formulaToGpuId("HSL")).toBe(4)
		expect(formulaToGpuId("HSV")).toBe(5)
		expect(formulaToGpuId("LAB")).toBe(6)
		expect(formulaToGpuId("LCH")).toBe(7)
		expect(formulaToGpuId("DELTAE")).toBe(8)
	})

	test("packColorDebugUniforms packs target spaces, limits, and clamps specs/exacts", () => {
		const targetRgb: [number, number, number] = [210, 95, 40]
		const bgr = rgbToBgr(targetRgb[0], targetRgb[1], targetRgb[2])

		const specs: AcaColorResult[] = [
			{ formula: "CTS0", color: bgr, tolerance: 12, mods: [0, 0, 0] },
			{ formula: "CTS1", color: bgr, tolerance: 15, mods: [0, 0, 0] },
			{ formula: "CTS2", color: bgr, tolerance: 10, mods: [0.25, 0.8, 0] },
			{ formula: "RGB", color: bgr, tolerance: 10, mods: [1, 1, 1] },
			{ formula: "HSL", color: bgr, tolerance: 10, mods: [1, 1, 1] },
			{ formula: "HSV", color: bgr, tolerance: 10, mods: [1, 1, 1] },
			{ formula: "LAB", color: bgr, tolerance: 10, mods: [1, 1, 1] },
			{ formula: "LCH", color: bgr, tolerance: 10, mods: [1, 1, 1] },
			// 9th spec should be truncated by MAX_GPU_COLOR_SPECS = 8
			{ formula: "DELTAE", color: bgr, tolerance: 10, mods: [1, 1, 1] }
		]

		// Build 40 exact BGRs with duplicates and invalid values -> clamped to 32 unique
		const exacts: number[] = [bgr, bgr, Number.NaN]
		for (let i = 0; i < 40; i++) {
			exacts.push(rgbToBgr(i * 5, 100, 200))
		}

		const packed = packColorDebugUniforms(specs, exacts)
		expect(packed.specCount).toBe(MAX_GPU_COLOR_SPECS)
		expect(packed.exactCount).toBe(MAX_GPU_EXACT_COLORS)

		// CTS0
		expect(packed.formulas[0]).toBe(0)
		expect(packed.targets[0]).toBe(210)
		expect(packed.targets[1]).toBe(95)
		expect(packed.targets[2]).toBe(40)
		expect(packed.params[0]).toBe(12)

		// CTS1 -> params[1] = tol^2
		expect(packed.formulas[1]).toBe(1)
		expect(packed.params[4 + 1]).toBe(225)

		// CTS2 -> target in Simba 1400 HSL, params = [tol, hueLim, satLim, 0]
		const [h14, s14, l14] = rgbToHsl1400(...targetRgb)
		expect(packed.formulas[2]).toBe(2)
		expect(packed.targets[6]).toBeCloseTo(h14, 4)
		expect(packed.targets[7]).toBeCloseTo(s14, 4)
		expect(packed.targets[8]).toBeCloseTo(l14, 4)
		expect(packed.params[8]).toBe(10)
		expect(packed.params[9]).toBeCloseTo(2.5, 4)
		expect(packed.params[10]).toBeCloseTo(8.0, 4)

		// HSL 2000 target
		const [h20, s20, l20] = rgbToHsl2000(...targetRgb)
		expect(packed.targets[12]).toBeCloseTo(h20, 4)
		expect(packed.targets[13]).toBeCloseTo(s20, 4)
		expect(packed.targets[14]).toBeCloseTo(l20, 4)

		// HSV 2000 target
		const [vh20, vs20, vv20] = rgbToHsv2000(...targetRgb)
		expect(packed.targets[15]).toBeCloseTo(vh20, 4)
		expect(packed.targets[16]).toBeCloseTo(vs20, 4)
		expect(packed.targets[17]).toBeCloseTo(vv20, 4)

		// LAB 2000 target
		const [ll, la, lb] = rgbToLab2000(...targetRgb)
		expect(packed.targets[18]).toBeCloseTo(ll, 3)
		expect(packed.targets[19]).toBeCloseTo(la, 3)
		expect(packed.targets[20]).toBeCloseTo(lb, 3)

		// LCH 2000 target
		const [cl, cc, ch] = rgbToLch2000(...targetRgb)
		expect(packed.targets[21]).toBeCloseTo(cl, 3)
		expect(packed.targets[22]).toBeCloseTo(cc, 3)
		expect(packed.targets[23]).toBeCloseTo(ch, 3)

		// First exact highlight matches deduplicated bgr
		expect(packed.exactRgbs[0]).toBe(210)
		expect(packed.exactRgbs[1]).toBe(95)
		expect(packed.exactRgbs[2]).toBe(40)

		// Zero-multiplier Simba 2000 spec packs sentinel limit = -1 (exact match only)
		const zeroMods = packColorDebugUniforms([
			{ formula: "DELTAE", color: bgr, tolerance: 50, mods: [0, 0, 0] }
		])
		expect(zeroMods.formulas[0]).toBe(8)
		expect(zeroMods.params[1]).toBe(-1)
	})

	test("GPU float32 shader math matches compileAcaMatcher across all 9 formulas", () => {
		const palettes: number[][] = [
			[rgbToBgr(140, 95, 50), rgbToBgr(152, 104, 56), rgbToBgr(128, 86, 44)],
			[rgbToBgr(230, 32, 10), rgbToBgr(220, 22, 12), rgbToBgr(230, 10, 32)],
			[rgbToBgr(25, 160, 210), rgbToBgr(35, 175, 225)]
		]

		const testColors: [number, number, number][] = [
			[140, 95, 50],
			[152, 104, 56],
			[128, 86, 44],
			[230, 32, 10],
			[230, 10, 32],
			[25, 160, 210],
			[0, 0, 0],
			[255, 255, 255],
			[128, 128, 128],
			[20, 220, 20],
			[220, 20, 220],
			[145, 98, 52],
			[100, 60, 30],
			[200, 180, 170]
		]

		for (const palette of palettes) {
			for (const formula of ALL_FORMULAS) {
				const spec = computeBestAcaColor(formula, palette)!
				const cpuMatcher = compileAcaMatcher(spec)
				const packed = packColorDebugUniforms([spec])

				for (const [r, g, b] of testColors) {
					const cpu = cpuMatcher(r, g, b)
					const gpu = evalShaderSpecF32(r, g, b, packed)
					expect(gpu).toBe(cpu)
				}
			}
		}

		// Explicit exact-match check at tol=0 across all 9 formulas
		const exactBgr = rgbToBgr(130, 90, 55)
		for (const formula of ALL_FORMULAS) {
			const spec: AcaColorResult = {
				formula,
				color: exactBgr,
				tolerance: 0,
				mods: formula === "CTS2" ? [0.2, 0.2, 0] : [1, 1, 1]
			}
			const packed = packColorDebugUniforms([spec])
			expect(evalShaderSpecF32(130, 90, 55, packed)).toBe(true)
			expect(evalShaderSpecF32(10, 240, 240, packed)).toBe(false)
		}

		// CTS2 gray pixel rule: gray pixel ignores hue and checks target S <= tol * satMod
		const nearGraySpec: AcaColorResult = {
			formula: "CTS2",
			color: rgbToBgr(120, 130, 128),
			tolerance: 10,
			mods: [0.05, 1.0, 0]
		}
		expect(evalShaderSpecF32(125, 125, 125, packColorDebugUniforms([nearGraySpec]))).toBe(true)

		// Shader source sanity checks
		expect(COLOR_DEBUG_VERT_SHADER).toContain("#version 300 es")
		expect(COLOR_DEBUG_FRAG_SHADER).toContain("u_sceneTex")
		expect(COLOR_DEBUG_FRAG_SHADER).toContain("u_maskTex")
	})

	test("ColorDebugPass uploads R8 cuboidMask only on change, restores GL state, and destroys cleanly", () => {
		const calls: string[] = []
		let texImageCount = 0
		let texSubImageCount = 0
		let drawCount = 0
		let deletedPrograms = 0
		let deletedVaos = 0
		let deletedTextures = 0

		const mockGl = {
			VERTEX_SHADER: 0x8b31,
			FRAGMENT_SHADER: 0x8b30,
			COMPILE_STATUS: 0x8b81,
			LINK_STATUS: 0x8b82,
			CURRENT_PROGRAM: 0x8b8d,
			VERTEX_ARRAY_BINDING: 0x85b5,
			ACTIVE_TEXTURE: 0x84e0,
			TEXTURE0: 0x84c0,
			TEXTURE1: 0x84c1,
			TEXTURE_2D: 0x0de1,
			TEXTURE_MIN_FILTER: 0x2801,
			TEXTURE_MAG_FILTER: 0x2800,
			TEXTURE_WRAP_S: 0x2802,
			TEXTURE_WRAP_T: 0x2803,
			NEAREST: 0x2600,
			CLAMP_TO_EDGE: 0x812f,
			UNPACK_ALIGNMENT: 0x0cf5,
			R8: 0x8229,
			RED: 0x1903,
			UNSIGNED_BYTE: 0x1401,
			CULL_FACE: 0x0b44,
			DEPTH_TEST: 0x0b71,
			BLEND: 0x0be2,
			DEPTH_WRITEMASK: 0x0b72,
			SRC_ALPHA: 0x0302,
			ONE_MINUS_SRC_ALPHA: 0x0303,
			TRIANGLES: 0x0004,
			createShader: () => ({}),
			shaderSource: () => {},
			compileShader: () => {},
			getShaderParameter: () => true,
			deleteShader: () => {},
			createProgram: () => ({ id: "prog" }),
			attachShader: () => {},
			linkProgram: () => {},
			getProgramParameter: () => true,
			deleteProgram: () => {
				deletedPrograms++
			},
			createVertexArray: () => ({ id: "vao" }),
			deleteVertexArray: () => {
				deletedVaos++
			},
			createTexture: () => ({ id: "tex" }),
			deleteTexture: () => {
				deletedTextures++
			},
			getUniformLocation: (_p: unknown, name: string) => ({ name }),
			getParameter: (pname: number) => {
				if (pname === 0x84e0) return 0x84c0
				if (pname === 0x0b72) return true
				return null
			},
			isEnabled: (cap: number) => cap === 0x0b44 || cap === 0x0b71,
			activeTexture: () => {},
			bindTexture: () => {},
			texParameteri: () => {},
			pixelStorei: (_p: number, v: number) => calls.push(`align:${v}`),
			texImage2D: () => {
				texImageCount++
			},
			texSubImage2D: () => {
				texSubImageCount++
			},
			viewport: () => {},
			disable: () => {},
			enable: () => {},
			depthMask: () => {},
			blendFunc: () => {},
			useProgram: () => {},
			bindVertexArray: () => {},
			uniform1i: () => {},
			uniform2i: () => {},
			uniform1iv: () => {},
			uniform3fv: () => {},
			uniform4fv: () => {},
			drawArrays: () => {
				drawCount++
			}
		} as unknown as WebGL2RenderingContext

		const pass = new ColorDebugPass(mockGl)
		const sceneTex = {} as WebGLTexture
		const mask1 = new Uint8Array(10 * 10)
		const state: GpuColorDebugState = {
			enabled: true,
			specs: [{ formula: "CTS0", color: rgbToBgr(100, 120, 140), tolerance: 5, mods: [0, 0, 0] }],
			cuboidMask: { data: mask1, width: 10, height: 10 }
		}

		// Disabled state should be a complete no-op
		pass.render(mockGl, sceneTex, 10, 10, { ...state, enabled: false })
		expect(drawCount).toBe(0)

		// First enabled render initializes (1x1 dummy texImage2D) + uploads 10x10 mask (2nd texImage2D)
		pass.render(mockGl, sceneTex, 10, 10, state)
		expect(drawCount).toBe(1)
		expect(texImageCount).toBe(2)
		expect(texSubImageCount).toBe(0)
		// Last pixelStorei restored UNPACK_ALIGNMENT to 4
		expect(calls[calls.length - 1]).toBe("align:4")

		// Second render with identical mask reference skips mask upload
		pass.render(mockGl, sceneTex, 10, 10, state)
		expect(drawCount).toBe(2)
		expect(texImageCount).toBe(2)
		expect(texSubImageCount).toBe(0)

		// Third render with a new same-size mask uses texSubImage2D instead of reallocating
		const mask2 = new Uint8Array(10 * 10)
		pass.render(mockGl, sceneTex, 10, 10, {
			...state,
			cuboidMask: { data: mask2, width: 10, height: 10 }
		})
		expect(drawCount).toBe(3)
		expect(texImageCount).toBe(2)
		expect(texSubImageCount).toBe(1)

		pass.destroy()
		expect(deletedPrograms).toBe(1)
		expect(deletedVaos).toBe(1)
		expect(deletedTextures).toBe(1)
	})
})

describe("Osrs3DViewer fast loupe patch, focusTile, and isCameraMoving", () => {
	test("readScenePatch clamps bounds, converts to GL bottom-up Y, and flips rows top-down", () => {
		const viewer = new Osrs3DViewer()
		const fbW = 8
		const fbH = 6

		// Build synthetic top-down framebuffer where pixel (x, y) stores [x, y, 200, 255]
		const topDown = new Uint8Array(fbW * fbH * 4)
		for (let y = 0; y < fbH; y++) {
			for (let x = 0; x < fbW; x++) {
				const off = (y * fbW + x) * 4
				topDown[off] = x
				topDown[off + 1] = y
				topDown[off + 2] = 200
				topDown[off + 3] = 255
			}
		}

		let lastReadRect: number[] = []
		const fakeGl = {
			COLOR_ATTACHMENT0: 0x8ce0,
			RGBA: 0x1908,
			UNSIGNED_BYTE: 0x1401,
			readBuffer: () => {},
			readPixels: (
				rx: number,
				ry: number,
				rw: number,
				rh: number,
				_f: number,
				_t: number,
				out: Uint8Array
			) => {
				lastReadRect = [rx, ry, rw, rh]
				// Simulate WebGL bottom-up storage: GL row gy maps to top-down row (fbH - 1 - gy)
				for (let row = 0; row < rh; row++) {
					const topY = fbH - 1 - (ry + row)
					for (let col = 0; col < rw; col++) {
						const src = (topY * fbW + (rx + col)) * 4
						const dst = (row * rw + col) * 4
						out[dst] = topDown[src]
						out[dst + 1] = topDown[src + 1]
						out[dst + 2] = topDown[src + 2]
						out[dst + 3] = topDown[src + 3]
					}
				}
			}
		}

		const vAny = viewer as unknown as Record<string, unknown>
		vAny.gl = fakeGl
		vAny.app = {
			width: fbW,
			height: fbH,
			readFramebuffer: () => {},
			defaultReadFramebuffer: () => {}
		}
		vAny.textureFramebuffer = {}

		// Read interior 3x3 patch starting at top-left (2, 1)
		const patch = viewer.readScenePatch(2, 1, 3, 3)
		expect(patch.width).toBe(3)
		expect(patch.height).toBe(3)
		// Top-down y=[1..3] => GL y = 6 - 4 = 2
		expect(lastReadRect).toEqual([2, 2, 3, 3])
		// Top-left of patch should be pixel (2, 1)
		expect([patch.rgba[0], patch.rgba[1]]).toEqual([2, 1])
		// Bottom-right of patch should be pixel (4, 3)
		const lastOff = (3 * 3 - 1) * 4
		expect([patch.rgba[lastOff], patch.rgba[lastOff + 1]]).toEqual([4, 3])

		// Edge-clamped patch at (-2, -1, 4, 3) -> clamped to (0, 0, 2, 2)
		const clamped = viewer.readScenePatch(-2, -1, 4, 3)
		expect(clamped.width).toBe(2)
		expect(clamped.height).toBe(2)
		expect([clamped.rgba[0], clamped.rgba[1]]).toEqual([0, 0])
	})

	test("focusTile glides smoothly in ~180ms and isCameraMoving tracks drag/keys/glide", () => {
		const viewer = new Osrs3DViewer()
		const vAny = viewer as unknown as {
			dragging: boolean
			keys: Set<string>
			walkTarget: { gx: number; gy: number } | null
			updateNavigation: (dt: number) => void
		}

		expect(viewer.isCameraMoving()).toBe(false)

		// Shift alone is a modifier (used for ACA multi-picking), not camera movement
		vAny.keys.add("ShiftLeft")
		expect(viewer.isCameraMoving()).toBe(false)
		vAny.keys.add("KeyW")
		expect(viewer.isCameraMoving()).toBe(true)
		vAny.keys.clear()
		expect(viewer.isCameraMoving()).toBe(false)

		vAny.dragging = true
		expect(viewer.isCameraMoving()).toBe(true)
		vAny.dragging = false
		expect(viewer.isCameraMoving()).toBe(false)

		// Walk target cleared by focusTile, which smoothly eases to (3250.5, 3240.5)
		viewer.teleport(3220, 3210, 0)
		viewer.walkToTile(3230, 3220)
		expect(vAny.walkTarget).not.toBeNull()

		viewer.focusTile(3250, 3240, 1)
		expect(vAny.walkTarget).toBeNull()
		expect(viewer.isCameraMoving()).toBe(true)
		expect(viewer.getCameraState().plane).toBe(1)

		// Halfway through 180ms glide: cubic ease-out moves > 50% of distance quickly
		vAny.updateNavigation(0.09)
		const mid = viewer.getCameraState()
		expect(mid.gx).toBeGreaterThan(3235.5)
		expect(mid.gx).toBeLessThan(3250.5)
		expect(viewer.isCameraMoving()).toBe(true)

		// Finish glide
		vAny.updateNavigation(0.1)
		const end = viewer.getCameraState()
		expect(end.gx).toBeCloseTo(3250.5, 4)
		expect(end.gy).toBeCloseTo(3240.5, 4)
		expect(viewer.isCameraMoving()).toBe(false)
	})
})

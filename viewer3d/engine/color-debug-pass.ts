import {
	rgbToHsl1400,
	rgbToHsl2000,
	rgbToHsv2000,
	rgbToLab2000,
	rgbToLch2000,
	type AcaColorResult,
	type AcaFormula
} from "../simba/aca"
import { bgrToRgb } from "../simba/cts2"

export const MAX_GPU_COLOR_SPECS = 8
export const MAX_GPU_EXACT_COLORS = 32

export type ColorDebugPalette = "default" | "colorblind"

export interface GpuColorDebugState {
	enabled: boolean
	specs: AcaColorResult[] // up to 8 active specs (CTS0/1/2 or RGB/HSL/HSV/LAB/LCH/DELTAE)
	exactHighlightBgrs?: number[] // up to 32 exact BGR colors highlighted in fuchsia (selected ACA list entry/group)
	cuboidMask?: { data: Uint8Array; width: number; height: number } | null // 1 = inside cuboid, 0 = outside; when null/absent, all matches draw in inside-match accent
	dimNonMatches?: boolean // slight dim on unmatched pixels for readability (default false)
	palette?: ColorDebugPalette // "default" (green/red) or "colorblind" (cyan/orange)
}

export interface PackedColorDebugUniforms {
	specCount: number
	formulas: Int32Array
	targets: Float32Array
	targetRgbs: Float32Array
	mods: Float32Array
	params: Float32Array
	exactCount: number
	exactRgbs: Float32Array
}

export const COLOR_DEBUG_VERT_SHADER = `#version 300 es
precision highp float;

void main() {
	vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
	gl_Position = vec4(pos, 0.0, 1.0);
}
`

export const COLOR_DEBUG_FRAG_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform highp sampler2D u_sceneTex;
uniform lowp sampler2D u_maskTex;
uniform ivec2 u_viewportSize;
uniform int u_hasMask;
uniform int u_dimNonMatches;
uniform int u_colorblind;

uniform int u_specCount;
uniform int u_specFormula[8];
uniform vec3 u_specTarget[8];
uniform vec3 u_specTargetRgb[8];
uniform vec3 u_specMods[8];
uniform vec4 u_specParams[8];

uniform int u_exactCount;
uniform vec3 u_exactRgb[32];

out vec4 fragColor;

float srgbToLinear(float c) {
	return (c <= 0.04045) ? (c / 12.92) : pow((c + 0.055) / 1.055, 2.4);
}

float labF(float t) {
	return (t > 0.008856) ? pow(t, 0.3333333333) : (7.787 * t + 16.0 / 116.0);
}

vec3 rgbToHsl1400(vec3 rgb) {
	vec3 c = rgb / 255.0;
	float cMin = min(c.r, min(c.g, c.b));
	float cMax = max(c.r, max(c.g, c.b));
	float l = 0.5 * (cMax + cMin);
	float d = cMax - cMin;
	if (d < 1e-6) {
		return vec3(0.0, 0.0, l * 100.0);
	}
	float s = (l < 0.5) ? (d / (cMax + cMin)) : (d / (2.0 - cMax - cMin));
	float h;
	if (c.r == cMax) h = (c.g - c.b) / d;
	else if (c.g == cMax) h = 2.0 + (c.b - c.r) / d;
	else h = 4.0 + (c.r - c.g) / d;
	h /= 6.0;
	if (h < 0.0) h += 1.0;
	return vec3(h * 100.0, s * 100.0, l * 100.0);
}

vec3 rgbToHsl2000(vec3 rgb) {
	vec3 c = rgb / 255.0;
	float cMin = min(c.r, min(c.g, c.b));
	float cMax = max(c.r, max(c.g, c.b));
	float deltaC = cMax - cMin;
	float l = (cMax + cMin) * 0.5;
	if (deltaC < 1e-6) {
		return vec3(0.0, 0.0, l * 100.0);
	}
	float s = (l < 0.5) ? (deltaC / (cMax + cMin)) : (deltaC / (2.0 - cMax - cMin));
	float h;
	if (c.r == cMax) h = ((c.g - c.b) / deltaC) * 60.0;
	else if (c.g == cMax) h = (2.0 + (c.b - c.r) / deltaC) * 60.0;
	else h = (4.0 + (c.r - c.g) / deltaC) * 60.0;
	if (h < 0.0) h += 360.0;
	return vec3(h, s * 100.0, l * 100.0);
}

vec3 rgbToHsv2000(vec3 rgb) {
	vec3 c = rgb / 255.0;
	float cMax = max(c.r, max(c.g, c.b));
	float cMin = min(c.r, min(c.g, c.b));
	float chroma = cMax - cMin;
	float v = cMax * 100.0;
	float s = (cMax < 1e-6) ? 0.0 : (chroma / cMax) * 100.0;
	if (s < 1e-5 || chroma < 1e-6) {
		return vec3(0.0, s, v);
	}
	float h;
	if (c.r == cMax) h = ((c.g - c.b) / chroma) * 60.0;
	else if (c.g == cMax) h = (2.0 + (c.b - c.r) / chroma) * 60.0;
	else h = (4.0 + (c.r - c.g) / chroma) * 60.0;
	if (h < 0.0) h += 360.0;
	return vec3(h, s, v);
}

vec3 rgbToLab2000(vec3 rgb) {
	vec3 c = rgb / 255.0;
	float vR = srgbToLinear(c.r);
	float vG = srgbToLinear(c.g);
	float vB = srgbToLinear(c.b);

	float x = (vR * 0.4124 + vG * 0.3576 + vB * 0.1805) * (1.0 / 0.95047);
	float y = (vR * 0.2126 + vG * 0.7152 + vB * 0.0722);
	float z = (vR * 0.0193 + vG * 0.1192 + vB * 0.9505) * (1.0 / 1.08883);

	x = labF(x);
	y = labF(y);
	z = labF(z);
	return vec3(116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z));
}

vec3 labToLch2000(vec3 lab) {
	float c = length(lab.yz);
	float h = (c < 1e-6) ? 0.0 : degrees(atan(lab.z, lab.y));
	if (h < 0.0) h += 360.0;
	if (h >= 360.0) h = 0.0;
	return vec3(lab.x, c, h);
}

void main() {
	ivec2 texSize = textureSize(u_sceneTex, 0);
	ivec2 fragCoord = clamp(ivec2(gl_FragCoord.xy), ivec2(0), texSize - ivec2(1));
	vec3 rgb = floor(texelFetch(u_sceneTex, fragCoord, 0).rgb * 255.0 + 0.5);

	// 1. Exact BGR highlights (selected ACA list entry/group) take priority in crisp fuchsia
	for (int i = 0; i < 32; i++) {
		if (i >= u_exactCount) break;
		if (all(lessThan(abs(rgb - u_exactRgb[i]), vec3(0.5)))) {
			fragColor = vec4(1.0, 45.0 / 255.0, 210.0 / 255.0, 0.90);
			return;
		}
	}

	// 2. Active color formula specs (lazy per-space conversions shared across specs)
	bool hasHsl1400 = false;
	vec3 pHsl1400 = vec3(0.0);
	bool hasHsl2000 = false;
	vec3 pHsl2000 = vec3(0.0);
	bool hasHsv2000 = false;
	vec3 pHsv2000 = vec3(0.0);
	bool hasLab2000 = false;
	vec3 pLab2000 = vec3(0.0);
	bool hasLch2000 = false;
	vec3 pLch2000 = vec3(0.0);

	bool matched = false;
	for (int i = 0; i < 8; i++) {
		if (i >= u_specCount) break;
		int f = u_specFormula[i];
		vec3 target = u_specTarget[i];
		vec3 targetRgb = u_specTargetRgb[i];
		vec3 mods = u_specMods[i];
		vec4 params = u_specParams[i];

		if (all(lessThan(abs(rgb - targetRgb), vec3(0.5)))) {
			matched = true;
			break;
		}

		if (f == 0) {
			// CTS0: Chebyshev RGB box
			vec3 d = abs(rgb - target);
			if (max(d.r, max(d.g, d.b)) <= params.x + 1e-4) {
				matched = true;
				break;
			}
		} else if (f == 1) {
			// CTS1: Euclidean RGB sphere
			vec3 d = rgb - target;
			if (dot(d, d) <= params.y + 1e-4) {
				matched = true;
				break;
			}
		} else if (f == 2) {
			// CTS2: Simba 1400 HSL (0..100), gray pixel rule, circular hue wrap on 100
			if (!hasHsl1400) {
				pHsl1400 = rgbToHsl1400(rgb);
				hasHsl1400 = true;
			}
			if (abs(pHsl1400.z - target.z) <= params.x + 1e-4) {
				bool pixelGray = (abs(rgb.r - rgb.g) < 0.5 && abs(rgb.g - rgb.b) < 0.5);
				bool targetGray = (target.y < 1e-5);
				if (pixelGray || targetGray) {
					if (abs(pHsl1400.y - target.y) <= params.z + 1e-4) {
						matched = true;
						break;
					}
				} else if (abs(pHsl1400.y - target.y) <= params.z + 1e-4) {
					float dh = abs(pHsl1400.x - target.x);
					if (dh > 50.0) dh = 100.0 - dh;
					if (dh <= params.y + 1e-4) {
						matched = true;
						break;
					}
				}
			}
		} else if (f == 3) {
			// RGB (Simba 2000)
			if (params.y >= 0.0) {
				vec3 d = (target - rgb) * mods;
				if (dot(d, d) <= params.y * (1.0 + 1e-5)) {
					matched = true;
					break;
				}
			}
		} else if (f == 4) {
			// HSL (Simba 2000: H 0..360, S/L 0..100)
			if (params.y >= 0.0) {
				if (!hasHsl2000) {
					pHsl2000 = rgbToHsl2000(rgb);
					hasHsl2000 = true;
				}
				float dh = 0.0;
				if (target.y >= 1e-5 && pHsl2000.y >= 1e-5) {
					dh = abs(target.x - pHsl2000.x);
					if (dh >= 180.0) dh = 360.0 - dh;
					dh *= max(target.y, pHsl2000.y) * 0.01;
				}
				vec3 d = vec3(dh, target.y - pHsl2000.y, target.z - pHsl2000.z) * mods;
				if (dot(d, d) <= params.y * (1.0 + 1e-5)) {
					matched = true;
					break;
				}
			}
		} else if (f == 5) {
			// HSV (Simba 2000: H 0..360, S/V 0..100)
			if (params.y >= 0.0) {
				if (!hasHsv2000) {
					pHsv2000 = rgbToHsv2000(rgb);
					hasHsv2000 = true;
				}
				float dh = 0.0;
				if (target.y >= 1e-5 && pHsv2000.y >= 1e-5) {
					dh = abs(target.x - pHsv2000.x);
					if (dh >= 180.0) dh = 360.0 - dh;
					dh *= max(target.y, pHsv2000.y) * 0.01;
				}
				vec3 d = vec3(dh, target.y - pHsv2000.y, target.z - pHsv2000.z) * mods;
				if (dot(d, d) <= params.y * (1.0 + 1e-5)) {
					matched = true;
					break;
				}
			}
		} else if (f == 6) {
			// LAB (Simba 2000 D65 CIELAB)
			if (params.y >= 0.0) {
				if (!hasLab2000) {
					pLab2000 = rgbToLab2000(rgb);
					hasLab2000 = true;
				}
				vec3 d = (target - pLab2000) * mods;
				if (dot(d, d) <= params.y * (1.0 + 1e-5)) {
					matched = true;
					break;
				}
			}
		} else if (f == 7) {
			// LCH (Simba 2000 D65 CIELCH)
			if (params.y >= 0.0) {
				if (!hasLch2000) {
					if (!hasLab2000) {
						pLab2000 = rgbToLab2000(rgb);
						hasLab2000 = true;
					}
					pLch2000 = labToLch2000(pLab2000);
					hasLch2000 = true;
				}
				float dh = 0.0;
				if (target.y >= 0.4 && pLch2000.y >= 0.4) {
					dh = abs(target.z - pLch2000.z);
					if (dh >= 180.0) dh = 360.0 - dh;
					dh *= max(target.y, pLch2000.y) / 142.0;
				}
				vec3 d = vec3(target.x - pLch2000.x, target.y - pLch2000.y, dh) * mods;
				if (dot(d, d) <= params.y * (1.0 + 1e-5)) {
					matched = true;
					break;
				}
			}
		} else if (f == 8) {
			// DELTAE (Simba 2000 CIE94-style)
			if (params.y >= 0.0) {
				if (!hasLab2000) {
					pLab2000 = rgbToLab2000(rgb);
					hasLab2000 = true;
				}
				float c1 = length(target.yz);
				float c2 = length(pLab2000.yz);
				float dl = pLab2000.x - target.x;
				float dc = c2 - c1;
				float de = length(target - pLab2000);
				float dh = (sqrt(de) > sqrt(abs(dl)) + sqrt(abs(dc)))
					? sqrt(max(0.0, de * de - dl * dl - dc * dc))
					: 0.0;
				float cAvg = (c1 + c2) * 0.5;
				float sc = 1.0 + 0.045 * cAvg;
				float sh = 1.0 + 0.015 * cAvg;
				vec3 d = vec3(dl, dc / sc, dh / sh) * mods;
				if (length(d) <= params.y * (1.0 + 1e-5)) {
					matched = true;
					break;
				}
			}
		}
	}

	if (matched) {
		if (u_hasMask == 1) {
			vec2 maskUv = vec2(
				gl_FragCoord.x / float(max(u_viewportSize.x, 1)),
				1.0 - gl_FragCoord.y / float(max(u_viewportSize.y, 1))
			);
			float maskVal = texture(u_maskTex, maskUv).r;
			if (maskVal > 0.001) {
				fragColor = (u_colorblind == 1)
					? vec4(0.0, 229.0 / 255.0, 1.0, 0.84)
					: vec4(0.0, 1.0, 96.0 / 255.0, 0.82);
			} else {
				fragColor = (u_colorblind == 1)
					? vec4(1.0, 140.0 / 255.0, 26.0 / 255.0, 0.84)
					: vec4(1.0, 48.0 / 255.0, 48.0 / 255.0, 0.82);
			}
		} else {
			fragColor = (u_colorblind == 1)
				? vec4(0.0, 229.0 / 255.0, 1.0, 0.80)
				: vec4(0.0, 1.0, 110.0 / 255.0, 0.78);
		}
		return;
	}

	if (u_dimNonMatches == 1) {
		fragColor = vec4(0.0, 0.0, 0.0, 0.45);
		return;
	}

	discard;
}
`

const FORMULA_GPU_ID: Record<AcaFormula, number> = {
	CTS0: 0,
	CTS1: 1,
	CTS2: 2,
	RGB: 3,
	HSL: 4,
	HSV: 5,
	LAB: 6,
	LCH: 7,
	DELTAE: 8
}

/** Maps an ACA color formula to its compact GPU shader enum ID (0..8). */
export function formulaToGpuId(formula: AcaFormula): number {
	return FORMULA_GPU_ID[formula]
}

function deltaERawMax(m0: number, m1: number, m2: number): number {
	const l1 = 0
	const a1 = -92
	const b1 = -113
	const l2 = 100
	const a2 = 92
	const b2 = 92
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
	return Math.hypot(dl * m0, (dc / sc) * m1, (dh / sh) * m2)
}

function createPackedUniformBuffers(): PackedColorDebugUniforms {
	return {
		specCount: 0,
		formulas: new Int32Array(MAX_GPU_COLOR_SPECS),
		targets: new Float32Array(MAX_GPU_COLOR_SPECS * 3),
		targetRgbs: new Float32Array(MAX_GPU_COLOR_SPECS * 3),
		mods: new Float32Array(MAX_GPU_COLOR_SPECS * 3),
		params: new Float32Array(MAX_GPU_COLOR_SPECS * 4),
		exactCount: 0,
		exactRgbs: new Float32Array(MAX_GPU_EXACT_COLORS * 3)
	}
}

/**
 * Packs up to 8 ACA specs and up to 32 exact highlight BGR colors into flat typed-array
 * GPU uniform buffers, precomputing target color-space conversions and squared/raw limits.
 */
export function packColorDebugUniforms(
	specs: readonly AcaColorResult[],
	exactHighlightBgrs?: readonly number[],
	out?: PackedColorDebugUniforms
): PackedColorDebugUniforms {
	const packed = out ?? createPackedUniformBuffers()
	packed.formulas.fill(0)
	packed.targets.fill(0)
	packed.targetRgbs.fill(0)
	packed.mods.fill(0)
	packed.params.fill(0)
	packed.exactRgbs.fill(0)

	const specCount = Math.min(specs.length, MAX_GPU_COLOR_SPECS)
	packed.specCount = specCount

	for (let i = 0; i < specCount; i++) {
		const spec = specs[i]
		const id = formulaToGpuId(spec.formula)
		const [tr, tg, tb] = bgrToRgb(spec.color)
		const tol = Math.max(0, Number.isFinite(spec.tolerance) ? spec.tolerance : 0)
		const m0 = Number.isFinite(spec.mods[0]) ? spec.mods[0] : 0
		const m1 = Number.isFinite(spec.mods[1]) ? spec.mods[1] : 0
		const m2 = Number.isFinite(spec.mods[2]) ? spec.mods[2] : 0

		packed.formulas[i] = id
		const v3 = i * 3
		const v4 = i * 4

		packed.targetRgbs[v3] = tr
		packed.targetRgbs[v3 + 1] = tg
		packed.targetRgbs[v3 + 2] = tb
		packed.mods[v3] = m0
		packed.mods[v3 + 1] = m1
		packed.mods[v3 + 2] = m2

		let t0 = tr
		let t1 = tg
		let t2 = tb
		let p1 = 0
		let p2 = 0

		switch (spec.formula) {
			case "CTS0":
				break

			case "CTS1":
				p1 = tol * tol
				break

			case "CTS2": {
				const [h1, s1, l1] = rgbToHsl1400(tr, tg, tb)
				t0 = h1
				t1 = s1
				t2 = l1
				p1 = tol * m0
				p2 = tol * m1
				break
			}

			case "RGB": {
				const maxDistSq = 255 * m0 * (255 * m0) + 255 * m1 * (255 * m1) + 255 * m2 * (255 * m2)
				const ratio = tol / 100
				p1 = maxDistSq <= 0 ? -1 : ratio * ratio * maxDistSq * (1 + 1e-12)
				break
			}

			case "HSL": {
				const [h1, s1, l1] = rgbToHsl2000(tr, tg, tb)
				t0 = h1
				t1 = s1
				t2 = l1
				const maxDistSq = 180 * m0 * (180 * m0) + 100 * m1 * (100 * m1) + 100 * m2 * (100 * m2)
				const ratio = tol / 100
				p1 = maxDistSq <= 0 ? -1 : ratio * ratio * maxDistSq * (1 + 1e-12)
				break
			}

			case "HSV": {
				const [h1, s1, v1] = rgbToHsv2000(tr, tg, tb)
				t0 = h1
				t1 = s1
				t2 = v1
				const maxDistSq = 180 * m0 * (180 * m0) + 100 * m1 * (100 * m1) + 100 * m2 * (100 * m2)
				const ratio = tol / 100
				p1 = maxDistSq <= 0 ? -1 : ratio * ratio * maxDistSq * (1 + 1e-12)
				break
			}

			case "LAB": {
				const [l1, a1, b1] = rgbToLab2000(tr, tg, tb)
				t0 = l1
				t1 = a1
				t2 = b1
				const maxDistSq = 100 * m0 * (100 * m0) + 200 * m1 * (200 * m1) + 200 * m2 * (200 * m2)
				const ratio = tol / 100
				p1 = maxDistSq <= 0 ? -1 : ratio * ratio * maxDistSq * (1 + 1e-12)
				break
			}

			case "LCH": {
				const [l1, c1, h1] = rgbToLch2000(tr, tg, tb)
				t0 = l1
				t1 = c1
				t2 = h1
				const maxDistSq = 100 * m0 * (100 * m0) + 142 * m1 * (142 * m1) + 180 * m2 * (180 * m2)
				const ratio = tol / 100
				p1 = maxDistSq <= 0 ? -1 : ratio * ratio * maxDistSq * (1 + 1e-12)
				break
			}

			case "DELTAE": {
				const [l1, a1, b1] = rgbToLab2000(tr, tg, tb)
				t0 = l1
				t1 = a1
				t2 = b1
				const maxDist = deltaERawMax(m0, m1, m2)
				p1 = maxDist <= 0 ? -1 : (tol / 100) * maxDist * (1 + 1e-12)
				break
			}
		}

		packed.targets[v3] = t0
		packed.targets[v3 + 1] = t1
		packed.targets[v3 + 2] = t2
		packed.params[v4] = tol
		packed.params[v4 + 1] = p1
		packed.params[v4 + 2] = p2
		packed.params[v4 + 3] = 0
	}

	let exactCount = 0
	if (exactHighlightBgrs && exactHighlightBgrs.length > 0) {
		const seen = new Set<number>()
		for (let i = 0; i < exactHighlightBgrs.length && exactCount < MAX_GPU_EXACT_COLORS; i++) {
			const raw = exactHighlightBgrs[i]
			if (!Number.isFinite(raw)) continue
			const bgr = raw & 0xffffff
			if (seen.has(bgr)) continue
			seen.add(bgr)
			const [r, g, b] = bgrToRgb(bgr)
			const off = exactCount * 3
			packed.exactRgbs[off] = r
			packed.exactRgbs[off + 1] = g
			packed.exactRgbs[off + 2] = b
			exactCount++
		}
	}
	packed.exactCount = exactCount

	return packed
}

interface UniformLocations {
	sceneTex: WebGLUniformLocation | null
	maskTex: WebGLUniformLocation | null
	viewportSize: WebGLUniformLocation | null
	hasMask: WebGLUniformLocation | null
	dimNonMatches: WebGLUniformLocation | null
	colorblind: WebGLUniformLocation | null
	specCount: WebGLUniformLocation | null
	specFormula: WebGLUniformLocation | null
	specTarget: WebGLUniformLocation | null
	specTargetRgb: WebGLUniformLocation | null
	specMods: WebGLUniformLocation | null
	specParams: WebGLUniformLocation | null
	exactCount: WebGLUniformLocation | null
	exactRgb: WebGLUniformLocation | null
}

function getArrayUniform(
	gl: WebGL2RenderingContext,
	program: WebGLProgram,
	name: string
): WebGLUniformLocation | null {
	return gl.getUniformLocation(program, name) ?? gl.getUniformLocation(program, `${name}[0]`)
}

function compileShader(
	gl: WebGL2RenderingContext,
	type: number,
	source: string
): WebGLShader | null {
	const shader = gl.createShader(type)
	if (!shader) return null
	gl.shaderSource(shader, source)
	gl.compileShader(shader)
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		gl.deleteShader(shader)
		return null
	}
	return shader
}

/**
 * Fullscreen WebGL2 post-pass that evaluates up to 8 ACA color specs and 32 exact BGR highlights
 * directly on the GPU against the clean rendered scene texture (zero `readPixels` overhead).
 */
export class ColorDebugPass {
	private gl: WebGL2RenderingContext | null = null
	private program: WebGLProgram | null = null
	private vao: WebGLVertexArrayObject | null = null
	private maskTexture: WebGLTexture | null = null
	private maskTexWidth = 0
	private maskTexHeight = 0
	private lastMaskData: Uint8Array | null = null
	private lastMaskWidth = 0
	private lastMaskHeight = 0
	private uniforms: UniformLocations | null = null
	private readonly packed: PackedColorDebugUniforms = createPackedUniformBuffers()

	constructor(gl?: WebGL2RenderingContext) {
		this.gl = gl ?? null
	}

	private ensureInit(gl: WebGL2RenderingContext): boolean {
		if (this.program && this.gl === gl) return true
		if (this.gl && this.gl !== gl) {
			this.destroy()
		}
		this.gl = gl

		const vs = compileShader(gl, gl.VERTEX_SHADER, COLOR_DEBUG_VERT_SHADER)
		const fs = compileShader(gl, gl.FRAGMENT_SHADER, COLOR_DEBUG_FRAG_SHADER)
		if (!vs || !fs) {
			if (vs) gl.deleteShader(vs)
			if (fs) gl.deleteShader(fs)
			return false
		}

		const program = gl.createProgram()
		if (!program) {
			gl.deleteShader(vs)
			gl.deleteShader(fs)
			return false
		}
		gl.attachShader(program, vs)
		gl.attachShader(program, fs)
		gl.linkProgram(program)
		gl.deleteShader(vs)
		gl.deleteShader(fs)

		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			gl.deleteProgram(program)
			return false
		}

		this.program = program
		this.vao = gl.createVertexArray()
		this.uniforms = {
			sceneTex: gl.getUniformLocation(program, "u_sceneTex"),
			maskTex: gl.getUniformLocation(program, "u_maskTex"),
			viewportSize: gl.getUniformLocation(program, "u_viewportSize"),
			hasMask: gl.getUniformLocation(program, "u_hasMask"),
			dimNonMatches: gl.getUniformLocation(program, "u_dimNonMatches"),
			colorblind: gl.getUniformLocation(program, "u_colorblind"),
			specCount: gl.getUniformLocation(program, "u_specCount"),
			specFormula: getArrayUniform(gl, program, "u_specFormula"),
			specTarget: getArrayUniform(gl, program, "u_specTarget"),
			specTargetRgb: getArrayUniform(gl, program, "u_specTargetRgb"),
			specMods: getArrayUniform(gl, program, "u_specMods"),
			specParams: getArrayUniform(gl, program, "u_specParams"),
			exactCount: gl.getUniformLocation(program, "u_exactCount"),
			exactRgb: getArrayUniform(gl, program, "u_exactRgb")
		}

		// Initialize 1x1 R8 mask texture so sampler unit 1 is always texture-complete
		this.maskTexture = gl.createTexture()
		if (this.maskTexture) {
			const prevActive = gl.getParameter(gl.ACTIVE_TEXTURE) as number
			gl.activeTexture(gl.TEXTURE1)
			gl.bindTexture(gl.TEXTURE_2D, this.maskTexture)
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(1))
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
			this.maskTexWidth = 1
			this.maskTexHeight = 1
			gl.bindTexture(gl.TEXTURE_2D, null)
			gl.activeTexture(prevActive)
		}

		return true
	}

	private syncMaskTexture(
		gl: WebGL2RenderingContext,
		mask: { data: Uint8Array; width: number; height: number } | null | undefined
	): boolean {
		if (
			!this.maskTexture ||
			!mask ||
			mask.width <= 0 ||
			mask.height <= 0 ||
			mask.data.length < mask.width * mask.height
		) {
			this.lastMaskData = null
			this.lastMaskWidth = 0
			this.lastMaskHeight = 0
			return false
		}

		if (
			mask.data !== this.lastMaskData ||
			mask.width !== this.lastMaskWidth ||
			mask.height !== this.lastMaskHeight
		) {
			gl.activeTexture(gl.TEXTURE1)
			gl.bindTexture(gl.TEXTURE_2D, this.maskTexture)
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
			if (mask.width === this.maskTexWidth && mask.height === this.maskTexHeight) {
				gl.texSubImage2D(
					gl.TEXTURE_2D,
					0,
					0,
					0,
					mask.width,
					mask.height,
					gl.RED,
					gl.UNSIGNED_BYTE,
					mask.data
				)
			} else {
				gl.texImage2D(
					gl.TEXTURE_2D,
					0,
					gl.R8,
					mask.width,
					mask.height,
					0,
					gl.RED,
					gl.UNSIGNED_BYTE,
					mask.data
				)
				this.maskTexWidth = mask.width
				this.maskTexHeight = mask.height
			}
			gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
			this.lastMaskData = mask.data
			this.lastMaskWidth = mask.width
			this.lastMaskHeight = mask.height
		}

		return true
	}

	render(
		gl: WebGL2RenderingContext,
		sceneTexture: WebGLTexture,
		width: number,
		height: number,
		state: GpuColorDebugState
	): void {
		if (!state.enabled || width <= 0 || height <= 0) return

		const packed = packColorDebugUniforms(state.specs, state.exactHighlightBgrs, this.packed)
		const dimNonMatches = Boolean(state.dimNonMatches)
		if (packed.specCount === 0 && packed.exactCount === 0 && !dimNonMatches) return

		if (!this.ensureInit(gl) || !this.program || !this.vao || !this.uniforms) return

		const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null
		const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null
		const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE) as number
		const prevCull = gl.isEnabled(gl.CULL_FACE)
		const prevDepth = gl.isEnabled(gl.DEPTH_TEST)
		const prevBlend = gl.isEnabled(gl.BLEND)
		const prevDepthMask = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean

		const hasMask = this.syncMaskTexture(gl, state.cuboidMask)

		gl.viewport(0, 0, width, height)
		gl.disable(gl.CULL_FACE)
		gl.disable(gl.DEPTH_TEST)
		gl.depthMask(false)
		gl.enable(gl.BLEND)
		gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

		gl.useProgram(this.program)
		gl.bindVertexArray(this.vao)

		gl.activeTexture(gl.TEXTURE0)
		gl.bindTexture(gl.TEXTURE_2D, sceneTexture)
		gl.activeTexture(gl.TEXTURE1)
		gl.bindTexture(gl.TEXTURE_2D, this.maskTexture)

		const u = this.uniforms
		gl.uniform1i(u.sceneTex, 0)
		gl.uniform1i(u.maskTex, 1)
		gl.uniform2i(u.viewportSize, width, height)
		gl.uniform1i(u.hasMask, hasMask ? 1 : 0)
		gl.uniform1i(u.dimNonMatches, dimNonMatches ? 1 : 0)
		gl.uniform1i(u.colorblind, state.palette === "colorblind" ? 1 : 0)

		gl.uniform1i(u.specCount, packed.specCount)
		if (packed.specCount > 0) {
			gl.uniform1iv(u.specFormula, packed.formulas)
			gl.uniform3fv(u.specTarget, packed.targets)
			gl.uniform3fv(u.specTargetRgb, packed.targetRgbs)
			gl.uniform3fv(u.specMods, packed.mods)
			gl.uniform4fv(u.specParams, packed.params)
		}

		gl.uniform1i(u.exactCount, packed.exactCount)
		if (packed.exactCount > 0) {
			gl.uniform3fv(u.exactRgb, packed.exactRgbs)
		}

		gl.drawArrays(gl.TRIANGLES, 0, 3)

		// Restore GL state cleanly
		gl.activeTexture(gl.TEXTURE1)
		gl.bindTexture(gl.TEXTURE_2D, null)
		gl.activeTexture(gl.TEXTURE0)
		gl.bindTexture(gl.TEXTURE_2D, null)
		gl.activeTexture(prevActiveTex)
		gl.bindVertexArray(prevVao)
		gl.useProgram(prevProgram)
		gl.depthMask(prevDepthMask)
		if (prevCull) gl.enable(gl.CULL_FACE)
		else gl.disable(gl.CULL_FACE)
		if (prevDepth) gl.enable(gl.DEPTH_TEST)
		else gl.disable(gl.DEPTH_TEST)
		if (prevBlend) gl.enable(gl.BLEND)
		else gl.disable(gl.BLEND)
	}

	destroy(): void {
		if (this.gl) {
			if (this.program) this.gl.deleteProgram(this.program)
			if (this.vao) this.gl.deleteVertexArray(this.vao)
			if (this.maskTexture) this.gl.deleteTexture(this.maskTexture)
		}
		this.program = null
		this.vao = null
		this.maskTexture = null
		this.maskTexWidth = 0
		this.maskTexHeight = 0
		this.lastMaskData = null
		this.lastMaskWidth = 0
		this.lastMaskHeight = 0
		this.uniforms = null
		this.gl = null
	}
}

export interface Cts2Color {
	color: number // BGR integer ($BBGGRR)
	tol: number
	hueMod: number
	satMod: number
}

export function rgbToBgr(r: number, g: number, b: number): number {
	return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)
}

export function bgrToRgb(bgr: number): [number, number, number] {
	return [bgr & 0xff, (bgr >> 8) & 0xff, (bgr >> 16) & 0xff]
}

export function hexToBgr(hex: string): number {
	let clean = hex.trim().replace(/^#/, "")
	if (clean.length === 3) {
		clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
	}
	if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 0
	const r = parseInt(clean.slice(0, 2), 16)
	const g = parseInt(clean.slice(2, 4), 16)
	const b = parseInt(clean.slice(4, 6), 16)
	return rgbToBgr(r, g, b)
}

export function bgrToCssHex(bgr: number): string {
	const [r, g, b] = bgrToRgb(bgr)
	return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`
}

/** Simba's RGB -> HSL (0..100 scale for H, S, L matching Simba CTS2). */
export function rgbToSimbaHsl(r: number, g: number, b: number): [number, number, number] {
	const rf = r / 255
	const gf = g / 255
	const bf = b / 255
	const max = Math.max(rf, gf, bf)
	const min = Math.min(rf, gf, bf)
	const d = max - min
	const l = (max + min) * 0.5 * 100
	if (d === 0) return [0, 0, l]
	const s = (d / (1 - Math.abs(max + min - 1))) * 100
	let h = 0
	if (max === rf) h = ((gf - bf) / d) % 6
	else if (max === gf) h = (bf - rf) / d + 2
	else h = (rf - gf) / d + 4
	h = (h * 60 + 360) % 360
	return [(h / 360) * 100, s, l]
}

function simbaHslToRgb(h: number, s: number, l: number): [number, number, number] {
	const hn = ((((h % 100) + 100) % 100) / 100) * 360
	const sn = Math.max(0, Math.min(100, s)) / 100
	const ln = Math.max(0, Math.min(100, l)) / 100
	const c = (1 - Math.abs(2 * ln - 1)) * sn
	const x = c * (1 - Math.abs(((hn / 60) % 2) - 1))
	const m = ln - c / 2
	let r = 0
	let g = 0
	let b = 0
	if (hn < 60) [r, g, b] = [c, x, 0]
	else if (hn < 120) [r, g, b] = [x, c, 0]
	else if (hn < 180) [r, g, b] = [0, c, x]
	else if (hn < 240) [r, g, b] = [0, x, c]
	else if (hn < 300) [r, g, b] = [x, 0, c]
	else [r, g, b] = [c, 0, x]
	return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

export function matchesCts2(r: number, g: number, b: number, c: Cts2Color): boolean {
	const [tr, tg, tb] = bgrToRgb(c.color)
	const [h1, s1, l1] = rgbToSimbaHsl(tr, tg, tb)
	const [h2, s2, l2] = rgbToSimbaHsl(r, g, b)

	const tol = Math.max(0, c.tol)
	const dl = Math.abs(l2 - l1)
	if (dl > tol) return false
	const satLim = tol * c.satMod
	if (r === g && g === b) {
		return s1 <= satLim
	}
	const ds = Math.abs(s2 - s1)
	if (ds > satLim) return false
	let dh = Math.abs(h2 - h1)
	if (dh > 50) dh = 100 - dh
	return dh <= tol * c.hueMod
}

/** ACA-style best-fit CTS2(color, tol, hueMod, satMod) enclosing all sampled RGB pixels. */
export function fitCts2FromSamples(samples: [number, number, number][]): Cts2Color {
	if (samples.length === 0) return { color: 0, tol: 10, hueMod: 0.2, satMod: 0.2 }
	const hsls = samples.map(([r, g, b]) => rgbToSimbaHsl(r, g, b))

	let minS = Infinity
	let maxS = -Infinity
	let minL = Infinity
	let maxL = -Infinity

	for (const [, s, l] of hsls) {
		if (s < minS) minS = s
		if (s > maxS) maxS = s
		if (l < minL) minL = l
		if (l > maxL) maxL = l
	}

	// Minimal circular enclosing arc for hue on [0, 100) so red hues across 0/99 wrap cleanly
	const sortedHues = hsls.map((v) => v[0]).sort((a, b) => a - b)
	let maxGap = -1
	let arcStart = sortedHues[0]
	for (let i = 0; i < sortedHues.length; i++) {
		const cur = sortedHues[i]
		const next = i + 1 < sortedHues.length ? sortedHues[i + 1] : sortedHues[0] + 100
		const gap = next - cur
		if (gap > maxGap) {
			maxGap = gap
			arcStart = i + 1 < sortedHues.length ? sortedHues[i + 1] : sortedHues[0]
		}
	}
	const arcSpan = Math.max(0, 100 - maxGap)
	const centerH = (arcStart + arcSpan / 2) % 100
	const centerS = (minS + maxS) / 2
	const centerL = (minL + maxL) / 2

	const [cr, cg, cb] = simbaHslToRgb(centerH, centerS, centerL)
	const centerBgr = rgbToBgr(cr, cg, cb)
	const [ch, cs, cl] = rgbToSimbaHsl(cr, cg, cb)

	let maxDh = 0
	let maxDs = 0
	let maxDl = 0
	for (const [h, s, l] of hsls) {
		let dh = Math.abs(h - ch)
		if (dh > 50) dh = 100 - dh
		if (dh > maxDh) maxDh = dh
		const ds = Math.abs(s - cs)
		if (ds > maxDs) maxDs = ds
		const dl = Math.abs(l - cl)
		if (dl > maxDl) maxDl = dl
	}

	const tol = Math.max(1, Math.ceil(maxDl + 0.5))
	const hueMod = Math.max(0.05, Math.ceil(((maxDh + 0.25) / tol) * 100) / 100)
	const satMod = Math.max(0.05, Math.ceil(((maxDs + 0.25) / tol) * 100) / 100)
	return { color: centerBgr, tol, hueMod, satMod }
}

export interface BgrColorCluster {
	seedH: number
	seedS: number
	seedL: number
	bgrs: number[]
	rgbs: [number, number, number][]
}

/**
 * Groups dumped lit BGR colors into compact Simba HSL clusters sorted by dominant family size.
 * Splitting colors into separate clusters prevents multi-hued objects (e.g. stone + water) from
 * collapsing into a single overly wide CTS2 tolerance box.
 */
export function clusterBgrColorsByHsl(bgrColors: number[], maxClusters = 8): BgrColorCluster[] {
	const limit = Math.max(1, maxClusters | 0)
	const unique: number[] = []
	const seen = new Set<number>()
	for (const raw of bgrColors) {
		if (!Number.isFinite(raw)) continue
		const bgr = raw & 0xffffff
		if (seen.has(bgr)) continue
		seen.add(bgr)
		unique.push(bgr)
	}
	if (unique.length === 0) return []

	const clusters: BgrColorCluster[] = []
	for (const bgr of unique) {
		const rgb = bgrToRgb(bgr)
		const [h, s, l] = rgbToSimbaHsl(rgb[0], rgb[1], rgb[2])
		let placed = false
		for (const cl of clusters) {
			let dh = Math.abs(h - cl.seedH)
			if (dh > 50) dh = 100 - dh
			const ds = Math.abs(s - cl.seedS)
			const dl = Math.abs(l - cl.seedL)
			if (dh <= 8 && ds <= 18 && dl <= 18) {
				cl.bgrs.push(bgr)
				cl.rgbs.push(rgb)
				placed = true
				break
			}
		}
		if (!placed) {
			clusters.push({ seedH: h, seedS: s, seedL: l, bgrs: [bgr], rgbs: [rgb] })
		}
	}

	// Preserve dominant color families first
	clusters.sort((a, b) => b.bgrs.length - a.bgrs.length)
	return clusters.slice(0, limit)
}

/**
 * Groups dumped lit BGR colors into compact Simba HSL clusters and fits up to `maxColors`
 * `CTS2` entries so picked objects/NPCs immediately get usable Finder colors without huge tolerances.
 */
export function fitCts2ClustersFromBgr(bgrColors: number[], maxColors = 4): Cts2Color[] {
	const clusters = clusterBgrColorsByHsl(bgrColors, maxColors)
	return clusters.map((cl) => {
		if (cl.rgbs.length === 1) {
			return { color: cl.bgrs[0], tol: 8, hueMod: 0.2, satMod: 0.2 }
		}
		return fitCts2FromSamples(cl.rgbs)
	})
}

export function classifyFinderFrame(
	rgba: Uint8ClampedArray,
	width: number,
	height: number,
	colors: Cts2Color[],
	insideMask: Uint8Array
) {
	const overlay = new Uint8ClampedArray(width * height * 4)
	let trueHits = 0
	let falsePositives = 0

	for (let i = 0; i < width * height; i++) {
		const o = i * 4
		const r = rgba[o]
		const g = rgba[o + 1]
		const b = rgba[o + 2]
		let matched = false
		for (let c = 0; c < colors.length; c++) {
			if (matchesCts2(r, g, b, colors[c])) {
				matched = true
				break
			}
		}
		if (!matched) continue
		if (insideMask[i]) {
			trueHits++
			overlay[o] = 0
			overlay[o + 1] = 255
			overlay[o + 2] = 80
			overlay[o + 3] = 210
		} else {
			falsePositives++
			overlay[o] = 255
			overlay[o + 1] = 40
			overlay[o + 2] = 40
			overlay[o + 3] = 210
		}
	}

	const total = trueHits + falsePositives
	return {
		overlay,
		trueHits,
		falsePositives,
		precision: total === 0 ? 1 : trueHits / total
	}
}

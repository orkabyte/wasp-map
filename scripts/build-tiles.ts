// Builds the zoom levels of the map layers.
//
// The chunk pictures of a layer live in static/tiles/<layer>/2/<plane>/<x>-<y>.png,
// one 256 px picture per 64x64 tile chunk. They are zoom level 2 and are committed.
// This script makes every other zoom level next to them:
//   static/tiles/<layer>/<zoom>/<plane>/<x>-<y>.png
// Levels above 2 cut each picture in four and double it. Levels below 2 shrink four
// pictures into one. The y of a tile counts up from the south, like the chunks do.
//
// Run: bun scripts/build-tiles.ts
// Rerun whenever the chunk pictures change. Generated levels are not committed.

import { existsSync } from "node:fs"
import { mkdir, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import sharp from "sharp"

const TILES = join(import.meta.dir, "..", "static", "tiles")
const NATIVE_ZOOM = 2
const MIN_ZOOM = -4
const SIZE = 256
const JOBS = 16

// maxZoom is the highest level to build. Above it the browser stretches the tiles.
const LAYERS = [
	{ name: "map", maxZoom: 4 },
	{ name: "collision", maxZoom: 2 }
]

type Tile = { x: number; y: number }

const tilePath = (layer: string, zoom: number, plane: string, tile: Tile) =>
	join(TILES, layer, String(zoom), plane, `${tile.x}-${tile.y}.png`)

async function listTiles(layer: string, zoom: number, plane: string): Promise<Tile[]> {
	const folder = join(TILES, layer, String(zoom), plane)
	if (!existsSync(folder)) return []
	const tiles: Tile[] = []
	for (const file of await readdir(folder)) {
		const match = file.match(/^(\d+)-(\d+)\.png$/)
		if (match) tiles.push({ x: Number(match[1]), y: Number(match[2]) })
	}
	return tiles
}

async function inBatches<T>(items: T[], work: (item: T) => Promise<void>) {
	let next = 0
	await Promise.all(
		Array.from({ length: JOBS }, async () => {
			while (next < items.length) await work(items[next++])
		})
	)
}

// One tile becomes four at the next level up. The picture's top half is the north half.
async function zoomIn(layer: string, zoom: number, plane: string) {
	const parents = await listTiles(layer, zoom - 1, plane)
	await mkdir(join(TILES, layer, String(zoom), plane), { recursive: true })
	await inBatches(parents, async (parent) => {
		const source = tilePath(layer, zoom - 1, plane, parent)
		for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
			await sharp(source)
				.extract({ left: (dx * SIZE) / 2, top: ((1 - dy) * SIZE) / 2, width: SIZE / 2, height: SIZE / 2 })
				.resize(SIZE, SIZE, { kernel: "nearest" })
				.toFile(tilePath(layer, zoom, plane, { x: parent.x * 2 + dx, y: parent.y * 2 + dy }))
		}
	})
	return parents.length * 4
}

// Four tiles become one at the next level down. A missing tile stays transparent.
async function zoomOut(layer: string, zoom: number, plane: string) {
	const children = new Set((await listTiles(layer, zoom + 1, plane)).map((tile) => `${tile.x}-${tile.y}`))
	const parents = new Map<string, Tile>()
	for (const key of children) {
		const [x, y] = key.split("-").map(Number)
		parents.set(`${x >> 1}-${y >> 1}`, { x: x >> 1, y: y >> 1 })
	}
	await mkdir(join(TILES, layer, String(zoom), plane), { recursive: true })
	await inBatches([...parents.values()], async (parent) => {
		const parts: sharp.OverlayOptions[] = []
		for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
			const child = { x: parent.x * 2 + dx, y: parent.y * 2 + dy }
			if (!children.has(`${child.x}-${child.y}`)) continue
			parts.push({
				input: await sharp(tilePath(layer, zoom + 1, plane, child))
					.resize(SIZE / 2, SIZE / 2, { kernel: "lanczos3" })
					.toBuffer(),
				left: (dx * SIZE) / 2,
				top: ((1 - dy) * SIZE) / 2
			})
		}
		await sharp({
			create: { width: SIZE, height: SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } }
		})
			.composite(parts)
			.png()
			.toFile(tilePath(layer, zoom, plane, parent))
	})
	return parents.size
}

const start = performance.now()

for (const layer of LAYERS) {
	const native = join(TILES, layer.name, String(NATIVE_ZOOM))
	if (!existsSync(native)) {
		console.log(`${layer.name}: no chunk pictures in ${native}, skipped`)
		continue
	}
	for (const folder of await readdir(join(TILES, layer.name))) {
		if (folder !== String(NATIVE_ZOOM)) await rm(join(TILES, layer.name, folder), { recursive: true })
	}
	const planes = (await readdir(native)).filter((plane) => /^\d$/.test(plane)).sort()
	let made = 0
	for (const plane of planes) {
		for (let zoom = NATIVE_ZOOM + 1; zoom <= layer.maxZoom; zoom++) made += await zoomIn(layer.name, zoom, plane)
		for (let zoom = NATIVE_ZOOM - 1; zoom >= MIN_ZOOM; zoom--) made += await zoomOut(layer.name, zoom, plane)
	}
	console.log(`${layer.name}: ${made} tiles for ${planes.length} planes`)
}

console.log(`Done in ${((performance.now() - start) / 1000).toFixed(1)} s`)

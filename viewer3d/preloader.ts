import {
	OpenRS2CacheAdapter,
	OpenRS2CacheStore,
	type OpenRS2BootstrapContext
} from "./cache/openrs2-adapter"
import { MapWorkerClient } from "./engine/map-worker-client"
import type { WorkerAnimGroup } from "./engine/map-worker-protocol"
import type { NpcSpawnPoint } from "./engine/mapviewer/webgl/loader/SdMapBuilder"
import type { SdMapData } from "./engine/mapviewer/webgl/loader/SdMapData"
import { Scene } from "./engine/rs/scene/Scene"
import type { TextureLoader } from "./engine/rs/texture/TextureLoader"
import { WALKER_ORIGIN_X, WALKER_ORIGIN_Y, walker1400ToGameTile } from "./simba/coords"

export const MAX_TEXTURES = 2048
export const TEXTURE_SIZE = 128

const MAX_PREBUILT_MAPS = 4

const PRIVACY_FETCH_INIT: RequestInit = {
	referrerPolicy: "no-referrer",
	credentials: "omit"
}

export interface PackedTextureAtlas {
	textureIds: number[]
	pixels: Int32Array
	matData: Int8Array
}

export interface PrebuiltMapEntry {
	mapData: SdMapData
	animGroups?: WorkerAnimGroup[]
}

export interface Preload3DOptions {
	cacheId: string
	localCacheUrl?: string | null
	dataBase?: string
	tileStamp?: string
	revision?: number
	/** Initial 2D center game tile X (triggers background center mapsquare pre-build). */
	x?: number
	/** Initial 2D center game tile Y (triggers background center mapsquare pre-build). */
	y?: number
	/** Initial 2D plane (0..3). */
	plane?: number
}

export interface SharedPreloadedResources {
	key: string
	adapter: OpenRS2CacheAdapter
	cacheStore: OpenRS2CacheStore
	ctx: OpenRS2BootstrapContext
	workerClient: MapWorkerClient | null
	textureAtlas: PackedTextureAtlas | null
}

/**
 * Decodes all SD textures and their material metadata into contiguous typed arrays
 * so WebGL `initTextures()` only has to upload pre-packed buffers.
 */
export function buildPackedTextureAtlas(textureLoader: TextureLoader): PackedTextureAtlas {
	const allTextureIds = textureLoader.getTextureIds()
	const textureIds = allTextureIds.filter((id) => textureLoader.isSd(id)).slice(0, MAX_TEXTURES - 1)
	const pixelCount = TEXTURE_SIZE * TEXTURE_SIZE
	const textureCount = textureIds.length
	const pixels = new Int32Array((textureCount + 1) * pixelCount)
	pixels.fill(0xffffffff, 0, pixelCount)

	for (let i = 0; i < textureCount; i++) {
		const textureId = textureIds[i]
		try {
			const texturePixels = textureLoader.getPixelsArgb(textureId, TEXTURE_SIZE, true, 1.0)
			pixels.set(texturePixels, (i + 1) * pixelCount)
		} catch {
			// Leave white fallback if a sprite failed to decode
		}
	}

	const matData = new Int8Array((textureCount + 1) * 4)
	for (let i = 0; i < textureCount; i++) {
		const id = textureIds[i]
		try {
			const mat = textureLoader.getMaterial(id)
			const off = (i + 1) * 4
			matData[off] = mat.animU
			matData[off + 1] = mat.animV
			matData[off + 2] = mat.alphaCutOff * 255
		} catch {
			// Ignore missing material
		}
	}

	return { textureIds, pixels, matData }
}

function resolveLocalBaseUrl(localBaseUrl: string | null | undefined): string | null {
	if (!localBaseUrl) return null
	if (/^https?:\/\//i.test(localBaseUrl)) return localBaseUrl
	if (typeof document !== "undefined" && document.baseURI) {
		try {
			return new URL(localBaseUrl, document.baseURI).href.replace(/\/+$/, "")
		} catch {
			return localBaseUrl
		}
	}
	return localBaseUrl
}

function makeCacheKey(cacheId: string, localBaseUrl: string | null, revision?: number): string {
	return `${cacheId}|${localBaseUrl ?? ""}|${revision ?? ""}`
}

function makeMapCacheKey(
	mapX: number,
	mapY: number,
	maxLevel: number,
	minimizeDrawCalls: boolean
): string {
	return `${mapX},${mapY},${maxLevel},${minimizeDrawCalls ? 1 : 0}`
}

class Viewer3DPreloader {
	private activeKey = ""
	private bootstrapPromise: Promise<SharedPreloadedResources> | null = null
	private resources: SharedPreloadedResources | null = null
	private readonly prebuiltMaps = new Map<string, PrebuiltMapEntry>()
	private readonly inflightPrebuilds = new Map<string, Promise<void>>()
	private readonly npcSpawnsCache = new Map<string, NpcSpawnPoint[]>()

	ensureBootstrapped(opts: {
		cacheId: string
		localBaseUrl?: string | null
		revision?: number
		onStatus?: (msg: string) => void
	}): Promise<SharedPreloadedResources> {
		const localBaseUrl = resolveLocalBaseUrl(opts.localBaseUrl)
		const key = makeCacheKey(opts.cacheId, localBaseUrl, opts.revision)

		if (this.resources && this.resources.key === key) {
			return Promise.resolve(this.resources)
		}
		if (this.bootstrapPromise && this.activeKey === key) {
			return this.bootstrapPromise
		}

		// Reset if cacheId/source changed
		if (this.resources && this.resources.key !== key) {
			this.resources.workerClient?.terminate()
			this.resources = null
			this.prebuiltMaps.clear()
			this.inflightPrebuilds.clear()
			this.npcSpawnsCache.clear()
		}

		this.activeKey = key
		this.bootstrapPromise = (async () => {
			const adapter = new OpenRS2CacheAdapter(opts.cacheId, { localBaseUrl })
			const cacheStore = new OpenRS2CacheStore(adapter)
			const ctx = await cacheStore.initBootstrap({
				revision: opts.revision,
				onStatus: opts.onStatus
			})

			// Spawn & initialize the dedicated map-building Worker in parallel (reads warm Cache Storage)
			let workerClient: MapWorkerClient | null = null
			if (typeof Worker !== "undefined") {
				const client = new MapWorkerClient()
				const ok = await client.init({
					cacheId: opts.cacheId,
					localBaseUrl,
					revision: ctx.cacheInfo.revision
				})
				if (ok) {
					workerClient = client
				} else {
					client.terminate()
				}
			}

			const res: SharedPreloadedResources = {
				key,
				adapter,
				cacheStore,
				ctx,
				workerClient,
				textureAtlas: null
			}
			this.resources = res
			return res
		})().catch((err) => {
			if (this.activeKey === key) {
				this.bootstrapPromise = null
			}
			throw err
		})

		return this.bootstrapPromise
	}

	getResources(cacheId: string, localBaseUrl?: string | null, revision?: number): SharedPreloadedResources | null {
		if (!this.resources) return null
		const key = makeCacheKey(cacheId, resolveLocalBaseUrl(localBaseUrl), revision)
		return this.resources.key === key ? this.resources : null
	}

	/** Lazily packs (and caches) the SD texture atlas so `initTextures()` only does GPU uploads. */
	getOrBuildTextureAtlas(res: SharedPreloadedResources): PackedTextureAtlas {
		if (!res.textureAtlas) {
			res.textureAtlas = buildPackedTextureAtlas(res.ctx.textureLoader)
		}
		return res.textureAtlas
	}

	/**
	 * Background idle pre-loader called from 2D mode after Leaflet settles.
	 * Warms OpenRS2 bootstrap, texture atlas, and Worker-builds the current 2D center mapsquare
	 * with zero WebGL/VRAM overhead.
	 */
	async preload(opts: Preload3DOptions): Promise<void> {
		const res = await this.ensureBootstrapped({
			cacheId: opts.cacheId,
			localBaseUrl: opts.localCacheUrl ?? null,
			revision: opts.revision
		})

		// Pre-decode SD textures during idle time (yield first so 2D stays 100% responsive)
		if (!res.textureAtlas) {
			await new Promise<void>((r) => setTimeout(r, 0))
			this.getOrBuildTextureAtlas(res)
		}

		if (typeof opts.x === "number" && typeof opts.y === "number") {
			const mapX = Math.floor(opts.x / Scene.MAP_SQUARE_SIZE)
			const mapY = Math.floor(opts.y / Scene.MAP_SQUARE_SIZE)
			const plane = Math.max(0, Math.min(3, Math.floor(opts.plane ?? 0)))
			await this.prewarmMapSquare({
				res,
				mapX,
				mapY,
				maxLevel: plane,
				dataBase: opts.dataBase ?? "",
				tileStamp: opts.tileStamp ?? ""
			})
		}
	}

	/** Pre-builds a single mapsquare in the background Worker and stores it in a tiny LRU cache. */
	async prewarmMapSquare(params: {
		res: SharedPreloadedResources
		mapX: number
		mapY: number
		maxLevel: number
		dataBase?: string
		tileStamp?: string
	}): Promise<void> {
		const { res, mapX, mapY, maxLevel } = params
		if (mapX < 0 || mapY < 0) return
		if (res.ctx.mapFileLoader.mapFileIndex.getTerrainArchiveId(mapX, mapY) === -1) return

		// Vanilla preset uses hideRoofs=true (maxLevel=plane) and desktop browsers have multi-draw
		const minimizeDrawCalls = false
		const cacheKey = makeMapCacheKey(mapX, mapY, maxLevel, minimizeDrawCalls)
		if (this.prebuiltMaps.has(cacheKey)) return
		const inflight = this.inflightPrebuilds.get(cacheKey)
		if (inflight) return inflight

		const task = (async () => {
			if (!res.workerClient?.isAvailable()) {
				// No Worker available: warm Cache Storage only (don't block main thread building geometry)
				await res.cacheStore.prefetchMapSquare(res.ctx, mapX, mapY)
				return
			}

			const npcSpawns = await this.fetchChunkNpcSpawns(
				mapX,
				mapY,
				maxLevel,
				params.dataBase ?? "",
				params.tileStamp ?? ""
			)

			const atlas = this.getOrBuildTextureAtlas(res)
			const built = await res.workerClient.buildMapSquare({
				mapX,
				mapY,
				maxLevel,
				smoothTerrain: false,
				minimizeDrawCalls,
				loadedTextureIds: atlas.textureIds,
				npcSpawns,
				priority: 100 // lower priority than active 3D camera streaming
			})

			if (built.status === "built" && built.exists && built.mapData) {
				this.storePrebuiltMap(cacheKey, {
					mapData: built.mapData,
					animGroups: built.animGroups
				})
			}
		})()
			.catch(() => {
				// Best-effort background warmup — never surface errors in 2D mode
			})
			.finally(() => {
				this.inflightPrebuilds.delete(cacheKey)
			})

		this.inflightPrebuilds.set(cacheKey, task)
		return task
	}

	/** Pops a pre-built mapsquare if it matches exact build parameters (LRU hit -> instant upload). */
	takePrebuiltMap(
		mapX: number,
		mapY: number,
		maxLevel: number,
		minimizeDrawCalls: boolean
	): PrebuiltMapEntry | undefined {
		const key = makeMapCacheKey(mapX, mapY, maxLevel, minimizeDrawCalls)
		const entry = this.prebuiltMaps.get(key)
		if (entry) {
			this.prebuiltMaps.delete(key)
		}
		return entry
	}

	private storePrebuiltMap(key: string, entry: PrebuiltMapEntry): void {
		if (this.prebuiltMaps.has(key)) {
			this.prebuiltMaps.delete(key)
		}
		this.prebuiltMaps.set(key, entry)
		while (this.prebuiltMaps.size > MAX_PREBUILT_MAPS) {
			const oldest = this.prebuiltMaps.keys().next().value
			if (oldest !== undefined) {
				this.prebuiltMaps.delete(oldest)
			} else {
				break
			}
		}
	}

	private async fetchChunkNpcSpawns(
		mapX: number,
		mapY: number,
		maxLevel: number,
		dataBase: string,
		tileStamp: string
	): Promise<NpcSpawnPoint[]> {
		const base = dataBase ? (dataBase.endsWith("/") ? dataBase : `${dataBase}/`) : ""
		const combined: NpcSpawnPoint[] = []
		const mapMinX = mapX * Scene.MAP_SQUARE_SIZE
		const mapMaxX = mapMinX + Scene.MAP_SQUARE_SIZE - 1
		const mapMinY = mapY * Scene.MAP_SQUARE_SIZE
		const mapMaxY = mapMinY + Scene.MAP_SQUARE_SIZE - 1

		for (let p = 0; p <= maxLevel; p++) {
			const key = `${p}/${mapX}-${mapY}`
			let list = this.npcSpawnsCache.get(key)
			if (!list) {
				list = []
				try {
					const url = `${base}data_osrs/simba_npcs/${p}/${mapX}-${mapY}.json${tileStamp}`
					const res = await fetch(url, PRIVACY_FETCH_INIT)
					if (res.ok) {
						const json: unknown = await res.json()
						if (Array.isArray(json)) {
							const seen = new Set<string>()
							for (const item of json as Array<{ id?: unknown; coordinates?: unknown }>) {
								if (!item || typeof item !== "object") continue
								const id = item.id
								if (typeof id !== "number" || !Number.isFinite(id) || id < 0) continue
								if (!Array.isArray(item.coordinates)) continue
								for (const coord of item.coordinates) {
									if (!Array.isArray(coord) || coord.length < 2) continue
									const wx = Number(coord[0])
									const wy = Number(coord[1])
									if (!Number.isFinite(wx) || !Number.isFinite(wy)) continue
									let tileX = Math.round((wx + WALKER_ORIGIN_X) / 4)
									let tileY = Math.round((WALKER_ORIGIN_Y - wy) / 4)
									if (tileX < mapMinX || tileX > mapMaxX) {
										const decoded = walker1400ToGameTile(wx, wy)
										const altX = Math.round(decoded.gx)
										const altY = Math.round(decoded.gy)
										if (altX >= mapMinX && altX <= mapMaxX && altY >= mapMinY && altY <= mapMaxY) {
											tileX = altX
											tileY = altY
										} else {
											continue
										}
									}
									if (tileY < mapMinY || tileY > mapMaxY) continue
									const dk = `${id}:${tileX}:${tileY}`
									if (seen.has(dk)) continue
									seen.add(dk)
									list.push({ id, tileX, tileY, level: p })
								}
							}
						}
					}
				} catch {
					// Ignore missing chunk NPC file
				}
				this.npcSpawnsCache.set(key, list)
			}
			for (const s of list) combined.push(s)
		}
		return combined
	}
}

export const viewer3DPreloader = new Viewer3DPreloader()

/** Public entry point called lazily by `leaflet.sync3d.js` during 2D idle time. */
export async function preload3DViewer(options: Preload3DOptions): Promise<void> {
	await viewer3DPreloader.preload(options)
}

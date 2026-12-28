import { ApiType } from "../engine/rs/cache/ApiType"
import { CacheIndex, CacheIndexDat2 } from "../engine/rs/cache/CacheIndex"
import { CacheInfo } from "../engine/rs/cache/CacheInfo"
import { CacheSystem } from "../engine/rs/cache/CacheSystem"
import { ConfigType } from "../engine/rs/cache/ConfigType"
import { IndexType } from "../engine/rs/cache/IndexType"
import { Dat2CacheLoaderFactory } from "../engine/rs/cache/loader/Dat2CacheLoaderFactory"
import type { CacheStore } from "../engine/rs/cache/store/CacheStore"
import type { BasTypeLoader } from "../engine/rs/config/bastype/BasTypeLoader"
import type {
	FloorTypeLoader,
	OverlayFloorTypeLoader
} from "../engine/rs/config/floortype/FloorTypeLoader"
import { LocModelLoader } from "../engine/rs/config/loctype/LocModelLoader"
import type { LocType } from "../engine/rs/config/loctype/LocType"
import type { LocTypeLoader } from "../engine/rs/config/loctype/LocTypeLoader"
import { NpcModelLoader } from "../engine/rs/config/npctype/NpcModelLoader"
import type { NpcType } from "../engine/rs/config/npctype/NpcType"
import type { NpcTypeLoader } from "../engine/rs/config/npctype/NpcTypeLoader"
import type { ObjTypeLoader } from "../engine/rs/config/objtype/ObjTypeLoader"
import type { SeqTypeLoader } from "../engine/rs/config/seqtype/SeqTypeLoader"
import { VarManager } from "../engine/rs/config/vartype/VarManager"
import type { VarBitTypeLoader } from "../engine/rs/config/vartype/bit/VarBitTypeLoader"
import { ByteBuffer } from "../engine/rs/io/ByteBuffer"
import { Dat2MapIndex, ModernMapFileIndex } from "../engine/rs/map/MapFileIndex"
import { MapFileLoader, ModernMapFileLoader } from "../engine/rs/map/MapFileLoader"
import type { ModelLoader } from "../engine/rs/model/ModelLoader"
import type { SeqBaseLoader } from "../engine/rs/model/seq/SeqBaseLoader"
import type { SeqFrameLoader } from "../engine/rs/model/seq/SeqFrameLoader"
import type { SkeletalSeqLoader } from "../engine/rs/model/skeletal/SkeletalSeqLoader"
import { SceneBuilder } from "../engine/rs/scene/SceneBuilder"
import { SpriteTextureLoader } from "../engine/rs/texture/SpriteTextureLoader"
import type { TextureLoader } from "../engine/rs/texture/TextureLoader"

export const ARCHIVE_BASE = "https://archive.openrs2.org"
export const CACHE_STORAGE_NAME = "orka-3d-cache-v1"
export const DEFAULT_MAX_CONCURRENCY = 36

const BORDER_LOC_MARGIN = 6

const PRIVACY_FETCH_INIT: RequestInit = {
	referrerPolicy: "no-referrer",
	credentials: "omit"
}

export function openrs2GroupUrl(cacheId: string | number, index: number, group: number): string {
	return `${ARCHIVE_BASE}/caches/runescape/${cacheId}/archives/${index}/groups/${group}.dat`
}

export function openrs2KeysUrl(cacheId: string | number): string {
	return `${ARCHIVE_BASE}/caches/runescape/${cacheId}/keys.json`
}

export function openrs2CacheMetaUrl(cacheId: string | number): string {
	return `${ARCHIVE_BASE}/caches/runescape/${cacheId}.json`
}

export interface XteaIndex {
	byGroup: Map<number, number[]>
	byMapSquare: Map<number, number[]>
}

export interface OpenRS2CacheMeta {
	game: "oldschool" | "runescape"
	revision: number
	timestamp?: string
}

export interface OpenRS2AdapterOptions {
	localBaseUrl?: string | null
	fallbackToRemote?: boolean
	maxConcurrency?: number
	fetchImpl?: typeof fetch
	useCacheStorage?: boolean
	storageOverride?: Cache | null
}

/** Parses OpenRS2 `keys.json` (array or flat record) into group and mapsquare key maps. */
export function parseXteaEntries(raw: unknown): XteaIndex {
	const byGroup = new Map<number, number[]>()
	const byMapSquare = new Map<number, number[]>()

	if (Array.isArray(raw)) {
		for (const item of raw) {
			if (!item || typeof item !== "object") continue
			const rec = item as {
				group?: unknown
				mapsquare?: unknown
				key?: unknown
			}
			if (!Array.isArray(rec.key) || rec.key.length !== 4) continue
			const key = rec.key.map((n) => Number(n) | 0)
			if (typeof rec.group === "number" && Number.isFinite(rec.group)) {
				byGroup.set(rec.group, key)
			}
			if (typeof rec.mapsquare === "number" && Number.isFinite(rec.mapsquare)) {
				byMapSquare.set(rec.mapsquare, key)
			}
		}
	} else if (raw && typeof raw === "object") {
		for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
			const id = Number.parseInt(k, 10)
			if (!Number.isFinite(id) || !Array.isArray(v) || v.length !== 4) continue
			const key = v.map((n) => Number(n) | 0)
			byGroup.set(id, key)
			byMapSquare.set(id, key)
		}
	}

	return { byGroup, byMapSquare }
}

class ConcurrencyQueue {
	private active = 0
	private waiting: Array<() => void> = []

	constructor(private readonly maxConcurrency: number) {}

	async run<T>(fn: () => Promise<T>): Promise<T> {
		if (this.active >= this.maxConcurrency) {
			await new Promise<void>((resolve) => this.waiting.push(resolve))
		}
		this.active++
		try {
			return await fn()
		} finally {
			this.active--
			const next = this.waiting.shift()
			if (next) next()
		}
	}
}

export class OpenRS2CacheAdapter {
	private readonly localBaseUrl: string | null
	private readonly fallbackToRemote: boolean
	private readonly fetchImpl: typeof fetch
	private readonly queue: ConcurrencyQueue
	private readonly inflight = new Map<string, Promise<Uint8Array | null>>()
	private readonly storagePromise: Promise<Cache | null>

	constructor(
		public readonly cacheId: string,
		options?: OpenRS2AdapterOptions | string | null
	) {
		const opts: OpenRS2AdapterOptions =
			typeof options === "string" || options === null ? { localBaseUrl: options } : (options ?? {})

		this.localBaseUrl = opts.localBaseUrl ? opts.localBaseUrl.replace(/\/+$/, "") : null
		this.fallbackToRemote = opts.fallbackToRemote ?? true
		this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
		this.queue = new ConcurrencyQueue(Math.max(1, opts.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY))

		if (opts.storageOverride !== undefined) {
			this.storagePromise = Promise.resolve(opts.storageOverride)
		} else if (opts.useCacheStorage === false || typeof caches === "undefined") {
			this.storagePromise = Promise.resolve(null)
		} else {
			const bucketName = `${CACHE_STORAGE_NAME}-${this.cacheId}`
			this.storagePromise = (async () => {
				try {
					if (typeof caches.keys === "function" && typeof caches.delete === "function") {
						const existing = await caches.keys()
						for (const key of existing) {
							if (
								key !== bucketName &&
								(key === CACHE_STORAGE_NAME || key.startsWith(`${CACHE_STORAGE_NAME}-`))
							) {
								void caches.delete(key).catch(() => {})
							}
						}
					}
					return await caches.open(bucketName)
				} catch {
					return null
				}
			})()
		}
	}

	private fetchPrivacy(url: string, signal?: AbortSignal): Promise<Response> {
		return this.fetchImpl(url, {
			...PRIVACY_FETCH_INIT,
			signal
		})
	}

	async fetchCacheMeta(signal?: AbortSignal): Promise<OpenRS2CacheMeta | null> {
		const remoteUrl = openrs2CacheMetaUrl(this.cacheId)
		const urls = this.localBaseUrl
			? this.fallbackToRemote
				? [`${this.localBaseUrl}/cache.json`, remoteUrl]
				: [`${this.localBaseUrl}/cache.json`]
			: [remoteUrl]

		for (const url of urls) {
			try {
				const res = await this.fetchPrivacy(url, signal)
				if (!res.ok) continue
				const json = (await res.json()) as {
					game?: string
					builds?: Array<{ major?: number }>
					timestamp?: string
				}
				const major = json.builds?.[0]?.major
				const game = json.game === "runescape" ? "runescape" : "oldschool"
				if (typeof major === "number" && Number.isFinite(major)) {
					return { game, revision: major, timestamp: json.timestamp }
				}
			} catch {
				// Try next fallback URL
			}
		}
		return null
	}

	async fetchXteaIndex(signal?: AbortSignal): Promise<XteaIndex> {
		const remoteUrl = openrs2KeysUrl(this.cacheId)
		const urls = this.localBaseUrl
			? this.fallbackToRemote
				? [`${this.localBaseUrl}/keys.json`, remoteUrl]
				: [`${this.localBaseUrl}/keys.json`]
			: [remoteUrl]

		const storage = await this.storagePromise
		const cacheKey = remoteUrl

		if (storage) {
			const cached = await storage.match(cacheKey).catch(() => undefined)
			if (cached) {
				try {
					return parseXteaEntries(await cached.json())
				} catch {
					// Fall through to network
				}
			}
		}

		for (const url of urls) {
			try {
				const res = await this.fetchPrivacy(url, signal)
				if (!res.ok) continue
				const clone = res.clone()
				const data = await res.json()
				if (storage) {
					storage.put(cacheKey, clone).catch(() => {})
				}
				return parseXteaEntries(data)
			} catch {
				// Try next fallback URL
			}
		}

		return { byGroup: new Map(), byMapSquare: new Map() }
	}

	async fetchXteas(signal?: AbortSignal): Promise<Map<number, number[]>> {
		const index = await this.fetchXteaIndex(signal)
		return index.byMapSquare.size > 0 ? index.byMapSquare : index.byGroup
	}

	async fetchGroup(index: number, group: number, signal?: AbortSignal): Promise<Uint8Array | null> {
		const cacheKey = openrs2GroupUrl(this.cacheId, index, group)
		const pending = this.inflight.get(cacheKey)
		if (pending) return pending

		const task = (async (): Promise<Uint8Array | null> => {
			const storage = await this.storagePromise
			if (storage) {
				const cached = await storage.match(cacheKey).catch(() => undefined)
				if (cached) {
					return new Uint8Array(await cached.arrayBuffer())
				}
			}

			return this.queue.run(async () => {
				const urls = this.localBaseUrl
					? this.fallbackToRemote
						? [`${this.localBaseUrl}/archives/${index}/groups/${group}.dat`, cacheKey]
						: [`${this.localBaseUrl}/archives/${index}/groups/${group}.dat`]
					: [cacheKey]

				for (let i = 0; i < urls.length; i++) {
					const url = urls[i]
					let res: Response
					try {
						res = await this.fetchPrivacy(url, signal)
					} catch (err) {
						if (i < urls.length - 1) continue
						throw err
					}

					if (res.status === 404) {
						if (i < urls.length - 1) continue
						return null
					}
					if (!res.ok) {
						if (i < urls.length - 1) continue
						throw new Error(`Cache fetch failed (${res.status}): ${url}`)
					}

					const clone = res.clone()
					const bytes = new Uint8Array(await res.arrayBuffer())
					if (storage) {
						storage.put(cacheKey, clone).catch(() => {})
					}
					return bytes
				}
				return null
			})
		})().finally(() => {
			this.inflight.delete(cacheKey)
		})

		this.inflight.set(cacheKey, task)
		return task
	}
}

export interface OpenRS2BootstrapOptions {
	revision?: number
	signal?: AbortSignal
	onStatus?: (message: string) => void
}

export interface OpenRS2BootstrapContext {
	cacheInfo: CacheInfo
	cacheSystem: CacheSystem<ApiType.SYNC>
	factory: Dat2CacheLoaderFactory
	underlayTypeLoader: FloorTypeLoader
	overlayTypeLoader: OverlayFloorTypeLoader
	locTypeLoader: LocTypeLoader
	npcTypeLoader: NpcTypeLoader
	objTypeLoader: ObjTypeLoader
	seqTypeLoader: SeqTypeLoader
	basTypeLoader: BasTypeLoader
	varBitTypeLoader: VarBitTypeLoader
	textureLoader: TextureLoader
	modelLoader: ModelLoader
	seqBaseLoader?: SeqBaseLoader
	seqFrameLoader?: SeqFrameLoader
	skeletalSeqLoader?: SkeletalSeqLoader
	mapFileLoader: MapFileLoader
	locModelLoader: LocModelLoader
	npcModelLoader: NpcModelLoader
	varManager: VarManager
	xteasByGroup: Map<number, number[]>
	sceneBuilder: SceneBuilder
	isModernMaps: boolean
}

function groupKey(indexId: number, archiveId: number): string {
	return `${indexId}:${archiveId}`
}

/**
 * In-memory `CacheStore<ApiType.SYNC>` backed by `OpenRS2CacheAdapter`.
 * Prefetches required groups asynchronously so `CacheSystem` / `SceneBuilder` read in O(1).
 */
export class OpenRS2CacheStore implements CacheStore<ApiType.SYNC> {
	private readonly groups = new Map<string, Int8Array>()
	private readonly missing = new Set<string>()
	private readonly prefetchedMaps = new Set<number>()
	private readonly prefetchedAnimSkeletons = new Set<string>()

	constructor(public readonly adapter: OpenRS2CacheAdapter) {}

	has(indexId: number, archiveId: number): boolean {
		return this.groups.has(groupKey(indexId, archiveId))
	}

	set(indexId: number, archiveId: number, bytes: Uint8Array | Int8Array): void {
		const data =
			bytes instanceof Int8Array
				? bytes
				: new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
		const k = groupKey(indexId, archiveId)
		this.missing.delete(k)
		this.groups.set(k, data)
	}

	read(indexId: number, archiveId: number): Int8Array {
		const data = this.groups.get(groupKey(indexId, archiveId))
		if (!data) {
			throw new Error(`Cache group not prefetched: index=${indexId}, archive=${archiveId}`)
		}
		return data
	}

	/**
	 * Collects cached archive bytes belonging to any of `indexIds` that are not already in
	 * `excludeKeys`, cloning each buffer so the caller can safely transfer it across a Worker boundary.
	 */
	collectGroups(
		indexIds: readonly number[],
		excludeKeys?: Set<string>
	): Array<{ indexId: number; archiveId: number; bytes: Int8Array }> {
		const wanted = new Set(indexIds)
		const out: Array<{ indexId: number; archiveId: number; bytes: Int8Array }> = []
		for (const [k, data] of this.groups) {
			if (excludeKeys?.has(k)) continue
			const sep = k.indexOf(":")
			if (sep === -1) continue
			const indexId = Number.parseInt(k.slice(0, sep), 10)
			if (!wanted.has(indexId)) continue
			const archiveId = Number.parseInt(k.slice(sep + 1), 10)
			excludeKeys?.add(k)
			out.push({ indexId, archiveId, bytes: data.slice() })
		}
		return out
	}

	async prefetchGroup(indexId: number, archiveId: number, signal?: AbortSignal): Promise<boolean> {
		const k = groupKey(indexId, archiveId)
		if (this.groups.has(k)) return true
		if (this.missing.has(k)) return false

		const bytes = await this.adapter.fetchGroup(indexId, archiveId, signal)
		if (!bytes) {
			this.missing.add(k)
			return false
		}
		this.set(indexId, archiveId, bytes)
		return true
	}

	async prefetchGroups(requests: Array<[number, number]>, signal?: AbortSignal): Promise<void> {
		const unique = new Map<string, [number, number]>()
		for (const [idx, grp] of requests) {
			if (idx < 0 || grp < 0) continue
			const k = groupKey(idx, grp)
			if (!this.groups.has(k) && !this.missing.has(k) && !unique.has(k)) {
				unique.set(k, [idx, grp])
			}
		}
		if (unique.size === 0) return

		await Promise.all(
			Array.from(unique.values()).map(([idx, grp]) =>
				this.prefetchGroup(idx, grp, signal).catch(() => false)
			)
		)
	}

	/**
	 * Startup prefetch: reference tables, idx2 configs, idx9 textures, referenced idx8 sprites,
	 * and XTEAs, then builds the synchronous `CacheSystem` and all loaders.
	 */
	async initBootstrap(opts: OpenRS2BootstrapOptions = {}): Promise<OpenRS2BootstrapContext> {
		const { signal, onStatus } = opts
		onStatus?.("Fetching cache metadata & reference tables...")

		const metaPromise: Promise<OpenRS2CacheMeta | null> =
			opts.revision !== undefined
				? Promise.resolve({ game: "oldschool" as const, revision: opts.revision })
				: this.adapter.fetchCacheMeta(signal)
		const xteaPromise = this.adapter.fetchXteaIndex(signal)

		const requiredIndices = [
			IndexType.DAT2.configs,
			IndexType.DAT2.maps,
			IndexType.DAT2.models,
			IndexType.DAT2.sprites,
			IndexType.DAT2.textures
		]
		const optionalIndices = [
			IndexType.DAT2.animations,
			IndexType.DAT2.skeletons,
			IndexType.OSRS.animKeyFrames
		]

		await this.prefetchGroups(
			[...requiredIndices, ...optionalIndices].map((idx) => [CacheIndex.META_INDEX_ID, idx]),
			signal
		)

		const [meta, xteaIndex] = await Promise.all([metaPromise, xteaPromise])

		const indices: (CacheIndex<ApiType.SYNC> | undefined)[] = []
		for (const idx of [...requiredIndices, ...optionalIndices]) {
			if (this.has(CacheIndex.META_INDEX_ID, idx)) {
				try {
					indices[idx] = CacheIndexDat2.fromStore(idx, this)
				} catch {
					// Ignore malformed optional index tables
				}
			}
		}

		for (const idx of requiredIndices) {
			if (!indices[idx]) {
				throw new Error(`Required cache reference table 255/${idx} failed to load`)
			}
		}

		const cacheSystem = new CacheSystem<ApiType.SYNC>(indices)

		onStatus?.("Loading OSRS configs & textures...")
		const configGroups: Array<[number, number]> = [
			[IndexType.DAT2.configs, ConfigType.DAT2.underlays],
			[IndexType.DAT2.configs, ConfigType.DAT2.overlays],
			[IndexType.DAT2.configs, ConfigType.DAT2.locs],
			[IndexType.DAT2.configs, ConfigType.DAT2.npcs],
			[IndexType.DAT2.configs, ConfigType.DAT2.objs],
			[IndexType.DAT2.configs, ConfigType.DAT2.seqs],
			[IndexType.DAT2.configs, ConfigType.DAT2.varbits],
			[IndexType.DAT2.textures, 0]
		]
		await this.prefetchGroups(configGroups, signal)

		// Detect modern map layout (rev >= 237) and simplified texture definitions (rev >= 233)
		const mapIndex = cacheSystem.getIndex(IndexType.DAT2.maps)
		const hasLegacyLumbridge = mapIndex.getArchiveId("m50_50") !== -1
		const hasModernLumbridge = mapIndex.archiveExists((50 << 8) | 50)
		const isModernMaps = (meta?.revision ?? 0) >= 237 || (!hasLegacyLumbridge && hasModernLumbridge)

		const textureIndex = cacheSystem.getIndex(IndexType.DAT2.textures)
		const spriteIndex = cacheSystem.getIndex(IndexType.DAT2.sprites)
		const texArchive = textureIndex.getArchive(0)
		const sampleTexFile = texArchive.files[0]
		const isSimplifiedTextures =
			meta?.revision !== undefined
				? meta.revision >= 233
				: sampleTexFile !== undefined && sampleTexFile.data.length === 7

		const inferredRevision =
			meta?.revision ?? (isModernMaps ? 237 : isSimplifiedTextures ? 233 : 225)

		const cacheInfo: CacheInfo = {
			name: `openrs2-${this.adapter.cacheId}`,
			game: meta?.game ?? "oldschool",
			environment: "live",
			revision: inferredRevision,
			timestamp: meta?.timestamp ?? "",
			size: 0
		}

		// Parse texture definitions and prefetch every referenced idx8 sprite group
		const spriteTextureLoader = SpriteTextureLoader.load(
			textureIndex,
			spriteIndex,
			isSimplifiedTextures
		)
		const spriteRequests: Array<[number, number]> = []
		for (const def of spriteTextureLoader.definitions.values()) {
			for (const spriteId of def.spriteIds) {
				if (spriteIndex.archiveExists(spriteId)) {
					spriteRequests.push([IndexType.DAT2.sprites, spriteId])
				}
			}
		}
		onStatus?.(`Loading ${spriteRequests.length} texture sprites...`)
		await this.prefetchGroups(spriteRequests, signal)

		const factory = new Dat2CacheLoaderFactory(cacheInfo, "dat2", cacheSystem)
		const underlayTypeLoader = factory.getUnderlayTypeLoader()
		const overlayTypeLoader = factory.getOverlayTypeLoader()
		const locTypeLoader = factory.getLocTypeLoader()
		const npcTypeLoader = factory.getNpcTypeLoader()
		const objTypeLoader = factory.getObjTypeLoader()
		const seqTypeLoader = factory.getSeqTypeLoader()
		const basTypeLoader = factory.getBasTypeLoader()
		const varBitTypeLoader = factory.getVarBitTypeLoader()
		const modelLoader = factory.getModelLoader()
		const textureLoader: TextureLoader = spriteTextureLoader

		let seqBaseLoader: SeqBaseLoader | undefined
		let seqFrameLoader: SeqFrameLoader | undefined
		let skeletalSeqLoader: SkeletalSeqLoader | undefined
		if (
			cacheSystem.indexExists(IndexType.DAT2.skeletons) &&
			cacheSystem.indexExists(IndexType.DAT2.animations)
		) {
			seqBaseLoader = factory.getSeqBaseLoader()
			seqFrameLoader = factory.getSeqFrameLoader()
			if (cacheInfo.revision < 229 || cacheSystem.indexExists(IndexType.OSRS.animKeyFrames)) {
				skeletalSeqLoader = factory.getSkeletalSeqLoader()
			}
		}

		const mapFileIndex = isModernMaps
			? new ModernMapFileIndex(mapIndex)
			: new Dat2MapIndex(mapIndex)
		const mapFileLoader = isModernMaps
			? new ModernMapFileLoader(mapIndex, mapFileIndex)
			: new MapFileLoader(mapIndex, mapFileIndex)

		// Map XTEAs by index-5 archiveId (MapFileLoader looks up by locArchiveId)
		const xteasByGroup = new Map<number, number[]>(xteaIndex.byGroup)
		for (const [ms, key] of xteaIndex.byMapSquare) {
			const mx = (ms >> 8) & 0xff
			const my = ms & 0xff
			const locArchiveId = mapFileIndex.getLocArchiveId(mx, my)
			if (locArchiveId !== -1 && !xteasByGroup.has(locArchiveId)) {
				xteasByGroup.set(locArchiveId, key)
			}
		}

		const varManager = new VarManager(varBitTypeLoader)
		const locModelLoader = new LocModelLoader(
			locTypeLoader,
			modelLoader,
			textureLoader,
			seqTypeLoader,
			seqFrameLoader!,
			skeletalSeqLoader
		)
		const npcModelLoader = new NpcModelLoader(
			npcTypeLoader,
			modelLoader,
			textureLoader,
			seqTypeLoader,
			seqFrameLoader!,
			skeletalSeqLoader,
			varManager
		)

		const sceneBuilder = new SceneBuilder(
			cacheInfo,
			mapFileLoader,
			underlayTypeLoader,
			overlayTypeLoader,
			locTypeLoader,
			locModelLoader,
			xteasByGroup
		)

		return {
			cacheInfo,
			cacheSystem,
			factory,
			underlayTypeLoader,
			overlayTypeLoader,
			locTypeLoader,
			npcTypeLoader,
			objTypeLoader,
			seqTypeLoader,
			basTypeLoader,
			varBitTypeLoader,
			textureLoader,
			modelLoader,
			seqBaseLoader,
			seqFrameLoader,
			skeletalSeqLoader,
			mapFileLoader,
			locModelLoader,
			npcModelLoader,
			varManager,
			xteasByGroup,
			sceneBuilder,
			isModernMaps
		}
	}

	/**
	 * Prefetches terrain, locs, and all referenced idx7 models for `(mapX, mapY)` and its
	 * 1-ring neighbors (required for seamless 6-tile terrain height/color blending).
	 */
	async prefetchMapSquare(
		ctx: OpenRS2BootstrapContext,
		mapX: number,
		mapY: number,
		signal?: AbortSignal
	): Promise<boolean> {
		const mapKey = (mapX << 8) | mapY
		if (this.prefetchedMaps.has(mapKey)) {
			return ctx.mapFileLoader.mapFileIndex.getTerrainArchiveId(mapX, mapY) !== -1
		}

		const centerTerrainId = ctx.mapFileLoader.mapFileIndex.getTerrainArchiveId(mapX, mapY)
		if (centerTerrainId === -1) {
			return false
		}

		// 1. Prefetch 3x3 ring of terrain & loc archives from idx5
		const mapRequests: Array<[number, number]> = []
		for (let dx = -1; dx <= 1; dx++) {
			for (let dy = -1; dy <= 1; dy++) {
				const mx = mapX + dx
				const my = mapY + dy
				if (mx < 0 || my < 0) continue
				const terrainId = ctx.mapFileLoader.mapFileIndex.getTerrainArchiveId(mx, my)
				const locId = ctx.mapFileLoader.mapFileIndex.getLocArchiveId(mx, my)
				if (terrainId !== -1) mapRequests.push([IndexType.DAT2.maps, terrainId])
				if (locId !== -1) mapRequests.push([IndexType.DAT2.maps, locId])
			}
		}
		await this.prefetchGroups(mapRequests, signal)
		if (signal?.aborted) {
			throw new DOMException("Aborted", "AbortError")
		}
		if (!this.has(IndexType.DAT2.maps, centerTerrainId)) {
			if (this.missing.has(groupKey(IndexType.DAT2.maps, centerTerrainId))) {
				return false
			}
			throw new Error(`Failed to fetch terrain archive for map (${mapX}, ${mapY})`)
		}

		// 2. Fast binary scan of decoded loc data: full center square + 6-tile border strip of neighbors
		const locIds = new Set<number>()
		for (let dx = -1; dx <= 1; dx++) {
			for (let dy = -1; dy <= 1; dy++) {
				const mx = mapX + dx
				const my = mapY + dy
				if (mx < 0 || my < 0) continue
				const locData = ctx.mapFileLoader.getLocData(mx, my, ctx.xteasByGroup)
				if (!locData) continue
				if (dx === 0 && dy === 0) {
					scanLocIds(locData, locIds)
				} else {
					const minX = dx === -1 ? 64 - BORDER_LOC_MARGIN : 0
					const maxX = dx === 1 ? BORDER_LOC_MARGIN : 63
					const minY = dy === -1 ? 64 - BORDER_LOC_MARGIN : 0
					const maxY = dy === 1 ? BORDER_LOC_MARGIN : 63
					scanLocIds(locData, locIds, [minX, maxX, minY, maxY])
				}
			}
		}

		// 3. Collect all model IDs (idx7) referenced by those LocTypes (including varbit transforms)
		const modelIndex = ctx.cacheSystem.getIndex(IndexType.DAT2.models)
		const modelRequests: Array<[number, number]> = []
		const visitedLocIds = new Set<number>()

		const collectLocModels = (id: number) => {
			if (visitedLocIds.has(id)) return
			visitedLocIds.add(id)
			let locType: LocType
			try {
				locType = ctx.locTypeLoader.load(id)
			} catch {
				return
			}
			if (locType.models) {
				for (const group of locType.models) {
					if (!group) continue
					for (const modelId of group) {
						if (modelId >= 0 && modelIndex.archiveExists(modelId)) {
							modelRequests.push([IndexType.DAT2.models, modelId])
						}
					}
				}
			}
			if (locType.transforms) {
				const transformed = locType.transform(ctx.varManager, ctx.locTypeLoader)
				if (transformed && transformed.id !== id) {
					collectLocModels(transformed.id)
				}
			}
		}

		for (const id of locIds) {
			collectLocModels(id)
		}

		await this.prefetchGroups(modelRequests, signal)
		if (signal?.aborted) {
			throw new DOMException("Aborted", "AbortError")
		}
		// Only mark the square fully prefetched when the center terrain and all requested models
		// either loaded or were confirmed 404 (not transiently failed).
		let hadTransientFailure = false
		for (const [idx, grp] of modelRequests) {
			if (!this.has(idx, grp) && !this.missing.has(groupKey(idx, grp))) {
				hadTransientFailure = true
				break
			}
		}
		if (!hadTransientFailure) {
			this.prefetchedMaps.add(mapKey)
		}
		return true
	}

	/**
	 * Prefetches all idx7 model groups and animation archives (idx0 animations, idx1 skeletons,
	 * and idx22 skeletal keyframes) referenced by `npcIds` (including varbit/varp morph transforms).
	 * Animation prefetch failures are isolated so NPCs always fall back cleanly to static frame 0.
	 */
	async prefetchNpcModels(
		ctx: OpenRS2BootstrapContext,
		npcIds: Iterable<number>,
		signal?: AbortSignal
	): Promise<void> {
		const modelIndex = ctx.cacheSystem.getIndex(IndexType.DAT2.models)
		const modelRequests: Array<[number, number]> = []
		const seqIds = new Set<number>()
		const visitedNpcIds = new Set<number>()

		const collectNpcResources = (id: number) => {
			if (visitedNpcIds.has(id)) return
			visitedNpcIds.add(id)
			let npcType: NpcType
			try {
				npcType = ctx.npcTypeLoader.load(id)
			} catch {
				return
			}
			if (npcType.modelIds) {
				for (const modelId of npcType.modelIds) {
					if (modelId >= 0 && modelIndex.archiveExists(modelId)) {
						modelRequests.push([IndexType.DAT2.models, modelId])
					}
				}
			}
			try {
				const idleSeqId =
					typeof npcType.getIdleSeqId === "function" && ctx.basTypeLoader
						? npcType.getIdleSeqId(ctx.basTypeLoader)
						: npcType.idleSeqId
				const walkSeqId =
					typeof npcType.getWalkSeqId === "function" && ctx.basTypeLoader
						? npcType.getWalkSeqId(ctx.basTypeLoader)
						: npcType.walkSeqId
				if (typeof idleSeqId === "number" && idleSeqId >= 0) seqIds.add(idleSeqId)
				if (typeof walkSeqId === "number" && walkSeqId >= 0) seqIds.add(walkSeqId)
			} catch {
				if (typeof npcType.idleSeqId === "number" && npcType.idleSeqId >= 0) {
					seqIds.add(npcType.idleSeqId)
				}
				if (typeof npcType.walkSeqId === "number" && npcType.walkSeqId >= 0) {
					seqIds.add(npcType.walkSeqId)
				}
			}
			if (npcType.transforms) {
				const transformed = npcType.transform(ctx.varManager, ctx.npcTypeLoader)
				if (transformed && transformed.id !== id) {
					collectNpcResources(transformed.id)
				} else if (!transformed) {
					const fallbackId = npcType.transforms.find((t) => t >= 0 && t !== id)
					if (fallbackId !== undefined) {
						collectNpcResources(fallbackId)
					}
				}
			}
		}

		for (const id of npcIds) {
			collectNpcResources(id)
		}

		const animRequests: Array<[number, number]> = []
		const classicFrameMapIds = new Set<number>()
		const skeletalRefs: Array<{ archiveId: number; fileId: number }> = []
		let animIndex: CacheIndex<ApiType.SYNC> | undefined
		let skeletonIndex: CacheIndex<ApiType.SYNC> | undefined
		let skeletalIndex: CacheIndex<ApiType.SYNC> | undefined
		let skeletalIndexId: number = IndexType.DAT2.animations

		if (seqIds.size > 0 && ctx.seqTypeLoader && typeof ctx.cacheSystem.indexExists === "function") {
			try {
				if (ctx.cacheSystem.indexExists(IndexType.DAT2.animations)) {
					animIndex = ctx.cacheSystem.getIndex(IndexType.DAT2.animations)
				}
				if (ctx.cacheSystem.indexExists(IndexType.DAT2.skeletons)) {
					skeletonIndex = ctx.cacheSystem.getIndex(IndexType.DAT2.skeletons)
				}
				const useAnimKeyFrames =
					ctx.cacheInfo?.game === "oldschool" && ctx.cacheInfo.revision >= 229
				skeletalIndexId = useAnimKeyFrames
					? IndexType.OSRS.animKeyFrames
					: IndexType.DAT2.animations
				if (ctx.cacheSystem.indexExists(skeletalIndexId)) {
					skeletalIndex = ctx.cacheSystem.getIndex(skeletalIndexId)
				}

				for (const seqId of seqIds) {
					try {
						const seqType = ctx.seqTypeLoader.load(seqId)
						if (!seqType) continue
						if (typeof seqType.isSkeletalSeq === "function" && seqType.isSkeletalSeq()) {
							const archiveId = seqType.skeletalId >> 16
							const fileId = seqType.skeletalId & 0xffff
							if (skeletalIndex && archiveId >= 0 && skeletalIndex.archiveExists(archiveId)) {
								animRequests.push([skeletalIndexId, archiveId])
								const scanKey = `s:${skeletalIndexId}:${archiveId}:${fileId}`
								if (!this.prefetchedAnimSkeletons.has(scanKey)) {
									skeletalRefs.push({ archiveId, fileId })
								}
							}
						} else if (Array.isArray(seqType.frameIds)) {
							for (const frameId of seqType.frameIds) {
								const frameMapId = frameId >> 16
								if (animIndex && frameMapId >= 0 && animIndex.archiveExists(frameMapId)) {
									animRequests.push([IndexType.DAT2.animations, frameMapId])
									const scanKey = `c:${frameMapId}`
									if (!this.prefetchedAnimSkeletons.has(scanKey)) {
										classicFrameMapIds.add(frameMapId)
									}
								}
							}
						}
					} catch {
						// Ignore malformed or unsupported seq definitions
					}
				}
			} catch {
				// Ignore missing animation indices; static models still prefetch
			}
		}

		const batch1 = animRequests.length > 0 ? [...modelRequests, ...animRequests] : modelRequests
		if (batch1.length > 0) {
			await this.prefetchGroups(batch1, signal)
		}

		if (skeletonIndex && (classicFrameMapIds.size > 0 || skeletalRefs.length > 0)) {
			try {
				const skeletonRequests: Array<[number, number]> = []
				const isRs2Rev610 = ctx.cacheInfo?.game === "runescape" && ctx.cacheInfo.revision >= 610

				if (animIndex) {
					for (const frameMapId of classicFrameMapIds) {
						if (!this.has(IndexType.DAT2.animations, frameMapId)) continue
						try {
							const archive = animIndex.getArchive(frameMapId)
							for (const file of archive.files) {
								const buf = new ByteBuffer(file.data)
								if (isRs2Rev610) {
									if (buf.remaining < 3) continue
									buf.readUnsignedByte()
								}
								if (buf.remaining < 2) continue
								const baseId = buf.readUnsignedShort()
								if (baseId >= 0 && skeletonIndex.archiveExists(baseId)) {
									skeletonRequests.push([IndexType.DAT2.skeletons, baseId])
								}
							}
							this.prefetchedAnimSkeletons.add(`c:${frameMapId}`)
						} catch {
							// Ignore corrupt animation archive
						}
					}
				}

				if (skeletalIndex) {
					for (const { archiveId, fileId } of skeletalRefs) {
						if (!this.has(skeletalIndexId, archiveId)) continue
						try {
							const archive = skeletalIndex.getArchive(archiveId)
							const file = archive.getFile(fileId)
							if (file && file.data.length >= 3) {
								const buf = new ByteBuffer(file.data)
								buf.readUnsignedByte() // version
								const baseId = buf.readUnsignedShort()
								if (baseId >= 0 && skeletonIndex.archiveExists(baseId)) {
									skeletonRequests.push([IndexType.DAT2.skeletons, baseId])
								}
							}
							this.prefetchedAnimSkeletons.add(`s:${skeletalIndexId}:${archiveId}:${fileId}`)
						} catch {
							// Ignore corrupt skeletal archive
						}
					}
				}

				if (skeletonRequests.length > 0) {
					await this.prefetchGroups(skeletonRequests, signal)
				}
			} catch {
				// Gracefully fall back to static frame 0 if skeleton prefetch fails
			}
		}
	}
}

export function scanLocIds(
	data: Int8Array,
	out: Set<number>,
	bounds?: [minX: number, maxX: number, minY: number, maxY: number]
): void {
	const buffer = new ByteBuffer(data)
	let id = -1
	let idDelta: number
	while (buffer.remaining > 0 && (idDelta = buffer.readSmart3()) !== 0) {
		id += idDelta
		let pos = 0
		let posDelta: number
		let matched = !bounds
		while (buffer.remaining > 0 && (posDelta = buffer.readUnsignedSmart()) !== 0) {
			pos += posDelta - 1
			if (buffer.remaining > 0) buffer.readUnsignedByte()
			if (bounds && !matched) {
				const localX = (pos >> 6) & 0x3f
				const localY = pos & 0x3f
				if (
					localX >= bounds[0] &&
					localX <= bounds[1] &&
					localY >= bounds[2] &&
					localY <= bounds[3]
				) {
					matched = true
				}
			}
		}
		if (matched) {
			out.add(id)
		}
	}
}

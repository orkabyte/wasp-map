/// <reference lib="webworker" />

import {
	OpenRS2CacheAdapter,
	OpenRS2CacheStore,
	type OpenRS2BootstrapContext
} from "../cache/openrs2-adapter"
import {
	collectSdMapTransferables,
	type MapWorkerBuildRequest,
	type MapWorkerInitRequest,
	type MapWorkerRequest,
	type MapWorkerResponse
} from "./map-worker-protocol"
import { SdMapBuilder } from "./mapviewer/webgl/loader/SdMapBuilder"
import { IndexType } from "./rs/cache/IndexType"

const ANIM_INDEX_IDS = [
	IndexType.DAT2.animations,
	IndexType.DAT2.skeletons,
	IndexType.OSRS.animKeyFrames
] as const

let cacheStore: OpenRS2CacheStore | null = null
let ctx: OpenRS2BootstrapContext | null = null
let activeCacheKey = ""
const mapBuilder = new SdMapBuilder()
const sentAnimKeys = new Set<string>()
const canceledIds = new Set<number>()

function post(msg: MapWorkerResponse, transfer: Transferable[] = []): void {
	;(self as unknown as DedicatedWorkerGlobalScope).postMessage(msg, transfer)
}

async function handleInit(req: MapWorkerInitRequest): Promise<void> {
	const key = `${req.cacheId}|${req.localBaseUrl ?? ""}|${req.revision ?? ""}`
	if (ctx && cacheStore && key === activeCacheKey) {
		post({ type: "init-ok", id: req.id })
		return
	}

	const adapter = new OpenRS2CacheAdapter(req.cacheId, {
		localBaseUrl: req.localBaseUrl
	})
	const store = new OpenRS2CacheStore(adapter)
	const bootstrap = await store.initBootstrap({ revision: req.revision })

	cacheStore = store
	ctx = bootstrap
	activeCacheKey = key
	sentAnimKeys.clear()

	post({ type: "init-ok", id: req.id })
}

async function handleBuild(req: MapWorkerBuildRequest): Promise<void> {
	if (canceledIds.delete(req.id)) {
		post({ type: "build-ok", id: req.id, status: "canceled", exists: false })
		return
	}
	if (!ctx || !cacheStore) {
		post({ type: "error", id: req.id, message: "Map worker not initialized" })
		return
	}

	let exists = false
	try {
		exists = await cacheStore.prefetchMapSquare(ctx, req.mapX, req.mapY)
	} catch (err) {
		if (canceledIds.delete(req.id)) {
			post({ type: "build-ok", id: req.id, status: "canceled", exists: false })
			return
		}
		post({
			type: "build-ok",
			id: req.id,
			status: "failed",
			exists: false,
			message: err instanceof Error ? err.message : String(err)
		})
		return
	}

	if (canceledIds.delete(req.id)) {
		post({ type: "build-ok", id: req.id, status: "canceled", exists: false })
		return
	}
	if (!exists) {
		post({ type: "build-ok", id: req.id, status: "missing", exists: false })
		return
	}

	if (req.npcSpawns.length > 0) {
		const uniqueNpcIds = new Set<number>()
		for (const s of req.npcSpawns) uniqueNpcIds.add(s.id)
		await cacheStore.prefetchNpcModels(ctx, uniqueNpcIds)
		if (canceledIds.delete(req.id)) {
			post({ type: "build-ok", id: req.id, status: "canceled", exists: false })
			return
		}
	}

	const loadedTexSet = new Set<number>(req.loadedTextureIds)
	const mapData = mapBuilder.build(ctx, {
		mapX: req.mapX,
		mapY: req.mapY,
		maxLevel: req.maxLevel,
		smoothTerrain: req.smoothTerrain,
		minimizeDrawCalls: req.minimizeDrawCalls,
		loadedTextureIds: loadedTexSet,
		npcSpawns: req.npcSpawns
	})

	if (canceledIds.delete(req.id)) {
		post({ type: "build-ok", id: req.id, status: "canceled", exists: false })
		return
	}

	// Forward any newly prefetched animation/skeleton archives so main thread seqFrameLoader
	// can tick live NPCs without hitting Cache Storage or the network.
	const animGroups = cacheStore.collectGroups(ANIM_INDEX_IDS, sentAnimKeys)
	const transferables = collectSdMapTransferables(mapData, animGroups)
	post(
		{ type: "build-ok", id: req.id, status: "built", exists: true, mapData, animGroups },
		transferables
	)
}

self.addEventListener("message", (ev: MessageEvent<MapWorkerRequest>) => {
	const req = ev.data
	if (!req) return

	if (req.type === "cancel") {
		canceledIds.add(req.id)
		return
	}

	if (req.type === "init") {
		void handleInit(req).catch((err) => {
			post({
				type: "error",
				id: req.id,
				message: err instanceof Error ? err.message : String(err)
			})
		})
		return
	}

	if (req.type === "build") {
		void handleBuild(req).catch((err) => {
			post({
				type: "error",
				id: req.id,
				message: err instanceof Error ? err.message : String(err)
			})
		})
	}
})

import type { NpcSpawnPoint } from "./mapviewer/webgl/loader/SdMapBuilder"
import type { SdMapData } from "./mapviewer/webgl/loader/SdMapData"

export interface WorkerAnimGroup {
	indexId: number
	archiveId: number
	bytes: Int8Array
}

export interface MapWorkerInitRequest {
	type: "init"
	id: number
	cacheId: string
	localBaseUrl: string | null
	revision?: number
}

export interface MapWorkerBuildRequest {
	type: "build"
	id: number
	mapX: number
	mapY: number
	maxLevel: number
	smoothTerrain: boolean
	minimizeDrawCalls: boolean
	loadedTextureIds: number[]
	npcSpawns: NpcSpawnPoint[]
}

export interface MapWorkerCancelRequest {
	type: "cancel"
	id: number
}

export type MapWorkerRequest =
	| MapWorkerInitRequest
	| MapWorkerBuildRequest
	| MapWorkerCancelRequest

export interface MapWorkerInitResponse {
	type: "init-ok"
	id: number
}

export type WorkerBuildStatus = "built" | "missing" | "canceled" | "failed"

export interface MapWorkerBuildResponse {
	type: "build-ok"
	id: number
	status: WorkerBuildStatus
	exists: boolean
	mapData?: SdMapData
	animGroups?: WorkerAnimGroup[]
	message?: string
}

export interface MapWorkerErrorResponse {
	type: "error"
	id: number
	message: string
}

export type MapWorkerResponse =
	| MapWorkerInitResponse
	| MapWorkerBuildResponse
	| MapWorkerErrorResponse

/**
 * Collects unique transferable `ArrayBuffer`s from a built `SdMapData` and optional
 * animation archive payload so Worker -> Main Thread handoff is zero-copy.
 */
export function collectSdMapTransferables(
	mapData: SdMapData | undefined,
	animGroups?: WorkerAnimGroup[]
): Transferable[] {
	const seen = new Set<ArrayBuffer>()
	const addBuf = (view: ArrayBufferView | undefined) => {
		if (!view) return
		const buf = view.buffer
		if (buf instanceof ArrayBuffer && buf.byteLength > 0) {
			seen.add(buf)
		}
	}

	if (mapData) {
		addBuf(mapData.vertices)
		addBuf(mapData.indices)
		addBuf(mapData.modelTextureData)
		addBuf(mapData.modelTextureDataAlpha)
		addBuf(mapData.modelTextureDataLod)
		addBuf(mapData.modelTextureDataLodAlpha)
		addBuf(mapData.modelTextureDataInteract)
		addBuf(mapData.modelTextureDataInteractAlpha)
		addBuf(mapData.modelTextureDataInteractLod)
		addBuf(mapData.modelTextureDataInteractLodAlpha)
		addBuf(mapData.heightMapTextureData)

		for (const levelArr of mapData.tileRenderFlags) {
			for (const row of levelArr) {
				addBuf(row)
			}
		}
		for (const col of mapData.collisionDatas) {
			addBuf(col.flags)
		}
		for (const pixels of mapData.loadedTextures.values()) {
			addBuf(pixels)
		}
	}

	if (animGroups) {
		for (const grp of animGroups) {
			addBuf(grp.bytes)
		}
	}

	return Array.from(seen)
}

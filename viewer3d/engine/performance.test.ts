import { describe, expect, test } from "bun:test"
import { OpenRS2CacheAdapter, OpenRS2CacheStore } from "../cache/openrs2-adapter"
import { OverlayRenderer } from "../overlays"
import { packInteractRg32f, unpackInteractRg32f } from "./facade"
import { collectSdMapTransferables, type WorkerAnimGroup } from "./map-worker-protocol"
import { InteractType } from "./mapviewer/webgl/InteractType"
import type { SdMapData } from "./mapviewer/webgl/loader/SdMapData"

describe("RG32F interact channel packing", () => {
	test("round-trips loc and NPC IDs (including 17-bit IDs) through Float32Array losslessly", () => {
		const cases: Array<[number, number, number]> = [
			[0, InteractType.LOC, (50 << 8) | 50],
			[3010, InteractType.NPC, (50 << 8) | 53],
			[65535, InteractType.LOC, (51 << 8) | 52],
			[131071, InteractType.LOC, (99 << 8) | 199]
		]

		const f32 = new Float32Array(2)
		for (const [id, type, mapId] of cases) {
			const [r, g] = packInteractRg32f(id, type, mapId)
			f32[0] = r
			f32[1] = g
			const decoded = unpackInteractRg32f(f32[0], f32[1])
			expect(decoded).toEqual({
				interactId: id,
				interactType: type,
				mapId
			})
		}
	})

	test("returns null for non-interactive pixels", () => {
		const [r, g] = packInteractRg32f(1234, InteractType.NONE, (50 << 8) | 50)
		expect(r).toBe(0)
		expect(unpackInteractRg32f(r, g)).toBeNull()
	})
})

describe("collectSdMapTransferables", () => {
	test("collects all unique ArrayBuffers without duplicates across shared views", () => {
		const sharedBuf = new ArrayBuffer(32)
		const mapData: SdMapData = {
			mapX: 50,
			mapY: 50,
			cacheName: "test",
			maxLevel: 0,
			loadObjs: false,
			loadNpcs: true,
			smoothTerrain: false,
			borderSize: 6,
			tileRenderFlags: [[new Uint8Array(4)]],
			collisionDatas: [{ sizeX: 2, sizeY: 2, flags: new Int32Array(4) }],
			vertices: new Uint8Array(sharedBuf, 0, 16),
			indices: new Int32Array(sharedBuf, 16, 4),
			modelTextureData: new Uint16Array(4),
			modelTextureDataAlpha: new Uint16Array(4),
			modelTextureDataLod: new Uint16Array(4),
			modelTextureDataLodAlpha: new Uint16Array(4),
			modelTextureDataInteract: new Uint16Array(4),
			modelTextureDataInteractAlpha: new Uint16Array(4),
			modelTextureDataInteractLod: new Uint16Array(4),
			modelTextureDataInteractLodAlpha: new Uint16Array(4),
			heightMapTextureData: new Int16Array(4),
			drawRanges: [],
			drawRangesAlpha: [],
			drawRangesLod: [],
			drawRangesLodAlpha: [],
			drawRangesInteract: [],
			drawRangesInteractAlpha: [],
			drawRangesInteractLod: [],
			drawRangesInteractLodAlpha: [],
			locsAnimated: [],
			npcs: [],
			loadedTextures: new Map([[1, new Int32Array(4)]])
		}
		const animGroups: WorkerAnimGroup[] = [
			{ indexId: 0, archiveId: 42, bytes: new Int8Array([1, 2, 3, 4]) }
		]

		const transfers = collectSdMapTransferables(mapData, animGroups)
		// 1 sharedBuf + 8 modelTextureData + 1 heightMap + 1 tileRenderFlags + 1 collision + 1 loadedTex + 1 animGroup = 14
		expect(transfers.length).toBe(14)
		expect(new Set(transfers).size).toBe(transfers.length)
	})
})

describe("OpenRS2CacheStore.collectGroups", () => {
	test("exports matching index groups once and clones bytes safely", () => {
		const adapter = new OpenRS2CacheAdapter("2807", { useCacheStorage: false })
		const store = new OpenRS2CacheStore(adapter)
		store.set(0, 10, new Int8Array([7, 8, 9]))
		store.set(1, 20, new Int8Array([1, 2]))
		store.set(7, 30, new Int8Array([99]))

		const sent = new Set<string>()
		const first = store.collectGroups([0, 1], sent)
		expect(first.length).toBe(2)

		// Mutating cloned bytes must not corrupt the cache store
		const animEntry = first.find((g) => g.indexId === 0 && g.archiveId === 10)!
		animEntry.bytes[0] = 42
		expect(store.read(0, 10)[0]).toBe(7)

		// Second collection skips already-sent keys
		const second = store.collectGroups([0, 1], sent)
		expect(second.length).toBe(0)

		// Adding a new archive exports only the delta
		store.set(0, 11, new Int8Array([5]))
		const third = store.collectGroups([0, 1], sent)
		expect(third.length).toBe(1)
		expect(third[0].archiveId).toBe(11)
	})
})

describe("OverlayRenderer.hasContent", () => {
	test("returns false when idle and true when any overlay layer is active", () => {
		const renderer = new OverlayRenderer()
		expect(renderer.hasContent()).toBe(false)

		renderer.setHoverTile({ gx: 3222, gy: 3218, plane: 0 })
		expect(renderer.hasContent()).toBe(true)

		renderer.setHoverTile(null)
		expect(renderer.hasContent()).toBe(false)

		renderer.setWalkerOverlay({ visible: true })
		expect(renderer.hasContent()).toBe(true)

		renderer.setWalkerOverlay({ visible: false })
		expect(renderer.hasContent()).toBe(false)

		renderer.setCollisionOverlay({ showCollision: true })
		expect(renderer.hasContent()).toBe(true)
	})
})

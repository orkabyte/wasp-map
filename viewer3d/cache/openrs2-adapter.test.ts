import { describe, expect, test } from "bun:test"
import {
	ARCHIVE_BASE,
	CACHE_STORAGE_NAME,
	DEFAULT_MAX_CONCURRENCY,
	OpenRS2CacheAdapter,
	OpenRS2CacheStore,
	type OpenRS2BootstrapContext,
	openrs2CacheMetaUrl,
	openrs2GroupUrl,
	openrs2KeysUrl,
	parseXteaEntries,
	scanLocIds
} from "./openrs2-adapter"

describe("openrs2-adapter", () => {
	test("formats OpenRS2 group, keys, and metadata URLs for a cache id", () => {
		expect(ARCHIVE_BASE).toBe("https://archive.openrs2.org")
		expect(CACHE_STORAGE_NAME).toBe("orka-3d-cache-v1")
		expect(openrs2GroupUrl("2807", 5, 1234)).toBe(
			"https://archive.openrs2.org/caches/runescape/2807/archives/5/groups/1234.dat"
		)
		expect(openrs2KeysUrl("2807")).toBe(
			"https://archive.openrs2.org/caches/runescape/2807/keys.json"
		)
		expect(openrs2CacheMetaUrl("2807")).toBe(
			"https://archive.openrs2.org/caches/runescape/2807.json"
		)
	})

	test("parses OpenRS2 XTEA array format into both mapsquare and group maps", () => {
		const raw = [
			{ archive: 5, group: 900, mapsquare: 12850, key: [1, 2, 3, 4] },
			{ archive: 5, group: 901, mapsquare: 12851, key: [0, 0, 0, 0] },
			{ archive: 5, group: 902, mapsquare: 12852, key: [10, -20, 30, -40] }
		]
		const parsed = parseXteaEntries(raw)
		expect(parsed.byMapSquare.get(12850)).toEqual([1, 2, 3, 4])
		expect(parsed.byGroup.get(900)).toEqual([1, 2, 3, 4])
		expect(parsed.byMapSquare.get(12852)).toEqual([10, -20, 30, -40])
		expect(parsed.byGroup.get(902)).toEqual([10, -20, 30, -40])
	})

	test("parses flat record XTEA format gracefully", () => {
		const raw = { "12850": [5, 6, 7, 8] }
		const parsed = parseXteaEntries(raw)
		expect(parsed.byMapSquare.get(12850)).toEqual([5, 6, 7, 8])
		expect(parsed.byGroup.get(12850)).toEqual([5, 6, 7, 8])
	})

	test("enforces privacy fetch options (no-referrer and omit credentials) on all requests", async () => {
		const calls: Array<{ url: string; init?: RequestInit }> = []
		const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input)
			calls.push({ url, init })
			if (url.endsWith("keys.json")) {
				return new Response(JSON.stringify([{ group: 1, mapsquare: 12850, key: [1, 2, 3, 4] }]), {
					status: 200
				})
			}
			if (url.endsWith(".json")) {
				return new Response(JSON.stringify({ game: "oldschool", builds: [{ major: 237 }] }), {
					status: 200
				})
			}
			return new Response(new Uint8Array([1, 2, 3]), { status: 200 })
		}

		const adapter = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as typeof fetch,
			useCacheStorage: false
		})

		await adapter.fetchGroup(5, 10)
		await adapter.fetchXteas()
		await adapter.fetchCacheMeta()

		expect(calls.length).toBe(3)
		for (const c of calls) {
			expect(c.init?.referrerPolicy).toBe("no-referrer")
			expect(c.init?.credentials).toBe("omit")
		}
	})

	test("deduplicates concurrent requests for the same group and honors maxConcurrency", async () => {
		let active = 0
		let maxActive = 0
		let totalNetworkCalls = 0

		const mockFetch = async (input: string | URL | Request) => {
			totalNetworkCalls++
			active++
			if (active > maxActive) maxActive = active
			await new Promise((r) => setTimeout(r, 15))
			active--
			const url = String(input)
			const match = url.match(/groups\/(\d+)\.dat$/)
			const id = match ? Number(match[1]) : 0
			return new Response(new Uint8Array([id & 0xff, (id >> 8) & 0xff]), { status: 200 })
		}

		const adapter = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as typeof fetch,
			useCacheStorage: false,
			maxConcurrency: 2
		})

		const [a, b, c, d, e] = await Promise.all([
			adapter.fetchGroup(7, 100),
			adapter.fetchGroup(7, 100),
			adapter.fetchGroup(7, 101),
			adapter.fetchGroup(7, 102),
			adapter.fetchGroup(7, 103)
		])

		expect(totalNetworkCalls).toBe(4)
		expect(maxActive).toBeLessThanOrEqual(2)
		expect(a).toEqual(new Uint8Array([100, 0]))
		expect(b).toEqual(new Uint8Array([100, 0]))
		expect(c).toEqual(new Uint8Array([101, 0]))
		expect(d).toEqual(new Uint8Array([102, 0]))
		expect(e).toEqual(new Uint8Array([103, 0]))
	})

	test("uses localBaseUrl first and falls back to OpenRS2 remote on 404", async () => {
		const requestedUrls: string[] = []
		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input)
			requestedUrls.push(url)
			if (url.startsWith("/caches/2807/")) {
				return new Response(null, { status: 404 })
			}
			return new Response(new Uint8Array([9, 8, 7]), { status: 200 })
		}

		const adapter = new OpenRS2CacheAdapter("2807", {
			localBaseUrl: "/caches/2807",
			fetchImpl: mockFetch as typeof fetch,
			useCacheStorage: false
		})

		const data = await adapter.fetchGroup(2, 6)
		expect(data).toEqual(new Uint8Array([9, 8, 7]))
		expect(requestedUrls).toEqual([
			"/caches/2807/archives/2/groups/6.dat",
			"https://archive.openrs2.org/caches/runescape/2807/archives/2/groups/6.dat"
		])
	})

	test("reads and writes through Cache Storage when available", async () => {
		const store = new Map<string, Uint8Array>()
		let networkCalls = 0

		const fakeStorage = {
			async match(key: string) {
				const bytes = store.get(key)
				return bytes ? new Response(new Uint8Array(bytes), { status: 200 }) : undefined
			},
			async put(key: string, res: Response) {
				store.set(key, new Uint8Array(await res.arrayBuffer()))
			}
		} as unknown as Cache

		const mockFetch = async () => {
			networkCalls++
			return new Response(new Uint8Array([42, 43]), { status: 200 })
		}

		const adapter1 = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as unknown as typeof fetch,
			storageOverride: fakeStorage
		})
		const first = await adapter1.fetchGroup(9, 0)
		expect(first).toEqual(new Uint8Array([42, 43]))
		expect(networkCalls).toBe(1)

		// Second adapter instance hits Cache Storage with zero network calls
		const adapter2 = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as unknown as typeof fetch,
			storageOverride: fakeStorage
		})
		const second = await adapter2.fetchGroup(9, 0)
		expect(second).toEqual(new Uint8Array([42, 43]))
		expect(networkCalls).toBe(1)
	})

	test("OpenRS2CacheStore serves prefetched groups synchronously in O(1)", async () => {
		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input)
			if (url.endsWith("groups/404.dat")) return new Response(null, { status: 404 })
			return new Response(new Uint8Array([0, 0, 0, 0, 1, 77]), { status: 200 })
		}

		const adapter = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as typeof fetch,
			useCacheStorage: false
		})
		const cacheStore = new OpenRS2CacheStore(adapter)

		expect(() => cacheStore.read(7, 50)).toThrow()
		await cacheStore.prefetchGroups([
			[7, 50],
			[7, 404]
		])
		expect(cacheStore.has(7, 50)).toBe(true)
		expect(cacheStore.has(7, 404)).toBe(false)
		expect(cacheStore.read(7, 50)).toEqual(new Int8Array([0, 0, 0, 0, 1, 77]))
	})

	test("uses high default maxConcurrency (36) for HTTP/2 multiplexed fetching", () => {
		expect(DEFAULT_MAX_CONCURRENCY).toBe(36)
	})

	test("scanLocIds filters loc placements by tile bounding box", () => {
		// Encode 3 locs in OSRS binary loc format:
		// Loc 10 at (localX=2, localY=3, plane=0) -> pos = (2 << 6) | 3 = 131
		// Loc 20 at (localX=30, localY=30, plane=0) -> pos = (30 << 6) | 30 = 1950
		// Loc 30 at (localX=60, localY=61, plane=1) -> pos = (1 << 12) | (60 << 6) | 61 = 7997
		const bytes: number[] = []
		const writeSmart = (v: number) => {
			if (v < 128) {
				bytes.push(v)
			} else {
				const enc = v + 0x8000
				bytes.push((enc >> 8) & 0xff, enc & 0xff)
			}
		}
		const addLoc = (idDelta: number, pos: number) => {
			writeSmart(idDelta)
			writeSmart(pos + 1)
			bytes.push((10 << 2) | 0) // attributes
			writeSmart(0) // end positions
		}

		addLoc(11, (2 << 6) | 3) // id = -1 + 11 = 10
		addLoc(10, (30 << 6) | 30) // id = 20
		addLoc(10, (1 << 12) | (60 << 6) | 61) // id = 30
		writeSmart(0) // end locs

		const data = new Int8Array(bytes)

		const allIds = new Set<number>()
		scanLocIds(data, allIds)
		expect(Array.from(allIds).sort((a, b) => a - b)).toEqual([10, 20, 30])

		const westBorder = new Set<number>()
		scanLocIds(data, westBorder, [0, 6, 0, 63])
		expect(Array.from(westBorder)).toEqual([10])

		const eastBorder = new Set<number>()
		scanLocIds(data, eastBorder, [58, 63, 58, 63])
		expect(Array.from(eastBorder)).toEqual([30])
	})

	test("prefetchNpcModels collects direct modelIds and morphed transform models into idx7", async () => {
		const requested: string[] = []
		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input)
			requested.push(url)
			return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
		}

		const adapter = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as typeof fetch,
			useCacheStorage: false
		})
		const cacheStore = new OpenRS2CacheStore(adapter)

		interface FakeNpc {
			id: number
			modelIds?: number[]
			transforms?: number[]
			transform: () => FakeNpc | undefined
		}
		const fakeNpcs: Map<number, FakeNpc> = new Map<number, FakeNpc>([
			[100, { id: 100, modelIds: [5001, 5002], transform: () => undefined }],
			[
				200,
				{ id: 200, transforms: [201, -1], transform: (): FakeNpc | undefined => fakeNpcs.get(201) }
			],
			[201, { id: 201, modelIds: [5003], transform: () => undefined }]
		])

		const fakeCtx = {
			cacheSystem: {
				getIndex: () => ({ archiveExists: (id: number) => id >= 5000 })
			},
			npcTypeLoader: {
				load: (id: number) => fakeNpcs.get(id)!
			},
			varManager: {}
		} as unknown as OpenRS2BootstrapContext

		await cacheStore.prefetchNpcModels(fakeCtx, [100, 200])
		expect(cacheStore.has(7, 5001)).toBe(true)
		expect(cacheStore.has(7, 5002)).toBe(true)
		expect(cacheStore.has(7, 5003)).toBe(true)
		expect(requested.length).toBe(3)
	})

	test("prefetchNpcModels also prefetches classic and skeletal animation frames and skeletons", async () => {
		const requested: string[] = []
		const mockFetch = async (input: string | URL | Request) => {
			const url = String(input)
			requested.push(url)
			return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
		}

		const adapter = new OpenRS2CacheAdapter("2807", {
			fetchImpl: mockFetch as typeof fetch,
			useCacheStorage: false
		})
		const cacheStore = new OpenRS2CacheStore(adapter)

		// Classic anim archive 12 contains a file referencing baseId = 0x0102 (258)
		const classicAnimArchive = {
			files: [{ id: 0, data: new Int8Array([0x01, 0x02, 0x00]) }]
		}
		// Skeletal anim archive 45 file 3 contains version=1, baseId = 0x0203 (515)
		const skeletalAnimArchive = {
			getFile: (fileId: number) =>
				fileId === 3 ? { id: 3, data: new Int8Array([0x01, 0x02, 0x03, 0x00]) } : undefined
		}

		const fakeIndices: Record<number, unknown> = {
			0: {
				archiveExists: (id: number) => id === 12,
				getArchive: (id: number) => (id === 12 ? classicAnimArchive : undefined)
			},
			1: {
				archiveExists: (id: number) => id === 258 || id === 515
			},
			7: {
				archiveExists: (id: number) => id === 6001
			},
			22: {
				archiveExists: (id: number) => id === 45,
				getArchive: (id: number) => (id === 45 ? skeletalAnimArchive : undefined)
			}
		}

		const fakeSeqs = new Map<number, unknown>([
			[808, { isSkeletalSeq: () => false, frameIds: [(12 << 16) | 0, (12 << 16) | 1] }],
			[9000, { isSkeletalSeq: () => true, skeletalId: (45 << 16) | 3 }]
		])

		const fakeCtx = {
			cacheInfo: { game: "oldschool", revision: 237 },
			cacheSystem: {
				indexExists: (idx: number) => idx in fakeIndices,
				getIndex: (idx: number) => fakeIndices[idx]
			},
			npcTypeLoader: {
				load: () => ({
					id: 300,
					modelIds: [6001],
					idleSeqId: 808,
					walkSeqId: 9000,
					getIdleSeqId: () => 808,
					getWalkSeqId: () => 9000
				})
			},
			seqTypeLoader: {
				load: (id: number) => fakeSeqs.get(id)
			},
			basTypeLoader: {},
			varManager: {}
		} as unknown as OpenRS2BootstrapContext

		await cacheStore.prefetchNpcModels(fakeCtx, [300])
		expect(cacheStore.has(7, 6001)).toBe(true)
		expect(cacheStore.has(0, 12)).toBe(true)
		expect(cacheStore.has(22, 45)).toBe(true)
		expect(cacheStore.has(1, 258)).toBe(true)
		expect(cacheStore.has(1, 515)).toBe(true)
		expect(requested.length).toBe(5)
	})
})

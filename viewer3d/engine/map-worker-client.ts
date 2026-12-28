import type {
	MapWorkerBuildRequest,
	MapWorkerResponse,
	WorkerAnimGroup,
	WorkerBuildStatus
} from "./map-worker-protocol"
import type { NpcSpawnPoint } from "./mapviewer/webgl/loader/SdMapBuilder"
import type { SdMapData } from "./mapviewer/webgl/loader/SdMapData"

export interface WorkerBuildParams {
	mapX: number
	mapY: number
	maxLevel: number
	smoothTerrain: boolean
	minimizeDrawCalls: boolean
	loadedTextureIds: number[]
	npcSpawns: NpcSpawnPoint[]
	/** Lower priority runs first (e.g. squared distance from camera in mapsquares). */
	priority?: number
	signal?: AbortSignal
}

export interface WorkerBuildResult {
	status: WorkerBuildStatus
	exists: boolean
	mapData?: SdMapData
	animGroups?: WorkerAnimGroup[]
	message?: string
}

interface QueuedBuildTask {
	id: number
	params: WorkerBuildParams
	priority: number
	resolve: (res: WorkerBuildResult) => void
	reject: (err: Error) => void
	abortCleanup?: () => void
}

const MAX_INFLIGHT_WORKER_BUILDS = 2

/**
 * Priority-queued RPC client for `map-worker.ts`.
 * Keeps `SdMapBuilder` mesh generation off the main thread and always dispatches the
 * closest mapsquare to the camera first so teleports and initial loads feel instant.
 */
export class MapWorkerClient {
	private worker: Worker | null = null
	private initPromise: Promise<void> | null = null
	private ready = false
	private failed = false
	private nextId = 1
	private readonly inflight = new Map<
		number,
		{ resolve: (msg: MapWorkerResponse) => void; reject: (err: Error) => void }
	>()
	private readonly queue: QueuedBuildTask[] = []
	private activeBuilds = 0

	constructor(private readonly workerUrl?: string | URL) {}

	isAvailable(): boolean {
		return !this.failed && typeof Worker !== "undefined"
	}

	async init(opts: {
		cacheId: string
		localBaseUrl: string | null
		revision?: number
	}): Promise<boolean> {
		if (this.failed || typeof Worker === "undefined") return false
		if (this.ready) return true
		if (this.initPromise) {
			try {
				await this.initPromise
				return this.ready
			} catch {
				return false
			}
		}

		this.initPromise = (async () => {
			try {
				const url = this.workerUrl ?? new URL("./map-worker.js", import.meta.url)
				const worker = new Worker(url, { type: "module" })
				this.worker = worker

				worker.addEventListener("message", (ev: MessageEvent<MapWorkerResponse>) => {
					const msg = ev.data
					if (!msg) return
					const entry = this.inflight.get(msg.id)
					if (!entry) return
					this.inflight.delete(msg.id)
					if (msg.type === "error") {
						entry.reject(new Error(msg.message))
					} else {
						entry.resolve(msg)
					}
				})

				worker.addEventListener("error", () => {
					this.handleWorkerFatal(new Error("Map worker encountered a fatal error"))
				})

				const id = this.nextId++
				const res = await this.sendRaw(id, {
					type: "init",
					id,
					cacheId: opts.cacheId,
					localBaseUrl: opts.localBaseUrl,
					revision: opts.revision
				})
				if (res.type !== "init-ok") {
					throw new Error("Unexpected init response from map worker")
				}
				this.ready = true
			} catch (err) {
				this.handleWorkerFatal(err instanceof Error ? err : new Error(String(err)))
				throw err
			}
		})()

		try {
			await this.initPromise
			return this.ready
		} catch {
			return false
		}
	}

	buildMapSquare(params: WorkerBuildParams): Promise<WorkerBuildResult> {
		if (!this.ready || !this.worker || this.failed) {
			return Promise.reject(new Error("Map worker unavailable"))
		}
		if (params.signal?.aborted) {
			return Promise.resolve({ status: "canceled", exists: false })
		}

		return new Promise<WorkerBuildResult>((resolve, reject) => {
			const id = this.nextId++
			const task: QueuedBuildTask = {
				id,
				params,
				priority: params.priority ?? 0,
				resolve,
				reject
			}

			if (params.signal) {
				const onAbort = () => {
					const idx = this.queue.indexOf(task)
					if (idx !== -1) {
						this.queue.splice(idx, 1)
						task.resolve({ status: "canceled", exists: false })
					} else if (this.worker && this.inflight.has(id)) {
						this.worker.postMessage({ type: "cancel", id })
					}
				}
				params.signal.addEventListener("abort", onAbort, { once: true })
				task.abortCleanup = () => params.signal?.removeEventListener("abort", onAbort)
			}

			// Insert sorted by priority ascending (smallest priority = closest to camera)
			let insertAt = this.queue.length
			for (let i = 0; i < this.queue.length; i++) {
				if (task.priority < this.queue[i].priority) {
					insertAt = i
					break
				}
			}
			this.queue.splice(insertAt, 0, task)
			this.pumpQueue()
		})
	}

	/** Cancels queued (not yet dispatched) build tasks so a teleport jumps to the front cleanly. */
	clearQueuedBuilds(): void {
		while (this.queue.length > 0) {
			const task = this.queue.pop()!
			task.abortCleanup?.()
			task.resolve({ status: "canceled", exists: false })
		}
	}

	terminate(): void {
		this.clearQueuedBuilds()
		if (this.worker) {
			this.worker.terminate()
			this.worker = null
		}
		this.ready = false
		this.initPromise = null
		for (const entry of this.inflight.values()) {
			entry.reject(new Error("Map worker terminated"))
		}
		this.inflight.clear()
		this.activeBuilds = 0
	}

	private pumpQueue(): void {
		if (!this.ready || !this.worker || this.failed) return
		while (this.activeBuilds < MAX_INFLIGHT_WORKER_BUILDS && this.queue.length > 0) {
			const task = this.queue.shift()!
			if (task.params.signal?.aborted) {
				task.abortCleanup?.()
				task.resolve({ status: "canceled", exists: false })
				continue
			}

			this.activeBuilds++
			const req: MapWorkerBuildRequest = {
				type: "build",
				id: task.id,
				mapX: task.params.mapX,
				mapY: task.params.mapY,
				maxLevel: task.params.maxLevel,
				smoothTerrain: task.params.smoothTerrain,
				minimizeDrawCalls: task.params.minimizeDrawCalls,
				loadedTextureIds: task.params.loadedTextureIds,
				npcSpawns: task.params.npcSpawns
			}

			this.sendRaw(task.id, req)
				.then((res) => {
					task.abortCleanup?.()
					if (res.type === "build-ok") {
						const status = res.status ?? (res.exists ? "built" : "missing")
						task.resolve({
							status,
							exists: res.exists,
							mapData: res.mapData,
							animGroups: res.animGroups,
							message: res.message
						})
					} else {
						task.reject(new Error("Unexpected build response from map worker"))
					}
				})
				.catch((err) => {
					task.abortCleanup?.()
					task.reject(err instanceof Error ? err : new Error(String(err)))
				})
				.finally(() => {
					this.activeBuilds = Math.max(0, this.activeBuilds - 1)
					this.pumpQueue()
				})
		}
	}

	private sendRaw(id: number, req: unknown): Promise<MapWorkerResponse> {
		if (!this.worker) {
			return Promise.reject(new Error("Map worker not started"))
		}
		return new Promise<MapWorkerResponse>((resolve, reject) => {
			this.inflight.set(id, { resolve, reject })
			this.worker!.postMessage(req)
		})
	}

	private handleWorkerFatal(err: Error): void {
		this.failed = true
		this.ready = false
		if (this.worker) {
			try {
				this.worker.terminate()
			} catch {
				// Ignore termination failure
			}
			this.worker = null
		}
		for (const entry of this.inflight.values()) {
			entry.reject(err)
		}
		this.inflight.clear()
		while (this.queue.length > 0) {
			const task = this.queue.shift()!
			task.abortCleanup?.()
			task.reject(err)
		}
		this.activeBuilds = 0
	}
}

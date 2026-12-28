import { mat4, vec2, vec3, vec4 } from "gl-matrix"
import PicoGL, {
	type DrawCall,
	type Framebuffer,
	type App as PicoApp,
	type Program,
	type Renderbuffer,
	type Texture,
	type UniformBuffer,
	type VertexArray,
	type VertexBuffer
} from "picogl"

import {
	OpenRS2CacheAdapter,
	OpenRS2CacheStore,
	type OpenRS2BootstrapContext
} from "../cache/openrs2-adapter"
import {
	TEXTURE_SIZE,
	type SharedPreloadedResources,
	buildPackedTextureAtlas,
	viewer3DPreloader
} from "../preloader"
import {
	type EntityBehavior,
	OSRS_ZOOM_MAX,
	OSRS_ZOOM_MIN,
	PRESETS,
	type RenderPreset,
	isMonsterNpc,
	osrsZoomToOrbitDistance
} from "../presets"
import { WALKER_ORIGIN_X, WALKER_ORIGIN_Y, walker1400ToGameTile } from "../simba/coords"
import { ColorDebugPass, type GpuColorDebugState } from "./color-debug-pass"
import type { MapWorkerClient } from "./map-worker-client"
import { Camera } from "./mapviewer/Camera"
import { MapManager } from "./mapviewer/MapManager"
import { type DrawRange, NULL_DRAW_RANGE } from "./mapviewer/webgl/DrawRange"
import { InteractType } from "./mapviewer/webgl/InteractType"
import { WebGLMapSquare } from "./mapviewer/webgl/WebGLMapSquare"
import { type NpcSpawnPoint, SdMapBuilder } from "./mapviewer/webgl/loader/SdMapBuilder"
import type { LocPlacement, NpcPlacement, SdMapData } from "./mapviewer/webgl/loader/SdMapData"
import type { Npc } from "./mapviewer/webgl/npc/Npc"
import {
	FRAME_FXAA_PROGRAM,
	FRAME_PROGRAM,
	createMainProgram,
	createNpcProgram
} from "./mapviewer/webgl/shaders/Shaders"
import { createTextureArray } from "./picogl/PicoTexture"
import { RS_TO_RADIANS } from "./rs/MathConstants"
import type { LocType } from "./rs/config/loctype/LocType"
import type { NpcType } from "./rs/config/npctype/NpcType"
import { Pathfinder } from "./rs/pathfinder/Pathfinder"
import { Scene } from "./rs/scene/Scene"
import { clamp } from "./util/MathUtil"

const DEFAULT_LUMBRIDGE_X = 3222
const DEFAULT_LUMBRIDGE_Y = 3218
const DEFAULT_LUMBRIDGE_YAW = 1836 // 3/4 isometric WNW angle framing Lumbridge Castle courtyard
const DEFAULT_LUMBRIDGE_PITCH = -195 // ~34.2° downward angle
export const DEFAULT_INITIAL_OSRS_ZOOM = 8 // Wider first-open framing (~22.6 tiles); presets keep 50
const LEVEL_HEIGHT_TILES = Scene.UNITS_LEVEL_HEIGHT / 128 // 1.875 tiles per plane
const WALK_SPEED_TILES_PER_SEC = 3.33 // ~2 tiles per 0.6s OSRS run tick
const FOCUS_ANIM_DURATION_SEC = 0.18 // snappy ease-out recenter duration
const DRAG_THRESHOLD_PX = 4
const MAX_UPLOADS_PER_FRAME = 2
const SPRINT_MULTIPLIER = 2.5

const PRIVACY_FETCH_INIT: RequestInit = {
	referrerPolicy: "no-referrer",
	credentials: "omit"
}

interface RawSimbaNpcEntry {
	id?: unknown
	coordinates?: unknown
}

export interface Osrs3DViewerInitOptions {
	cacheId: string
	localBaseUrl?: string | null
	dataBase?: string
	tileStamp?: string
	revision?: number
	initialX?: number
	initialY?: number
	initialPlane?: number
	preset?: Partial<RenderPreset>
}

export interface CameraState {
	gx: number
	gy: number
	plane: number
	yaw: number // radians
	pitch: number // radians
	zoom: number // 0..100 OSRS zoom level
	fov: number // degrees
	viewProjMatrix: Float32Array // 16-element column-major Y-up view-projection matrix
	width: number
	height: number
}

export interface PickResult {
	gx: number
	gy: number
	plane: number
	locId?: number
	locType?: LocType
	rotation?: number
	npcId?: number
	npcType?: NpcType
	size?: number
	spawnGx?: number
	spawnGy?: number
}

/**
 * Packs `(interactId, interactType, mapId)` into two exact 32-bit float channels matching
 * `main.vert.glsl` / `npc.vert.glsl` (`RG32F` interact attachment).
 */
export function packInteractRg32f(
	interactId: number,
	interactType: number,
	mapId: number
): [number, number] {
	const type = interactType & 0x3
	const packed = type > 0 ? ((interactId << 2) | type) >>> 0 : 0
	return [packed, mapId >>> 0]
}

/**
 * Unpacks an `RG32F` interact pixel read via `gl.readPixels(..., gl.RGBA, gl.FLOAT)`.
 * Returns `null` for non-interactive pixels (`interactType === 0`).
 */
export function unpackInteractRg32f(
	r: number,
	g: number
): { interactId: number; mapId: number; interactType: number } | null {
	const packed = Math.round(r)
	const interactType = packed & 0x3
	if (interactType === InteractType.NONE) return null
	return {
		interactId: packed >>> 2,
		mapId: Math.round(g),
		interactType
	}
}

/**
 * Decodes an animated `Npc`'s 1/128-tile center coordinate (`swTile * 128 + size * 64`)
 * back to its world SW tile index so multi-tile NPCs (`size >= 2`) align with their footprint.
 */
export function npcCenterToSwTile(mapBase: number, coord128: number, size: number): number {
	const sz = Math.max(1, size | 0)
	return mapBase + Math.round((coord128 - sz * 64) / 128)
}

/**
 * Scores a 3D world AABB against a camera ray `(orig, dir)` for multi-instance picking.
 * Direct ray-box intersections score by entry distance `t` (closest to camera wins);
 * non-hits fall back to `1e6 + perpDistSq` from the ray so overhanging geometry still picks cleanly.
 */
export function scoreAabbAgainstRay(
	orig: ArrayLike<number>,
	dir: ArrayLike<number>,
	minX: number,
	minY: number,
	minZ: number,
	maxX: number,
	maxY: number,
	maxZ: number,
	planeDiff = 0
): number {
	const ox = orig[0]
	const oy = orig[1]
	const oz = orig[2]
	const dx = dir[0]
	const dy = dir[1]
	const dz = dir[2]

	let tMin = -Infinity
	let tMax = Infinity

	const axes: [number, number, number, number][] = [
		[ox, dx, minX, maxX],
		[oy, dy, minY, maxY],
		[oz, dz, minZ, maxZ]
	]

	let hit = true
	for (const [o, d, lo, hi] of axes) {
		if (Math.abs(d) < 1e-8) {
			if (o < lo || o > hi) {
				hit = false
				break
			}
		} else {
			let t1 = (lo - o) / d
			let t2 = (hi - o) / d
			if (t1 > t2) {
				const tmp = t1
				t1 = t2
				t2 = tmp
			}
			if (t1 > tMin) tMin = t1
			if (t2 < tMax) tMax = t2
			if (tMin > tMax) {
				hit = false
				break
			}
		}
	}

	if (hit && tMax >= 0) {
		return Math.max(0, tMin) + Math.abs(planeDiff) * 50
	}

	const cx = (minX + maxX) * 0.5
	const cy = (minY + maxY) * 0.5
	const cz = (minZ + maxZ) * 0.5
	const vx = cx - ox
	const vy = cy - oy
	const vz = cz - oz
	const proj = Math.max(0, vx * dx + vy * dy + vz * dz)
	const px = vx - dx * proj
	const py = vy - dy * proj
	const pz = vz - dz * proj
	const perpDistSq = px * px + py * py + pz * pz
	return 1e6 + perpDistSq + Math.abs(planeDiff) * 500
}

export interface CleanScenePixels {
	rgba: Uint8ClampedArray
	width: number
	height: number
}

export interface OverlayHookContext {
	gl: WebGL2RenderingContext
	viewProj: Float32Array
	width: number
	height: number
	camera: CameraState
}

export type OverlayHook = (ctx: OverlayHookContext) => void

export interface ViewerStatus {
	phase: "idle" | "bootstrapping" | "streaming" | "ready" | "error"
	message: string
	loadedMaps: number
	pendingMaps: number
}

export type { GpuColorDebugState } from "./color-debug-pass"

export interface MoveEvent {
	gx: number
	gy: number
	plane: number
	yaw: number
}

function optimizeProvokingVertex(gl: WebGL2RenderingContext): void {
	const epv = gl.getExtension("WEBGL_provoking_vertex")
	if (epv) {
		epv.provokingVertexWEBGL(epv.FIRST_VERTEX_CONVENTION_WEBGL)
	}
}

export class Osrs3DViewer {
	private canvas: HTMLCanvasElement | null = null
	private app: PicoApp | null = null
	private gl: WebGL2RenderingContext | null = null
	private resizeObserver: ResizeObserver | null = null
	private abortController: AbortController | null = null
	private rafId: number | null = null
	private destroyed = false
	private paused = false
	private docHidden = false

	private adapter: OpenRS2CacheAdapter | null = null
	private cacheStore: OpenRS2CacheStore | null = null
	private ctx: OpenRS2BootstrapContext | null = null
	private preloadedResources: SharedPreloadedResources | null = null
	private workerClient: MapWorkerClient | null = null
	private readonly mapBuilder = new SdMapBuilder()

	private hasMultiDraw = false
	private quadPositions: VertexBuffer | null = null
	private quadArray: VertexArray | null = null

	private mainProgram: Program | null = null
	private mainAlphaProgram: Program | null = null
	private npcProgram: Program | null = null
	private frameProgram: Program | null = null
	private frameFxaaProgram: Program | null = null
	private frameDrawCall: DrawCall | null = null
	private frameFxaaDrawCall: DrawCall | null = null

	private sceneUniformBuffer: UniformBuffer | null = null
	private colorTarget: Renderbuffer | null = null
	private interactTarget: Renderbuffer | null = null
	private depthTarget: Renderbuffer | null = null
	private framebuffer: Framebuffer | null = null
	private textureColorTarget: Texture | null = null
	private textureFramebuffer: Framebuffer | null = null

	private textureArray: Texture | null = null
	private textureMaterials: Texture | null = null
	private textureIds: number[] = []
	private loadedTextureIds = new Set<number>()

	private mapManager: MapManager<WebGLMapSquare> | null = null
	private mapsToUpload: SdMapData[] = []
	private buildGeneration = 0
	private readonly failedMapBackoff = new Map<number, number>()
	private lastStreamError: string | null = null
	private contextLost = false
	private dataBase = ""
	private tileStamp = ""
	private readonly npcSpawnsCache = new Map<string, NpcSpawnPoint[]>()
	private readonly npcSpawnsInflight = new Map<string, Promise<NpcSpawnPoint[]>>()
	private npcListFallbackPromise: Promise<Map<string, NpcSpawnPoint[]>> | null = null
	private simbaNpcsUnavailable = false

	// Live NPC simulation & GPU data texture ring buffer
	private readonly pathfinder = new Pathfinder()
	private lastTick = 0
	private lastClientTick = 0
	private npcRenderCount = 0
	private npcRenderData = new Uint16Array(16 * 4)
	private readonly npcDataTextureBuffer: Array<Texture | undefined> = new Array(5)

	// Camera & navigation state
	private preset: RenderPreset = { ...PRESETS.vanilla }
	private camera = new Camera(
		DEFAULT_LUMBRIDGE_X + 15,
		-12,
		DEFAULT_LUMBRIDGE_Y,
		DEFAULT_LUMBRIDGE_PITCH,
		DEFAULT_LUMBRIDGE_YAW
	)
	private anchorX = DEFAULT_LUMBRIDGE_X + 0.5
	private anchorY = DEFAULT_LUMBRIDGE_Y + 0.5
	private orbitVerticalOffset = 0
	private plane = 0
	private walkTarget: { gx: number; gy: number } | null = null
	private focusAnim: {
		startX: number
		startY: number
		targetX: number
		targetY: number
		startCamX: number
		startCamY: number
		startCamZ: number
		targetCamX: number
		targetCamY: number
		targetCamZ: number
		elapsed: number
		duration: number
	} | null = null

	// Matrices, uniforms & reusable scratch buffers (zero per-frame allocations)
	private readonly viewProjYUp = mat4.create()
	private readonly invViewProjYUp = mat4.create()
	private readonly skyColor = vec4.fromValues(0, 0, 0, 1)
	private readonly cameraPosUni = vec2.fromValues(0, 0)
	private readonly resolutionUni = vec2.fromValues(1, 1)
	private readonly rayNear = vec4.create()
	private readonly rayFar = vec4.create()
	private readonly rayOrig = vec3.create()
	private readonly rayEnd = vec3.create()
	private readonly rayDir = vec3.create()
	private readonly interactPixelBuf = new Float32Array(3 * 3 * 4)
	private readonly locTileIndexCache = new WeakMap<WebGLMapSquare, Map<number, LocPlacement[]>>()
	private readonly cachedCamState: CameraState = {
		gx: DEFAULT_LUMBRIDGE_X + 0.5,
		gy: DEFAULT_LUMBRIDGE_Y + 0.5,
		plane: 0,
		yaw: 0,
		pitch: 0,
		zoom: PRESETS.vanilla.osrsZoom,
		fov: 50,
		viewProjMatrix: this.viewProjYUp as Float32Array,
		width: 1,
		height: 1
	}
	private readonly cachedOverlayCtx: OverlayHookContext = {
		gl: null as unknown as WebGL2RenderingContext,
		viewProj: this.viewProjYUp as Float32Array,
		width: 1,
		height: 1,
		camera: this.cachedCamState
	}

	// Input state
	private readonly keys = new Set<string>()
	private dragRotateOnLeftClick = true
	private pointerDown = false
	private dragging = false
	private dragButton = -1
	private downPointerX = 0
	private downPointerY = 0
	private lastPointerX = 0
	private lastPointerY = 0
	private lastPointerDragged = false
	private lastFrameTime = 0
	private frameCount = 0
	private lastMoveEmit = { gx: -1, gy: -1, plane: -1, yaw: -999 }

	// Hooks & listeners
	private colorDebugPass: ColorDebugPass | null = null
	private colorDebugState: GpuColorDebugState | null = null
	private beforeColorDebugHook: (() => void) | null = null
	private overlayHook: OverlayHook | null = null
	private overlayHasContent: (() => boolean) | null = null
	private readonly frameListeners = new Set<(state: CameraState, dt: number) => void>()
	private readonly moveListeners = new Set<(pos: MoveEvent) => void>()
	private readonly statusListeners = new Set<(status: ViewerStatus) => void>()

	async init(canvas: HTMLCanvasElement, opts: Osrs3DViewerInitOptions): Promise<void> {
		this.destroy()
		this.destroyed = false
		this.canvas = canvas
		this.abortController = new AbortController()

		this.preset = { ...PRESETS.vanilla, osrsZoom: DEFAULT_INITIAL_OSRS_ZOOM, ...(opts.preset ?? {}) }
		this.dataBase = opts.dataBase
			? opts.dataBase.endsWith("/")
				? opts.dataBase
				: `${opts.dataBase}/`
			: ""
		this.tileStamp = opts.tileStamp ?? ""
		this.anchorX = (opts.initialX ?? DEFAULT_LUMBRIDGE_X) + 0.5
		this.anchorY = (opts.initialY ?? DEFAULT_LUMBRIDGE_Y) + 0.5
		this.orbitVerticalOffset = 0
		this.dragRotateOnLeftClick = true
		this.plane = clamp(opts.initialPlane ?? 0, 0, 3) | 0
		this.camera.fov = this.preset.cameraMode === "orbit" ? 50 : 75
		this.camera.pitch = DEFAULT_LUMBRIDGE_PITCH
		this.camera.yaw = DEFAULT_LUMBRIDGE_YAW
		this.applyPresetUniforms()

		this.emitStatus("bootstrapping", "Initializing WebGL2 renderer...")
		this.initWebGL(canvas)
		await this.initShaders()
		this.initFramebuffers()
		this.bindInputListeners(canvas)
		this.bindResizeObserver(canvas)
		this.syncCanvasSize()

		try {
			const shared = await viewer3DPreloader.ensureBootstrapped({
				cacheId: opts.cacheId,
				localBaseUrl: opts.localBaseUrl ?? null,
				revision: opts.revision,
				onStatus: (msg) => this.emitStatus("bootstrapping", msg)
			})
			if (this.destroyed) return
			this.preloadedResources = shared
			this.adapter = shared.adapter
			this.cacheStore = shared.cacheStore
			this.ctx = shared.ctx
			this.workerClient = shared.workerClient
		} catch (err) {
			if (this.destroyed) return
			const msg = err instanceof Error ? err.message : String(err)
			this.emitStatus("error", msg)
			throw err
		}

		if (this.destroyed) return

		this.initTextures()

		this.mapManager = new MapManager<WebGLMapSquare>(12, (mx, my) => {
			void this.streamMapSquare(mx, my)
		})
		this.mapManager.init(this.ctx.mapFileLoader.mapFileIndex, false)

		this.updateCameraTransform()
		this.emitMove(true)
		this.emitStatus("streaming", "Streaming nearby map squares...")

		this.docHidden = typeof document !== "undefined" && document.hidden
		this.paused = false
		this.resetClock()
		if (this.isLoopActive()) {
			this.scheduleFrame()
		}
	}

	/**
	 * Pauses or resumes the WebGL render loop and NPC simulation (e.g. when hidden in 2D mode).
	 * Keeps GPU resources and loaded map squares warm so switching back to Split/3D is instant.
	 */
	setPaused(paused: boolean): void {
		const next = Boolean(paused)
		if (next === this.paused) return
		this.paused = next
		this.syncLoopState()
	}

	isPaused(): boolean {
		return this.paused
	}

	private isLoopActive(): boolean {
		return !this.destroyed && !this.paused && !this.docHidden
	}

	private resetClock(): void {
		this.lastFrameTime = performance.now()
		const nowSec = this.lastFrameTime / 1000
		this.lastTick = Math.floor(nowSec / 0.6)
		this.lastClientTick = Math.floor(nowSec / 0.02)
	}

	private syncLoopState(): void {
		if (!this.isLoopActive()) {
			if (this.rafId !== null) {
				cancelAnimationFrame(this.rafId)
				this.rafId = null
			}
			this.keys.clear()
			this.pointerDown = false
			this.dragging = false
			this.dragButton = -1
			return
		}
		if (this.rafId === null && this.app && this.mapManager) {
			this.resetClock()
			this.syncCanvasSize()
			this.scheduleFrame()
		}
	}

	destroy(): void {
		this.destroyed = true
		this.buildGeneration++

		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId)
			this.rafId = null
		}
		if (this.abortController) {
			this.abortController.abort()
			this.abortController = null
		}
		if (this.resizeObserver) {
			this.resizeObserver.disconnect()
			this.resizeObserver = null
		}
		if (this.canvas) {
			this.unbindInputListeners(this.canvas)
			this.canvas = null
		}

		this.keys.clear()
		this.pointerDown = false
		this.dragging = false
		this.dragButton = -1
		this.lastPointerDragged = false
		this.orbitVerticalOffset = 0
		this.walkTarget = null
		this.focusAnim = null

		this.mapManager?.cleanUp()
		this.mapManager = null
		this.mapsToUpload.length = 0
		this.failedMapBackoff.clear()
		this.lastStreamError = null
		this.contextLost = false
		this.npcSpawnsCache.clear()
		this.npcSpawnsInflight.clear()
		this.npcListFallbackPromise = null
		this.simbaNpcsUnavailable = false

		this.quadArray?.delete()
		this.quadArray = null
		this.quadPositions?.delete()
		this.quadPositions = null
		this.sceneUniformBuffer?.delete()
		this.sceneUniformBuffer = null

		this.framebuffer?.delete()
		this.framebuffer = null
		this.colorTarget?.delete()
		this.colorTarget = null
		this.interactTarget?.delete()
		this.interactTarget = null
		this.depthTarget?.delete()
		this.depthTarget = null
		this.textureFramebuffer?.delete()
		this.textureFramebuffer = null
		this.textureColorTarget?.delete()
		this.textureColorTarget = null

		this.textureArray?.delete()
		this.textureArray = null
		this.textureMaterials?.delete()
		this.textureMaterials = null
		this.loadedTextureIds.clear()

		for (let i = 0; i < this.npcDataTextureBuffer.length; i++) {
			this.npcDataTextureBuffer[i]?.delete()
			this.npcDataTextureBuffer[i] = undefined
		}
		this.npcRenderCount = 0
		this.lastTick = 0
		this.lastClientTick = 0

		this.mainProgram?.delete()
		this.mainProgram = null
		this.mainAlphaProgram?.delete()
		this.mainAlphaProgram = null
		this.npcProgram?.delete()
		this.npcProgram = null
		this.frameProgram?.delete()
		this.frameProgram = null
		this.frameFxaaProgram?.delete()
		this.frameFxaaProgram = null
		this.frameDrawCall = null
		this.frameFxaaDrawCall = null

		this.colorDebugPass?.destroy()
		this.colorDebugPass = null
		this.colorDebugState = null

		this.app = null
		this.gl = null
		this.ctx = null
		this.cacheStore = null
		this.adapter = null
		this.preloadedResources = null
		this.workerClient = null
		this.paused = false
		this.docHidden = false
	}

	getPreset(): RenderPreset {
		return { ...this.preset }
	}

	setPreset(partialPreset: Partial<RenderPreset>): void {
		const prevEffectiveMaxLevel = this.getEffectiveMaxLevel()
		const prevMode = this.preset.cameraMode

		this.preset = { ...this.preset, ...partialPreset }
		this.applyPresetUniforms()
		this.syncCanvasSize()

		if (partialPreset.cameraMode && partialPreset.cameraMode !== prevMode) {
			if (partialPreset.cameraMode === "orbit") {
				this.camera.fov = 50
				this.camera.pitch = clamp(this.camera.pitch, -480, -80)
				this.orbitVerticalOffset = 0
				this.updateOrbitCamera()
			} else {
				this.camera.fov = 75
			}
		}

		if (this.getEffectiveMaxLevel() !== prevEffectiveMaxLevel) {
			this.rebuildAllMaps()
		}
	}

	/** Controls whether left-click dragging rotates the camera (middle/right drag always rotate). */
	setDragRotateOnLeftClick(enabled: boolean): void {
		this.dragRotateOnLeftClick = enabled
		if (!enabled && this.dragButton === 0) {
			this.pointerDown = false
			this.dragging = false
			this.dragButton = -1
		}
	}

	/** Returns true if the most recent pointer interaction crossed the drag threshold (> 4px). */
	wasLastPointerDrag(): boolean {
		return this.lastPointerDragged
	}

	teleport(gx: number, gy: number, plane?: number): void {
		const prevMaxLevel = this.getEffectiveMaxLevel()
		this.workerClient?.clearQueuedBuilds()
		this.failedMapBackoff.clear()
		this.lastStreamError = null
		this.walkTarget = null
		this.focusAnim = null
		this.orbitVerticalOffset = 0
		this.anchorX = gx + 0.5
		this.anchorY = gy + 0.5
		if (plane !== undefined) {
			this.plane = clamp(plane, 0, 3) | 0
		}

		if (this.preset.cameraMode === "orbit") {
			this.updateOrbitCamera()
		} else {
			const h = this.getTileHeight(this.anchorX, this.anchorY, this.plane)
			this.camera.pos[0] = this.anchorX
			this.camera.pos[1] = -(h + 10)
			this.camera.pos[2] = this.anchorY - 10
			this.camera.updated = true
			this.camera.updatedPosition = true
		}

		if (this.getEffectiveMaxLevel() !== prevMaxLevel) {
			this.rebuildAllMaps()
		}
		this.emitMove(true)
	}

	/** Clears transient stream failures and retries loading visible map squares. */
	retryStreaming(): void {
		this.failedMapBackoff.clear()
		this.lastStreamError = null
		this.rebuildAllMaps()
		this.emitStatus("streaming", "Retrying map square stream...")
	}

	/** Sets camera yaw and pitch in radians (used by URL session restore). */
	setCameraAngles(yawRad: number, pitchRad: number): void {
		if (Number.isFinite(yawRad)) {
			this.camera.yaw = yawRad / RS_TO_RADIANS
		}
		if (Number.isFinite(pitchRad)) {
			this.camera.pitch = pitchRad / RS_TO_RADIANS
		}
		this.camera.updated = true
		this.updateCameraTransform()
		this.emitMove(true)
	}

	/** Cancels any active click-to-walk target without altering camera position. */
	cancelWalk(): void {
		this.walkTarget = null
	}

	/**
	 * Smoothly recenters the camera onto tile `(gx + 0.5, gy + 0.5)` with a snappy ~180ms ease-out
	 * glide, clearing any pending slow walk target.
	 */
	focusTile(gx: number, gy: number, plane?: number): void {
		const prevMaxLevel = this.getEffectiveMaxLevel()
		this.walkTarget = null
		if (plane !== undefined) {
			this.plane = clamp(plane, 0, 3) | 0
		}

		const targetX = gx + 0.5
		const targetY = gy + 0.5

		const yawRad = this.camera.getYaw() * RS_TO_RADIANS
		const pitchRad = this.camera.pitch * RS_TO_RADIANS
		const cosPitch = Math.cos(pitchRad)
		const fx = cosPitch * Math.sin(yawRad)
		const fyDown = -Math.sin(pitchRad)
		const fz = cosPitch * Math.cos(yawRad)
		const freecamDist = 12
		const groundUp = this.getTileHeight(targetX, targetY, this.plane)
		const focusYDown = -(groundUp + 0.9)

		this.focusAnim = {
			startX: this.anchorX,
			startY: this.anchorY,
			targetX,
			targetY,
			startCamX: this.camera.pos[0],
			startCamY: this.camera.pos[1],
			startCamZ: this.camera.pos[2],
			targetCamX: targetX - fx * freecamDist,
			targetCamY: focusYDown - fyDown * freecamDist,
			targetCamZ: targetY - fz * freecamDist,
			elapsed: 0,
			duration: FOCUS_ANIM_DURATION_SEC
		}

		if (this.getEffectiveMaxLevel() !== prevMaxLevel) {
			this.rebuildAllMaps()
		}
	}

	walkToTile(gx: number, gy: number): void {
		this.focusAnim = null
		this.walkTarget = { gx: gx + 0.5, gy: gy + 0.5 }
	}

	/** Returns true while the user is dragging the camera, holding movement keys, or gliding to a tile. */
	isCameraMoving(): boolean {
		if (this.dragging || this.focusAnim !== null || this.walkTarget !== null) {
			return true
		}
		for (const code of this.keys) {
			if (code !== "ShiftLeft" && code !== "ShiftRight") {
				return true
			}
		}
		return false
	}

	private syncCachedCameraState(): CameraState {
		const width = this.app?.width ?? this.canvas?.width ?? 1
		const height = this.app?.height ?? this.canvas?.height ?? 1
		const gx = this.preset.cameraMode === "orbit" ? this.anchorX : this.camera.pos[0]
		const gy = this.preset.cameraMode === "orbit" ? this.anchorY : this.camera.pos[2]
		const s = this.cachedCamState
		s.gx = gx
		s.gy = gy
		s.plane = this.plane
		s.yaw = this.camera.getYaw() * RS_TO_RADIANS
		s.pitch = this.camera.pitch * RS_TO_RADIANS
		s.zoom = this.preset.osrsZoom
		s.fov = this.camera.fov
		s.width = width
		s.height = height
		return s
	}

	getCameraState(): CameraState {
		const s = this.syncCachedCameraState()
		return {
			gx: s.gx,
			gy: s.gy,
			plane: s.plane,
			yaw: s.yaw,
			pitch: s.pitch,
			zoom: s.zoom,
			fov: s.fov,
			viewProjMatrix: new Float32Array(this.viewProjYUp),
			width: s.width,
			height: s.height
		}
	}

	/** Returns terrain height at `(gx, gy, plane)` in Y-up world tile units. */
	getTileHeight(gx: number, gy: number, plane = this.plane): number {
		const mapX = Math.floor(gx / Scene.MAP_SQUARE_SIZE)
		const mapY = Math.floor(gy / Scene.MAP_SQUARE_SIZE)
		const sq = this.mapManager?.getMap(mapX, mapY)
		if (sq) {
			const localX = gx - mapX * Scene.MAP_SQUARE_SIZE
			const localY = gy - mapY * Scene.MAP_SQUARE_SIZE
			return sq.getTileHeightWorld(localX, localY, plane)
		}
		return clamp(plane, 0, 3) * LEVEL_HEIGHT_TILES
	}

	/** Returns the OSRS collision bitmask for `(gx, gy, plane)` from the loaded mapsquare. */
	getCollisionFlags(gx: number, gy: number, plane = this.plane): number {
		const tx = Math.floor(gx)
		const ty = Math.floor(gy)
		const mapX = Math.floor(tx / Scene.MAP_SQUARE_SIZE)
		const mapY = Math.floor(ty / Scene.MAP_SQUARE_SIZE)
		const sq = this.mapManager?.getMap(mapX, mapY)
		if (!sq) return 0
		return sq.getCollisionFlag(
			tx - mapX * Scene.MAP_SQUARE_SIZE,
			ty - mapY * Scene.MAP_SQUARE_SIZE,
			plane
		)
	}

	/** Returns the OSRS collision bitmask for `(gx, gy, plane)`, or `null` if the mapsquare isn't loaded yet. */
	getCollisionFlagsOrNull(gx: number, gy: number, plane = this.plane): number | null {
		const tx = Math.floor(gx)
		const ty = Math.floor(gy)
		const mapX = Math.floor(tx / Scene.MAP_SQUARE_SIZE)
		const mapY = Math.floor(ty / Scene.MAP_SQUARE_SIZE)
		const sq = this.mapManager?.getMap(mapX, mapY)
		if (!sq) return null
		return sq.getCollisionFlag(
			tx - mapX * Scene.MAP_SQUARE_SIZE,
			ty - mapY * Scene.MAP_SQUARE_SIZE,
			plane
		)
	}

	/** Looks up loaded cache `LocType` by ID (or undefined if unavailable). */
	getLocType(locId: number): LocType | undefined {
		if (!this.ctx) return undefined
		try {
			return this.ctx.locTypeLoader.load(locId)
		} catch {
			return undefined
		}
	}

	/** Looks up loaded cache `NpcType` by ID (or undefined if unavailable). */
	getNpcType(npcId: number): NpcType | undefined {
		if (!this.ctx) return undefined
		try {
			return this.ctx.npcTypeLoader.load(npcId)
		} catch {
			return undefined
		}
	}

	/**
	 * Fast GPU-only entity pick at CSS canvas coordinates `(px, py)` (origin top-left).
	 * Reads the 3x3 GPU interact target first and skips terrain raycasting unless multiple
	 * placements of the same ID exist in the hit mapsquare. Returns `null` over bare terrain/sky.
	 */
	pickInteractFast(px: number, py: number): PickResult | null {
		if (!this.canvas || !this.gl || !this.app || !this.ctx) return null

		const rect = this.canvas.getBoundingClientRect()
		if (rect.width <= 0 || rect.height <= 0) return null

		const u = px / rect.width
		const v = py / rect.height
		const dprX = this.app.width / rect.width
		const dprY = this.app.height / rect.height
		const fbX = clamp(Math.round(px * dprX), 0, this.app.width - 1)
		const fbY = clamp(Math.round(py * dprY), 0, this.app.height - 1)

		const gpuHit = this.readInteractPixel(fbX, fbY)
		if (gpuHit) {
			const resolved = this.resolveGpuInteractHit(gpuHit, u, v)
			if (resolved) return resolved
		}

		// Fallback for semi-transparent interactive locs (e.g. portals, magic barriers) whose
		// alpha-blended pixels don't preserve exact integer IDs in the RG32F interact buffer
		const groundHit = this.raycastTerrain(u, v)
		if (groundHit) {
			return this.pickActionableLocAtTile(
				Math.floor(groundHit.gx),
				Math.floor(groundHit.gy),
				this.plane
			)
		}
		return null
	}

	/**
	 * Picks the 3D scene at CSS canvas coordinates `(px, py)` (origin top-left).
	 * Checks the 3x3 GPU interact buffer first (exact Loc / NPC ID) and only raycasts
	 * terrain when needed to disambiguate multiple placements or when picking bare ground.
	 */
	pickAtScreen(px: number, py: number): PickResult | null {
		if (!this.canvas || !this.gl || !this.app) return null

		const rect = this.canvas.getBoundingClientRect()
		if (rect.width <= 0 || rect.height <= 0) return null

		const u = px / rect.width
		const v = py / rect.height
		const dprX = this.app.width / rect.width
		const dprY = this.app.height / rect.height
		const fbX = clamp(Math.round(px * dprX), 0, this.app.width - 1)
		const fbY = clamp(Math.round(py * dprY), 0, this.app.height - 1)

		const gpuHit = this.readInteractPixel(fbX, fbY)
		if (gpuHit && this.ctx) {
			const resolved = this.resolveGpuInteractHit(gpuHit, u, v)
			if (resolved) return resolved
		}

		const groundHit = this.raycastTerrain(u, v)
		if (!groundHit) return null
		const gx = Math.floor(groundHit.gx)
		const gy = Math.floor(groundHit.gy)
		const fallbackLoc = this.pickActionableLocAtTile(gx, gy, this.plane)
		if (fallbackLoc) return fallbackLoc
		return {
			gx,
			gy,
			plane: this.plane
		}
	}

	/**
	 * O(1) tile-footprint lookup for actionable/named LocPlacements on `(gx, gy, plane)`.
	 * Catches translucent/alpha-blended interactive objects (portals, energy barriers, webs)
	 * and interactive objects sharing a tile with unnamed decorative scenery.
	 */
	pickActionableLocAtTile(gx: number, gy: number, plane: number): PickResult | null {
		if (!this.mapManager || !this.ctx) return null
		const mapX = Math.floor(gx / Scene.MAP_SQUARE_SIZE)
		const mapY = Math.floor(gy / Scene.MAP_SQUARE_SIZE)
		const sq = this.mapManager.getMap(mapX, mapY)
		if (!sq || sq.locPlacements.length === 0) return null

		const loadLoc = (id: number): LocType | undefined => {
			try {
				return this.ctx!.locTypeLoader.load(id)
			} catch {
				return undefined
			}
		}
		const pickBestType = (p: LocPlacement): { id: number; lt: LocType | undefined } => {
			if (p.resolvedId !== undefined) {
				const resolvedLt = loadLoc(p.resolvedId)
				if (
					resolvedLt &&
					((resolvedLt.name && resolvedLt.name !== "null") ||
						resolvedLt.actions?.some((a) => a && a !== "null" && a !== "hidden"))
				) {
					return { id: p.resolvedId, lt: resolvedLt }
				}
			}
			return { id: p.id, lt: loadLoc(p.id) }
		}

		let tileIndex = this.locTileIndexCache.get(sq)
		if (!tileIndex) {
			tileIndex = new Map()
			for (const p of sq.locPlacements) {
				const { lt } = pickBestType(p)
				const hasActions = Boolean(lt?.actions?.some((a) => a && a !== "null" && a !== "hidden"))
				const hasName = Boolean(lt?.name && lt.name !== "null")
				if (!hasActions && !hasName) continue
				const sx = Math.max(1, lt?.sizeX ?? 1)
				const sy = Math.max(1, lt?.sizeY ?? 1)
				const swapped = p.rotation === 1 || p.rotation === 3
				const effX = swapped ? sy : sx
				const effY = swapped ? sx : sy
				for (let dx = 0; dx < effX; dx++) {
					for (let dy = 0; dy < effY; dy++) {
						const tx = p.tileX + dx
						const ty = p.tileY + dy
						const lx = tx - sq.mapX * Scene.MAP_SQUARE_SIZE
						const ly = ty - sq.mapY * Scene.MAP_SQUARE_SIZE
						if (lx < 0 || lx >= 64 || ly < 0 || ly >= 64) continue
						const key = (p.level << 12) | (lx << 6) | ly
						let list = tileIndex.get(key)
						if (!list) {
							list = []
							tileIndex.set(key, list)
						}
						list.push(p)
					}
				}
			}
			this.locTileIndexCache.set(sq, tileIndex)
		}

		const lx = gx - sq.mapX * Scene.MAP_SQUARE_SIZE
		const ly = gy - sq.mapY * Scene.MAP_SQUARE_SIZE
		if (lx < 0 || lx >= 64 || ly < 0 || ly >= 64) return null
		const hits = tileIndex.get((plane << 12) | (lx << 6) | ly)
		if (!hits || hits.length === 0) return null

		// Prefer placements with explicit interactive actions (e.g. "Use" Portal, "Climb-down" Entrance)
		let bestPlacement: LocPlacement | null = null
		let bestId = 0
		let bestLocType: LocType | undefined
		for (const p of hits) {
			const { id, lt } = pickBestType(p)
			const hasActions = Boolean(lt?.actions?.some((a) => a && a !== "null" && a !== "hidden"))
			if (hasActions) {
				bestPlacement = p
				bestId = id
				bestLocType = lt
				break
			}
			if (!bestPlacement) {
				bestPlacement = p
				bestId = id
				bestLocType = lt
			}
		}
		if (!bestPlacement) return null
		return {
			gx: bestPlacement.tileX,
			gy: bestPlacement.tileY,
			plane: bestPlacement.level,
			locId: bestId,
			locType: bestLocType,
			rotation: bestPlacement.rotation
		}
	}

	/** Raycasts bare terrain at CSS canvas coordinates `(px, py)`, bypassing GPU entity picking. */
	pickTerrainAtScreen(px: number, py: number): { gx: number; gy: number; plane: number } | null {
		if (!this.canvas || !this.gl || !this.app) return null
		const rect = this.canvas.getBoundingClientRect()
		if (rect.width <= 0 || rect.height <= 0) return null
		const groundHit = this.raycastTerrain(px / rect.width, py / rect.height)
		if (!groundHit) return null
		return {
			gx: Math.floor(groundHit.gx),
			gy: Math.floor(groundHit.gy),
			plane: this.plane
		}
	}

	/**
	 * Returns the live world-space center `[gx, gy]` (in continuous tile units) of a loaded animated
	 * NPC matching `(npcId, spawnGx, spawnGy, plane)`, or `null` if unavailable/hidden.
	 */
	getLiveNpcWorldCenter(
		npcId: number,
		spawnGx: number,
		spawnGy: number,
		plane = this.plane
	): { gx: number; gy: number; plane: number; size: number } | null {
		if (!this.mapManager) return null
		const mapX = Math.floor(spawnGx / Scene.MAP_SQUARE_SIZE)
		const mapY = Math.floor(spawnGy / Scene.MAP_SQUARE_SIZE)
		const sq = this.mapManager.getMap(mapX, mapY)
		if (!sq || sq.npcs.length === 0) return null

		const mapBaseX = sq.mapX * Scene.MAP_SQUARE_SIZE
		const mapBaseY = sq.mapY * Scene.MAP_SQUARE_SIZE
		let bestNpc: Npc | undefined
		let bestDistSq = 9 // within 3 tiles of spawn tile
		for (const npc of sq.npcs) {
			if (npc.npcType.id !== npcId || npc.level !== plane) continue
			if (this.getNpcBehavior(npc.npcType) === "hidden") continue
			const dx = mapBaseX + npc.spawnX - spawnGx
			const dy = mapBaseY + npc.spawnY - spawnGy
			const d2 = dx * dx + dy * dy
			if (d2 < bestDistSq) {
				bestDistSq = d2
				bestNpc = npc
			}
		}
		if (!bestNpc) return null
		return {
			gx: mapBaseX + bestNpc.x / 128,
			gy: mapBaseY + bestNpc.y / 128,
			plane: bestNpc.level,
			size: Math.max(1, bestNpc.getSize())
		}
	}

	private resolveGpuInteractHit(
		gpuHit: { interactId: number; mapId: number; interactType: number },
		u: number,
		v: number
	): PickResult | null {
		if (!this.ctx) return null
		const sq = this.mapManager?.mapSquares.get(gpuHit.mapId)
		if (!sq) return null

		if (gpuHit.interactType === InteractType.LOC) {
			let locType: LocType | undefined
			try {
				locType = this.ctx.locTypeLoader.load(gpuHit.interactId)
			} catch {
				locType = undefined
			}

			let firstMatch: LocPlacement | undefined
			let matchCount = 0
			const matchesLocId = (p: LocPlacement) =>
				p.id === gpuHit.interactId || p.resolvedId === gpuHit.interactId
			for (const p of sq.locPlacements) {
				if (!matchesLocId(p)) continue
				if (matchCount === 0) firstMatch = p
				matchCount++
			}
			// Guard against alpha-blended corrupted float IDs that don't correspond to any real loc in this square
			if (matchCount === 0) return null

			if (matchCount === 1 && firstMatch) {
				return {
					gx: firstMatch.tileX,
					gy: firstMatch.tileY,
					plane: firstMatch.level,
					locId: gpuHit.interactId,
					locType,
					rotation: firstMatch.rotation
				}
			}

			if (matchCount > 1 && sq) {
				const hasRay = this.computeCursorRay(u, v)
				const sx = Math.max(1, locType?.sizeX ?? 1)
				const sy = Math.max(1, locType?.sizeY ?? 1)
				const estH = Math.max(
					1.6,
					Math.min(6, ((locType?.modelSizeHeight ?? 128) / 128) * 3.0)
				)
				let bestPlacement: LocPlacement | undefined
				let bestScore = Infinity
				if (hasRay) {
					for (const p of sq.locPlacements) {
						if (!matchesLocId(p)) continue
						const swapped = p.rotation === 1 || p.rotation === 3
						const effX = swapped ? sy : sx
						const effY = swapped ? sx : sy
						const baseY = this.getTileHeight(p.tileX + effX * 0.5, p.tileY + effY * 0.5, p.level)
						const score = scoreAabbAgainstRay(
							this.rayOrig,
							this.rayDir,
							p.tileX - 0.1,
							baseY - 0.1,
							p.tileY - 0.1,
							p.tileX + effX + 0.1,
							baseY + estH,
							p.tileY + effY + 0.1,
							p.level - this.plane
						)
						if (score < bestScore) {
							bestScore = score
							bestPlacement = p
						}
					}
				}
				if (bestPlacement) {
					return {
						gx: bestPlacement.tileX,
						gy: bestPlacement.tileY,
						plane: bestPlacement.level,
						locId: gpuHit.interactId,
						locType,
						rotation: bestPlacement.rotation
					}
				}
			}

			const groundHit = this.raycastTerrain(u, v)
			if (groundHit) {
				return {
					gx: Math.floor(groundHit.gx),
					gy: Math.floor(groundHit.gy),
					plane: this.plane,
					locId: gpuHit.interactId,
					locType
				}
			}
			return null
		}

		if (gpuHit.interactType === InteractType.NPC) {
			let npcType: NpcType | undefined
			try {
				npcType = this.ctx.npcTypeLoader.load(gpuHit.interactId)
			} catch {
				npcType = undefined
			}

			if (sq && sq.npcs.length > 0) {
				const mapBaseX = sq.mapX * Scene.MAP_SQUARE_SIZE
				const mapBaseY = sq.mapY * Scene.MAP_SQUARE_SIZE

				let firstMatch: Npc | undefined
				let matchCount = 0
				for (const npc of sq.npcs) {
					if (npc.npcType.id !== gpuHit.interactId) continue
					if (this.getNpcBehavior(npc.npcType) === "hidden") continue
					if (matchCount === 0) firstMatch = npc
					matchCount++
				}

				if (matchCount === 1 && firstMatch) {
					const sz = Math.max(1, firstMatch.getSize())
					return {
						gx: npcCenterToSwTile(mapBaseX, firstMatch.x, sz),
						gy: npcCenterToSwTile(mapBaseY, firstMatch.y, sz),
						plane: firstMatch.level,
						npcId: gpuHit.interactId,
						npcType: firstMatch.npcType ?? npcType,
						size: sz,
						spawnGx: mapBaseX + firstMatch.spawnX,
						spawnGy: mapBaseY + firstMatch.spawnY
					}
				}

				if (matchCount > 1) {
					const hasRay = this.computeCursorRay(u, v)
					let bestNpc: Npc | undefined
					let bestScore = Infinity
					if (hasRay) {
						for (const npc of sq.npcs) {
							if (npc.npcType.id !== gpuHit.interactId) continue
							if (this.getNpcBehavior(npc.npcType) === "hidden") continue
							const sz = Math.max(1, npc.getSize())
							const cx = mapBaseX + npc.x / 128
							const cz = mapBaseY + npc.y / 128
							const half = sz * 0.5 + 0.1
							const estH = Math.max(
								1.4,
								Math.min(5, ((npc.npcType.heightScale || 128) / 128) * 2.1)
							)
							const baseY = this.getTileHeight(cx, cz, npc.level)
							const score = scoreAabbAgainstRay(
								this.rayOrig,
								this.rayDir,
								cx - half,
								baseY - 0.1,
								cz - half,
								cx + half,
								baseY + estH,
								cz + half,
								npc.level - this.plane
							)
							if (score < bestScore) {
								bestScore = score
								bestNpc = npc
							}
						}
					}
					if (bestNpc) {
						const sz = Math.max(1, bestNpc.getSize())
						return {
							gx: npcCenterToSwTile(mapBaseX, bestNpc.x, sz),
							gy: npcCenterToSwTile(mapBaseY, bestNpc.y, sz),
							plane: bestNpc.level,
							npcId: gpuHit.interactId,
							npcType: bestNpc.npcType ?? npcType,
							size: sz,
							spawnGx: mapBaseX + bestNpc.spawnX,
							spawnGy: mapBaseY + bestNpc.spawnY
						}
					}
				}

				const groundHit = this.raycastTerrain(u, v)
				if (groundHit) {
					return {
						gx: Math.floor(groundHit.gx),
						gy: Math.floor(groundHit.gy),
						plane: this.plane,
						npcId: gpuHit.interactId,
						npcType,
						size: npcType?.size ?? 1
					}
				}
				return null
			}

			let firstMatch: NpcPlacement | undefined
			let matchCount = 0
			if (sq) {
				for (const p of sq.npcPlacements) {
					if (p.id !== gpuHit.interactId) continue
					if (matchCount === 0) firstMatch = p
					matchCount++
				}
			}

			if (matchCount === 1 && firstMatch) {
				return {
					gx: firstMatch.tileX,
					gy: firstMatch.tileY,
					plane: firstMatch.level,
					npcId: gpuHit.interactId,
					npcType,
					size: firstMatch.size,
					spawnGx: firstMatch.tileX,
					spawnGy: firstMatch.tileY
				}
			}

			if (matchCount > 1 && sq) {
				const hasRay = this.computeCursorRay(u, v)
				let bestPlacement: NpcPlacement | undefined
				let bestScore = Infinity
				if (hasRay) {
					for (const p of sq.npcPlacements) {
						if (p.id !== gpuHit.interactId) continue
						const sz = Math.max(1, p.size)
						const cx = p.tileX + sz * 0.5
						const cz = p.tileY + sz * 0.5
						const baseY = this.getTileHeight(cx, cz, p.level)
						const score = scoreAabbAgainstRay(
							this.rayOrig,
							this.rayDir,
							p.tileX - 0.1,
							baseY - 0.1,
							p.tileY - 0.1,
							p.tileX + sz + 0.1,
							baseY + 2.2,
							p.tileY + sz + 0.1,
							p.level - this.plane
						)
						if (score < bestScore) {
							bestScore = score
							bestPlacement = p
						}
					}
				}
				if (bestPlacement) {
					return {
						gx: bestPlacement.tileX,
						gy: bestPlacement.tileY,
						plane: bestPlacement.level,
						npcId: gpuHit.interactId,
						npcType,
						size: bestPlacement.size,
						spawnGx: bestPlacement.tileX,
						spawnGy: bestPlacement.tileY
					}
				}
			}

			const groundHit = this.raycastTerrain(u, v)
			if (groundHit) {
				return {
					gx: Math.floor(groundHit.gx),
					gy: Math.floor(groundHit.gy),
					plane: this.plane,
					npcId: gpuHit.interactId,
					npcType,
					size: npcType?.size ?? 1
				}
			}
			return null
		}

		return null
	}

	/**
	 * Reads the clean, pre-overlay rendered scene buffer (`textureFramebuffer`) into a top-down
	 * RGBA `Uint8ClampedArray`. Overlays drawn in `setOverlayHook` never appear in these pixels.
	 */
	readCleanScenePixels(): CleanScenePixels {
		if (!this.gl || !this.app || !this.textureFramebuffer) {
			return { rgba: new Uint8ClampedArray(0), width: 0, height: 0 }
		}
		const gl = this.gl
		const width = this.app.width
		const height = this.app.height
		const raw = new Uint8Array(width * height * 4)

		this.app.readFramebuffer(this.textureFramebuffer)
		gl.readBuffer(gl.COLOR_ATTACHMENT0)
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw)
		this.app.defaultReadFramebuffer()

		// Flip Y so row 0 is the top of the canvas (matches standard ImageData / 2D canvas)
		const flipped = new Uint8ClampedArray(width * height * 4)
		const rowBytes = width * 4
		for (let y = 0; y < height; y++) {
			const srcOff = (height - 1 - y) * rowBytes
			const dstOff = y * rowBytes
			flipped.set(raw.subarray(srcOff, srcOff + rowBytes), dstOff)
		}

		return { rgba: flipped, width, height }
	}

	/**
	 * Reads a small top-down RGBA sub-rectangle `(x, y, width, height)` directly from the clean
	 * pre-overlay `textureFramebuffer` (`COLOR_ATTACHMENT0`), clamped to framebuffer bounds.
	 * Designed for sub-millisecond zoom-loupe sampling (e.g. 11x11 pixels).
	 */
	readScenePatch(x: number, y: number, width: number, height: number): CleanScenePixels {
		if (!this.gl || !this.app || !this.textureFramebuffer) {
			return { rgba: new Uint8ClampedArray(0), width: 0, height: 0 }
		}
		const fbW = this.app.width
		const fbH = this.app.height
		const reqW = Math.floor(width)
		const reqH = Math.floor(height)
		if (fbW <= 0 || fbH <= 0 || reqW <= 0 || reqH <= 0) {
			return { rgba: new Uint8ClampedArray(0), width: 0, height: 0 }
		}

		const startX = Math.floor(x)
		const startY = Math.floor(y)
		const x0 = clamp(startX, 0, fbW)
		const y0 = clamp(startY, 0, fbH)
		const x1 = clamp(startX + reqW, 0, fbW)
		const y1 = clamp(startY + reqH, 0, fbH)
		const rw = x1 - x0
		const rh = y1 - y0
		if (rw <= 0 || rh <= 0) {
			return { rgba: new Uint8ClampedArray(0), width: 0, height: 0 }
		}

		const gl = this.gl
		const raw = new Uint8Array(rw * rh * 4)
		this.app.readFramebuffer(this.textureFramebuffer)
		gl.readBuffer(gl.COLOR_ATTACHMENT0)
		gl.readPixels(x0, fbH - y1, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, raw)
		this.app.defaultReadFramebuffer()

		const flipped = new Uint8ClampedArray(rw * rh * 4)
		const rowBytes = rw * 4
		for (let row = 0; row < rh; row++) {
			const srcOff = (rh - 1 - row) * rowBytes
			const dstOff = row * rowBytes
			flipped.set(raw.subarray(srcOff, srcOff + rowBytes), dstOff)
		}

		return { rgba: flipped, width: rw, height: rh }
	}

	/** Configures the real-time 60 FPS GPU Color Debug shader pass (or pass `null` to disable). */
	setColorDebugState(state: GpuColorDebugState | null): void {
		this.colorDebugState = state
	}

	setBeforeColorDebugHook(fn: (() => void) | null): void {
		this.beforeColorDebugHook = fn
	}

	setOverlayHook(fn: OverlayHook | null, hasContent?: () => boolean): void {
		this.overlayHook = fn
		this.overlayHasContent = hasContent ?? null
	}

	onFrame(cb: (state: CameraState, dt: number) => void): () => void {
		this.frameListeners.add(cb)
		return () => this.frameListeners.delete(cb)
	}

	onMove(cb: (pos: MoveEvent) => void): () => void {
		this.moveListeners.add(cb)
		return () => this.moveListeners.delete(cb)
	}

	onStatus(cb: (status: ViewerStatus) => void): () => void {
		this.statusListeners.add(cb)
		return () => this.statusListeners.delete(cb)
	}

	// ---- Private initialization ----

	private initWebGL(canvas: HTMLCanvasElement): void {
		this.app = PicoGL.createApp(canvas)
		this.gl = this.app.gl as WebGL2RenderingContext

		optimizeProvokingVertex(this.gl)

		const state = this.app.state as unknown as { extensions: { multiDrawInstanced?: unknown } }
		const ext = this.gl.getExtension("WEBGL_multi_draw")
		PicoGL.WEBGL_INFO.MULTI_DRAW_INSTANCED = ext as never
		state.extensions.multiDrawInstanced = ext
		this.hasMultiDraw = !!ext

		this.gl.getExtension("EXT_color_buffer_float")
		this.gl.getExtension("EXT_float_blend")

		this.app.enable(PicoGL.CULL_FACE)
		this.app.enable(PicoGL.DEPTH_TEST)
		this.app.depthFunc(PicoGL.LEQUAL)
		this.app.enable(PicoGL.BLEND)
		this.app.blendFunc(PicoGL.SRC_ALPHA, PicoGL.ONE_MINUS_SRC_ALPHA)
		this.app.clearColor(0, 0, 0, 1)

		this.quadPositions = this.app.createVertexBuffer(
			PicoGL.FLOAT,
			2,
			new Float32Array([-1, 1, -1, -1, 1, -1, -1, 1, 1, -1, 1, 1])
		)
		this.quadArray = this.app.createVertexArray().vertexAttributeBuffer(0, this.quadPositions)

		this.sceneUniformBuffer = this.app.createUniformBuffer([
			PicoGL.FLOAT_MAT4, // u_viewProjMatrix
			PicoGL.FLOAT_MAT4, // u_viewMatrix
			PicoGL.FLOAT_MAT4, // u_projectionMatrix
			PicoGL.FLOAT_VEC4, // u_skyColor
			PicoGL.FLOAT_VEC2, // u_cameraPos
			PicoGL.FLOAT, // u_renderDistance
			PicoGL.FLOAT, // u_fogDepth
			PicoGL.FLOAT, // u_currentTime
			PicoGL.FLOAT, // u_brightness
			PicoGL.FLOAT, // u_colorBanding
			PicoGL.FLOAT // u_isNewTextureAnim
		])

		this.colorDebugPass = new ColorDebugPass(this.gl)
	}

	private async initShaders(): Promise<void> {
		if (!this.app || !this.quadArray) return
		const programs = await this.app.createPrograms(
			createMainProgram(this.hasMultiDraw, false),
			createMainProgram(this.hasMultiDraw, true),
			createNpcProgram(this.hasMultiDraw, true),
			FRAME_PROGRAM,
			FRAME_FXAA_PROGRAM
		)
		const [mainProgram, mainAlphaProgram, npcProgram, frameProgram, frameFxaaProgram] = programs
		this.mainProgram = mainProgram
		this.mainAlphaProgram = mainAlphaProgram
		this.npcProgram = npcProgram
		this.frameProgram = frameProgram
		this.frameFxaaProgram = frameFxaaProgram

		this.frameDrawCall = this.app.createDrawCall(frameProgram, this.quadArray)
		this.frameFxaaDrawCall = this.app.createDrawCall(frameFxaaProgram, this.quadArray)
	}

	private initFramebuffers(): void {
		if (!this.app) return
		this.colorTarget = this.app.createRenderbuffer(this.app.width, this.app.height, PicoGL.RGBA8, 0)
		this.interactTarget = this.app.createRenderbuffer(
			this.app.width,
			this.app.height,
			PicoGL.RG32F,
			0
		)
		this.depthTarget = this.app.createRenderbuffer(
			this.app.width,
			this.app.height,
			PicoGL.DEPTH_COMPONENT24,
			0
		)
		this.framebuffer = this.app
			.createFramebuffer()
			.colorTarget(0, this.colorTarget)
			.colorTarget(1, this.interactTarget)
			.depthTarget(this.depthTarget)

		this.textureColorTarget = this.app.createTexture2D(this.app.width, this.app.height, {
			minFilter: PicoGL.LINEAR,
			magFilter: PicoGL.LINEAR
		})
		this.textureFramebuffer = this.app.createFramebuffer().colorTarget(0, this.textureColorTarget)
	}

	private initTextures(): void {
		if (!this.app || !this.gl || !this.ctx) return
		const atlas = this.preloadedResources
			? viewer3DPreloader.getOrBuildTextureAtlas(this.preloadedResources)
			: buildPackedTextureAtlas(this.ctx.textureLoader)

		this.textureIds = atlas.textureIds
		this.loadedTextureIds.clear()
		for (const id of this.textureIds) {
			this.loadedTextureIds.add(id)
		}
		const textureCount = this.textureIds.length

		this.textureArray?.delete()
		this.textureArray = createTextureArray(
			this.app,
			new Uint8Array(atlas.pixels.buffer),
			TEXTURE_SIZE,
			TEXTURE_SIZE,
			textureCount + 1,
			{}
		)
		this.textureArray.bind(0)
		this.gl.texParameteri(
			PicoGL.TEXTURE_2D_ARRAY,
			PicoGL.TEXTURE_MIN_FILTER,
			PicoGL.LINEAR_MIPMAP_LINEAR
		)
		this.gl.texParameteri(PicoGL.TEXTURE_2D_ARRAY, PicoGL.TEXTURE_MAG_FILTER, PicoGL.LINEAR)
		const maxAniso = Math.min(8, PicoGL.WEBGL_INFO.MAX_TEXTURE_ANISOTROPY || 1)
		if (maxAniso > 1) {
			this.gl.texParameteri(PicoGL.TEXTURE_2D_ARRAY, PicoGL.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso)
		}

		this.textureMaterials?.delete()
		this.textureMaterials = this.app.createTexture2D(atlas.matData, textureCount + 1, 1, {
			minFilter: PicoGL.NEAREST,
			magFilter: PicoGL.NEAREST,
			internalFormat: PicoGL.RGBA8I
		})
	}

	private updateTextureArray(textures: Map<number, Int32Array>): void {
		if (!this.textureArray || !this.gl || textures.size === 0) return
		let updated = 0
		for (const [id, pixels] of textures) {
			if (this.loadedTextureIds.has(id)) continue
			const index = this.textureIds.indexOf(id) + 1
			if (index <= 0) continue
			this.textureArray.bind(0)
			this.gl.texSubImage3D(
				PicoGL.TEXTURE_2D_ARRAY,
				0,
				0,
				0,
				index,
				TEXTURE_SIZE,
				TEXTURE_SIZE,
				1,
				PicoGL.RGBA,
				PicoGL.UNSIGNED_BYTE,
				new Uint8Array(pixels.buffer)
			)
			this.loadedTextureIds.add(id)
			updated++
		}
		if (updated > 0) {
			this.gl.generateMipmap(PicoGL.TEXTURE_2D_ARRAY)
		}
	}

	// ---- Streaming & rebuilding ----

	private getEffectiveMaxLevel(): number {
		return this.preset.hideRoofs ? this.plane : Scene.MAX_LEVELS - 1
	}

	private rebuildAllMaps(): void {
		this.buildGeneration++
		this.mapsToUpload.length = 0
		this.workerClient?.clearQueuedBuilds()
		if (this.mapManager && this.ctx) {
			this.mapManager.init(this.ctx.mapFileLoader.mapFileIndex, false)
		}
	}

	private loadNpcListFallback(signal?: AbortSignal): Promise<Map<string, NpcSpawnPoint[]>> {
		if (this.npcListFallbackPromise) return this.npcListFallbackPromise

		this.npcListFallbackPromise = (async () => {
			const index = new Map<string, NpcSpawnPoint[]>()
			const preferLocal =
				typeof location !== "undefined" &&
				(location.hostname === "localhost" ||
					location.hostname === "127.0.0.1" ||
					new URLSearchParams(location.search).get("data") === "local")
			const candidates: string[] = []
			if (this.dataBase) {
				candidates.push(`${this.dataBase}data_osrs/NPCList_OSRS.json`)
			}
			if (preferLocal || !this.dataBase) {
				candidates.push("data_osrs/NPCList_OSRS.json")
			}

			for (const url of candidates) {
				try {
					const res = await fetch(url, { ...PRIVACY_FETCH_INIT, signal })
					if (!res.ok) continue
					const json: unknown = await res.json()
					if (!Array.isArray(json)) continue

					const seen = new Set<string>()
					for (const item of json as Array<{
						id?: unknown
						p?: unknown
						x?: unknown
						y?: unknown
					}>) {
						if (!item || typeof item !== "object") continue
						const id = Number(item.id)
						const level = Number(item.p ?? 0)
						const tileX = Math.round(Number(item.x))
						const tileY = Math.round(Number(item.y))
						if (
							!Number.isFinite(id) ||
							id < 0 ||
							!Number.isFinite(level) ||
							level < 0 ||
							level > 3 ||
							!Number.isFinite(tileX) ||
							!Number.isFinite(tileY)
						) {
							continue
						}
						const dedupKey = `${level}:${id}:${tileX}:${tileY}`
						if (seen.has(dedupKey)) continue
						seen.add(dedupKey)
						const mx = tileX >> 6
						const my = tileY >> 6
						const bucketKey = `${level}/${mx}-${my}`
						let list = index.get(bucketKey)
						if (!list) {
							list = []
							index.set(bucketKey, list)
						}
						list.push({ id, tileX, tileY, level })
					}
					return index
				} catch {
					// Try next candidate URL
				}
			}
			return index
		})()

		return this.npcListFallbackPromise
	}

	private fetchPlaneNpcSpawns(
		plane: number,
		mapX: number,
		mapY: number,
		signal?: AbortSignal
	): Promise<NpcSpawnPoint[]> {
		const key = `${plane}/${mapX}-${mapY}`
		const cached = this.npcSpawnsCache.get(key)
		if (cached) return Promise.resolve(cached)
		const inflight = this.npcSpawnsInflight.get(key)
		if (inflight) return inflight

		const preferLocal =
			typeof location !== "undefined" &&
			(location.hostname === "localhost" ||
				location.hostname === "127.0.0.1" ||
				new URLSearchParams(location.search).get("data") === "local")
		const primaryUrl = `${this.dataBase}data_osrs/simba_npcs/${plane}/${mapX}-${mapY}.json${this.tileStamp}`
		const localUrl = `data_osrs/simba_npcs/${plane}/${mapX}-${mapY}.json`
		const mapMinX = mapX * Scene.MAP_SQUARE_SIZE
		const mapMaxX = mapMinX + Scene.MAP_SQUARE_SIZE - 1
		const mapMinY = mapY * Scene.MAP_SQUARE_SIZE
		const mapMaxY = mapMinY + Scene.MAP_SQUARE_SIZE - 1

		const task = (async (): Promise<NpcSpawnPoint[]> => {
			const tryFetchSimbaUrl = async (url: string): Promise<NpcSpawnPoint[] | null> => {
				try {
					const res = await fetch(url, { ...PRIVACY_FETCH_INIT, signal })
					if (!res.ok) return null
					const json: unknown = await res.json()
					if (!Array.isArray(json)) return null
					const spawns: NpcSpawnPoint[] = []
					const seen = new Set<string>()
					for (const item of json as RawSimbaNpcEntry[]) {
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

							const dedupKey = `${id}:${tileX}:${tileY}`
							if (seen.has(dedupKey)) continue
							seen.add(dedupKey)
							spawns.push({ id, tileX, tileY, level: plane })
						}
					}
					return spawns
				} catch {
					return null
				}
			}

			try {
				let spawns: NpcSpawnPoint[] | null = null
				if (!this.simbaNpcsUnavailable) {
					if (preferLocal && this.dataBase) {
						spawns = await tryFetchSimbaUrl(localUrl)
					}
					if (spawns === null) {
						spawns = await tryFetchSimbaUrl(primaryUrl)
					}
				}

				// Fall back to NPCList_OSRS.json when per-chunk simba_npcs files aren't hosted yet
				if (spawns === null) {
					if (this.dataBase && !preferLocal) {
						this.simbaNpcsUnavailable = true
					}
					const fallbackIndex = await this.loadNpcListFallback(signal)
					spawns = fallbackIndex.get(key) ?? []
				}

				this.npcSpawnsCache.set(key, spawns)
				return spawns
			} catch {
				return []
			}
		})().finally(() => {
			this.npcSpawnsInflight.delete(key)
		})

		this.npcSpawnsInflight.set(key, task)
		return task
	}

	private async fetchMapNpcSpawns(
		mapX: number,
		mapY: number,
		maxLevel: number,
		signal?: AbortSignal
	): Promise<NpcSpawnPoint[]> {
		const planes: Promise<NpcSpawnPoint[]>[] = []
		const clampedMax = clamp(maxLevel, 0, Scene.MAX_LEVELS - 1) | 0
		for (let p = 0; p <= clampedMax; p++) {
			planes.push(this.fetchPlaneNpcSpawns(p, mapX, mapY, signal))
		}
		const results = await Promise.all(planes)
		const combined: NpcSpawnPoint[] = []
		for (const list of results) {
			for (const s of list) combined.push(s)
		}
		return combined
	}

	private emitStreamingStatus(): void {
		if (!this.mapManager || this.destroyed) return
		const pending = this.mapManager.loadingMapIds.size + this.mapsToUpload.length
		const loaded = this.mapManager.mapSquares.size
		if (pending === 0 && loaded === 0) {
			if (this.lastStreamError) {
				this.emitStatus("error", this.lastStreamError)
			} else {
				this.emitStatus("ready", "No map squares at this location")
			}
			return
		}
		if (loaded > 0) {
			this.lastStreamError = null
		}
		let totalNpcs = 0
		for (const sq of this.mapManager.mapSquares.values()) {
			totalNpcs += sq.npcs.length
		}
		this.emitStatus(
			pending === 0 ? "ready" : "streaming",
			pending === 0
				? `Loaded ${loaded} maps · ${totalNpcs} NPCs`
				: loaded === 0
					? `Loading map squares (${pending} pending)...`
					: `Streaming (${loaded} loaded, ${pending} pending)...`
		)
	}

	private async streamMapSquare(mapX: number, mapY: number): Promise<void> {
		if (!this.ctx || !this.cacheStore || !this.mapManager) return
		const mapKey = (mapX << 8) | mapY
		const retryAfter = this.failedMapBackoff.get(mapKey)
		if (retryAfter !== undefined && performance.now() < retryAfter) {
			this.mapManager.cancelMap(mapX, mapY)
			return
		}

		const generation = this.buildGeneration
		const maxLevel = this.getEffectiveMaxLevel()
		const minimizeDrawCalls = !this.hasMultiDraw
		const signal = this.abortController?.signal
		this.emitStreamingStatus()

		// Instant path: reuse background-prebuilt center mapsquare from 2D idle warmup
		const prebuilt = viewer3DPreloader.takePrebuiltMap(mapX, mapY, maxLevel, minimizeDrawCalls)
		if (prebuilt) {
			if (prebuilt.animGroups) {
				for (const g of prebuilt.animGroups) {
					this.cacheStore.set(g.indexId, g.archiveId, g.bytes)
				}
			}
			this.failedMapBackoff.delete(mapKey)
			this.mapsToUpload.push(prebuilt.mapData)
			return
		}

		try {
			// Off-thread Web Worker build path (eliminates main-thread streaming hitches)
			if (this.workerClient?.isAvailable()) {
				try {
					const npcSpawns = await this.fetchMapNpcSpawns(mapX, mapY, maxLevel, signal)
					if (this.destroyed || generation !== this.buildGeneration) {
						this.mapManager?.cancelMap(mapX, mapY)
						return
					}
					const dx = mapX - this.camera.getMapX()
					const dy = mapY - this.camera.getMapY()
					const built = await this.workerClient.buildMapSquare({
						mapX,
						mapY,
						maxLevel,
						smoothTerrain: false,
						minimizeDrawCalls,
						loadedTextureIds: this.textureIds,
						npcSpawns,
						priority: dx * dx + dy * dy,
						signal
					})
					// Always ingest transferred animation groups before checking stale generation
					// because the worker tracks sentAnimKeys and won't resend them.
					if (built.animGroups && this.cacheStore) {
						for (const g of built.animGroups) {
							this.cacheStore.set(g.indexId, g.archiveId, g.bytes)
						}
					}
					if (this.destroyed || generation !== this.buildGeneration) {
						this.mapManager?.cancelMap(mapX, mapY)
						return
					}
					if (built.status === "canceled") {
						this.mapManager.cancelMap(mapX, mapY)
						this.emitStreamingStatus()
						return
					}
					if (built.status === "missing") {
						this.mapManager.addInvalidMap(mapX, mapY)
						this.emitStreamingStatus()
						return
					}
					if (built.status === "failed" || !built.exists || !built.mapData) {
						this.lastStreamError =
							built.message || `Failed to load map square (${mapX}, ${mapY})`
						this.failedMapBackoff.set(mapKey, performance.now() + 2500)
						this.mapManager.cancelMap(mapX, mapY)
						this.emitStreamingStatus()
						return
					}
					this.failedMapBackoff.delete(mapKey)
					this.mapsToUpload.push(built.mapData)
					return
				} catch {
					if (this.destroyed || generation !== this.buildGeneration) {
						this.mapManager?.cancelMap(mapX, mapY)
						return
					}
					// Fall through to main-thread builder if Worker fails
				}
			}

			const [exists, npcSpawns] = await Promise.all([
				this.cacheStore.prefetchMapSquare(this.ctx, mapX, mapY, signal),
				this.fetchMapNpcSpawns(mapX, mapY, maxLevel, signal)
			])
			if (this.destroyed || generation !== this.buildGeneration) {
				this.mapManager?.cancelMap(mapX, mapY)
				return
			}
			if (!exists) {
				this.mapManager.addInvalidMap(mapX, mapY)
				this.emitStreamingStatus()
				return
			}

			if (npcSpawns.length > 0) {
				const uniqueNpcIds = new Set<number>()
				for (const s of npcSpawns) uniqueNpcIds.add(s.id)
				await this.cacheStore.prefetchNpcModels(this.ctx, uniqueNpcIds, signal)
				if (this.destroyed || generation !== this.buildGeneration) {
					this.mapManager?.cancelMap(mapX, mapY)
					return
				}
			}

			// Yield to browser before CPU scene mesh generation so UI stays responsive
			await new Promise<void>((r) => setTimeout(r, 0))
			if (this.destroyed || generation !== this.buildGeneration) {
				this.mapManager?.cancelMap(mapX, mapY)
				return
			}

			const mapData = this.mapBuilder.build(this.ctx, {
				mapX,
				mapY,
				maxLevel,
				smoothTerrain: false,
				minimizeDrawCalls,
				loadedTextureIds: this.loadedTextureIds,
				npcSpawns
			})
			if (this.destroyed || generation !== this.buildGeneration) {
				this.mapManager?.cancelMap(mapX, mapY)
				return
			}
			this.failedMapBackoff.delete(mapKey)
			this.mapsToUpload.push(mapData)
		} catch (err) {
			if (!this.destroyed && generation === this.buildGeneration) {
				const isAbort = err instanceof DOMException && err.name === "AbortError"
				if (!isAbort) {
					this.lastStreamError =
						err instanceof Error ? err.message : `Failed to load map square (${mapX}, ${mapY})`
					this.failedMapBackoff.set(mapKey, performance.now() + 2500)
				}
				this.mapManager?.cancelMap(mapX, mapY)
				this.emitStreamingStatus()
			}
		}
	}

	private popClosestReadyMap(effectiveMaxLevel: number): SdMapData | undefined {
		const camMapX = this.camera.getMapX()
		const camMapY = this.camera.getMapY()

		while (this.mapsToUpload.length > 0) {
			let bestIdx = 0
			let bestDistSq = Infinity
			for (let i = 0; i < this.mapsToUpload.length; i++) {
				const m = this.mapsToUpload[i]
				const dx = m.mapX - camMapX
				const dy = m.mapY - camMapY
				const d2 = dx * dx + dy * dy
				if (d2 < bestDistSq) {
					bestDistSq = d2
					bestIdx = i
				}
			}
			const picked = this.mapsToUpload.splice(bestIdx, 1)[0]
			if (picked.maxLevel === effectiveMaxLevel) {
				return picked
			}
		}
		return undefined
	}

	private uploadReadyMapSquares(timeSec: number, maxUploads: number): void {
		if (
			!this.app ||
			!this.ctx ||
			!this.mapManager ||
			!this.mainProgram ||
			!this.mainAlphaProgram ||
			!this.npcProgram ||
			!this.textureArray ||
			!this.textureMaterials ||
			!this.sceneUniformBuffer ||
			this.mapsToUpload.length === 0
		) {
			return
		}

		const effectiveMaxLevel = this.getEffectiveMaxLevel()
		let uploaded = 0

		while (uploaded < maxUploads) {
			const mapData = this.popClosestReadyMap(effectiveMaxLevel)
			if (!mapData) break

			const sq = WebGLMapSquare.load(
				this.ctx.seqTypeLoader,
				this.ctx.npcTypeLoader,
				this.ctx.basTypeLoader,
				this.app,
				this.mainProgram,
				this.mainAlphaProgram,
				this.npcProgram,
				this.textureArray,
				this.textureMaterials,
				this.sceneUniformBuffer,
				mapData,
				timeSec,
				this.frameCount
			)
			this.mapManager.addMap(mapData.mapX, mapData.mapY, sq)
			this.updateTextureArray(mapData.loadedTextures)
			uploaded++
		}

		if (uploaded > 0) {
			this.emitStreamingStatus()
		}
	}

	// ---- Main render loop ----

	private scheduleFrame(): void {
		if (!this.isLoopActive()) return
		this.rafId = requestAnimationFrame((now) => {
			this.rafId = null
			if (!this.isLoopActive()) return
			const dt = Math.min(0.1, Math.max(0.001, (now - this.lastFrameTime) / 1000))
			this.lastFrameTime = now
			if (!this.contextLost) {
				try {
					this.renderFrame(now / 1000, dt)
				} catch (err) {
					console.error("3D renderFrame error:", err)
				}
			}
			this.scheduleFrame()
		})
	}

	private renderFrame(timeSec: number, dt: number): void {
		if (
			!this.app ||
			!this.gl ||
			!this.mapManager ||
			!this.sceneUniformBuffer ||
			!this.framebuffer ||
			!this.textureFramebuffer ||
			!this.frameDrawCall ||
			!this.textureArray ||
			!this.textureMaterials
		) {
			return
		}

		this.frameCount++
		this.updateNavigation(dt)
		this.updateCameraTransform()
		this.camera.update(this.app.width, this.app.height)
		this.computeYUpViewProj()

		// Prioritize center chunk first when no maps are on screen yet so first frame renders fastest
		const isColdBoot = this.mapManager.mapSquares.size === 0
		const orbitExtra =
			this.preset.cameraMode === "orbit"
				? Math.max(0, osrsZoomToOrbitDistance(this.preset.osrsZoom) - 24)
				: 0
		const effectiveDrawDistance = clamp(this.preset.drawDistance + orbitExtra, 32, 160)
		const streamDistance = isColdBoot ? 32 : effectiveDrawDistance
		const unloadDistance = 3
		this.mapManager.update(
			this.camera,
			this.frameCount,
			streamDistance,
			unloadDistance,
			isColdBoot ? 1 : undefined
		)

		this.cameraPosUni[0] = this.camera.getPosX()
		this.cameraPosUni[1] = this.camera.getPosZ()

		const fogDepth = this.preset.skybox
			? Math.min(32, effectiveDrawDistance * 0.35)
			: Math.min(12, effectiveDrawDistance * 0.45)

		this.sceneUniformBuffer
			.set(0, this.camera.viewProjMatrix as Float32Array)
			.set(1, this.camera.viewMatrix as Float32Array)
			.set(2, this.camera.projectionMatrix as Float32Array)
			.set(3, this.skyColor as Float32Array)
			.set(4, this.cameraPosUni as Float32Array)
			.set(5, effectiveDrawDistance as never)
			.set(6, fogDepth as never)
			.set(7, timeSec as never)
			.set(8, this.preset.brightness as never)
			.set(9, 255 as never)
			.set(10, 0 as never)
			.update()

		// Compute capped server (0.6s) and client (20ms) ticks for smooth NPC animation & wandering
		const tick = Math.floor(timeSec / 0.6)
		const ticksElapsed = Math.min(Math.max(0, tick - this.lastTick), 3)
		if (ticksElapsed > 0) {
			this.lastTick = tick
		}

		const clientTick = Math.floor(timeSec / 0.02)
		const clientTicksElapsed = Math.min(Math.max(0, clientTick - this.lastClientTick), 5)
		if (clientTicksElapsed > 0) {
			this.lastClientTick = clientTick
		}

		this.tickPass(timeSec, ticksElapsed, clientTicksElapsed)
		const npcDataTextureIndex = this.updateNpcDataTexture()
		const npcDataTexture = this.npcDataTextureBuffer[npcDataTextureIndex]

		// Render clean OSRS scene to offscreen framebuffer (color + interact + depth)
		this.app.enable(PicoGL.CULL_FACE)
		this.app.enable(PicoGL.DEPTH_TEST)
		this.app.depthMask(true)
		this.app.drawFramebuffer(this.framebuffer)
		this.app.clearColor(0, 0, 0, 1)
		this.app.clear()
		this.gl.clearBufferfv(PicoGL.COLOR, 0, this.skyColor as Float32Array)

		this.app.disable(PicoGL.BLEND)
		this.renderMapPass(false)
		this.renderOpaqueNpcPass(npcDataTextureIndex, npcDataTexture)

		this.app.enable(PicoGL.BLEND)
		this.app.blendFunc(PicoGL.SRC_ALPHA, PicoGL.ONE_MINUS_SRC_ALPHA)
		this.renderMapPass(true)
		this.renderTransparentNpcPass(npcDataTextureIndex, npcDataTexture)

		// Blit clean color target into textureFramebuffer (used by readCleanScenePixels & screen quad)
		this.app.readFramebuffer(this.framebuffer)
		this.app.drawFramebuffer(this.textureFramebuffer)
		this.gl.readBuffer(PicoGL.COLOR_ATTACHMENT0)
		this.app.blitFramebuffer(PicoGL.COLOR_BUFFER_BIT)

		// Present clean scene to canvas default framebuffer
		this.app.disable(PicoGL.DEPTH_TEST)
		this.app.depthMask(false)
		this.app.disable(PicoGL.BLEND)
		this.app.defaultDrawFramebuffer().clear()
		this.frameDrawCall.texture("u_frame", this.textureFramebuffer.colorAttachments[0])
		this.frameDrawCall.draw()

		// Optional 60 FPS GPU Color Debug overlay pass (directly onto default framebuffer, zero readPixels)
		if (this.colorDebugPass && this.colorDebugState?.enabled && this.textureColorTarget) {
			if (this.beforeColorDebugHook) {
				this.syncCachedCameraState()
				this.beforeColorDebugHook()
			}
			const sceneTex = (this.textureColorTarget as unknown as { texture: WebGLTexture | null })
				.texture
			if (sceneTex && this.colorDebugState?.enabled) {
				this.colorDebugPass.render(
					this.gl,
					sceneTex,
					this.app.width,
					this.app.height,
					this.colorDebugState
				)
				this.resetPicoStateAfterOverlay()
			}
		}

		// Invoke optional overlay hook AFTER clean scene presentation (reusing cached CameraState)
		const hasOverlayToDraw =
			this.overlayHook !== null &&
			(this.overlayHasContent === null || this.overlayHasContent())
		const needsCamState = hasOverlayToDraw || this.frameListeners.size > 0
		const camState = needsCamState ? this.syncCachedCameraState() : null

		if (hasOverlayToDraw && this.overlayHook && camState) {
			// Blit scene depth to default framebuffer so 3D overlays can depth-test if desired
			this.app.readFramebuffer(this.framebuffer)
			this.app.defaultDrawFramebuffer()
			try {
				this.gl.blitFramebuffer(
					0,
					0,
					this.app.width,
					this.app.height,
					0,
					0,
					this.app.width,
					this.app.height,
					this.gl.DEPTH_BUFFER_BIT,
					this.gl.NEAREST
				)
			} catch {
				// Ignore depth format mismatch on drivers without matching default depth format
			}
			this.app.defaultReadFramebuffer()

			this.cachedOverlayCtx.gl = this.gl
			this.cachedOverlayCtx.width = this.app.width
			this.cachedOverlayCtx.height = this.app.height
			this.overlayHook(this.cachedOverlayCtx)
			this.resetPicoStateAfterOverlay()
		}

		// Upload up to 2 closest built mapsquares per frame for fast streaming & smooth frame pacing
		this.uploadReadyMapSquares(timeSec, MAX_UPLOADS_PER_FRAME)

		this.camera.onFrameEnd()

		if (this.frameListeners.size > 0 && camState) {
			for (const cb of this.frameListeners) cb(camState, dt)
		}
	}

	private renderMapPass(isAlpha: boolean): void {
		if (!this.mapManager) return
		const camMapX = this.camera.getMapX()
		const camMapY = this.camera.getMapY()
		const count = this.mapManager.visibleMapCount

		const start = isAlpha ? count - 1 : 0
		const end = isAlpha ? -1 : count
		const step = isAlpha ? -1 : 1

		for (let i = start; i !== end; i += step) {
			const sq: WebGLMapSquare = this.mapManager.visibleMaps[i]
			const dist = sq.getMapDistance(camMapX, camMapY)
			// Use interact draw calls for mapsquares near the camera so pickAtScreen gets exact Loc IDs
			const isInteract = dist <= 1
			const isLod = dist >= 4
			const { drawCall, drawRanges } = sq.getDrawCall(isAlpha, isInteract, isLod)

			for (const loc of sq.locsAnimated) {
				const frames = isAlpha ? loc.anim.framesAlpha : loc.anim.frames
				if (!frames) continue
				const frame = frames[loc.frame | 0]
				const idx = loc.getDrawRangeIndex(isAlpha, isInteract, isLod)
				if (idx !== -1 && frame) {
					const dc = drawCall as unknown as { offsets: number[]; numElements: number[] }
					dc.offsets[idx] = frame[0]
					dc.numElements[idx] = frame[1]
					drawRanges[idx] = frame
				}
			}

			if (this.hasMultiDraw) {
				drawCall.draw()
			} else {
				for (let r = 0; r < drawRanges.length; r++) {
					drawCall.uniform("u_drawId", r)
					drawCall.drawRanges(drawRanges[r])
					drawCall.draw()
				}
			}
		}
	}

	private getNpcBehavior(npcType: NpcType): EntityBehavior {
		return isMonsterNpc(npcType) ? this.preset.monsterBehavior : this.preset.npcBehavior
	}

	private tickPass(timeSec: number, ticksElapsed: number, clientTicksElapsed: number): void {
		if (!this.mapManager) return
		const cycle = timeSec / 0.02
		const seqTypeLoader = this.ctx?.seqTypeLoader
		const seqFrameLoader = this.ctx?.seqFrameLoader

		// Reset this frame's write slot across all loaded maps so offscreen maps never leak stale offsets
		const writeSlot = this.frameCount % this.npcDataTextureBuffer.length
		for (const sq of this.mapManager.mapSquares.values()) {
			sq.npcDataTextureOffsets[writeSlot] = -1
		}

		this.npcRenderCount = 0
		for (let i = 0; i < this.mapManager.visibleMapCount; i++) {
			const map = this.mapManager.visibleMaps[i]

			if (seqFrameLoader) {
				for (const loc of map.locsAnimated) {
					try {
						loc.update(seqFrameLoader, cycle)
					} catch {
						// Ignore missing anim frame
					}
				}
			}

			if (map.npcs.length > 0) {
				for (let t = 0; t < ticksElapsed; t++) {
					for (const npc of map.npcs) {
						if (this.getNpcBehavior(npc.npcType) === "moving") {
							try {
								npc.updateServerMovement(this.pathfinder, map.borderSize, map.collisionMaps)
							} catch {
								// Ignore pathfinder edge cases
							}
						}
					}
				}

				if (seqTypeLoader && seqFrameLoader) {
					for (let t = 0; t < clientTicksElapsed; t++) {
						for (const npc of map.npcs) {
							if (this.getNpcBehavior(npc.npcType) === "moving") {
								try {
									npc.updateMovement(seqTypeLoader, seqFrameLoader)
								} catch {
									// Ignore missing seq frame
								}
							}
						}
					}
				}

				this.addNpcRenderData(map)
			}
		}
	}

	private addNpcRenderData(map: WebGLMapSquare): void {
		const npcs = map.npcs
		if (npcs.length === 0) return

		const writeSlot = this.frameCount % map.npcDataTextureOffsets.length
		map.npcDataTextureOffsets[writeSlot] = this.npcRenderCount

		const newCount = this.npcRenderCount + npcs.length
		if (this.npcRenderData.length / 4 < newCount) {
			const newData = new Uint16Array(Math.ceil((newCount * 2) / 16) * 16 * 4)
			newData.set(this.npcRenderData)
			this.npcRenderData = newData
		}

		for (const npc of npcs) {
			let offset = this.npcRenderCount * 4
			const tileX = clamp(npc.x >> 7, 0, Scene.MAP_SQUARE_SIZE - 1)
			const tileY = clamp(npc.y >> 7, 0, Scene.MAP_SQUARE_SIZE - 1)

			let renderPlane = npc.level
			if (renderPlane < 3 && (map.getTileRenderFlag(1, tileX, tileY) & 0x2) === 2) {
				renderPlane++
			}

			this.npcRenderData[offset++] = npc.x
			this.npcRenderData[offset++] = npc.y
			this.npcRenderData[offset++] = (npc.rotation << 2) | renderPlane
			this.npcRenderData[offset++] = npc.npcType.id

			this.npcRenderCount++
		}
	}

	private updateNpcDataTexture(): number {
		if (!this.app) return 0
		const newIndex = this.frameCount % this.npcDataTextureBuffer.length
		const readIndex = (this.frameCount + 1) % this.npcDataTextureBuffer.length

		const neededRows = Math.max(Math.ceil(this.npcRenderCount / 16), 1)
		let tex = this.npcDataTextureBuffer[newIndex]
		if (!tex) {
			const viewLen = 16 * neededRows * 4
			if (this.npcRenderData.length < viewLen) {
				const grown = new Uint16Array(viewLen)
				grown.set(this.npcRenderData)
				this.npcRenderData = grown
			}
			tex = this.app.createTexture2D(this.npcRenderData.subarray(0, viewLen), 16, neededRows, {
				internalFormat: PicoGL.RGBA16UI,
				minFilter: PicoGL.NEAREST,
				magFilter: PicoGL.NEAREST
			})
			this.npcDataTextureBuffer[newIndex] = tex
		} else {
			if (tex.height < neededRows) {
				tex.resize(16, neededRows)
			}
			const viewLen = 16 * tex.height * 4
			if (this.npcRenderData.length < viewLen) {
				const grown = new Uint16Array(viewLen)
				grown.set(this.npcRenderData)
				this.npcRenderData = grown
			}
			tex.data(this.npcRenderData.subarray(0, viewLen))
		}

		return readIndex
	}

	private renderOpaqueNpcPass(
		npcDataTextureIndex: number,
		npcDataTexture: Texture | undefined
	): void {
		if (
			!this.mapManager ||
			!npcDataTexture ||
			(this.preset.npcBehavior === "hidden" && this.preset.monsterBehavior === "hidden")
		) {
			return
		}

		for (let i = 0; i < this.mapManager.visibleMapCount; i++) {
			const map = this.mapManager.visibleMaps[i]
			const npcs = map.npcs
			if (npcs.length === 0) continue

			const dataOffset = map.npcDataTextureOffsets[npcDataTextureIndex]
			if (dataOffset === -1) continue

			const { drawCall, drawRanges } = map.drawCallNpc
			const dc = drawCall as unknown as { offsets: Int32Array; numElements: Int32Array }

			let hasOpaque = false
			for (let j = 0; j < npcs.length; j++) {
				const npc = npcs[j]
				let frame: DrawRange = NULL_DRAW_RANGE
				if (this.getNpcBehavior(npc.npcType) !== "hidden") {
					const anim = npc.getAnimationFrames()
					const frameId = npc.movementFrame | 0
					frame = anim.frames[frameId] ?? anim.frames[0] ?? NULL_DRAW_RANGE
				}
				if (frame[1] > 0) hasOpaque = true
				dc.offsets[j] = frame[0]
				dc.numElements[j] = frame[1]
				drawRanges[j] = frame
			}
			if (!hasOpaque) continue

			drawCall.uniform("u_npcDataOffset", dataOffset)
			drawCall.texture("u_npcDataTexture", npcDataTexture)

			if (this.hasMultiDraw) {
				drawCall.draw()
			} else {
				for (let r = 0; r < drawRanges.length; r++) {
					if (drawRanges[r][1] === 0 || drawRanges[r][2] === 0) continue
					drawCall.uniform("u_drawId", r)
					drawCall.drawRanges(drawRanges[r])
					drawCall.draw()
				}
			}
		}
	}

	private renderTransparentNpcPass(
		npcDataTextureIndex: number,
		npcDataTexture: Texture | undefined
	): void {
		if (
			!this.mapManager ||
			!npcDataTexture ||
			(this.preset.npcBehavior === "hidden" && this.preset.monsterBehavior === "hidden")
		) {
			return
		}

		for (let i = this.mapManager.visibleMapCount - 1; i >= 0; i--) {
			const map = this.mapManager.visibleMaps[i]
			const npcs = map.npcs
			if (npcs.length === 0) continue

			const dataOffset = map.npcDataTextureOffsets[npcDataTextureIndex]
			if (dataOffset === -1) continue

			const { drawCall, drawRanges } = map.drawCallNpc
			const dc = drawCall as unknown as { offsets: Int32Array; numElements: Int32Array }

			let hasAlpha = false
			for (let j = 0; j < npcs.length; j++) {
				const npc = npcs[j]
				let frame: DrawRange = NULL_DRAW_RANGE
				if (this.getNpcBehavior(npc.npcType) !== "hidden") {
					const anim = npc.getAnimationFrames()
					if (anim.framesAlpha) {
						const frameId = npc.movementFrame | 0
						frame = anim.framesAlpha[frameId] ?? anim.framesAlpha[0] ?? NULL_DRAW_RANGE
					}
				}
				if (frame[1] > 0) hasAlpha = true
				dc.offsets[j] = frame[0]
				dc.numElements[j] = frame[1]
				drawRanges[j] = frame
			}
			if (!hasAlpha) continue

			drawCall.uniform("u_npcDataOffset", dataOffset)
			drawCall.texture("u_npcDataTexture", npcDataTexture)

			if (this.hasMultiDraw) {
				drawCall.draw()
			} else {
				for (let r = 0; r < drawRanges.length; r++) {
					if (drawRanges[r][1] === 0 || drawRanges[r][2] === 0) continue
					drawCall.uniform("u_drawId", r)
					drawCall.drawRanges(drawRanges[r])
					drawCall.draw()
				}
			}
		}
	}

	private resetPicoStateAfterOverlay(): void {
		if (!this.app || !this.gl) return
		const state = this.app.state as unknown as {
			program: unknown
			vertexArray: unknown
			activeTexture: number
			textures: unknown[]
			framebuffers: Record<number, unknown>
		}
		this.gl.bindVertexArray(null)
		this.gl.useProgram(null)
		this.gl.bindBuffer(this.gl.ARRAY_BUFFER, null)
		this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, null)
		state.program = null
		state.vertexArray = null
		state.activeTexture = -1
		state.textures.fill(null)
		state.framebuffers[this.gl.DRAW_FRAMEBUFFER] = null
		state.framebuffers[this.gl.READ_FRAMEBUFFER] = null
		this.app.viewport(0, 0, this.app.width, this.app.height)
	}

	// ---- Camera, navigation & picking math ----

	private applyPresetUniforms(): void {
		if (this.preset.skybox) {
			this.skyColor[0] = this.preset.fogColor[0]
			this.skyColor[1] = this.preset.fogColor[1]
			this.skyColor[2] = this.preset.fogColor[2]
			this.skyColor[3] = 1
		} else {
			this.skyColor[0] = this.preset.fogColor[0]
			this.skyColor[1] = this.preset.fogColor[1]
			this.skyColor[2] = this.preset.fogColor[2]
			this.skyColor[3] = 1
		}
	}

	private updateNavigation(dt: number): void {
		const yawSpeed = 520 * dt
		const pitchSpeed = 360 * dt
		const shift = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")
		const sprint = shift ? SPRINT_MULTIPLIER : 1

		if (this.keys.has("ArrowLeft")) this.camera.updateYaw(this.camera.yaw, -yawSpeed)
		if (this.keys.has("ArrowRight")) this.camera.updateYaw(this.camera.yaw, yawSpeed)
		if (this.keys.has("ArrowUp")) this.camera.updatePitch(this.camera.pitch, -pitchSpeed)
		if (this.keys.has("ArrowDown")) this.camera.updatePitch(this.camera.pitch, pitchSpeed)

		const forward = (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0)
		const strafe = (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0)
		const upPressed = this.keys.has("Space") || this.keys.has("KeyE")
		const downPressed = this.keys.has("KeyC") || this.keys.has("KeyQ")
		const vertical = (upPressed ? 1 : 0) - (downPressed ? 1 : 0)

		const yawRad = this.camera.getYaw() * RS_TO_RADIANS

		if (this.preset.cameraMode === "orbit") {
			this.camera.pitch = clamp(this.camera.pitch, -490, -70)

			if (forward !== 0 || strafe !== 0) {
				this.walkTarget = null
				this.focusAnim = null
				const speed = 10 * sprint * dt
				const fx = Math.sin(yawRad)
				const fz = Math.cos(yawRad)
				const rx = Math.cos(yawRad)
				const rz = -Math.sin(yawRad)
				const len = Math.hypot(forward, strafe) || 1
				this.anchorX += ((fx * forward + rx * strafe) / len) * speed
				this.anchorY += ((fz * forward + rz * strafe) / len) * speed
			} else if (this.focusAnim) {
				const anim = this.focusAnim
				anim.elapsed += dt
				const rawT = clamp(anim.elapsed / anim.duration, 0, 1)
				const inv = 1 - rawT
				const eased = 1 - inv * inv * inv
				this.anchorX = anim.startX + (anim.targetX - anim.startX) * eased
				this.anchorY = anim.startY + (anim.targetY - anim.startY) * eased
				if (rawT >= 1) {
					this.anchorX = anim.targetX
					this.anchorY = anim.targetY
					this.focusAnim = null
					this.emitMove(true)
				}
			} else if (this.walkTarget) {
				const dx = this.walkTarget.gx - this.anchorX
				const dy = this.walkTarget.gy - this.anchorY
				const dist = Math.hypot(dx, dy)
				const step = WALK_SPEED_TILES_PER_SEC * dt
				if (dist <= step) {
					this.anchorX = this.walkTarget.gx
					this.anchorY = this.walkTarget.gy
					this.walkTarget = null
				} else {
					this.anchorX += (dx / dist) * step
					this.anchorY += (dy / dist) * step
				}
			}

			if (vertical !== 0) {
				const vSpeed = 8 * sprint * dt
				this.orbitVerticalOffset = clamp(this.orbitVerticalOffset + vertical * vSpeed, -8, 80)
			}
		} else {
			if (forward !== 0 || strafe !== 0 || vertical !== 0) {
				this.focusAnim = null
				const pitchRad = this.camera.pitch * RS_TO_RADIANS
				const cosPitch = Math.cos(pitchRad)
				const lookX = cosPitch * Math.sin(yawRad)
				const lookY = -Math.sin(pitchRad)
				const lookZ = cosPitch * Math.cos(yawRad)
				const rightX = Math.cos(yawRad)
				const rightZ = -Math.sin(yawRad)

				const speed = 18 * sprint * dt
				let dx = 0
				let dy = 0
				let dz = 0

				if (forward !== 0 || strafe !== 0) {
					const len = Math.hypot(forward, strafe) || 1
					const f = forward / len
					const r = strafe / len
					dx += (lookX * f + rightX * r) * speed
					dy += lookY * f * speed
					dz += (lookZ * f + rightZ * r) * speed
				}
				if (vertical !== 0) {
					// Camera Y is Y-down: moving UP decreases pos[1], moving DOWN increases pos[1]
					dy -= vertical * 14 * sprint * dt
				}

				this.camera.pos[0] += dx
				this.camera.pos[1] += dy
				this.camera.pos[2] += dz
				this.camera.updated = true
				this.camera.updatedPosition = true
				this.anchorX = this.camera.pos[0]
				this.anchorY = this.camera.pos[2]
			} else if (this.focusAnim) {
				const anim = this.focusAnim
				anim.elapsed += dt
				const rawT = clamp(anim.elapsed / anim.duration, 0, 1)
				const inv = 1 - rawT
				const eased = 1 - inv * inv * inv
				this.camera.pos[0] = anim.startCamX + (anim.targetCamX - anim.startCamX) * eased
				this.camera.pos[1] = anim.startCamY + (anim.targetCamY - anim.startCamY) * eased
				this.camera.pos[2] = anim.startCamZ + (anim.targetCamZ - anim.startCamZ) * eased
				this.camera.updated = true
				this.camera.updatedPosition = true
				this.anchorX = this.camera.pos[0]
				this.anchorY = this.camera.pos[2]
				if (rawT >= 1) {
					this.focusAnim = null
					this.emitMove(true)
				}
			}
		}

		this.emitMove(false)
	}

	private updateCameraTransform(): void {
		if (this.preset.cameraMode === "orbit") {
			this.updateOrbitCamera()
		}
	}

	private updateOrbitCamera(): void {
		const dist = osrsZoomToOrbitDistance(this.preset.osrsZoom)
		const yawRad = this.camera.getYaw() * RS_TO_RADIANS
		const pitchRad = this.camera.pitch * RS_TO_RADIANS

		const cosPitch = Math.cos(pitchRad)
		const fx = cosPitch * Math.sin(yawRad)
		const fyDown = -Math.sin(pitchRad)
		const fz = cosPitch * Math.cos(yawRad)

		const groundUp = this.getTileHeight(this.anchorX, this.anchorY, this.plane)
		const focusYDown = -(groundUp + 0.9 + this.orbitVerticalOffset)

		const newX = this.anchorX - fx * dist
		let newY = focusYDown - fyDown * dist
		const newZ = this.anchorY - fz * dist

		// Keep the orbit camera above steep cliffs/mountains underneath its own position
		const camGroundUp = this.getTileHeight(newX, newZ, this.plane)
		const maxCamYDown = -(camGroundUp + 2.2)
		if (newY > maxCamYDown) {
			newY = maxCamYDown
		}

		if (
			Math.abs(this.camera.pos[0] - newX) > 1e-4 ||
			Math.abs(this.camera.pos[1] - newY) > 1e-4 ||
			Math.abs(this.camera.pos[2] - newZ) > 1e-4
		) {
			this.camera.pos[0] = newX
			this.camera.pos[1] = newY
			this.camera.pos[2] = newZ
			this.camera.updated = true
			this.camera.updatedPosition = true
		}
	}

	private computeYUpViewProj(): void {
		mat4.copy(this.viewProjYUp, this.camera.viewProjMatrix)
		// Flip column 1 so Y-up world points [x, +yUp, z] project identically to Y-down [x, -yUp, z]
		this.viewProjYUp[4] = -this.viewProjYUp[4]
		this.viewProjYUp[5] = -this.viewProjYUp[5]
		this.viewProjYUp[6] = -this.viewProjYUp[6]
		this.viewProjYUp[7] = -this.viewProjYUp[7]
	}

	private computeCursorRay(u: number, v: number): boolean {
		if (!mat4.invert(this.invViewProjYUp, this.viewProjYUp)) return false

		const ndcX = u * 2 - 1
		const ndcY = 1 - v * 2

		vec4.set(this.rayNear, ndcX, ndcY, -1, 1)
		vec4.set(this.rayFar, ndcX, ndcY, 1, 1)
		vec4.transformMat4(this.rayNear, this.rayNear, this.invViewProjYUp)
		vec4.transformMat4(this.rayFar, this.rayFar, this.invViewProjYUp)
		if (Math.abs(this.rayNear[3]) < 1e-6 || Math.abs(this.rayFar[3]) < 1e-6) return false

		const orig = this.rayOrig
		const far = this.rayEnd
		const dir = this.rayDir
		vec3.set(
			orig,
			this.rayNear[0] / this.rayNear[3],
			this.rayNear[1] / this.rayNear[3],
			this.rayNear[2] / this.rayNear[3]
		)
		vec3.set(
			far,
			this.rayFar[0] / this.rayFar[3],
			this.rayFar[1] / this.rayFar[3],
			this.rayFar[2] / this.rayFar[3]
		)
		vec3.subtract(dir, far, orig)
		vec3.normalize(dir, dir)
		return true
	}

	private raycastTerrain(u: number, v: number): { gx: number; gy: number } | null {
		if (!this.computeCursorRay(u, v)) return null
		const orig = this.rayOrig
		const dir = this.rayDir

		const maxDist = Math.max(120, this.preset.drawDistance * 2)
		const step = 0.5
		let prevT = 0.2
		let prevDiff =
			orig[1] +
			dir[1] * prevT -
			this.getTileHeight(orig[0] + dir[0] * prevT, orig[2] + dir[2] * prevT, this.plane)

		for (let t = step; t <= maxDist; t += step) {
			const rx = orig[0] + dir[0] * t
			const ry = orig[1] + dir[1] * t
			const rz = orig[2] + dir[2] * t
			const diff = ry - this.getTileHeight(rx, rz, this.plane)

			if (diff <= 0 && prevDiff >= 0) {
				let lo = prevT
				let hi = t
				for (let iter = 0; iter < 10; iter++) {
					const mid = (lo + hi) * 0.5
					const mx = orig[0] + dir[0] * mid
					const my = orig[1] + dir[1] * mid
					const mz = orig[2] + dir[2] * mid
					if (my - this.getTileHeight(mx, mz, this.plane) <= 0) {
						hi = mid
					} else {
						lo = mid
					}
				}
				const hitT = (lo + hi) * 0.5
				return {
					gx: orig[0] + dir[0] * hitT,
					gy: orig[2] + dir[2] * hitT
				}
			}
			prevT = t
			prevDiff = diff
		}
		return null
	}

	private readInteractPixel(
		fbX: number,
		fbY: number
	): { interactId: number; mapId: number; interactType: number } | null {
		if (!this.gl || !this.app || !this.framebuffer) return null
		const gl = this.gl
		const radius = 1
		const glY = this.app.height - 1 - fbY
		const rx = clamp(fbX - radius, 0, this.app.width - 1)
		const ry = clamp(glY - radius, 0, this.app.height - 1)
		const rw = Math.min(radius * 2 + 1, this.app.width - rx)
		const rh = Math.min(radius * 2 + 1, this.app.height - ry)
		const buf = this.interactPixelBuf

		this.app.readFramebuffer(this.framebuffer)
		gl.readBuffer(gl.COLOR_ATTACHMENT1)
		gl.readPixels(rx, ry, rw, rh, gl.RGBA, gl.FLOAT, buf)
		this.app.defaultReadFramebuffer()

		let best: { interactId: number; mapId: number; interactType: number; dist: number } | null =
			null
		const cx = fbX - rx
		const cy = glY - ry
		for (let y = 0; y < rh; y++) {
			for (let x = 0; x < rw; x++) {
				const off = (y * rw + x) * 4
				const decoded = unpackInteractRg32f(buf[off], buf[off + 1])
				if (!decoded) continue
				const dist = Math.hypot(x - cx, y - cy)
				if (!best || dist < best.dist) {
					best = {
						interactId: decoded.interactId,
						mapId: decoded.mapId,
						interactType: decoded.interactType,
						dist
					}
				}
			}
		}
		return best
	}

	// ---- Events & DOM wiring ----

	private emitStatus(phase: ViewerStatus["phase"], message: string): void {
		const status: ViewerStatus = {
			phase,
			message,
			loadedMaps: this.mapManager?.mapSquares.size ?? 0,
			pendingMaps: (this.mapManager?.loadingMapIds.size ?? 0) + this.mapsToUpload.length
		}
		for (const cb of this.statusListeners) cb(status)
	}

	private emitMove(force: boolean): void {
		if (this.moveListeners.size === 0) return
		const gx = this.preset.cameraMode === "orbit" ? this.anchorX : this.camera.pos[0]
		const gy = this.preset.cameraMode === "orbit" ? this.anchorY : this.camera.pos[2]
		const yaw = this.camera.getYaw() * RS_TO_RADIANS
		if (
			!force &&
			Math.abs(gx - this.lastMoveEmit.gx) < 0.05 &&
			Math.abs(gy - this.lastMoveEmit.gy) < 0.05 &&
			this.plane === this.lastMoveEmit.plane &&
			Math.abs(yaw - this.lastMoveEmit.yaw) < 0.02
		) {
			return
		}
		this.lastMoveEmit = { gx, gy, plane: this.plane, yaw }
		const ev: MoveEvent = { gx, gy, plane: this.plane, yaw }
		for (const cb of this.moveListeners) cb(ev)
	}

	private syncCanvasSize(): void {
		if (!this.canvas || !this.app) return
		const rect = this.canvas.getBoundingClientRect()
		const dpr = 1
		const w = Math.max(1, Math.round((rect.width || this.canvas.width || 640) * dpr))
		const h = Math.max(1, Math.round((rect.height || this.canvas.height || 480) * dpr))
		if (w !== this.app.width || h !== this.app.height) {
			this.app.resize(w, h)
			this.framebuffer?.resize()
			this.textureFramebuffer?.resize()
			this.resolutionUni[0] = w
			this.resolutionUni[1] = h
		}
	}

	private bindResizeObserver(canvas: HTMLCanvasElement): void {
		if (typeof ResizeObserver === "undefined") return
		this.resizeObserver = new ResizeObserver(() => this.syncCanvasSize())
		this.resizeObserver.observe(canvas)
	}

	private bindInputListeners(canvas: HTMLCanvasElement): void {
		if (canvas.tabIndex < 0) canvas.tabIndex = 0
		canvas.addEventListener("pointerdown", this.onPointerDown)
		window.addEventListener("pointermove", this.onPointerMove)
		window.addEventListener("pointerup", this.onPointerUp)
		canvas.addEventListener("wheel", this.onWheel, { passive: false })
		canvas.addEventListener("keydown", this.onKeyDown)
		canvas.addEventListener("keyup", this.onKeyUp)
		canvas.addEventListener("blur", this.onBlur)
		canvas.addEventListener("contextmenu", this.onContextMenu)
		canvas.addEventListener("webglcontextlost", this.onContextLost)
		canvas.addEventListener("webglcontextrestored", this.onContextRestored)
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", this.onVisibilityChange)
		}
	}

	private unbindInputListeners(canvas: HTMLCanvasElement): void {
		canvas.removeEventListener("pointerdown", this.onPointerDown)
		window.removeEventListener("pointermove", this.onPointerMove)
		window.removeEventListener("pointerup", this.onPointerUp)
		canvas.removeEventListener("wheel", this.onWheel)
		canvas.removeEventListener("keydown", this.onKeyDown)
		canvas.removeEventListener("keyup", this.onKeyUp)
		canvas.removeEventListener("blur", this.onBlur)
		canvas.removeEventListener("contextmenu", this.onContextMenu)
		canvas.removeEventListener("webglcontextlost", this.onContextLost)
		canvas.removeEventListener("webglcontextrestored", this.onContextRestored)
		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", this.onVisibilityChange)
		}
	}

	private readonly onContextLost = (e: Event) => {
		e.preventDefault()
		this.contextLost = true
		this.emitStatus("error", "WebGL2 context lost — waiting for GPU restore...")
	}

	private readonly onContextRestored = () => {
		this.contextLost = false
		if (!this.canvas || !this.ctx || this.destroyed) return
		try {
			this.initWebGL(this.canvas)
			void this.initShaders().then(() => {
				if (this.destroyed) return
				this.initFramebuffers()
				this.initTextures()
				this.syncCanvasSize()
				this.rebuildAllMaps()
				this.emitStatus("streaming", "WebGL2 context restored — reloading scene...")
			})
		} catch (err) {
			this.emitStatus(
				"error",
				err instanceof Error ? err.message : "Failed to restore WebGL2 context"
			)
		}
	}

	private readonly onVisibilityChange = () => {
		this.docHidden = typeof document !== "undefined" && document.hidden
		this.syncLoopState()
	}

	private readonly onPointerDown = (e: PointerEvent) => {
		if (!this.canvas) return
		this.canvas.focus({ preventScroll: true })
		// Always clear stale drag state from previous interactions (even when left-drag rotation is disabled)
		this.lastPointerDragged = false
		const isRightOrMiddle = e.button === 1 || e.button === 2
		const isLeftAllowed = e.button === 0 && this.dragRotateOnLeftClick
		if (isRightOrMiddle || isLeftAllowed) {
			this.pointerDown = true
			this.dragButton = e.button
			this.downPointerX = e.clientX
			this.downPointerY = e.clientY
			this.lastPointerX = e.clientX
			this.lastPointerY = e.clientY
			this.dragging = false
		}
	}

	private readonly onPointerMove = (e: PointerEvent) => {
		if (!this.pointerDown) return
		if (!this.dragging) {
			if (
				Math.hypot(e.clientX - this.downPointerX, e.clientY - this.downPointerY) <=
				DRAG_THRESHOLD_PX
			) {
				return
			}
			this.dragging = true
			this.lastPointerDragged = true
			this.lastPointerX = e.clientX
			this.lastPointerY = e.clientY
			return
		}
		const dx = e.clientX - this.lastPointerX
		const dy = e.clientY - this.lastPointerY
		this.lastPointerX = e.clientX
		this.lastPointerY = e.clientY

		const sensitivity = 2.2
		this.camera.updateYaw(this.camera.yaw, dx * sensitivity)
		this.camera.updatePitch(this.camera.pitch, -dy * sensitivity)
	}

	private readonly onPointerUp = (e: PointerEvent) => {
		if (this.pointerDown && e.button === this.dragButton) {
			this.pointerDown = false
			this.dragging = false
			this.dragButton = -1
		}
	}

	private readonly onWheel = (e: WheelEvent) => {
		e.preventDefault()
		if (this.preset.cameraMode === "orbit") {
			const step = this.preset.osrsZoom <= 0 ? 10 : 6
			const delta = Math.sign(e.deltaY) * -step
			this.preset.osrsZoom = clamp(this.preset.osrsZoom + delta, OSRS_ZOOM_MIN, OSRS_ZOOM_MAX)
			return
		}

		// Freecam: dolly forward/backward along look ray
		const dir = -Math.sign(e.deltaY)
		if (dir === 0) return
		const shift = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")
		const step = (shift ? 6 : 2.5) * dir
		const yawRad = this.camera.getYaw() * RS_TO_RADIANS
		const pitchRad = this.camera.pitch * RS_TO_RADIANS
		const cosPitch = Math.cos(pitchRad)
		this.camera.pos[0] += cosPitch * Math.sin(yawRad) * step
		this.camera.pos[1] += -Math.sin(pitchRad) * step
		this.camera.pos[2] += cosPitch * Math.cos(yawRad) * step
		this.camera.updated = true
		this.camera.updatedPosition = true
		this.anchorX = this.camera.pos[0]
		this.anchorY = this.camera.pos[2]
		this.emitMove(false)
	}

	private readonly onKeyDown = (e: KeyboardEvent) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return
		if (
			e.code === "KeyW" ||
			e.code === "KeyA" ||
			e.code === "KeyS" ||
			e.code === "KeyD" ||
			e.code === "KeyQ" ||
			e.code === "KeyE" ||
			e.code === "KeyC" ||
			e.code === "Space" ||
			e.code.startsWith("Arrow")
		) {
			e.preventDefault()
			this.keys.add(e.code)
		} else if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
			this.keys.add(e.code)
		}
	}

	private readonly onKeyUp = (e: KeyboardEvent) => {
		this.keys.delete(e.code)
	}

	private readonly onBlur = () => {
		this.keys.clear()
		this.pointerDown = false
		this.dragging = false
		this.dragButton = -1
	}

	private readonly onContextMenu = (e: MouseEvent) => {
		e.preventDefault()
	}
}

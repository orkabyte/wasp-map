import { Osrs3DViewer, type MoveEvent } from "./engine/facade"
import { OverlayRenderer, type AreaSelectionPayload, type HoverTileData } from "./overlays"
import { PRESETS } from "./presets"
import {
	SimbaWorkbench,
	computeLoadingBarState,
	type AreaCommand3D,
	type AreaDraw3DEvent,
	type AreaDrawStatePayload,
	type LoadingBarTracker,
	type SearchEntity3DPayload,
	type ShareSnapshot,
	type ShareSnapshotItem,
	type SharedLayerKey,
	type SharedLayerState,
	type SimbaVersion
} from "./ui/workbench"
import type { OsrsExportFormat } from "./simba/osrs-format"

export {
	ARCHIVE_BASE,
	CACHE_STORAGE_NAME,
	DEFAULT_MAX_CONCURRENCY,
	OpenRS2CacheAdapter,
	OpenRS2CacheStore,
	openrs2CacheMetaUrl,
	openrs2GroupUrl,
	openrs2KeysUrl,
	parseXteaEntries,
	scanLocIds,
	type OpenRS2AdapterOptions,
	type OpenRS2BootstrapContext,
	type OpenRS2BootstrapOptions,
	type OpenRS2CacheMeta,
	type XteaIndex
} from "./cache/openrs2-adapter"
export {
	ColorDebugPass,
	MAX_GPU_COLOR_SPECS,
	MAX_GPU_EXACT_COLORS,
	formulaToGpuId,
	packColorDebugUniforms,
	type ColorDebugPalette,
	type GpuColorDebugState,
	type PackedColorDebugUniforms
} from "./engine/color-debug-pass"
export {
	Osrs3DViewer,
	npcCenterToSwTile,
	packInteractRg32f,
	scoreAabbAgainstRay,
	unpackInteractRg32f,
	type CameraState,
	type CleanScenePixels,
	type MoveEvent,
	type Osrs3DViewerInitOptions,
	type OverlayHook,
	type OverlayHookContext,
	type PickResult,
	type ViewerStatus
} from "./engine/facade"
export { MapWorkerClient } from "./engine/map-worker-client"
export {
	collectSdMapTransferables,
	type MapWorkerRequest,
	type MapWorkerResponse,
	type WorkerAnimGroup,
	type WorkerBuildStatus
} from "./engine/map-worker-protocol"
export {
	MAX_TEXTURES,
	TEXTURE_SIZE,
	buildPackedTextureAtlas,
	preload3DViewer,
	viewer3DPreloader,
	type PackedTextureAtlas,
	type PrebuiltMapEntry,
	type Preload3DOptions,
	type SharedPreloadedResources
} from "./preloader"
export type { NpcSpawnPoint } from "./engine/mapviewer/webgl/loader/SdMapBuilder"
export type { LocPlacement, NpcPlacement } from "./engine/mapviewer/webgl/loader/SdMapData"
export {
	OverlayRenderer,
	convexHull2D,
	entityCoordToGameTile,
	entityCoordToWorldCenter,
	hoverCuboidCenter,
	projectCuboidsToScreenMask,
	projectWorldToScreen,
	rasterizePolygonsToMask,
	type AreaEditHover,
	type AreaSelectionPayload,
	type CollisionOverlayData,
	type HoverCuboidData,
	type HoverTileData,
	type LiveNpcCuboidData,
	type ProjectedCuboidMask,
	type WalkerOverlayData
} from "./overlays"
export {
	BRIGHTNESS_OPTIONS,
	PRESETS,
	isMonsterNpc,
	osrsZoomToOrbitDistance,
	type EntityBehavior,
	type RenderPreset,
	type RenderPresetId
} from "./presets"
export {
	AcaPanelController,
	acaSpecToEntityColor,
	computeLiveToggleTransition,
	formatEntityLoadLabel,
	formatPrecisionSummary,
	formatSlotLabel,
	hitTestFinderClusters,
	isDumpFullyLoaded,
	loadDumpClustersIntoSession,
	resolveColorDebugSpecs,
	unloadDumpFromSession,
	type AcaHighlightMode,
	type AcaPanelOptions,
	type AcaSubTab,
	type AcaTarget,
	type DumpSplitLoadResult,
	type DumpUnloadResult,
	type FinderScope,
	type FinderShowStep,
	type LiveToggleTransition,
	type SavedEntityBehaviors
} from "./ui/aca-panel"
export {
	buildShareUrl,
	decodeShareState,
	encodeShareState,
	extractShareTokenFromHash,
	type ShareCameraState,
	type ShareEntityState,
	type ShareRouteState,
	type WorkbenchSharePayload
} from "./share-state"
export {
	SimbaWorkbench,
	WORKBENCH_TABS,
	buildOsrsContextMenu,
	computeEntityWalkerCoord,
	computeLoadingBarState,
	describeCollisionFlags,
	findMatchingNpcDumpEntry,
	findMatchingObjectDumpEntry,
	highlightPascalHtml,
	isHitMatchingSelectedEntity,
	isUnnamedDecorativeLoc,
	parseTypedSliderValue,
	resolveHoverDimensions,
	resolveRouteTesterDisplay,
	stepSliderByWheel,
	type AreaCommand3D,
	type AreaDraw3DEvent,
	type AreaDrawStatePayload,
	type CanvasPickMode,
	type LoadingBarState,
	type LoadingBarTracker,
	type OsrsMenuOption,
	type RouteTesterDisplayState,
	type SearchEntity3DInstance,
	type SearchEntity3DPayload,
	type ShareSnapshot,
	type ShareSnapshotItem,
	type SharedLayerKey,
	type SharedLayerState,
	type SimbaNpcDumpEntry,
	type SimbaObjectDumpEntry,
	type SimbaVersion,
	type WorkbenchOptions,
	type WorkbenchTab
} from "./ui/workbench"

export interface SyncBusLike extends EventTarget {
	lastSelection?: AreaSelectionPayload | null
	lastAreaDrawState?: AreaDrawStatePayload | null
	lastPlayer?: MoveEvent | null
	lastHoverTile?: HoverTileData | null
	lastEntitySearch?: SearchEntity3DPayload | null
	lastLayers?: Partial<SharedLayerState> | null
	getCollisionFlags?: ((gx: number, gy: number, plane: number) => number | null) | null
	emit?: (type: string, detail: unknown) => void
}

export interface Mount3DViewerOptions {
	cacheId: string
	localCacheUrl?: string | null
	tilesBase?: string
	dataBase?: string
	tileStamp?: string
	initialX?: number
	initialY?: number
	initialPlane?: number
	initialView?: "2d" | "split" | "3d"
	initialSimbaVersion?: SimbaVersion
	initialOsrsFormat?: OsrsExportFormat
	initialShareToken?: string | null
	syncBus?: SyncBusLike
	notify?: (message: string) => void
}

export interface Mounted3DViewer {
	viewer: Osrs3DViewer
	overlays: OverlayRenderer
	workbench: SimbaWorkbench
	getShareSnapshot: () => ShareSnapshot
	cornerSlots: {
		hudRight: HTMLElement
		topRight: HTMLElement
		bottomRight: HTMLElement
	}
	destroy: () => void
}

function emitBus(bus: SyncBusLike | undefined, type: string, detail: unknown): void {
	if (!bus) return
	if (typeof bus.emit === "function") {
		bus.emit(type, detail)
	} else {
		bus.dispatchEvent(new CustomEvent(type, { detail }))
	}
}

/**
 * Lazy-loaded entry point invoked by `leaflet.sync3d.js` when the user opens Split or 3D mode.
 * Mounts the WebGL2 OSRS viewer, 3D overlays, collapsible 3-tab Simba Workbench, and 2D<->3D sync.
 */
export async function mount3DViewer(
	container: HTMLElement,
	options: Mount3DViewerOptions
): Promise<Mounted3DViewer> {
	container.innerHTML = ""

	const root = document.createElement("div")
	root.className = "v3d-root"

	const body = document.createElement("div")
	body.className = "v3d-body"

	const stage = document.createElement("div")
	stage.className = "v3d-stage"

	const hud = document.createElement("div")
	hud.className = "v3d-hud"

	const canvas = document.createElement("canvas")
	canvas.className = "v3d-canvas"
	canvas.tabIndex = 0
	stage.appendChild(canvas)

	const overlay2d = document.createElement("canvas")
	overlay2d.className = "v3d-overlay-2d"
	stage.appendChild(overlay2d)

	const modeBanner = document.createElement("div")
	modeBanner.className = "v3d-mode-banner"
	stage.appendChild(modeBanner)

	const hoverTooltip = document.createElement("div")
	hoverTooltip.className = "v3d-hover-tooltip"
	stage.appendChild(hoverTooltip)

	const osrsMenu = document.createElement("div")
	osrsMenu.className = "v3d-osrs-menu"
	osrsMenu.setAttribute("role", "menu")
	stage.appendChild(osrsMenu)

	const quickInspector = document.createElement("div")
	quickInspector.className = "v3d-quick-inspector"
	stage.appendChild(quickInspector)

	const transportPicker = document.createElement("div")
	transportPicker.className = "v3d-transport-picker"
	transportPicker.setAttribute("role", "dialog")
	transportPicker.setAttribute("aria-label", "Choose transport destination")
	stage.appendChild(transportPicker)

	const travelHistory = document.createElement("div")
	travelHistory.className = "v3d-travel-history"
	travelHistory.setAttribute("aria-label", "Transport travel history")
	stage.appendChild(travelHistory)

	// Centered initial loading bar overlay (fades out once the first map square renders)
	const loadingOverlay = document.createElement("div")
	loadingOverlay.className = "v3d-loading-overlay is-visible"
	loadingOverlay.setAttribute("role", "status")
	loadingOverlay.setAttribute("aria-live", "polite")
	const loadingCard = document.createElement("div")
	loadingCard.className = "v3d-loading-card"
	const loadingHead = document.createElement("div")
	loadingHead.className = "v3d-loading-head"
	const loadingTitle = document.createElement("span")
	loadingTitle.textContent = "Loading 3D World"
	const loadingPct = document.createElement("span")
	loadingPct.className = "v3d-loading-pct"
	loadingPct.textContent = "15%"
	loadingHead.append(loadingTitle, loadingPct)
	const loadingTrack = document.createElement("div")
	loadingTrack.className = "v3d-loading-track"
	const loadingFill = document.createElement("div")
	loadingFill.className = "v3d-loading-fill"
	loadingFill.style.width = "15%"
	loadingTrack.appendChild(loadingFill)
	const loadingMsg = document.createElement("div")
	loadingMsg.className = "v3d-loading-msg"
	loadingMsg.textContent = "Initializing WebGL2 renderer..."
	const loadingRetryBtn = document.createElement("button")
	loadingRetryBtn.type = "button"
	loadingRetryBtn.className = "v3d-btn v3d-btn-sm v3d-loading-retry"
	loadingRetryBtn.textContent = "Retry"
	loadingRetryBtn.hidden = true
	loadingCard.append(loadingHead, loadingTrack, loadingMsg, loadingRetryBtn)
	loadingOverlay.appendChild(loadingCard)
	stage.appendChild(loadingOverlay)

	// Non-blocking top-edge streaming bar (shown when streaming extra squares or after teleport)
	const streamBar = document.createElement("div")
	streamBar.className = "v3d-stream-bar"
	const streamFill = document.createElement("div")
	streamFill.className = "v3d-stream-fill"
	streamBar.appendChild(streamFill)
	const streamPill = document.createElement("div")
	streamPill.className = "v3d-stream-pill"
	stage.append(streamBar, streamPill)

	const cornerTopRight = document.createElement("div")
	cornerTopRight.className = "v3d-corner-slot v3d-corner-tr"
	const cornerBottomRight = document.createElement("div")
	cornerBottomRight.className = "v3d-corner-slot v3d-corner-br"

	const stopStageInput = (e: Event) => {
		e.stopPropagation()
	}
	for (const slot of [
		hud,
		osrsMenu,
		quickInspector,
		transportPicker,
		travelHistory,
		cornerTopRight,
		cornerBottomRight
	]) {
		for (const evt of ["pointerdown", "mousedown", "click", "dblclick", "wheel"]) {
			slot.addEventListener(evt, stopStageInput)
		}
	}
	stage.append(hud, cornerTopRight, cornerBottomRight)

	const drawer = document.createElement("aside")
	drawer.className = "v3d-drawer"
	drawer.setAttribute("aria-label", "Simba 3D Workbench")

	body.append(stage, drawer)
	root.appendChild(body)
	container.appendChild(root)

	const viewer = new Osrs3DViewer()
	const overlays = new OverlayRenderer()

	let currentView: "2d" | "split" | "3d" = options.initialView ?? "3d"
	let latestSelection: AreaSelectionPayload | null = options.syncBus?.lastSelection ?? null
	if (latestSelection) {
		overlays.setAreaSelection(latestSelection)
	}
	if (currentView === "split" && options.syncBus?.lastHoverTile) {
		overlays.setHoverTile(options.syncBus.lastHoverTile)
	}

	viewer.setOverlayHook(
		(ctx) => {
			overlays.render(
				ctx,
				(gx, gy, plane) => viewer.getTileHeight(gx, gy, plane),
				(gx, gy, plane) => viewer.getCollisionFlags(gx, gy, plane)
			)
		},
		() => overlays.hasContent()
	)

	const workbench = new SimbaWorkbench({
		rootEl: root,
		hudEl: hud,
		drawerEl: drawer,
		canvasEl: canvas,
		overlay2dEl: overlay2d,
		modeBannerEl: modeBanner,
		hoverTooltipEl: hoverTooltip,
		contextMenuEl: osrsMenu,
		quickInspectorEl: quickInspector,
		transportPickerEl: transportPicker,
		travelHistoryEl: travelHistory,
		routeTesterSlotEl: cornerBottomRight,
		viewer,
		overlays,
		tilesBase: options.tilesBase ?? "",
		dataBase: options.dataBase ?? "",
		tileStamp: options.tileStamp ?? "",
		getAreaSelection: () => latestSelection,
		isSplitView: () => currentView === "split",
		onHoverTile3D: (tile) => {
			emitBus(options.syncBus, "hover-tile-3d", tile)
		},
		onPinTile3D: (tile) => {
			emitBus(options.syncBus, "pin-tile-3d", tile)
		},
		onPlaneChange3D: (plane) => {
			emitBus(options.syncBus, "plane-change", { plane, source: "3d" })
		},
		onLayerToggle3D: (layer, visible) => {
			emitBus(options.syncBus, "layer-change", { layer, visible, source: "3d" })
		},
		onDrawerChange: (open) => {
			emitBus(options.syncBus, "drawer-change", { open })
		},
		initialSimbaVersion: options.initialSimbaVersion ?? "1.4",
		onSimbaVersionChange: (version) => {
			emitBus(options.syncBus, "simba-version-change", { version, source: "3d" })
		},
		initialOsrsFormat: options.initialOsrsFormat ?? "plain",
		onOsrsFormatChange: (format) => {
			emitBus(options.syncBus, "osrs-format-change", { format, source: "3d" })
		},
		onAreaDraw3D: (ev: AreaDraw3DEvent) => {
			emitBus(options.syncBus, "area-draw-3d", ev)
		},
		onAreaCommand3D: (cmd: AreaCommand3D) => {
			emitBus(options.syncBus, "area-command-3d", cmd)
		},
		onTransportJump3D: (target) => {
			emitBus(options.syncBus, "transport-jump-3d", target)
		},
		notify: options.notify
	})

	workbench.onViewportLayoutChanged(currentView)
	if (latestSelection) {
		workbench.setAreaSelectionUi(latestSelection)
	}

	const unsubMove = viewer.onMove((pos) => {
		emitBus(options.syncBus, "player-move", pos)
	})

	loadingRetryBtn.addEventListener("click", () => {
		loadingRetryBtn.hidden = true
		viewer.retryStreaming()
	})

	let lastLoadedMaps = -1
	let loadingTracker: LoadingBarTracker = {
		hasShownScene: false,
		initialPercent: 15,
		batchTotal: 0
	}
	const unsubStatus = viewer.onStatus((st) => {
		if (st.loadedMaps !== lastLoadedMaps) {
			lastLoadedMaps = st.loadedMaps
			overlays.invalidateStatic()
			emitBus(options.syncBus, "collision-ready", { loadedMaps: st.loadedMaps })
		}

		const next = computeLoadingBarState(st, loadingTracker)
		loadingTracker = {
			hasShownScene: next.hasShownScene,
			initialPercent: next.initialPercent,
			batchTotal: next.batchTotal
		}

		if (next.mode === "initial" || next.mode === "error") {
			loadingOverlay.classList.add("is-visible")
			loadingOverlay.classList.toggle("is-error", next.mode === "error")
			loadingTitle.textContent = next.mode === "error" ? "3D Load Error" : "Loading 3D World"
			loadingFill.style.width = `${next.percent}%`
			loadingPct.textContent = next.mode === "error" ? "" : `${next.percent}%`
			loadingMsg.textContent = next.label
			loadingRetryBtn.hidden = next.mode !== "error"
			streamBar.classList.remove("is-visible")
			streamPill.classList.remove("is-visible")
		} else if (next.mode === "streaming") {
			loadingOverlay.classList.remove("is-visible", "is-error")
			loadingRetryBtn.hidden = true
			streamBar.classList.add("is-visible")
			streamFill.style.width = `${next.percent}%`
			streamPill.textContent = next.label
			streamPill.classList.add("is-visible")
		} else {
			loadingOverlay.classList.remove("is-visible", "is-error")
			loadingRetryBtn.hidden = true
			streamFill.style.width = "100%"
			streamBar.classList.remove("is-visible")
			streamPill.classList.remove("is-visible")
		}
	})

	// MapSyncBus listeners (2D -> 3D)
	const onTeleport = (ev: Event) => {
		const d = (ev as CustomEvent<{ gx: number; gy: number; plane?: number }>).detail
		if (!d) return
		viewer.teleport(d.gx, d.gy, d.plane)
		if (typeof d.plane === "number") workbench.setPlaneUi(d.plane)
	}
	const onPlaneChange = (ev: Event) => {
		const d = (ev as CustomEvent<{ plane: number; source?: string }>).detail
		if (!d || d.source === "3d") return
		const cam = viewer.getCameraState()
		if (cam.plane !== d.plane) {
			viewer.teleport(Math.floor(cam.gx), Math.floor(cam.gy), d.plane)
		}
		workbench.setPlaneUi(d.plane)
	}
	const onAreaSelection = (ev: Event) => {
		const sel = (ev as CustomEvent<AreaSelectionPayload | null>).detail ?? null
		latestSelection = sel
		overlays.setAreaSelection(sel)
		workbench.setAreaSelectionUi(sel)
	}
	const onHoverTile = (ev: Event) => {
		const tile = (ev as CustomEvent<HoverTileData | null>).detail ?? null
		overlays.setHoverTile(tile)
	}
	const onViewChange = (ev: Event) => {
		const detail = (ev as CustomEvent<{ view?: "2d" | "split" | "3d" }>).detail
		if (!detail?.view) return
		currentView = detail.view
		viewer.setPaused(currentView === "2d")
		if (currentView !== "split") {
			overlays.setHoverTile(null)
			emitBus(options.syncBus, "hover-tile-3d", null)
		}
		requestAnimationFrame(() => {
			workbench.onViewportLayoutChanged(currentView)
		})
	}

	const onLayerChange = (ev: Event) => {
		const d = (ev as CustomEvent<{ layer?: SharedLayerKey; visible?: boolean; source?: string }>)
			.detail
		if (!d || d.source === "3d" || !d.layer || typeof d.visible !== "boolean") return
		workbench.setLayerVisible(d.layer, d.visible)
	}

	const onSelectEntity3D = (ev: Event) => {
		const d = (ev as CustomEvent<SearchEntity3DPayload | null>).detail
		if (!d) return
		void workbench.selectFrom2DSearch(d)
	}

	const onSimbaVersionChange = (ev: Event) => {
		const d = (ev as CustomEvent<{ version?: SimbaVersion; source?: string }>).detail
		if (!d || d.source === "3d" || (d.version !== "1.4" && d.version !== "2.0" && d.version !== "osrs")) return
		workbench.setSimbaVersion(d.version, false)
	}

	const onOsrsFormatChange = (ev: Event) => {
		const d = (ev as CustomEvent<{ format?: OsrsExportFormat; source?: string }>).detail
		if (!d || d.source === "3d" || !d.format) return
		workbench.setOsrsFormat(d.format, false)
	}

	const onAreaDrawState = (ev: Event) => {
		const d = (ev as CustomEvent<AreaDrawStatePayload | null>).detail ?? null
		workbench.setAreaDrawState(d)
	}

	const onAreaTilesToggle = (ev: Event) => {
		const d = (ev as CustomEvent<{ show?: boolean } | null>).detail
		if (d && typeof d.show === "boolean") {
			overlays.setShowAreaTiles(d.show)
		}
	}

	const onTransportJump2D = (ev: Event) => {
		const d = (
			ev as CustomEvent<{
				from?: { x: number; y: number; p: number; label: string }
				to?: { x: number; y: number; p: number; label: string }
			} | null>
		).detail
		if (d?.from && d?.to) {
			workbench.handleExternalTransportJump(d.from, d.to)
		}
	}

	const onOpenTransportPicker2D = (ev: Event) => {
		const d = (ev as CustomEvent<Parameters<SimbaWorkbench["openTransportPicker"]>[0] | null>)
			.detail
		if (d && Array.isArray(d.destinations) && d.destinations.length > 0) {
			workbench.openTransportPicker(d)
		}
	}

	const destroy = () => {
		unsubMove()
		unsubStatus()
		if (options.syncBus) {
			options.syncBus.getCollisionFlags = null
		}
		emitBus(options.syncBus, "pin-tile-3d", null)
		emitBus(options.syncBus, "drawer-change", { open: false })
		options.syncBus?.removeEventListener("teleport-3d", onTeleport)
		options.syncBus?.removeEventListener("plane-change", onPlaneChange)
		options.syncBus?.removeEventListener("area-selection", onAreaSelection)
		options.syncBus?.removeEventListener("hover-tile", onHoverTile)
		options.syncBus?.removeEventListener("view-change", onViewChange)
		options.syncBus?.removeEventListener("layer-change", onLayerChange)
		options.syncBus?.removeEventListener("select-entity-3d", onSelectEntity3D)
		options.syncBus?.removeEventListener("simba-version-change", onSimbaVersionChange)
		options.syncBus?.removeEventListener("osrs-format-change", onOsrsFormatChange)
		options.syncBus?.removeEventListener("area-draw-state", onAreaDrawState)
		options.syncBus?.removeEventListener("area-tiles-toggle", onAreaTilesToggle)
		options.syncBus?.removeEventListener("transport-jump-2d", onTransportJump2D)
		options.syncBus?.removeEventListener("open-transport-picker-2d", onOpenTransportPicker2D)
		workbench.destroy()
		viewer.setOverlayHook(null)
		overlays.destroy()
		viewer.destroy()
		container.innerHTML = ""
	}

	options.syncBus?.addEventListener("teleport-3d", onTeleport)
	options.syncBus?.addEventListener("plane-change", onPlaneChange)
	options.syncBus?.addEventListener("area-selection", onAreaSelection)
	options.syncBus?.addEventListener("hover-tile", onHoverTile)
	options.syncBus?.addEventListener("view-change", onViewChange)
	options.syncBus?.addEventListener("layer-change", onLayerChange)
	options.syncBus?.addEventListener("select-entity-3d", onSelectEntity3D)
	options.syncBus?.addEventListener("simba-version-change", onSimbaVersionChange)
	options.syncBus?.addEventListener("osrs-format-change", onOsrsFormatChange)
	options.syncBus?.addEventListener("area-draw-state", onAreaDrawState)
	options.syncBus?.addEventListener("area-tiles-toggle", onAreaTilesToggle)
	options.syncBus?.addEventListener("transport-jump-2d", onTransportJump2D)
	options.syncBus?.addEventListener("open-transport-picker-2d", onOpenTransportPicker2D)

	try {
		await viewer.init(canvas, {
			cacheId: options.cacheId,
			localBaseUrl: options.localCacheUrl ?? null,
			dataBase: options.dataBase,
			tileStamp: options.tileStamp,
			initialX: options.initialX,
			initialY: options.initialY,
			initialPlane: options.initialPlane
		})
	} catch (err) {
		destroy()
		throw err
	}

	if (options.syncBus) {
		options.syncBus.getCollisionFlags = (gx: number, gy: number, plane: number) =>
			viewer.getCollisionFlagsOrNull(gx, gy, plane)
		emitBus(options.syncBus, "collision-ready", { ready: true })
	}

	if (currentView === "2d") {
		viewer.setPaused(true)
	}

	if (typeof options.initialPlane === "number") {
		workbench.setPlaneUi(options.initialPlane)
	}

	if (options.syncBus?.lastLayers) {
		if (options.syncBus.lastLayers.collision) {
			workbench.setLayerVisible("collision", true)
		}
		if (options.syncBus.lastLayers.walker) {
			workbench.setLayerVisible("walker", true)
		}
		if (options.syncBus.lastLayers.transports) {
			workbench.setLayerVisible("transports", true)
		}
	}

	let restoredShare = false
	if (options.initialShareToken) {
		try {
			restoredShare = workbench.applyShareToken(options.initialShareToken)
		} catch (err) {
			console.warn("Ignoring malformed share state token:", err)
		}
	}
	if (!restoredShare && options.syncBus?.lastEntitySearch) {
		void workbench.selectFrom2DSearch(options.syncBus.lastEntitySearch)
	}
	if (options.syncBus?.lastAreaDrawState?.mode) {
		workbench.setAreaDrawState(options.syncBus.lastAreaDrawState)
	}

	return {
		viewer,
		overlays,
		workbench,
		getShareSnapshot: () => workbench.getShareSnapshot(),
		cornerSlots: {
			hudRight: hud,
			topRight: cornerTopRight,
			bottomRight: cornerBottomRight
		},
		destroy
	}
}

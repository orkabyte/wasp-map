"use strict"

import "../leaflet.js"

export class MapSyncBus extends EventTarget {
	constructor() {
		super()
		this.lastSelection = null
		this.lastAreaDrawState = null
		this.lastPlayer = null
		this.lastHoverTile = null
		this.lastEntitySearch = null
		this.lastLayers = { collision: false, walker: false, transports: false }
	}

	emit(type, detail) {
		if (type === "area-selection") this.lastSelection = detail
		if (type === "area-draw-state") this.lastAreaDrawState = detail
		if (type === "player-move") this.lastPlayer = detail
		if (type === "hover-tile") this.lastHoverTile = detail
		if (type === "select-entity-3d") this.lastEntitySearch = detail
		if (type === "layer-change" && detail && detail.layer) {
			this.lastLayers = { ...this.lastLayers, [detail.layer]: Boolean(detail.visible) }
		}
		this.dispatchEvent(new CustomEvent(type, { detail }))
	}
}

export default void (function (factory) {
	var L
	if (typeof define === "function" && define.amd) {
		define(["leaflet"], factory)
	} else if (typeof module !== "undefined") {
		L = require("leaflet")
		module.exports = factory(L)
	} else {
		if (typeof window.L === "undefined") {
			throw new Error("Leaflet must be loaded first")
		}
		factory(window.L)
	}
})(function (L) {
	const VALID_VIEWS = new Set(["2d", "split", "3d"])

	function normalizeSelection(sel, plane) {
		if (!sel || !sel.bounds) return null
		const b = sel.bounds
		const minX = typeof b.getWest === "function" ? b.getWest() : Number(b.minX)
		const maxX = typeof b.getEast === "function" ? b.getEast() : Number(b.maxX)
		const minY = typeof b.getSouth === "function" ? b.getSouth() : Number(b.minY)
		const maxY = typeof b.getNorth === "function" ? b.getNorth() : Number(b.maxY)
		const mode = sel.mode === "poly" ? "poly" : sel.mode === "circle" ? "circle" : "box"
		const vertices =
			Array.isArray(sel.vertices) && sel.vertices.length >= 1
				? sel.vertices.map((v) => [Number(v[0]), Number(v[1])])
				: mode === "circle"
					? []
					: [
							[minX, minY],
							[maxX, minY],
							[maxX, maxY],
							[minX, maxY]
						]
		return {
			mode,
			plane: typeof sel.plane === "number" ? sel.plane : plane,
			vertices,
			bounds: { minX, minY, maxX, maxY },
			...(mode === "circle" && Array.isArray(sel.center)
				? { center: [Number(sel.center[0]), Number(sel.center[1])] }
				: {}),
			...(mode === "circle" && typeof sel.radiusTiles === "number"
				? { radiusTiles: Number(sel.radiusTiles) }
				: {}),
			...(sel.inProgress ? { inProgress: true } : {}),
			...(sel.closed === false ? { closed: false } : {}),
			...(sel.walkableOnly ? { walkableOnly: true } : {})
		}
	}

	function createPlayerMarkerIcon() {
		return L.divIcon({
			className: "sync3d-player-icon",
			iconSize: [72, 72],
			iconAnchor: [36, 36],
			html:
				'<svg class="sync3d-player-svg" viewBox="-36 -36 72 72" width="72" height="72" xmlns="http://www.w3.org/2000/svg">' +
				"<defs>" +
				'<radialGradient id="sync3d-fov-grad" cx="0" cy="0" r="33" gradientUnits="userSpaceOnUse">' +
				'<stop offset="12%" stop-color="#00e5ff" stop-opacity="0.56"/>' +
				'<stop offset="56%" stop-color="#00d4ff" stop-opacity="0.22"/>' +
				'<stop offset="100%" stop-color="#00d4ff" stop-opacity="0"/>' +
				"</radialGradient>" +
				'<radialGradient id="sync3d-fov-core" cx="0" cy="0" r="26" gradientUnits="userSpaceOnUse">' +
				'<stop offset="15%" stop-color="#b8f7ff" stop-opacity="0.42"/>' +
				'<stop offset="70%" stop-color="#00e5ff" stop-opacity="0.1"/>' +
				'<stop offset="100%" stop-color="#00e5ff" stop-opacity="0"/>' +
				"</radialGradient>" +
				'<radialGradient id="sync3d-dot-halo" cx="0" cy="0" r="12" gradientUnits="userSpaceOnUse">' +
				'<stop offset="35%" stop-color="#00d4ff" stop-opacity="0.52"/>' +
				'<stop offset="100%" stop-color="#00d4ff" stop-opacity="0"/>' +
				"</radialGradient>" +
				"</defs>" +
				'<g class="sync3d-fov-group">' +
				'<path d="M 0 0 L -21 -26 A 33 33 0 0 1 21 -26 Z" fill="url(#sync3d-fov-grad)"/>' +
				'<path d="M 0 0 L -9.5 -24 A 26 26 0 0 1 9.5 -24 Z" fill="url(#sync3d-fov-core)"/>' +
				'<path d="M -3.4 -9.5 L 0 -13.4 L 3.4 -9.5" fill="none" stroke="#c8f9ff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>' +
				"</g>" +
				'<circle cx="0" cy="0" r="12" fill="url(#sync3d-dot-halo)"/>' +
				'<circle cx="0" cy="0" r="6.4" fill="#ffffff" stroke="rgba(10, 14, 24, 0.72)" stroke-width="1.2"/>' +
				'<circle cx="0" cy="0" r="4.3" fill="#00d4ff"/>' +
				'<circle cx="-1.1" cy="-1.2" r="1.25" fill="#e8fbff" opacity="0.85"/>' +
				"</svg>"
		})
	}

	L.Control.Sync3D = L.Control.extend({
		options: {
			cacheId: "2807",
			tilesBase: "",
			dataBase: "",
			localCacheUrl: null,
			tileStamp: "",
			sharedLayers: {}
		},

		initialize: function (options) {
			L.Util.setOptions(this, options)
			this._view = "2d"
			this._syncBus = new MapSyncBus()
			this._mounted3d = null
			this._loading3d = null
			this._module3dPromise = null
			this._preloadStarted = false
			this._preloadTimer = null
			this._preloadIdleId = null
			this._preloadMoveTimer = null
			this._lastPreloadKey = null
			this._playerMarker = null
			this._hover3dRect = null
			this._pinned3dRect = null
			this._lastHoverKey = null
			this._planeSyncGuard = false
			this._layerSyncGuard = false
			this._splitRaf = null
			this._pendingLocationTeleport = null
			this._drawerOpen = false
			this._dirty2dCenter = false
			this._shareToken = null
		},

		onAdd: function (map) {
			this._map = map
			map._sync3dBus = this._syncBus

			this._shell = document.getElementById("app-shell")
			this._divider = document.getElementById("split-divider")
			this._pane3d = document.getElementById("viewer3d-pane")

			// Create top-center segmented bar attached to #app-shell (stays dead-center on Split divider)
			this._bar = document.createElement("div")
			this._bar.className = "sync3d-view-switch"
			this._bar.setAttribute("role", "group")
			this._bar.setAttribute("aria-label", "Map view mode")

			this._buttons = {}
			const modes = [
				{ id: "2d", label: "2D" },
				{ id: "split", label: "Split" },
				{ id: "3d", label: "3D" }
			]
			for (const mode of modes) {
				const btn = document.createElement("button")
				btn.type = "button"
				btn.className = "sync3d-view-btn"
				btn.dataset.view = mode.id
				btn.textContent = mode.label
				btn.addEventListener("click", (e) => {
					e.stopPropagation()
					this.setView(mode.id)
				})
				if (mode.id === "split" || mode.id === "3d") {
					const warmOnIntent = () => this._warm3DOnIntent()
					btn.addEventListener("pointerenter", warmOnIntent, { once: true })
					btn.addEventListener("focus", warmOnIntent, { once: true })
				}
				this._bar.appendChild(btn)
				this._buttons[mode.id] = btn
			}

			if (this._shell) {
				this._shell.appendChild(this._bar)
			} else {
				document.body.appendChild(this._bar)
			}

			this._mountTopLeftBar()
			this._mountBottomLeftBar()
			this._bindDivider()
			this._bindMapEvents()
			this._bindBusEvents()

			// Read initial view from ?view=2d|split|3d (or open split/3d automatically if #wb= share token is present)
			const hashMatch = (window.location.hash || "").match(/(?:^#|&)wb=([A-Za-z0-9_-]+)/)
			this._shareToken = hashMatch ? hashMatch[1] : null
			const urlView = (
				new URLSearchParams(window.location.search).get("view") ||
				(this._shareToken ? "split" : "2d")
			).toLowerCase()
			const initialView = VALID_VIEWS.has(urlView) ? urlView : "2d"
			this.setView(initialView, { updateUrl: false })

			// Return a hidden placeholder node to satisfy Leaflet's control lifecycle
			const dummy = L.DomUtil.create("div", "sync3d-leaflet-anchor")
			dummy.style.display = "none"
			return dummy
		},

		onRemove: function () {
			this._cancelPreloadTimers()
			this._clearHoverTile()
			this._clearHover3dRect()
			this._clearPinned3dRect()
			this._restoreSharedControlsTo2D()
			this._unmountTopLeftBar()
			this._closeShareModal()
			if (this._bottomLeftBar && this._bottomLeftBar.parentNode) {
				this._bottomLeftBar.parentNode.removeChild(this._bottomLeftBar)
				this._bottomLeftBar = null
			}
			if (this._bar && this._bar.parentNode) {
				this._bar.parentNode.removeChild(this._bar)
			}
			if (this._playerMarker && this._map) {
				this._playerMarker.remove()
				this._playerMarker = null
			}
			if (this._mounted3d && typeof this._mounted3d.destroy === "function") {
				this._mounted3d.destroy()
				this._mounted3d = null
			}
		},

		_mountTopLeftBar: function () {
			if (!this._map) return
			const bar = document.createElement("div")
			bar.className = "app-topleft-bar"

			const stopInput = (e) => {
				e.stopPropagation()
			}
			for (const evt of ["pointerdown", "mousedown", "click", "dblclick", "wheel"]) {
				bar.addEventListener(evt, stopInput)
			}

			// Move the 4 top-left controls once into a persistent #app-shell bar (0px shift across 2D, Split, 3D)
			const topLeftControls = this._map._topLeftControls
			if (Array.isArray(topLeftControls)) {
				for (const ctrl of topLeftControls) {
					const el = ctrl && ctrl.getContainer && ctrl.getContainer()
					if (el) bar.appendChild(el)
				}
			}

			// Global Simba 1.4 | Simba 2.0 | OSRS coordinate switcher right after Search location...
			const simbaPill = document.createElement("div")
			simbaPill.className = "app-simba-switch"
			simbaPill.setAttribute("role", "group")
			simbaPill.setAttribute("aria-label", "Coordinate mode")

			this._verButtons = {}
			const initialVer = this._map.getSimbaVersion ? this._map.getSimbaVersion() : "1.4"
			for (const ver of [
				{ id: "1.4", label: "Simba 1.4", title: "Simba 1.4 (SRL-T) coordinates & code" },
				{ id: "2.0", label: "Simba 2.0", title: "Simba 2.0 (WaspLib-2000) coordinates & code" },
				{
					id: "osrs",
					label: "OSRS",
					title: "Native OSRS tile coordinates (x, y, plane), RuneLite & Wiki compatible"
				}
			]) {
				const btn = document.createElement("button")
				btn.type = "button"
				btn.className = "app-simba-btn"
				if (ver.id === initialVer) btn.classList.add("is-active")
				btn.dataset.simbaVersion = ver.id
				btn.textContent = ver.label
				btn.title = ver.title
				btn.setAttribute("aria-pressed", ver.id === initialVer ? "true" : "false")
				btn.addEventListener("click", (e) => {
					e.stopPropagation()
					if (this._map && this._map.setSimbaVersion) this._map.setSimbaVersion(ver.id, "2d")
				})
				simbaPill.appendChild(btn)
				this._verButtons[ver.id] = btn
			}
			bar.appendChild(simbaPill)

			;(this._shell || document.body).appendChild(bar)
			this._topLeftBar = bar
		},

		_unmountTopLeftBar: function () {
			if (!this._topLeftBar) return
			const tl = this._map && this._map._controlCorners && this._map._controlCorners.topleft
			const topLeftControls = this._map && this._map._topLeftControls
			if (Array.isArray(topLeftControls) && tl) {
				for (const ctrl of topLeftControls) {
					const el = ctrl && ctrl.getContainer && ctrl.getContainer()
					if (el && el.parentNode !== tl) {
						tl.appendChild(el)
					}
				}
			}
			if (this._topLeftBar.parentNode) {
				this._topLeftBar.parentNode.removeChild(this._topLeftBar)
			}
			this._topLeftBar = null
		},

		_attachSharedControlsTo3D: function () {
			if (!this._map || !this._mounted3d || !this._mounted3d.cornerSlots) return
			const { hudRight, topRight, bottomRight } = this._mounted3d.cornerSlots
			const planeEl = this._map.planeControl && this._map.planeControl.getContainer()
			const fullscreenEl =
				this._map._fullscreenControl && this._map._fullscreenControl.getContainer()
			const layersEl =
				this._map._layerTogglesControl && this._map._layerTogglesControl.getContainer()
			if (fullscreenEl && hudRight && fullscreenEl.parentNode !== hudRight) {
				hudRight.appendChild(fullscreenEl)
			}
			if (planeEl && topRight && planeEl.parentNode !== topRight) {
				topRight.appendChild(planeEl)
			}
			if (layersEl && bottomRight && layersEl.parentNode !== bottomRight) {
				bottomRight.appendChild(layersEl)
			}
		},

		_restoreSharedControlsTo2D: function () {
			if (!this._map || !this._map._controlCorners) return
			const tr = this._map._controlCorners.topright
			const br = this._map._controlCorners.bottomright
			const planeEl = this._map.planeControl && this._map.planeControl.getContainer()
			const fullscreenEl =
				this._map._fullscreenControl && this._map._fullscreenControl.getContainer()
			const layersEl =
				this._map._layerTogglesControl && this._map._layerTogglesControl.getContainer()
			if (fullscreenEl && tr && fullscreenEl.parentNode !== tr) {
				tr.appendChild(fullscreenEl)
			}
			if (planeEl && tr && planeEl.parentNode !== tr) {
				tr.appendChild(planeEl)
			}
			if (layersEl && br && layersEl.parentNode !== br) {
				br.appendChild(layersEl)
			}
		},

		_clearHoverTile: function () {
			if (this._lastHoverKey !== null) {
				this._lastHoverKey = null
				this._syncBus.emit("hover-tile", null)
			}
		},

		_clearHover3dRect: function () {
			if (this._hover3dRect && this._map && this._map.hasLayer(this._hover3dRect)) {
				this._map.removeLayer(this._hover3dRect)
			}
		},

		_clearPinned3dRect: function () {
			if (this._pinned3dRect && this._map && this._map.hasLayer(this._pinned3dRect)) {
				this._map.removeLayer(this._pinned3dRect)
			}
		},

		_syncWorkbenchWidth: function () {
			if (!this._shell) return
			const wbPx = this._view === "split" && this._drawerOpen ? 320 : 0
			this._shell.style.setProperty("--wb-width", `${wbPx}px`)
			if (this._map) {
				requestAnimationFrame(() => {
					this._map.invalidateSize(false)
				})
			}
		},

		setView: function (view, opts = {}) {
			if (!VALID_VIEWS.has(view)) view = "2d"
			const updateUrl = opts.updateUrl !== false
			this._view = view

			if (view !== "split") {
				this._clearHoverTile()
				this._clearHover3dRect()
				this._clearPinned3dRect()
			}
			this._syncBus.emit("view-change", { view })

			if (this._shell) {
				this._shell.dataset.view = view
			}
			this._syncWorkbenchWidth()

			for (const id of Object.keys(this._buttons)) {
				this._buttons[id].classList.toggle("is-active", id === view)
				this._buttons[id].setAttribute("aria-pressed", id === view ? "true" : "false")
			}

			if (updateUrl) {
				const url = new URL(window.location.href)
				if (view === "2d") {
					url.searchParams.delete("view")
				} else {
					url.searchParams.set("view", view)
				}
				history.replaceState(0, "Location", url)
			}

			if (view === "2d") {
				this._restoreSharedControlsTo2D()
				if (this._playerMarker && this._map && this._map.hasLayer(this._playerMarker)) {
					this._map.removeLayer(this._playerMarker)
				}
			} else {
				if (this._mounted3d) {
					this._attachSharedControlsTo3D()
					if (this._dirty2dCenter && this._map) {
						this._dirty2dCenter = false
						const c = this._map.getCenter()
						const plane = this._map.getPlane ? this._map.getPlane() : 0
						this._syncBus.emit("teleport-3d", {
							gx: Math.floor(c.lng),
							gy: Math.floor(c.lat),
							plane
						})
					}
				}
				// Lazy-load the 3D bundle ONLY when user enters split or 3D mode
				void this._ensure3DMounted()
				if (
					view === "split" &&
					this._playerMarker &&
					this._map &&
					!this._map.hasLayer(this._playerMarker)
				) {
					this._playerMarker.addTo(this._map)
				}
			}

			if (this._map) {
				requestAnimationFrame(() => {
					this._map.invalidateSize(false)
				})
			}
		},

		_cancelPreloadTimers: function () {
			if (this._preloadTimer !== null) {
				clearTimeout(this._preloadTimer)
				this._preloadTimer = null
			}
			if (this._preloadMoveTimer !== null) {
				clearTimeout(this._preloadMoveTimer)
				this._preloadMoveTimer = null
			}
			if (this._preloadIdleId !== null && typeof cancelIdleCallback === "function") {
				cancelIdleCallback(this._preloadIdleId)
				this._preloadIdleId = null
			}
		},

		_warm3DOnIntent: function () {
			if (!this._map || this._preloadStarted || this._mounted3d || this._loading3d) return
			if (this._view !== "2d") return
			this._preloadStarted = true
			void this._triggerBackgroundPreload()
		},

		_scheduleMovePreload: function () {
			if (!this._preloadStarted || this._view !== "2d" || this._mounted3d || this._loading3d) {
				return
			}
			if (this._preloadMoveTimer !== null) {
				clearTimeout(this._preloadMoveTimer)
			}
			this._preloadMoveTimer = setTimeout(() => {
				this._preloadMoveTimer = null
				if (this._view !== "2d" || this._mounted3d || this._loading3d) return
				void this._triggerBackgroundPreload()
			}, 700)
		},

		_import3DModule: function () {
			if (!this._module3dPromise) {
				this._module3dPromise = import("../viewer3d/index.js").catch((err) => {
					this._module3dPromise = null
					throw err
				})
			}
			return this._module3dPromise
		},

		_triggerBackgroundPreload: async function () {
			if (!this._map || this._view !== "2d" || this._mounted3d || this._loading3d) return
			const center = this._map.getCenter()
			const x = Math.floor(center.lng)
			const y = Math.floor(center.lat)
			const plane = this._map.getPlane ? this._map.getPlane() : 0
			const key = `${Math.floor(x / 64)},${Math.floor(y / 64)},${plane}`
			if (key === this._lastPreloadKey) return
			this._lastPreloadKey = key

			try {
				const mod = await this._import3DModule()
				if (typeof mod.preload3DViewer === "function" && this._view === "2d" && !this._mounted3d) {
					await mod.preload3DViewer({
						cacheId: String(this.options.cacheId || "2807"),
						localCacheUrl: this.options.localCacheUrl || null,
						dataBase: this.options.dataBase || "",
						tileStamp: this.options.tileStamp || "",
						x,
						y,
						plane
					})
				}
			} catch {
				// Best-effort warmup — reset key so a later pan can retry
				this._lastPreloadKey = null
			}
		},

		_ensure3DMounted: async function () {
			if (this._mounted3d) return this._mounted3d
			if (this._loading3d) return this._loading3d
			if (!this._pane3d) return null

			this._cancelPreloadTimers()

			this._pane3d.innerHTML =
				'<div class="v3d-boot-splash">' +
				'<div class="v3d-loading-card">' +
				'<div class="v3d-loading-head"><span>Loading 3D World</span><span class="v3d-loading-pct">12%</span></div>' +
				'<div class="v3d-loading-track"><div class="v3d-loading-fill" style="width:12%"></div></div>' +
				'<div class="v3d-loading-msg">Loading 3D engine...</div>' +
				"</div>" +
				"</div>"

			this._loading3d = this._import3DModule()
				.then(async (mod) => {
					const center = this._map.getCenter()
					const initialX = Math.floor(center.lng)
					const initialY = Math.floor(center.lat)
					const initialPlane = this._map.getPlane ? this._map.getPlane() : 0

					// Seed current 2D selection if already open
					if (this._map._areaSelection) {
						this._syncBus.emit(
							"area-selection",
							normalizeSelection(this._map._areaSelection, initialPlane)
						)
					}

					const shared = this.options.sharedLayers || {}
					this._syncBus.lastLayers = {
						collision: Boolean(shared.collision && this._map.hasLayer(shared.collision)),
						walker: Boolean(shared.walker && this._map.hasLayer(shared.walker)),
						transports: Boolean(shared.transports && this._map.hasLayer(shared.transports))
					}

					const instance = await mod.mount3DViewer(this._pane3d, {
						cacheId: String(this.options.cacheId || "2807"),
						localCacheUrl: this.options.localCacheUrl || null,
						tilesBase: this.options.tilesBase || "",
						dataBase: this.options.dataBase || "",
						tileStamp: this.options.tileStamp || "",
						initialX,
						initialY,
						initialPlane,
						initialView: this._view,
						initialSimbaVersion: this._map.getSimbaVersion ? this._map.getSimbaVersion() : "1.4",
						initialOsrsFormat: this._map.getOsrsFormat ? this._map.getOsrsFormat() : "plain",
						initialShareToken: this._shareToken,
						syncBus: this._syncBus,
						notify: (msg) => {
							if (this._map && this._map.addMessage) this._map.addMessage(msg)
						}
					})
					this._shareToken = null
					this._dirty2dCenter = false
					this._mounted3d = instance
					if (this._view !== "2d") {
						this._attachSharedControlsTo3D()
					}
					if (this._pendingLocationTeleport) {
						const target = this._pendingLocationTeleport
						this._pendingLocationTeleport = null
						this._syncBus.emit("teleport-3d", target)
					}
					return instance
				})
				.catch((err) => {
					console.error("Failed to load 3D viewer:", err)
					if (this._pane3d) {
						const splash = document.createElement("div")
						splash.className = "v3d-boot-splash v3d-boot-error"
						splash.textContent =
							"Failed to load 3D viewer: " + (err && err.message ? err.message : String(err))
						this._pane3d.replaceChildren(splash)
					}
					return null
				})
				.finally(() => {
					this._loading3d = null
				})

			return this._loading3d
		},

		_bindDivider: function () {
			if (!this._divider || !this._shell) return
			let dragging = false

			const applySplit = (clientX) => {
				const rect = this._shell.getBoundingClientRect()
				const wbPx = this._view === "split" && this._drawerOpen ? 320 : 0
				const avail = rect.width - wbPx
				if (avail <= 0) return
				const ratio = Math.max(0.2, Math.min(0.8, (clientX - rect.left) / avail))
				this._shell.style.setProperty("--split-ratio", ratio.toFixed(4))
				if (!this._splitRaf) {
					this._splitRaf = requestAnimationFrame(() => {
						this._splitRaf = null
						if (this._map) this._map.invalidateSize(false)
					})
				}
			}

			this._divider.addEventListener("pointerdown", (e) => {
				if (this._view !== "split") return
				dragging = true
				this._divider.setPointerCapture(e.pointerId)
				this._divider.classList.add("is-dragging")
				document.body.classList.add("sync3d-resizing")
			})

			this._divider.addEventListener("pointermove", (e) => {
				if (!dragging) return
				applySplit(e.clientX)
			})

			const endDrag = () => {
				if (!dragging) return
				dragging = false
				this._divider.classList.remove("is-dragging")
				document.body.classList.remove("sync3d-resizing")
				if (this._map) this._map.invalidateSize(false)
			}

			this._divider.addEventListener("pointerup", endDrag)
			this._divider.addEventListener("pointercancel", endDrag)
			this._divider.addEventListener("dblclick", () => {
				this._shell.style.setProperty("--split-ratio", "0.5")
				if (this._map) this._map.invalidateSize(false)
			})
		},

		_bindMapEvents: function () {
			const map = this._map

			const teleportAt = (e) => {
				if (this._view === "2d") return
				const gx = Math.floor(e.latlng.lng)
				const gy = Math.floor(e.latlng.lat)
				const plane = map.getPlane ? map.getPlane() : 0
				this._syncBus.emit("teleport-3d", { gx, gy, plane })
				if (map.addMessage) {
					map.addMessage(`3D camera teleported to (${gx}, ${gy}, p${plane})`)
				}
			}

			map.on("dblclick", (e) => {
				if (this._syncBus.lastAreaDrawState && this._syncBus.lastAreaDrawState.mode) return
				teleportAt(e)
			})

			map.on("click", (e) => {
				if (e.originalEvent && e.originalEvent.shiftKey) {
					teleportAt(e)
				}
			})

			map.on("locationselect", (e) => {
				if (!e || typeof e.x !== "number" || typeof e.y !== "number") return
				const gx = Math.floor(e.x)
				const gy = Math.floor(e.y)
				const plane =
					typeof e.plane === "number" ? e.plane : map.getPlane ? map.getPlane() : 0
				if (this._mounted3d) {
					this._syncBus.emit("teleport-3d", { gx, gy, plane })
				} else if (this._view !== "2d") {
					this._pendingLocationTeleport = { gx, gy, plane }
				}
			})

			map.on("planechange", (e) => {
				if (this._planeSyncGuard) return
				const plane = typeof e.plane === "number" ? e.plane : map.getPlane()
				this._syncBus.emit("plane-change", { plane, source: "2d" })
				this._scheduleMovePreload()
			})

			map.on("simbaversionchange", (e) => {
				const version =
					e && (e.version === "2.0" || e.version === "osrs") ? e.version : "1.4"
				if (this._verButtons) {
					for (const [vid, btn] of Object.entries(this._verButtons)) {
						const active = vid === version
						btn.classList.toggle("is-active", active)
						btn.setAttribute("aria-pressed", active ? "true" : "false")
					}
				}
				if (e && e.source === "3d") return
				this._syncBus.emit("simba-version-change", { version, source: "2d" })
			})

			map.on("osrsformatchange", (e) => {
				const format = e && e.format ? e.format : "plain"
				if (e && e.source === "3d") return
				this._syncBus.emit("osrs-format-change", { format, source: "2d" })
			})

			map.on("moveend", () => {
				if (this._view === "2d" && this._mounted3d) {
					this._dirty2dCenter = true
				}
				this._scheduleMovePreload()
			})

			map.on("areaselection", (e) => {
				const plane = map.getPlane ? map.getPlane() : 0
				const payload = normalizeSelection(e && e.selection ? e.selection : null, plane)
				this._syncBus.emit("area-selection", payload)
			})

			map.on("areadrawstate", (e) => {
				const detail = e && e.state ? e.state : null
				this._syncBus.emit("area-draw-state", detail)
			})

			map.on("areatilestoggle", (e) => {
				this._syncBus.emit("area-tiles-toggle", { show: Boolean(e && e.show) })
			})

			map.on("mousemove", (e) => {
				if (this._view !== "split" || !e || !e.latlng) return
				const gx = Math.floor(e.latlng.lng)
				const gy = Math.floor(e.latlng.lat)
				const plane = map.getPlane ? map.getPlane() : 0
				const key = `${gx},${gy},${plane}`
				if (key === this._lastHoverKey) return
				this._lastHoverKey = key
				this._syncBus.emit("hover-tile", { gx, gy, plane })
			})

			map.on("mouseout", () => {
				if (this._view === "split") {
					this._clearHoverTile()
				}
			})

			const shared = this.options.sharedLayers || {}
			const sharedEntries = Object.entries(shared).filter(([, layer]) => Boolean(layer))
			if (sharedEntries.length > 0) {
				const syncFrom2d = (e, visible) => {
					if (this._layerSyncGuard || !e || !e.layer) return
					for (const [key, layer] of sharedEntries) {
						if (e.layer === layer) {
							this._syncBus.emit("layer-change", { layer: key, visible, source: "2d" })
						}
					}
				}
				map.on("layeradd", (e) => syncFrom2d(e, true))
				map.on("layerremove", (e) => syncFrom2d(e, false))
			}
		},

		_bindBusEvents: function () {
			this._syncBus.addEventListener("player-move", (ev) => {
				const pos = ev.detail
				if (!pos || !this._map) return
				const latlng = L.latLng(pos.gy, pos.gx)

				if (!this._playerMarker) {
					this._playerMarker = L.marker(latlng, {
						icon: createPlayerMarkerIcon(),
						interactive: false,
						zIndexOffset: 900
					})
				} else {
					this._playerMarker.setLatLng(latlng)
				}

				if (this._view === "split" && !this._map.hasLayer(this._playerMarker)) {
					this._playerMarker.addTo(this._map)
				}

				const el = this._playerMarker.getElement()
				if (el) {
					const fovGroup = el.querySelector(".sync3d-fov-group")
					if (fovGroup) {
						const deg = ((pos.yaw || 0) * 180) / Math.PI
						fovGroup.setAttribute("transform", `rotate(${deg.toFixed(1)})`)
					}
				}
			})

			this._syncBus.addEventListener("plane-change", (ev) => {
				const detail = ev.detail
				if (!detail || detail.source === "2d" || !this._map || !this._map.setPlane) return
				if (this._map.getPlane() === detail.plane) return
				this._planeSyncGuard = true
				try {
					this._map.setPlane(detail.plane)
				} finally {
					this._planeSyncGuard = false
				}
			})

			this._syncBus.addEventListener("transport-jump-3d", (ev) => {
				const detail = ev.detail
				if (!detail || !this._map) return
				if (
					typeof detail.plane === "number" &&
					this._map.setPlane &&
					this._map.getPlane() !== detail.plane
				) {
					this._planeSyncGuard = true
					try {
						this._map.setPlane(detail.plane)
					} finally {
						this._planeSyncGuard = false
					}
				}
				const targetZoom = Math.max(this._map.getZoom(), 2)
				this._map.setView([detail.gy + 0.5, detail.gx + 0.5], targetZoom, { animate: false })
			})

			this._syncBus.addEventListener("hover-tile-3d", (ev) => {
				const tile = ev.detail
				if (!tile || this._view !== "split" || !this._map) {
					this._clearHover3dRect()
					return
				}
				const gx = Math.floor(tile.gx)
				const gy = Math.floor(tile.gy)
				const bounds = [
					[gy, gx],
					[gy + 1, gx + 1]
				]
				if (!this._hover3dRect) {
					this._hover3dRect = L.rectangle(bounds, {
						color: "#00e5ff",
						weight: 1.5,
						opacity: 0.9,
						fillColor: "#00d4ff",
						fillOpacity: 0.22,
						interactive: false
					})
				} else {
					this._hover3dRect.setBounds(bounds)
				}
				if (!this._map.hasLayer(this._hover3dRect)) {
					this._hover3dRect.addTo(this._map)
				}
			})

			this._syncBus.addEventListener("pin-tile-3d", (ev) => {
				const tile = ev.detail
				if (!tile || this._view !== "split" || !this._map) {
					this._clearPinned3dRect()
					return
				}
				const gx = Math.floor(tile.gx)
				const gy = Math.floor(tile.gy)
				const bounds = [
					[gy, gx],
					[gy + 1, gx + 1]
				]
				if (!this._pinned3dRect) {
					this._pinned3dRect = L.rectangle(bounds, {
						color: "#ffbe3b",
						weight: 2.2,
						opacity: 0.98,
						fillColor: "#ffae22",
						fillOpacity: 0.28,
						interactive: false
					})
				} else {
					this._pinned3dRect.setBounds(bounds)
				}
				if (!this._map.hasLayer(this._pinned3dRect)) {
					this._pinned3dRect.addTo(this._map)
				}
			})

			this._syncBus.addEventListener("drawer-change", (ev) => {
				const open = Boolean(ev.detail && ev.detail.open)
				if (open === this._drawerOpen) return
				this._drawerOpen = open
				this._syncWorkbenchWidth()
			})

			this._syncBus.addEventListener("layer-change", (ev) => {
				const detail = ev.detail
				if (!detail || detail.source === "2d" || !this._map) return
				const shared = this.options.sharedLayers || {}
				const targetLayer = shared[detail.layer]
				if (!targetLayer) return
				const currentlyOn = this._map.hasLayer(targetLayer)
				if (currentlyOn === Boolean(detail.visible)) return
				this._layerSyncGuard = true
				try {
					if (detail.visible) {
						targetLayer.addTo(this._map)
					} else {
						this._map.removeLayer(targetLayer)
					}
				} finally {
					this._layerSyncGuard = false
				}
			})

			this._syncBus.addEventListener("simba-version-change", (ev) => {
				const detail = ev.detail
				if (!detail || detail.source === "2d" || !this._map) return
				if (typeof this._map.setSimbaVersion === "function") {
					this._map.setSimbaVersion(detail.version, "3d")
				}
			})

			this._syncBus.addEventListener("osrs-format-change", (ev) => {
				const detail = ev.detail
				if (!detail || detail.source === "2d" || !this._map) return
				if (typeof this._map.setOsrsFormat === "function") {
					this._map.setOsrsFormat(detail.format, "3d")
				}
			})

			this._syncBus.addEventListener("area-draw-3d", (ev) => {
				if (!this._map || !ev.detail) return
				// Wrap payload so Leaflet's fire() doesn't overwrite ev.detail.type with the event name
				this._map.fire("areadraw3d", { payload: ev.detail })
			})

			this._syncBus.addEventListener("area-command-3d", (ev) => {
				if (!this._map || !ev.detail) return
				this._map.fire("areacommand3d", { cmd: ev.detail })
			})

			this._syncBus.addEventListener("collision-ready", () => {
				if (!this._map) return
				this._map.fire("collisionready")
			})
		},

		_mountBottomLeftBar: function () {
			const bar = document.createElement("div")
			bar.className = "app-bottom-left-bar"

			const gh = document.createElement("a")
			gh.className = "app-footer-pill app-github-link"
			gh.href = "https://github.com/orkabyte/wasp-map"
			gh.target = "_blank"
			gh.rel = "noopener noreferrer"
			gh.innerHTML =
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>' +
				"<span>GitHub</span>"
			gh.title = this.options.cacheLabel
				? `View wasp-map on GitHub · Map data: game cache ${this.options.cacheLabel}`
				: "View wasp-map on GitHub"

			const shareBtn = document.createElement("button")
			shareBtn.type = "button"
			shareBtn.className = "app-footer-pill app-share-icon-btn"
			shareBtn.title = "Share link"
			shareBtn.setAttribute("aria-label", "Share current view and workbench state")
			shareBtn.innerHTML =
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>'
			shareBtn.addEventListener("click", (e) => {
				e.stopPropagation()
				this._openShareModal()
			})

			bar.append(gh, shareBtn)
			;(this._shell || document.body).appendChild(bar)
			this._bottomLeftBar = bar
			this._shareIconBtn = shareBtn
		},

		_buildShareInfo: function () {
			if (
				this._view !== "2d" &&
				this._mounted3d &&
				typeof this._mounted3d.getShareSnapshot === "function"
			) {
				const snap = this._mounted3d.getShareSnapshot()
				const items = Array.isArray(snap.items) ? snap.items.slice() : []
				if (this._view === "split") {
					const layers = new URLSearchParams(window.location.search)
						.getAll("layer")
						.filter(Boolean)
					if (layers.length > 0) {
						items.push({ label: "2D Map Layers", detail: layers.join(", ") })
					}
				}
				return { url: snap.url, items }
			}

			const u = new URL(window.location.href)
			u.hash = ""
			u.searchParams.set("view", this._view)
			const center = this._map ? this._map.getCenter() : { lng: 3222, lat: 3218 }
			const x = Math.floor(center.lng)
			const y = Math.floor(center.lat)
			const plane = this._map && this._map.getPlane ? this._map.getPlane() : 0
			const zoom = this._map ? Math.round(this._map.getZoom()) : 2
			const items = [
				{
					label: "2D Map View",
					detail: `Tile (${x}, ${y}) · Plane ${plane} · Zoom ${zoom}`
				}
			]
			const layers = u.searchParams.getAll("layer").filter(Boolean)
			if (layers.length > 0) {
				items.push({ label: "Active Layers", detail: layers.join(", ") })
			}
			return { url: u.toString(), items }
		},

		_openShareModal: function () {
			this._closeShareModal()
			const { url, items } = this._buildShareInfo()

			const backdrop = document.createElement("div")
			backdrop.className = "app-share-backdrop"
			backdrop.addEventListener("click", (e) => {
				if (e.target === backdrop) this._closeShareModal()
			})

			const modal = document.createElement("div")
			modal.className = "app-share-modal"
			modal.setAttribute("role", "dialog")
			modal.setAttribute("aria-modal", "true")
			modal.setAttribute("aria-labelledby", "app-share-title")
			modal.addEventListener("click", (e) => e.stopPropagation())

			const header = document.createElement("div")
			header.className = "app-share-header"

			const titleWrap = document.createElement("div")
			titleWrap.className = "app-share-title-wrap"
			titleWrap.innerHTML =
				'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>'
			const title = document.createElement("h2")
			title.id = "app-share-title"
			title.className = "app-share-title"
			title.textContent = "Share Link"
			titleWrap.appendChild(title)

			const closeBtn = document.createElement("button")
			closeBtn.type = "button"
			closeBtn.className = "app-share-close"
			closeBtn.setAttribute("aria-label", "Close share dialog")
			closeBtn.textContent = "\u00d7"
			closeBtn.addEventListener("click", () => this._closeShareModal())

			header.append(titleWrap, closeBtn)

			const urlRow = document.createElement("div")
			urlRow.className = "app-share-url-row"

			const urlInput = document.createElement("input")
			urlInput.type = "text"
			urlInput.readOnly = true
			urlInput.className = "app-share-url"
			urlInput.value = url
			urlInput.setAttribute("aria-label", "Shareable URL")
			urlInput.addEventListener("focus", () => urlInput.select())
			urlInput.addEventListener("click", () => urlInput.select())

			const copyBtn = document.createElement("button")
			copyBtn.type = "button"
			copyBtn.className = "app-share-copy-btn"
			copyBtn.textContent = "Copy Link"

			let copyTimer = null
			copyBtn.addEventListener("click", () => {
				const markCopied = () => {
					copyBtn.textContent = "Copied!"
					copyBtn.classList.add("is-copied")
					if (copyTimer) clearTimeout(copyTimer)
					copyTimer = setTimeout(() => {
						copyBtn.textContent = "Copy Link"
						copyBtn.classList.remove("is-copied")
						copyTimer = null
					}, 1500)
				}
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(url).then(markCopied, () => {
						urlInput.select()
						try {
							document.execCommand("copy")
							markCopied()
						} catch {
							// Ignore clipboard fallback errors
						}
					})
				} else {
					urlInput.select()
					try {
						document.execCommand("copy")
						markCopied()
					} catch {
						// Ignore clipboard fallback errors
					}
				}
			})

			urlRow.append(urlInput, copyBtn)

			const sectionLbl = document.createElement("div")
			sectionLbl.className = "app-share-section-lbl"
			sectionLbl.textContent = "What's included in this link"

			const list = document.createElement("ul")
			list.className = "app-share-list"
			for (const item of items) {
				const li = document.createElement("li")
				li.className = "app-share-item"
				const k = document.createElement("span")
				k.className = "app-share-item-label"
				k.textContent = item.label
				const v = document.createElement("span")
				v.className = "app-share-item-detail"
				v.textContent = item.detail
				li.append(k, v)
				list.appendChild(li)
			}

			const note = document.createElement("p")
			note.className = "app-share-note"
			note.textContent =
				"Everything is encoded directly inside this URL — no account or database needed. Anyone who opens it will see this exact view and setup."

			modal.append(header, urlRow, sectionLbl, list, note)
			backdrop.appendChild(modal)
			;(this._shell || document.body).appendChild(backdrop)

			const onKeyDown = (e) => {
				if (e.key === "Escape") {
					e.preventDefault()
					e.stopPropagation()
					this._closeShareModal()
				}
			}
			window.addEventListener("keydown", onKeyDown, true)

			this._shareModalCleanup = () => {
				if (copyTimer) clearTimeout(copyTimer)
				window.removeEventListener("keydown", onKeyDown, true)
				if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop)
				if (this._shareIconBtn) this._shareIconBtn.focus()
			}

			copyBtn.focus()
		},

		_closeShareModal: function () {
			if (this._shareModalCleanup) {
				const fn = this._shareModalCleanup
				this._shareModalCleanup = null
				fn()
			}
		}
	})

	L.control.sync3d = function (options) {
		return new L.Control.Sync3D(options)
	}
})

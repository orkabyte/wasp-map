"use strict"

import "../leaflet.js"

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
	function escapeHtml(text) {
		return String(text ?? "")
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
	}

	function mergeReqs(a, b) {
		const parts = []
		for (const raw of [a, b]) {
			if (!raw) continue
			for (const item of String(raw).split(" · ")) {
				const t = item.trim()
				if (t && !parts.includes(t)) parts.push(t)
			}
		}
		return parts.join(" · ")
	}

	function formatDestTitle(dest) {
		if (dest.code && dest.name && dest.name.toUpperCase() !== dest.code.toUpperCase()) {
			return `${dest.code} · ${dest.name}`
		}
		return dest.code || dest.name || `(${dest.x}, ${dest.y}, p${dest.p})`
	}

	function buildPinIcon(kind, isHub) {
		const cls = isHub || kind === "h" ? "is-h" : `is-${kind || "t"}`
		const size = isHub || kind === "h" ? 16 : 14
		return L.divIcon({
			className: "transport-pin-icon",
			iconSize: [size, size],
			iconAnchor: [size / 2, size / 2],
			html: `<div class="transport-pin ${cls}"><span class="transport-pin-dot"></span></div>`
		})
	}

	L.TransportsLayer = L.LayerGroup.extend({
		options: {
			dataPath: "data_osrs/transports.json",
			fallbackPath: "data_osrs/transports.json",
			minZoom: 0
		},

		initialize: function (options) {
			L.Util.setOptions(this, options)
			L.LayerGroup.prototype.initialize.call(this)
			this._loaded = false
			this._loading = null
			this._nodesBySquare = new Map()
			this._renderedMarkers = new Map()
			this._previewLine = null
			this._previewDestDot = null
			this._pickerEl = null
			this._historyEl = null
			this._history = []
			this._historyCursor = -1
			this._historyDismissed = false
		},

		onAdd: function (map) {
			this._map = map
			L.LayerGroup.prototype.onAdd.call(this, map)

			this._onViewRefresh = () => this._refreshViewport()
			this._onPlaneChange = () => {
				this._clearPreview()
				this._refreshViewport()
			}
			this._onKeyDown = (e) => {
				if (
					e.key === "Escape" &&
					this._pickerEl &&
					this._pickerEl.classList.contains("is-visible")
				) {
					e.preventDefault()
					this._closePicker()
					return
				}
				if (this._is3DVisible()) return
				if (
					e.altKey &&
					!e.ctrlKey &&
					!e.metaKey &&
					!e.shiftKey &&
					!(e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
				) {
					if (e.key === "ArrowLeft" && this._historyCursor > 0) {
						e.preventDefault()
						this._travelBack2D()
					} else if (
						e.key === "ArrowRight" &&
						this._historyCursor >= 0 &&
						this._historyCursor < this._history.length - 1
					) {
						e.preventDefault()
						this._travelForward2D()
					}
				}
			}
			this._onDocPointerDown = (e) => {
				if (
					this._pickerEl &&
					this._pickerEl.classList.contains("is-visible") &&
					!this._pickerEl.contains(e.target)
				) {
					this._closePicker()
				}
			}
			this._onViewModeChange = () => {
				this._syncHistoryUi()
			}

			map.on("moveend zoomend", this._onViewRefresh)
			map.on("planechange", this._onPlaneChange)
			window.addEventListener("keydown", this._onKeyDown)
			document.addEventListener("pointerdown", this._onDocPointerDown)
			if (map._sync3dBus) {
				map._sync3dBus.addEventListener("view-change", this._onViewModeChange)
			}

			this._ensureData().then(() => {
				if (this._map) this._refreshViewport()
			})
		},

		onRemove: function (map) {
			map.off("moveend zoomend", this._onViewRefresh)
			map.off("planechange", this._onPlaneChange)
			window.removeEventListener("keydown", this._onKeyDown)
			document.removeEventListener("pointerdown", this._onDocPointerDown)
			if (map._sync3dBus) {
				map._sync3dBus.removeEventListener("view-change", this._onViewModeChange)
			}
			this._clearPreview()
			this._closePicker()
			this._renderedMarkers.clear()
			this.clearLayers()
			L.LayerGroup.prototype.onRemove.call(this, map)
		},

		_is3DVisible: function () {
			const shell = document.getElementById("app-shell")
			return Boolean(shell && shell.dataset.view && shell.dataset.view !== "2d")
		},

		_ensureData: function () {
			if (this._loaded) return Promise.resolve()
			if (this._loading) return this._loading

			const candidates = [this.options.dataPath]
			if (this.options.fallbackPath && this.options.fallbackPath !== this.options.dataPath) {
				candidates.push(this.options.fallbackPath)
			}

			this._loading = (async () => {
				for (const url of candidates) {
					if (!url) continue
					try {
						const res = await fetch(url, { referrerPolicy: "no-referrer", credentials: "omit" })
						if (!res.ok) continue
						const data = await res.json()
						if (!data || !Array.isArray(data.links)) continue
						this._indexData(data)
						this._loaded = true
						return
					} catch {
						// Try next fallback URL
					}
				}
			})().finally(() => {
				this._loading = null
			})

			return this._loading
		},

		_indexData: function (data) {
			const networks = data.networks || {}
			const groups = new Map()
			for (const link of data.links) {
				const key = `${link.p}|${link.id}|${link.e || "any"}|${Math.round(link.x / 2)}|${Math.round(link.y / 2)}`
				let list = groups.get(key)
				if (!list) {
					list = []
					groups.set(key, list)
				}
				list.push(link)
			}

			this._nodesBySquare.clear()
			for (const [groupKey, group] of groups.entries()) {
				const first = group[0]
				const hubLink = group.find((l) => l.net && networks[l.net])
				let resolved = null

				if (hubLink && hubLink.net) {
					const net = networks[hubLink.net]
					const dests = []
					for (const d of net.destinations) {
						if (d.p === hubLink.p && Math.hypot(d.x - hubLink.x, d.y - hubLink.y) <= 4) continue
						dests.push({
							x: d.x,
							y: d.y,
							p: d.p,
							name: d.name,
							opt: hubLink.opt || "Travel",
							code: d.code,
							req: mergeReqs(hubLink.req, d.req) || undefined
						})
					}
					dests.sort((a, b) =>
						a.code && b.code ? a.code.localeCompare(b.code) : a.name.localeCompare(b.name)
					)
					resolved = {
						id: hubLink.id,
						kind: hubLink.k,
						entityType: hubLink.e || "any",
						name: hubLink.name || net.label,
						opt: hubLink.opt || "Travel",
						origin: { x: hubLink.x, y: hubLink.y, p: hubLink.p },
						originLabel: hubLink.code
							? `${hubLink.code}${hubLink.dest ? ` · ${hubLink.dest}` : ""}`
							: hubLink.dest || net.label,
						code: hubLink.code,
						networkId: hubLink.net,
						networkLabel: net.label,
						destinations: dests
					}
				} else {
					const seen = new Set()
					const dests = []
					for (const l of group) {
						if (l.dx === undefined || l.dy === undefined || l.dp === undefined) continue
						const dk = `${l.dx},${l.dy},${l.dp}|${(l.opt || "").toLowerCase()}`
						if (seen.has(dk)) continue
						seen.add(dk)
						dests.push({
							x: l.dx,
							y: l.dy,
							p: l.dp,
							name: l.dest || `(${l.dx}, ${l.dy}, p${l.dp})`,
							opt: l.opt || first.opt || "Travel",
							req: l.req
						})
					}
					if (dests.length > 0) {
						dests.sort((a, b) => a.name.localeCompare(b.name))
						resolved = {
							id: first.id,
							kind: first.k,
							entityType: first.e || "any",
							name: first.name,
							opt: first.opt,
							origin: { x: first.x, y: first.y, p: first.p },
							originLabel: first.from || first.name || `(${first.x}, ${first.y}, p${first.p})`,
							destinations: dests
						}
					}
				}

				if (!resolved || resolved.destinations.length === 0) continue
				const isHub = Boolean(resolved.networkId) || resolved.destinations.length > 1
				const d0 = resolved.destinations[0]
				const isMajor =
					isHub ||
					resolved.kind === "n" ||
					d0.p !== first.p ||
					Math.hypot(d0.x - first.x, d0.y - first.y) > 24

				const node = {
					key: groupKey,
					x: first.x,
					y: first.y,
					p: first.p,
					kind: first.k,
					isHub,
					isMajor,
					resolved
				}
				const sqKey = `${first.p}:${first.x >> 6}:${first.y >> 6}`
				let bucket = this._nodesBySquare.get(sqKey)
				if (!bucket) {
					bucket = []
					this._nodesBySquare.set(sqKey, bucket)
				}
				bucket.push(node)
			}
		},

		_refreshViewport: function () {
			if (!this._map || !this._loaded) return
			const zoom = this._map.getZoom()
			if (zoom < this.options.minZoom) {
				if (this._renderedMarkers.size > 0) {
					this._clearPreview()
					this._renderedMarkers.clear()
					this.clearLayers()
				}
				return
			}

			const plane = this._map.getPlane ? this._map.getPlane() : 0
			const bounds = this._map.getBounds()
			const pad = 16
			const minX = Math.floor(bounds.getWest()) - pad
			const maxX = Math.ceil(bounds.getEast()) + pad
			const minY = Math.floor(bounds.getSouth()) - pad
			const maxY = Math.ceil(bounds.getNorth()) + pad

			const minMx = minX >> 6
			const maxMx = maxX >> 6
			const minMy = minY >> 6
			const maxMy = maxY >> 6
			const majorOnly = zoom < 1

			const nextKeys = new Set()
			for (let mx = minMx; mx <= maxMx; mx++) {
				for (let my = minMy; my <= maxMy; my++) {
					const bucket = this._nodesBySquare.get(`${plane}:${mx}:${my}`)
					if (!bucket) continue
					for (const node of bucket) {
						if (majorOnly && !node.isMajor) continue
						if (node.x < minX || node.x > maxX || node.y < minY || node.y > maxY) continue
						nextKeys.add(node.key)
						if (!this._renderedMarkers.has(node.key)) {
							const marker = this._createMarker(node)
							this._renderedMarkers.set(node.key, marker)
							this.addLayer(marker)
						}
					}
				}
			}

			for (const [key, marker] of this._renderedMarkers.entries()) {
				if (!nextKeys.has(key)) {
					this.removeLayer(marker)
					this._renderedMarkers.delete(key)
				}
			}
		},

		_createMarker: function (node) {
			const r = node.resolved
			const marker = L.marker([node.y + 0.5, node.x + 0.5], {
				icon: buildPinIcon(node.kind, node.isHub),
				zIndexOffset: node.isHub ? 520 : 480
			})

			let destLine = ""
			let reqLine = ""
			if (r.networkLabel) {
				const codePart = r.code ? ` (${r.code})` : ""
				destLine = `${r.opt || "Use"} → ${r.networkLabel}${codePart} · ${r.destinations.length} destinations`
			} else if (r.destinations.length === 1) {
				const d = r.destinations[0]
				const planePart = d.p !== node.p ? ` · p${d.p}` : ""
				destLine = `${d.opt || r.opt || "Travel"} → ${formatDestTitle(d)} (${d.x}, ${d.y}${planePart})`
				reqLine = d.req || ""
			} else {
				destLine = `${r.opt || "Travel"} → ${r.destinations.length} destinations`
			}

			const html =
				`<div class="transport-2d-tt-title">${escapeHtml(r.name || "Transport")}</div>` +
				`<div class="transport-2d-tt-dest">${escapeHtml(destLine)}</div>` +
				(reqLine ? `<div class="transport-2d-tt-req">Req: ${escapeHtml(reqLine)}</div>` : "") +
				`<div class="transport-2d-tt-hint">${
					r.destinations.length === 1 ? "Click to travel" : "Click to choose destination"
				}</div>`

			marker.bindTooltip(html, {
				direction: "top",
				offset: [0, -8],
				className: "transport-2d-tooltip",
				opacity: 1
			})

			marker.on("mouseover", () => {
				this._showPreview(node)
			})
			marker.on("mouseout", () => {
				this._clearPreview()
			})
			marker.on("click", (e) => {
				L.DomEvent.stopPropagation(e)
				this._clearPreview()
				if (r.destinations.length === 1) {
					this._executeJump(r.destinations[0], r.originLabel)
				} else if (this._is3DVisible() && this._map && this._map._sync3dBus) {
					this._map._sync3dBus.emit("open-transport-picker-2d", r)
				} else {
					this._openPicker2D(r)
				}
			})

			return marker
		},

		_showPreview: function (node) {
			this._clearPreview()
			if (!this._map) return
			const r = node.resolved
			if (r.destinations.length !== 1) return
			const d = r.destinations[0]
			if (d.p !== node.p) return
			const dist = Math.hypot(d.x - node.x, d.y - node.y)
			if (dist < 1 || dist > 260) return

			this._previewLine = L.polyline(
				[
					[node.y + 0.5, node.x + 0.5],
					[d.y + 0.5, d.x + 0.5]
				],
				{
					color: "#00e5ff",
					weight: 2,
					opacity: 0.85,
					dashArray: "5 5",
					interactive: false
				}
			).addTo(this._map)

			this._previewDestDot = L.circleMarker([d.y + 0.5, d.x + 0.5], {
				radius: 5,
				color: "#00e5ff",
				weight: 2,
				fillColor: "#0e111b",
				fillOpacity: 0.9,
				interactive: false
			}).addTo(this._map)
		},

		_clearPreview: function () {
			if (this._previewLine) {
				this._previewLine.remove()
				this._previewLine = null
			}
			if (this._previewDestDot) {
				this._previewDestDot.remove()
				this._previewDestDot = null
			}
		},

		_executeJump: function (dest, originLabel) {
			if (!this._map) return
			const center = this._map.getCenter()
			const fromPlane = this._map.getPlane ? this._map.getPlane() : 0
			const from = {
				x: Math.round(center.lng),
				y: Math.round(center.lat),
				p: fromPlane,
				label:
					originLabel && !originLabel.startsWith("(")
						? originLabel
						: `(${Math.round(center.lng)}, ${Math.round(center.lat)}, p${fromPlane})`
			}
			const toLabel = formatDestTitle(dest)
			const to = { x: dest.x, y: dest.y, p: dest.p, label: toLabel }

			this._pushHistory2D(from, to)
			this._closePicker()
			this._applyMapJump(to)

			if (this._map._sync3dBus) {
				this._map._sync3dBus.emit("transport-jump-2d", { from, to })
			}
			if (this._map.addMessage) {
				const reqSuffix = dest.req ? ` · Req: ${dest.req}` : ""
				this._map.addMessage(`Traveled to ${toLabel} (${dest.x}, ${dest.y}, p${dest.p})${reqSuffix}`)
			}
		},

		_applyMapJump: function (pt) {
			if (!this._map) return
			if (this._map.setPlane && this._map.getPlane() !== pt.p) {
				this._map.setPlane(pt.p)
			}
			const targetZoom = Math.max(this._map.getZoom(), 2)
			this._map.setView([pt.y + 0.5, pt.x + 0.5], targetZoom, { animate: false })
		},

		_pushHistory2D: function (from, to) {
			if (this._historyCursor < this._history.length - 1) {
				this._history = this._history.slice(0, this._historyCursor + 1)
			}
			const cur = this._history[this._historyCursor]
			const same = cur && cur.p === from.p && Math.hypot(cur.x - from.x, cur.y - from.y) <= 8
			if (!same) this._history.push(from)
			this._history.push(to)
			if (this._history.length > 30) {
				this._history.splice(0, this._history.length - 30)
			}
			this._historyCursor = this._history.length - 1
			this._historyDismissed = false
			this._syncHistoryUi()
		},

		_travelBack2D: function () {
			if (this._historyCursor <= 0) return
			this._historyCursor -= 1
			const pt = this._history[this._historyCursor]
			this._applyMapJump(pt)
			this._syncHistoryUi()
			if (this._map && this._map.addMessage) {
				this._map.addMessage(`Returned to ${pt.label} (${pt.x}, ${pt.y}, p${pt.p})`)
			}
		},

		_travelForward2D: function () {
			if (this._historyCursor < 0 || this._historyCursor >= this._history.length - 1) return
			this._historyCursor += 1
			const pt = this._history[this._historyCursor]
			this._applyMapJump(pt)
			this._syncHistoryUi()
			if (this._map && this._map.addMessage) {
				this._map.addMessage(`Forward to ${pt.label} (${pt.x}, ${pt.y}, p${pt.p})`)
			}
		},

		_syncHistoryUi: function () {
			if (this._is3DVisible() || this._history.length <= 1 || this._historyDismissed) {
				if (this._historyEl) {
					this._historyEl.classList.remove("is-visible")
					this._historyEl.innerHTML = ""
				}
				return
			}
			if (!this._historyEl) {
				this._historyEl = document.createElement("div")
				this._historyEl.className = "v3d-travel-history is-global-overlay"
				this._historyEl.setAttribute("aria-label", "Transport travel history")
				document.body.appendChild(this._historyEl)
			}
			const back = this._historyCursor > 0 ? this._history[this._historyCursor - 1] : null
			const fwd =
				this._historyCursor >= 0 && this._historyCursor < this._history.length - 1
					? this._history[this._historyCursor + 1]
					: null
			this._historyEl.innerHTML = ""

			const backBtn = document.createElement("button")
			backBtn.type = "button"
			backBtn.className = "v3d-th-btn"
			backBtn.disabled = !back
			backBtn.textContent = back ? `← ${back.label}` : "← Back"
			backBtn.title = back ? `Back to ${back.label} (Alt+←)` : "No previous transport"
			backBtn.addEventListener("click", () => this._travelBack2D())

			const fwdBtn = document.createElement("button")
			fwdBtn.type = "button"
			fwdBtn.className = "v3d-th-btn v3d-th-fwd"
			fwdBtn.disabled = !fwd
			fwdBtn.textContent = fwd ? `${fwd.label} →` : "→"
			fwdBtn.title = fwd ? `Forward to ${fwd.label} (Alt+→)` : "No forward transport"
			fwdBtn.addEventListener("click", () => this._travelForward2D())

			const closeBtn = document.createElement("button")
			closeBtn.type = "button"
			closeBtn.className = "v3d-th-close"
			closeBtn.textContent = "×"
			closeBtn.title = "Hide travel history bar"
			closeBtn.addEventListener("click", () => {
				this._historyDismissed = true
				this._syncHistoryUi()
			})

			this._historyEl.append(backBtn, fwdBtn, closeBtn)
			this._historyEl.classList.add("is-visible")
		},

		_openPicker2D: function (resolved) {
			if (!this._pickerEl) {
				this._pickerEl = document.createElement("div")
				this._pickerEl.className = "v3d-transport-picker is-global-overlay"
				this._pickerEl.setAttribute("role", "dialog")
				this._pickerEl.setAttribute("aria-label", "Choose transport destination")
				document.body.appendChild(this._pickerEl)
			}
			const el = this._pickerEl
			el.innerHTML = ""

			const head = document.createElement("div")
			head.className = "v3d-tp-head"
			const titleWrap = document.createElement("div")
			titleWrap.className = "v3d-tp-title-wrap"
			const title = document.createElement("strong")
			title.className = "v3d-tp-title"
			const hubName = resolved.networkLabel || resolved.name || "Transport"
			title.textContent = resolved.code ? `${hubName} · ${resolved.code}` : hubName
			const sub = document.createElement("span")
			sub.className = "v3d-tp-sub"
			sub.textContent = `${resolved.destinations.length} destinations`
			titleWrap.append(title, sub)

			const closeBtn = document.createElement("button")
			closeBtn.type = "button"
			closeBtn.className = "v3d-tp-close"
			closeBtn.textContent = "×"
			closeBtn.addEventListener("click", () => this._closePicker())
			head.append(titleWrap, closeBtn)

			const search = document.createElement("input")
			search.type = "search"
			search.className = "v3d-tp-search"
			search.placeholder =
				resolved.networkId === "fairy_ring"
					? "Filter by code (e.g. AKQ), area, or coords..."
					: "Filter destinations by name or coords..."

			const list = document.createElement("div")
			list.className = "v3d-tp-list"
			list.setAttribute("role", "listbox")

			let filtered = resolved.destinations
			let activeIdx = 0

			const renderList = () => {
				const q = search.value.trim().toLowerCase()
				filtered = q
					? resolved.destinations.filter((d) =>
							`${d.code || ""} ${d.name} ${d.opt} ${d.req || ""} ${d.x} ${d.y} p${d.p}`
								.toLowerCase()
								.includes(q)
						)
					: resolved.destinations
				if (activeIdx >= filtered.length) activeIdx = Math.max(0, filtered.length - 1)
				list.innerHTML = ""
				if (filtered.length === 0) {
					const empty = document.createElement("div")
					empty.className = "v3d-tp-empty"
					empty.textContent = "No matching destinations"
					list.appendChild(empty)
					return
				}
				filtered.forEach((d, idx) => {
					const btn = document.createElement("button")
					btn.type = "button"
					btn.className = `v3d-tp-item${idx === activeIdx ? " is-active" : ""}`
					const mainRow = document.createElement("div")
					mainRow.className = "v3d-tp-item-main"
					if (d.code) {
						const codeBadge = document.createElement("span")
						codeBadge.className = "v3d-tp-code"
						codeBadge.textContent = d.code
						mainRow.appendChild(codeBadge)
					}
					const nameSpan = document.createElement("span")
					nameSpan.className = "v3d-tp-name"
					nameSpan.textContent = d.name
					const coordSpan = document.createElement("span")
					coordSpan.className = "v3d-tp-coord"
					coordSpan.textContent = `(${d.x}, ${d.y}, p${d.p})`
					mainRow.append(nameSpan, coordSpan)
					btn.appendChild(mainRow)
					if (d.req) {
						const reqLine = document.createElement("div")
						reqLine.className = "v3d-tp-req"
						reqLine.textContent = `Req: ${d.req}`
						btn.appendChild(reqLine)
					}
					btn.addEventListener("click", () => this._executeJump(d, resolved.originLabel))
					list.appendChild(btn)
				})
			}

			search.addEventListener("input", () => {
				activeIdx = 0
				renderList()
			})
			search.addEventListener("keydown", (e) => {
				if (e.key === "ArrowDown" && filtered.length > 0) {
					e.preventDefault()
					activeIdx = (activeIdx + 1) % filtered.length
					renderList()
				} else if (e.key === "ArrowUp" && filtered.length > 0) {
					e.preventDefault()
					activeIdx = (activeIdx - 1 + filtered.length) % filtered.length
					renderList()
				} else if (e.key === "Enter") {
					e.preventDefault()
					const pick = filtered[activeIdx] || filtered[0]
					if (pick) this._executeJump(pick, resolved.originLabel)
				} else if (e.key === "Escape") {
					e.preventDefault()
					this._closePicker()
				}
			})

			renderList()
			el.append(head, search, list)
			el.style.left = "50%"
			el.style.top = "72px"
			el.style.transform = "translateX(-50%)"
			el.classList.add("is-visible")
			requestAnimationFrame(() => search.focus())
		},

		_closePicker: function () {
			if (!this._pickerEl) return
			this._pickerEl.classList.remove("is-visible")
			this._pickerEl.innerHTML = ""
		}
	})

	L.transportsLayer = function (options) {
		return new L.TransportsLayer(options)
	}
})

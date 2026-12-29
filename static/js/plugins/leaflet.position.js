import "../leaflet.js"
import { tileToRegionId } from "../osrs-format.js"
;(function (factory) {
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
	L.Control.Position = L.Control.extend({
		options: {
			position: "topright",
			separator: ", ",
			emptyString: "Unavailable",
			prefix: "",
			flyDuration: 3 //seconds
		},

		initialize: function (options) {
			L.setOptions(this, options)
			this._map = null
			this._panelOpen = false
			this._panelMode = null
		},

		onAdd: function (map) {
			this._map = map
			this._container = L.DomUtil.create("div", "leaflet-control-position")

			this._chunkBox = L.DomUtil.create("div", "leaflet-control-position-box", this._container)
			this._tileBox = L.DomUtil.create("div", "leaflet-control-position-box", this._container)

			this._panel = L.DomUtil.create("div", "leaflet-control-position-panel", this._container)
			var form = L.DomUtil.create("div", "leaflet-control-position-form", this._panel)
			this._label = L.DomUtil.create("span", "leaflet-control-position-label", form)
			this._label.textContent = "Go to:"
			this._input = L.DomUtil.create("input", "leaflet-control-position-input", form)
			this._input.type = "text"
			this._input.placeholder = "x, y"
			var goBtn = L.DomUtil.create("button", "leaflet-control-position-go", form)
			goBtn.textContent = "Go"

			var boxForm = L.DomUtil.create("div", "leaflet-control-position-form", this._panel)
			this._boxLabel = L.DomUtil.create("span", "leaflet-control-position-label", boxForm)
			this._boxLabel.textContent = "Go to box:"
			this._boxInput = L.DomUtil.create("input", "leaflet-control-position-input", boxForm)
			this._boxInput.type = "text"
			this._boxInput.placeholder = "x1, y1, x2, y2"
			var goBoxBtn = L.DomUtil.create("button", "leaflet-control-position-go", boxForm)
			goBoxBtn.textContent = "Go"

			L.DomEvent.on(goBoxBtn, "click", this._onGoBox, this)
			L.DomEvent.on(
				this._boxInput,
				"keydown",
				function (e) {
					if (e.key === "Enter") {
						this._onGoBox()
					}
				},
				this
			)

			this._hoverEl = L.DomUtil.create(
				"div",
				"leaflet-position-hover-box",
				map.getPane("overlayPane")
			)
			this._lastRectKey = null
			this._hasPointer = false

			L.DomEvent.disableClickPropagation(this._container)
			L.DomEvent.on(
				this._chunkBox,
				"click",
				function () {
					this._openPanel("chunk")
				},
				this
			)
			L.DomEvent.on(
				this._tileBox,
				"click",
				function () {
					this._openPanel("tile")
				},
				this
			)
			L.DomEvent.on(goBtn, "click", this._onGo, this)
			L.DomEvent.on(
				this._input,
				"keydown",
				function (e) {
					if (e.key === "Enter") {
						this._onGo()
					}
				},
				this
			)
			L.DomUtil.disableTextSelection()

			this._map.on("mousemove", this._updateContainerPointCache, this)
			this._map.on("move moveend zoomend resize simbaversionchange planechange", this.redrawRect, this)
			this._map.on("zoomstart", this._hideRect, this)
			this._map.on("mouseout", this.clear, this)

			this._chunkBox.style.display = "none"
			this._tileBox.style.display = "none"

			return this._container
		},

		_openPanel: function (mode) {
			if (this._panelOpen && this._panelMode === mode) {
				this._panelOpen = false
				this._panelMode = null
				L.DomUtil.removeClass(this._panel, "visible")
				return
			}
			this._panelOpen = true
			this._panelMode = mode
			var isOsrs = this._map && this._map.getSimbaVersion && this._map.getSimbaVersion() === "osrs"
			if (mode === "chunk") {
				this._label.textContent = isOsrs ? "Go to region:" : "Go to chunk:"
				this._input.placeholder = isOsrs ? "regionId or cx, cy" : "chunkX, chunkY"
			} else {
				this._label.textContent = "Go to tile:"
				this._input.placeholder = isOsrs ? "x, y[, plane]" : "x, y"
			}
			this._boxInput.placeholder = isOsrs ? "x1, y1, x2, y2[, plane]" : "x1, y1, x2, y2"
			this._input.value = ""
			L.DomUtil.addClass(this._panel, "visible")
			this._input.focus()
		},

		_onGo: function () {
			var input = this._input.value
			if (input) {
				var destination
				var isOsrs = this._map && this._map.getSimbaVersion && this._map.getSimbaVersion() === "osrs"
				if (this._panelMode === "chunk") {
					var numbers = input.match(/\d+/g)
					if (!numbers || numbers.length < 1) return
					var nums = numbers.map(Number)
					if (isOsrs && nums.length === 1) {
						var rx = (nums[0] >> 8) & 0xff
						var ry = nums[0] & 0xff
						destination = {
							plane: this._map.getPlane(),
							globalX: rx * 64 + 32,
							globalY: ry * 64 + 32
						}
					} else {
						if (nums.length < 2) return
						var targetPlane =
							isOsrs && nums.length >= 3 && nums[2] >= 0 && nums[2] <= 3
								? Math.round(nums[2])
								: this._map.getPlane()
						destination = {
							plane: targetPlane,
							globalX: nums[0] * 64 + 32,
							globalY: nums[1] * 64 + 32
						}
					}
				} else {
					var numbers = input.match(/-?\d+/g)
					if (!numbers || numbers.length < 2) return
					var nums = numbers.map(Number)
					if (isOsrs) {
						var targetPlane =
							nums.length >= 3 && nums[2] >= 0 && nums[2] <= 3
								? Math.round(nums[2])
								: this._map.getPlane()
						destination = {
							plane: targetPlane,
							globalX: nums[0],
							globalY: nums[1]
						}
					} else {
						var tile = this._map.simbaCoordToTile
							? this._map.simbaCoordToTile(nums[0], nums[1], this._map.getPlane())
							: {
									x: (nums[0] + 4096 - 13056 * this._map.getPlane()) / 4,
									y: (50430 - nums[1]) / 4
								}
						destination = {
							plane: this._map.getPlane(),
							globalX: tile.x,
							globalY: tile.y
						}
					}
				}
				if (this.validateCoordinate(destination)) {
					this.panMap(destination)
					this.placeCrosshair(destination)
					this._input.value = ""
					this._panelOpen = false
					this._panelMode = null
					L.DomUtil.removeClass(this._panel, "visible")
				} else {
					console.error(
						input,
						"was parsed as",
						this.createString(destination),
						"which is not a valid coordinate."
					)
				}
			}
		},

		_onGoBox: function () {
			var input = this._boxInput.value
			if (!input) return
			var numbers = input.match(/-?\d+/g)
			if (!numbers || numbers.length < 4) return
			var nums = numbers.map(Number)
			var x1 = nums[0],
				y1 = nums[1],
				x2 = nums[2],
				y2 = nums[3]
			var isOsrs = this._map && this._map.getSimbaVersion && this._map.getSimbaVersion() === "osrs"
			if (isOsrs) {
				var targetPlane =
					nums.length >= 5 && nums[4] >= 0 && nums[4] <= 3
						? Math.round(nums[4])
						: this._map.getPlane()
				var destination = {
					plane: targetPlane,
					globalX: (x1 + x2) / 2,
					globalY: (y1 + y2) / 2
				}
				if (this.validateCoordinate(destination)) {
					this.panMap(destination)
					this._map.fire("gotobox", {
						osrsTiles: {
							x1: Math.min(x1, x2),
							y1: Math.min(y1, y2),
							x2: Math.max(x1, x2),
							y2: Math.max(y1, y2),
							plane: targetPlane
						}
					})
					this._boxInput.value = ""
					this._panelOpen = false
					this._panelMode = null
					L.DomUtil.removeClass(this._panel, "visible")
				} else {
					console.error(
						input,
						"was parsed as center",
						destination.globalX,
						destination.globalY,
						"which is not a valid coordinate."
					)
				}
				return
			}
			var centerX = (x1 + x2) / 2
			var centerY = (y1 + y2) / 2
			var tile = this._map.simbaCoordToTile
				? this._map.simbaCoordToTile(centerX, centerY, this._map.getPlane())
				: {
						x: (centerX + 4096 - 13056 * this._map.getPlane()) / 4,
						y: (50430 - centerY) / 4
					}
			var destination = {
				plane: this._map.getPlane(),
				globalX: tile.x,
				globalY: tile.y
			}
			if (this.validateCoordinate(destination)) {
				this.panMap(destination)
				this._map.fire("gotobox", { gameCoords: { x1: x1, y1: y1, x2: x2, y2: y2 } })
				this._boxInput.value = ""
				this._panelOpen = false
				this._panelMode = null
				L.DomUtil.removeClass(this._panel, "visible")
			} else {
				console.error(
					input,
					"was parsed as center",
					centerX,
					centerY,
					"which is not a valid coordinate."
				)
			}
		},

		clear: function () {
			this._hasPointer = false
			if (this._panelOpen) return
			this._chunkBox.style.display = "none"
			this._tileBox.style.display = "none"
			this._hideRect()
		},

		_hideRect: function () {
			if (this._lastRectKey === "hidden") return
			this._lastRectKey = "hidden"
			if (this._hoverEl) {
				this._hoverEl.style.display = "none"
			}
		},

		onRemove: function (map) {
			map.off("mousemove", this._updateContainerPointCache, this)
			map.off("move moveend zoomend resize simbaversionchange planechange", this.redrawRect, this)
			map.off("zoomstart", this._hideRect, this)
			map.off("mouseout", this.clear, this)
			if (this._hoverEl && this._hoverEl.parentNode) {
				this._hoverEl.parentNode.removeChild(this._hoverEl)
			}
		},

		convert: function (_globalX, _globalY) {
			return { chunkX: _globalX >> 6, chunkY: _globalY >> 6 }
		},

		interpret: function (input) {
			let numbers = input.match(/\d+/g).map(Number)
			if (numbers.length == 1) {
				return {
					plane: numbers[0] >> 28,
					globalX: (numbers[0] >> 14) & 0x3fff,
					globalY: numbers[0] & 0x3fff
				}
			} else if (numbers.length >= 2) {
				numbers.push(0, 0, 0)
				if (!(numbers[0] in [0, 1, 2, 3])) {
					numbers.unshift(this._map.getPlane())
				}
				if (numbers[1] > 200 || numbers[2] > 200) {
					return {
						plane: numbers[0],
						globalX: numbers[1],
						globalY: numbers[2]
					}
				} else {
					console.log("hi")
					return {
						plane: numbers[0],
						globalX: (numbers[1] << 6) | numbers[3],
						globalY: (numbers[2] << 6) | numbers[4]
					}
				}
			}
			return undefined
		},

		panMap: function (destination) {
			this._map.setPlane(destination.plane)
			this._map.flyTo([destination.globalY, destination.globalX], 3, {
				duration: this.options.flyDuration,
				animate: false
			})
			this._map.once("moveend", function () {
				this.fire("panend")
			})
		},

		placeCrosshair: function (destination) {
			let icon = L.divIcon({
				className: "search-marker",
				iconSize: [40, 40],
				iconAnchor: [20, 20],
				html: '<div class="search-marker-ring"></div><div class="search-marker-pulse"></div><div class="search-marker-dot"></div>'
			})
			let marker = L.marker(L.latLng(destination.globalY + 0.5, destination.globalX + 0.5), {
				icon: icon,
				interactive: false
			})
			marker.addTo(this._map)
			setTimeout(() => {
				if (marker) {
					let el = marker.getElement()
					if (el) L.DomUtil.addClass(el, "search-marker-removing")
					setTimeout(() => {
						if (marker) marker.remove()
					}, 1000)
				}
			}, 49000)
		},

		validateCoordinate: function (destination) {
			return (
				destination &&
				destination.plane < 4 &&
				this._map.options.maxBounds.contains(L.latLng(destination.globalY, destination.globalX))
			)
		},

		createString: function (...args) {
			if (typeof args[0] === "number") {
				return args.join(this.options.separator)
			}
			if (typeof args[0] === "object") {
				let coord = args[0]
				return [coord.plane, coord.chunkX, coord.chunkY, coord.globalX, coord.globalY]
					.filter((item) => item !== undefined)
					.join(this.options.separator)
			}
		},
		_containerPointCache: {
			x: 0,
			y: 0
		},

		_updateContainerPointCache: function (e) {
			this._hasPointer = true
			this._containerPointCache = e.containerPoint
			this.redrawRect()
		},
		redrawRect: function () {
			if (!this._hasPointer || this._map._hidePositionRect) {
				this._hideRect()
				return
			}
			this._chunkBox.style.display = "flex"
			this._tileBox.style.display = "flex"
			let position = this._map.containerPointToLatLng(this._containerPointCache)
			this.globalX = Math.floor(position.lng)
			this.globalY = Math.floor(position.lat)
			let chunk = this.convert(this.globalX, this.globalY)

			let ver = this._map.getSimbaVersion ? this._map.getSimbaVersion() : "1.4"
			if (ver === "osrs") {
				let regionId = tileToRegionId(this.globalX, this.globalY)
				this._chunkBox.textContent =
					"Region " + regionId + " (" + chunk.chunkX + ", " + chunk.chunkY + ")"
				this._tileBox.textContent =
					"(" + this.globalX + ", " + this.globalY + ", " + this._map._plane + ")"
			} else {
				this._chunkBox.textContent =
					"Chunk(" + chunk.chunkX + ", " + chunk.chunkY + ", " + this._map._plane + ")"
				let pt = this._map.tileToSimbaCoord
					? this._map.tileToSimbaCoord(this.globalX, this.globalY, this._map._plane)
					: {
							x: this.globalX * 4 - 4096 + 13056 * this._map._plane,
							y: 50430 - this.globalY * 4
						}
				this._tileBox.textContent = "[" + pt.x + ", " + pt.y + "]"
			}

			const zoom = this._map.getZoom()
			if (zoom < 1) {
				this._hideRect()
				return
			}

			const p1 = this._map.latLngToLayerPoint([this.globalY + 1, this.globalX])
			const p2 = this._map.latLngToLayerPoint([this.globalY, this.globalX + 1])
			const left = Math.round(Math.min(p1.x, p2.x))
			const top = Math.round(Math.min(p1.y, p2.y))
			const width = Math.max(1, Math.round(Math.abs(p2.x - p1.x)))
			const height = Math.max(1, Math.round(Math.abs(p2.y - p1.y)))

			const rectKey = left + "," + top + "," + width + "," + height
			if (rectKey === this._lastRectKey) return
			this._lastRectKey = rectKey

			this._hoverEl.style.display = "block"
			this._hoverEl.style.width = width + "px"
			this._hoverEl.style.height = height + "px"
			this._hoverEl.style.transform = "translate3d(" + left + "px, " + top + "px, 0)"
		}
	})

	L.control.position = function (options) {
		return new L.Control.Position(options)
	}
})

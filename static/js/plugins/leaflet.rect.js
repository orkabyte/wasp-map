import "../leaflet.js"
import "./leaflet.displays.js"
import {
	OSRS_FORMATS,
	OSRS_FORMAT_LABELS,
	formatOsrsBox,
	formatOsrsCircle,
	formatOsrsRegionSummary,
	formatOsrsTile,
	formatOsrsTileList
} from "../osrs-format.js"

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
	// --- Coordinate helpers ---
	function snapQuarterTile(v) {
		return Math.round(v * 4) / 4
	}

	function snapLatLngQuarter(ll) {
		return L.latLng(snapQuarterTile(ll.lat), snapQuarterTile(ll.lng))
	}

	function mapToGame(latlng) {
		return {
			x: latlng.lng * 4 - 4096,
			y: 60 - (latlng.lat * 4 - 50370)
		}
	}

	function gameToMap(x, y) {
		return L.latLng((50430 - y) / 4, (x + 4096) / 4)
	}

	function pointInPolygon(x, y, vertices) {
		let inside = false
		for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
			let xi = vertices[i].x,
				yi = vertices[i].y
			let xj = vertices[j].x,
				yj = vertices[j].y
			if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
				inside = !inside
			}
		}
		return inside
	}

	function computeTilesInPolygon(gameVertices) {
		let minX = Infinity,
			maxX = -Infinity,
			minY = Infinity,
			maxY = -Infinity
		for (let v of gameVertices) {
			if (v.x < minX) minX = v.x
			if (v.x > maxX) maxX = v.x
			if (v.y < minY) minY = v.y
			if (v.y > maxY) maxY = v.y
		}
		minX = Math.floor(minX / 4) * 4
		maxX = Math.ceil(maxX / 4) * 4
		minY = Math.floor((minY - 2) / 4) * 4 + 2
		maxY = Math.ceil((maxY - 2) / 4) * 4 + 2

		let tileCount = ((maxX - minX) / 4) * ((maxY - minY) / 4)
		if (tileCount > 50000) {
			return null
		}

		let selected = []
		let border = []
		for (let y = minY; y < maxY; y += 4) {
			for (let x = minX; x < maxX; x += 4) {
				let count = 0
				for (let sy = 0; sy < 4; sy++) {
					for (let sx = 0; sx < 4; sx++) {
						if (pointInPolygon(x + sx + 0.5, y + sy + 0.5, gameVertices)) {
							count++
						}
					}
				}
				if (count === 16) {
					selected.push([x, y])
				} else if (count > 0) {
					border.push([x, y])
				}
			}
		}
		return { selected, border }
	}

	function computeTilesInBox(minGx, minGy, maxGx, maxGy) {
		let minX = Math.floor(minGx / 4) * 4
		let maxX = Math.ceil(maxGx / 4) * 4
		let minY = Math.floor((minGy - 2) / 4) * 4 + 2
		let maxY = Math.ceil((maxGy - 2) / 4) * 4 + 2

		let tileCount = ((maxX - minX) / 4) * ((maxY - minY) / 4)
		if (tileCount > 50000) {
			return null
		}

		let selected = []
		let border = []
		for (let y = minY; y < maxY; y += 4) {
			for (let x = minX; x < maxX; x += 4) {
				let count = 0
				for (let sy = 0; sy < 4; sy++) {
					let py = y + sy + 0.5
					if (py < minGy || py > maxGy) continue
					for (let sx = 0; sx < 4; sx++) {
						let px = x + sx + 0.5
						if (px >= minGx && px <= maxGx) {
							count++
						}
					}
				}
				if (count === 16) {
					selected.push([x, y])
				} else if (count > 0) {
					border.push([x, y])
				}
			}
		}
		return { selected, border }
	}

	function computeTilesInCircle(centerGame, radiusPx) {
		let minX = Math.floor((centerGame.x - radiusPx) / 4) * 4
		let maxX = Math.ceil((centerGame.x + radiusPx) / 4) * 4
		let minY = Math.floor((centerGame.y - radiusPx - 2) / 4) * 4 + 2
		let maxY = Math.ceil((centerGame.y + radiusPx - 2) / 4) * 4 + 2

		let tileCount = ((maxX - minX) / 4) * ((maxY - minY) / 4)
		if (tileCount > 50000) {
			return null
		}

		let r2 = radiusPx * radiusPx
		let selected = []
		let border = []
		for (let y = minY; y < maxY; y += 4) {
			for (let x = minX; x < maxX; x += 4) {
				let count = 0
				for (let sy = 0; sy < 4; sy++) {
					let dy = y + sy + 0.5 - centerGame.y
					let dy2 = dy * dy
					for (let sx = 0; sx < 4; sx++) {
						let dx = x + sx + 0.5 - centerGame.x
						if (dx * dx + dy2 <= r2) {
							count++
						}
					}
				}
				if (count === 16) {
					selected.push([x, y])
				} else if (count > 0) {
					border.push([x, y])
				}
			}
		}
		return { selected, border }
	}

	function polygonCentroidGame(gameCoords) {
		let n = gameCoords.length
		if (n === 0) return { x: 0, y: 0 }
		if (n < 3) {
			let sx = 0,
				sy = 0
			for (let c of gameCoords) {
				sx += c.x
				sy += c.y
			}
			return { x: sx / n, y: sy / n }
		}
		let area2 = 0,
			cx = 0,
			cy = 0
		for (let i = 0; i < n; i++) {
			let p0 = gameCoords[i]
			let p1 = gameCoords[(i + 1) % n]
			let cross = p0.x * p1.y - p1.x * p0.y
			area2 += cross
			cx += (p0.x + p1.x) * cross
			cy += (p0.y + p1.y) * cross
		}
		if (Math.abs(area2) > 1e-6) {
			return { x: cx / (3 * area2), y: cy / (3 * area2) }
		}
		let sx = 0,
			sy = 0
		for (let c of gameCoords) {
			sx += c.x
			sy += c.y
		}
		return { x: sx / n, y: sy / n }
	}

	// --- Collision tile sampler (uses 3D CollisionMap bitflags when loaded, else zoom-2 collision PNGs) ---
	const TILE_BLOCKED_MASK = 0x100 | 0x20000 | 0x40000 | 0x200000
	const collisionPngCache = new Map()
	let collisionScratchCanvas = null
	let collisionScratchCtx = null

	function sampleCollisionTileBlocked(tx, ty, plane, map, onLoaded) {
		const bus = map && map._sync3dBus
		if (bus && typeof bus.getCollisionFlags === "function") {
			const flags = bus.getCollisionFlags(tx, ty, plane)
			if (flags !== null && flags !== undefined) {
				return (flags & TILE_BLOCKED_MASK) !== 0
			}
		}

		const mx = tx >> 6
		const my = ty >> 6
		const lx = tx - mx * 64
		const ly = ty - my * 64
		if (lx < 0 || lx >= 64 || ly < 0 || ly >= 64) return false

		const key = `${plane}:${mx},${my}`
		const cached = collisionPngCache.get(key)
		if (cached instanceof Uint8Array) {
			return cached[(63 - ly) * 64 + lx] === 1
		}
		if (cached === "loading" || cached === "missing") {
			return false
		}

		if (collisionPngCache.size >= 64) {
			const oldest = collisionPngCache.keys().next().value
			if (oldest !== undefined) collisionPngCache.delete(oldest)
		}
		collisionPngCache.set(key, "loading")

		const base = (map && map._tilesBase) || ""
		const stamp = (map && map._tileStamp) || ""
		const img = new Image()
		img.crossOrigin = "anonymous"
		img.onload = () => {
			try {
				if (!collisionScratchCanvas) {
					collisionScratchCanvas = document.createElement("canvas")
					collisionScratchCanvas.width = 256
					collisionScratchCanvas.height = 256
					collisionScratchCtx = collisionScratchCanvas.getContext("2d", {
						willReadFrequently: true
					})
				}
				const ctx = collisionScratchCtx
				if (!ctx) {
					collisionPngCache.set(key, "missing")
					return
				}
				ctx.clearRect(0, 0, 256, 256)
				ctx.drawImage(img, 0, 0, 256, 256)
				const data = ctx.getImageData(0, 0, 256, 256).data
				const grid = new Uint8Array(4096)
				// Check inner 2x2 pixels of each 4x4 tile block so thin N/S/E/W edge walls stay walkable
				for (let py = 0; py < 64; py++) {
					for (let px = 0; px < 64; px++) {
						let blocked = 0
						for (let sy = 1; sy <= 2 && !blocked; sy++) {
							for (let sx = 1; sx <= 2; sx++) {
								const idx = ((py * 4 + sy) * 256 + (px * 4 + sx)) * 4
								const a = data[idx + 3]
								if (a > 0 && !(data[idx] === 255 && data[idx + 1] === 255 && data[idx + 2] === 255)) {
									blocked = 1
									break
								}
							}
						}
						grid[py * 64 + px] = blocked
					}
				}
				collisionPngCache.set(key, grid)
				if (typeof onLoaded === "function") onLoaded()
			} catch {
				collisionPngCache.set(key, "missing")
			}
		}
		img.onerror = () => {
			collisionPngCache.set(key, "missing")
		}
		img.src = `${base}tiles/collision/2/${plane}/${mx}-${my}.png${stamp}`
		return false
	}

	// --- TileHighlight canvas overlay ---
	let TileHighlight = L.Layer.extend({
		initialize: function () {
			this._selected = []
			this._border = []
			this._blocked = []
			this._walkableOnly = false
			this._amberPattern = null
			this._amberPatternStrong = null
		},

		onAdd: function (map) {
			this._canvas = L.DomUtil.create("canvas", "")
			this._canvas.style.position = "absolute"
			this._canvas.style.pointerEvents = "none"
			map.getPanes().overlayPane.appendChild(this._canvas)

			this._redraw = this._redraw.bind(this)
			this._onAnimZoom = this._onAnimZoom.bind(this)

			map.on("moveend viewreset zoomend", this._redraw)
			map.on("zoomanim", this._onAnimZoom)
			this._redraw()
			return this
		},

		onRemove: function (map) {
			map.off("moveend viewreset zoomend", this._redraw)
			map.off("zoomanim", this._onAnimZoom)
			L.DomUtil.remove(this._canvas)
			this._canvas = null
			return this
		},

		setTiles: function (selected, border, blocked, walkableOnly) {
			this._selected = selected || []
			this._border = border || []
			this._blocked = blocked || []
			this._walkableOnly = Boolean(walkableOnly)
			if (this._map) this._redraw()
		},

		_getAmberPattern: function (ctx, strong) {
			if (strong && this._amberPatternStrong) return this._amberPatternStrong
			if (!strong && this._amberPattern) return this._amberPattern
			const patCanvas = document.createElement("canvas")
			patCanvas.width = 8
			patCanvas.height = 8
			const pctx = patCanvas.getContext("2d")
			if (!pctx) return strong ? "rgba(245, 185, 66, 0.28)" : "rgba(245, 185, 66, 0.22)"
			pctx.fillStyle = strong ? "rgba(245, 182, 58, 0.22)" : "rgba(245, 182, 58, 0.15)"
			pctx.fillRect(0, 0, 8, 8)
			pctx.strokeStyle = strong ? "rgba(250, 198, 84, 0.50)" : "rgba(248, 192, 74, 0.38)"
			pctx.lineWidth = 1
			pctx.beginPath()
			pctx.moveTo(-2, 6)
			pctx.lineTo(6, -2)
			pctx.moveTo(2, 10)
			pctx.lineTo(10, 2)
			pctx.stroke()
			const pattern = ctx.createPattern(patCanvas, "repeat")
			if (strong) this._amberPatternStrong = pattern
			else this._amberPattern = pattern
			return pattern
		},

		_onAnimZoom: function (e) {
			let map = this._map
			let scale = map.getZoomScale(e.zoom)
			let offset = map._latLngBoundsToNewLayerBounds(map.getBounds(), e.zoom, e.center).min
			L.DomUtil.setTransform(this._canvas, offset, scale)
		},

		_redraw: function () {
			let map = this._map
			if (!map || !this._canvas) return

			let size = map.getSize()
			let dpr = window.devicePixelRatio || 1
			let canvas = this._canvas

			canvas.width = size.x * dpr
			canvas.height = size.y * dpr
			canvas.style.width = size.x + "px"
			canvas.style.height = size.y + "px"

			let topLeft = map.containerPointToLayerPoint([0, 0])
			L.DomUtil.setPosition(canvas, topLeft)

			let ctx = canvas.getContext("2d")
			ctx.scale(dpr, dpr)
			ctx.clearRect(0, 0, size.x, size.y)

			let viewBounds = map.getBounds()

			let sets = [
				{ tiles: this._border, color: "rgba(255, 120, 0, 0.16)" },
				{ tiles: this._selected, color: "rgba(0, 212, 255, 0.15)" }
			]

			for (let s = 0; s < sets.length; s++) {
				let tiles = sets[s].tiles
				ctx.fillStyle = sets[s].color
				for (let i = 0; i < tiles.length; i++) {
					let gx = tiles[i][0]
					let gy = tiles[i][1]

					let nw = gameToMap(gx, gy)
					let se = gameToMap(gx + 4, gy + 4)

					if (se.lng < viewBounds.getWest() || nw.lng > viewBounds.getEast()) continue
					if (se.lat > viewBounds.getNorth() || nw.lat < viewBounds.getSouth()) continue

					let pNW = map.latLngToLayerPoint(nw)
					let pSE = map.latLngToLayerPoint(se)
					ctx.fillRect(pNW.x - topLeft.x, pNW.y - topLeft.y, pSE.x - pNW.x, pSE.y - pNW.y)
				}
			}

			if (this._blocked.length > 0) {
				const pattern = this._getAmberPattern(ctx, this._walkableOnly)
				ctx.fillStyle = pattern
				ctx.strokeStyle = this._walkableOnly
					? "rgba(248, 196, 82, 0.52)"
					: "rgba(246, 188, 72, 0.36)"
				ctx.lineWidth = 1
				for (let i = 0; i < this._blocked.length; i++) {
					let gx = this._blocked[i][0]
					let gy = this._blocked[i][1]

					let nw = gameToMap(gx, gy)
					let se = gameToMap(gx + 4, gy + 4)

					if (se.lng < viewBounds.getWest() || nw.lng > viewBounds.getEast()) continue
					if (se.lat > viewBounds.getNorth() || nw.lat < viewBounds.getSouth()) continue

					let pNW = map.latLngToLayerPoint(nw)
					let pSE = map.latLngToLayerPoint(se)
					let rx = pNW.x - topLeft.x
					let ry = pNW.y - topLeft.y
					let rw = pSE.x - pNW.x
					let rh = pSE.y - pNW.y
					ctx.fillRect(rx, ry, rw, rh)
					if (rw >= 9 && rh >= 9) {
						ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1)
					}
				}
			}
		}
	})

	// --- Vertex and DraggableSquare (unchanged) ---
	let VertexIcon = L.DivIcon.extend({
		options: {
			iconSize: new L.Point(14, 14),
			className: "leaflet-vertex-handle"
		}
	})

	let Vertex = L.Marker.extend({
		initialize: function (latlng, owner, cursor) {
			L.Util.setOptions(this, {
				draggable: true,
				icon: new VertexIcon(),
				owner: owner
			})
			this._cursor = cursor
			this._latlng = L.latLng(latlng)
			this.snapQuarter()
		},

		onAdd: function (map) {
			this.on("drag", this.onDragEnd.bind(this))
			L.Marker.prototype.onAdd.call(this, map)
			if (this._cursor) {
				this._icon.style.cursor = this._cursor
			}
			return this
		},

		onDragEnd: function () {
			this.trunc()
			this.options.owner.update(this)
		},

		snapQuarter: function () {
			let latlng = this.getLatLng()
			this.setLatLng(snapLatLngQuarter(latlng))
			return this
		},

		trunc: function () {
			let latlng = this.getLatLng()
			let newLat = Math.trunc(latlng.lat)
			let newLng = Math.trunc(latlng.lng)
			let newLatLng = L.latLng(newLat, newLng)
			this.setLatLng(newLatLng)
			return this
		}
	})

	// Edge cursors: S=ns, W=ew, N=ns, E=ew
	let edgeDefs = [
		{ name: "south", vertexIndices: [0, 3], axis: "lat", cursor: "ns-resize" },
		{ name: "west", vertexIndices: [0, 1], axis: "lng", cursor: "ew-resize" },
		{ name: "north", vertexIndices: [1, 2], axis: "lat", cursor: "ns-resize" },
		{ name: "east", vertexIndices: [2, 3], axis: "lng", cursor: "ew-resize" }
	]

	L.DraggableSquare = L.Rectangle.extend({
		initialize: function (latLngBounds, options) {
			let bounds = L.latLngBounds(latLngBounds)
			// do not change order, important: SW, NW, NE, SE
			let corners = [
				bounds.getSouthWest(),
				bounds.getNorthWest(),
				bounds.getNorthEast(),
				bounds.getSouthEast()
			]
			// Per-corner resize cursors
			let cursors = ["nesw-resize", "nwse-resize", "nesw-resize", "nwse-resize"]
			this.vertices = corners.map((c, i) => this.createVertex(c, cursors[i]))
			this.edges = []
			this._dragging = false
			this._edgeDragging = false
			return L.Rectangle.prototype.initialize.call(this, bounds, options)
		},

		onAdd: function (map) {
			this.vertices.forEach((v) => v.snapQuarter().addTo(map))
			L.Rectangle.prototype.onAdd.call(this, map)
			this._createEdges(map)

			// Drag-to-move handlers
			this._onDragStart = this._onDragStart.bind(this)
			this._onDragMove = this._onDragMove.bind(this)
			this._onDragEnd = this._onDragEnd.bind(this)
			this._onEdgeDragMove = this._onEdgeDragMove.bind(this)
			this._onEdgeDragEnd = this._onEdgeDragEnd.bind(this)

			this.on("mousedown", this._onDragStart)

			this.options.owner.updateBox(this.getBounds())
		},

		createVertex: function (latlng, cursor) {
			return new Vertex(latlng, this, cursor)
		},

		// --- Edge handles ---
		_createEdges: function (map) {
			this.edges = edgeDefs.map((def) => {
				let v1 = this.vertices[def.vertexIndices[0]]
				let v2 = this.vertices[def.vertexIndices[1]]
				let line = L.polyline([v1.getLatLng(), v2.getLatLng()], {
					weight: 12,
					opacity: 0,
					bubblingMouseEvents: false,
					className: "leaflet-edge-handle"
				})
				line._edgeDef = def
				line.addTo(map)

				// Set per-edge cursor on the DOM element
				line.getElement().style.cursor = def.cursor

				line.on("mousedown", this._onEdgeDragStart, this)
				return line
			})
		},

		_updateEdges: function () {
			if (!this.edges.length) return
			edgeDefs.forEach((def, i) => {
				let v1 = this.vertices[def.vertexIndices[0]]
				let v2 = this.vertices[def.vertexIndices[1]]
				this.edges[i].setLatLngs([v1.getLatLng(), v2.getLatLng()])
			})
		},

		_onEdgeDragStart: function (e) {
			L.DomEvent.stopPropagation(e.originalEvent)
			L.DomEvent.preventDefault(e.originalEvent)
			this._edgeDragging = true
			this._activeEdge = e.target._edgeDef
			this._dragStartLatLng = this._map.mouseEventToLatLng(e.originalEvent)
			this._map.dragging.disable()

			this._map.on("mousemove", this._onEdgeDragMove)
			this._map.on("mouseup", this._onEdgeDragEnd)
			L.DomEvent.on(document, "mouseup", this._onEdgeDragEnd)
		},

		_onEdgeDragMove: function (e) {
			if (!this._edgeDragging) return
			let def = this._activeEdge
			let current = e.latlng
			let delta =
				def.axis === "lat"
					? Math.trunc(current.lat) - Math.trunc(this._dragStartLatLng.lat)
					: Math.trunc(current.lng) - Math.trunc(this._dragStartLatLng.lng)
			if (delta === 0) return

			this._dragStartLatLng = current

			def.vertexIndices.forEach((vi) => {
				let v = this.vertices[vi]
				let pos = v.getLatLng()
				let newPos =
					def.axis === "lat"
						? L.latLng(Math.trunc(pos.lat + delta), pos.lng)
						: L.latLng(pos.lat, Math.trunc(pos.lng + delta))
				v.setLatLng(newPos)
			})

			let newBounds = L.latLngBounds(this.vertices.map((v) => v.getLatLng()))
			this.setRectBounds(newBounds)
			this._updateEdges()
			this.options.owner.updateBox(newBounds)
		},

		_onEdgeDragEnd: function () {
			if (!this._edgeDragging) return
			this._edgeDragging = false
			this._activeEdge = null
			this._map.dragging.enable()

			this._map.off("mousemove", this._onEdgeDragMove)
			this._map.off("mouseup", this._onEdgeDragEnd)
			L.DomEvent.off(document, "mouseup", this._onEdgeDragEnd)
		},

		// --- Drag to move ---
		_onDragStart: function (e) {
			if (this._edgeDragging) return
			L.DomEvent.stopPropagation(e.originalEvent)
			L.DomEvent.preventDefault(e.originalEvent)
			this._dragging = true
			this._dragStartLatLng = this._map.mouseEventToLatLng(e.originalEvent)
			this._map.dragging.disable()

			this._map.on("mousemove", this._onDragMove)
			this._map.on("mouseup", this._onDragEnd)
			L.DomEvent.on(document, "mouseup", this._onDragEnd)
		},

		_onDragMove: function (e) {
			if (!this._dragging) return
			let current = e.latlng
			let dLat = Math.trunc(current.lat) - Math.trunc(this._dragStartLatLng.lat)
			let dLng = Math.trunc(current.lng) - Math.trunc(this._dragStartLatLng.lng)
			if (dLat === 0 && dLng === 0) return

			this._dragStartLatLng = current

			this.vertices.forEach((v) => {
				let pos = v.getLatLng()
				v.setLatLng(L.latLng(snapQuarterTile(pos.lat + dLat), snapQuarterTile(pos.lng + dLng)))
			})

			let newBounds = L.latLngBounds(this.vertices.map((v) => v.getLatLng()))
			this.setRectBounds(newBounds)
			this._updateEdges()
			this.options.owner.updateBox(newBounds)
		},

		_onDragEnd: function () {
			if (!this._dragging) return
			this._dragging = false
			this._map.dragging.enable()

			this._map.off("mousemove", this._onDragMove)
			this._map.off("mouseup", this._onDragEnd)
			L.DomEvent.off(document, "mouseup", this._onDragEnd)
		},

		// --- Vertex corner resize ---
		update: function (changedVertex) {
			let changedIdx = this.vertices.indexOf(changedVertex)
			let oppositeIdx = (changedIdx + 2) & 0x3
			let oppositeVertex = this.vertices[oppositeIdx]

			let corner1 = oppositeVertex.getLatLng()
			let corner2 = changedVertex.getLatLng()
			let newBounds = L.latLngBounds([corner1, corner2])
			this.setRectBounds(newBounds)

			let positions = [
				newBounds.getSouthWest(),
				newBounds.getNorthWest(),
				newBounds.getNorthEast(),
				newBounds.getSouthEast()
			]
			for (let i = 0; i < 4; i++) {
				if (i !== changedIdx && i !== oppositeIdx) {
					this.vertices[i].setLatLng(positions[i])
				}
			}

			this._updateEdges()
			this.options.owner.updateBox(newBounds)
		},

		setRectBounds: function (bounds) {
			return L.Rectangle.prototype.setBounds.call(this, bounds)
		},

		setBounds: function (bounds) {
			let positions = [
				bounds.getSouthWest(),
				bounds.getNorthWest(),
				bounds.getNorthEast(),
				bounds.getSouthEast()
			]
			this.vertices.forEach((v, i) => v.setLatLng(positions[i]).snapQuarter())
			bounds = L.latLngBounds(this.vertices.map((v) => v.getLatLng()))
			this.setRectBounds(bounds)
			this._updateEdges()
		},

		remove: function () {
			if (this._dragging) this._onDragEnd()
			if (this._edgeDragging) this._onEdgeDragEnd()
			this.edges.forEach((e) => e.remove())
			this.vertices.forEach((v) => v.remove())
			return L.Rectangle.prototype.remove.call(this)
		}
	})

	L.draggableSquare = function (bounds, options) {
		return new L.DraggableSquare(bounds, options)
	}

	// --- L.DraggablePolygon ---
	L.DraggablePolygon = L.Polygon.extend({
		initialize: function (latlngs, options) {
			this.vertices = latlngs.map((ll) => new Vertex(ll, this, "move"))
			this.edges = []
			this._dragging = false
			this._hoverPreview = null
			return L.Polygon.prototype.initialize.call(this, latlngs, options)
		},

		onAdd: function (map) {
			this.vertices.forEach((v) => v.snapQuarter().addTo(map))
			this._createEdges(map)
			L.Polygon.prototype.onAdd.call(this, map)

			this._onDragStart = this._onDragStart.bind(this)
			this._onDragMove = this._onDragMove.bind(this)
			this._onDragEnd = this._onDragEnd.bind(this)

			this.on("mousedown", this._onDragStart)

			this.options.owner.updatePoly()
			return this
		},

		update: function () {
			let latlngs = this.vertices.map((v) => v.getLatLng())
			this.setLatLngs(latlngs)
			this._updateEdges()
			this.options.owner.updatePoly()
		},

		getVertexLatLngs: function () {
			return this.vertices.map((v) => v.getLatLng())
		},

		setVertices: function (latlngs) {
			if (this._map) {
				this.vertices.forEach((v) => v.remove())
			}
			this.vertices = latlngs.map((ll) => new Vertex(ll, this, "move"))
			if (this._map) {
				this.vertices.forEach((v) => v.snapQuarter().addTo(this._map))
				this._updateEdges()
			}
			this.setLatLngs(this.vertices.map((v) => v.getLatLng()))
		},

		// --- Edge handles for vertex insertion ---
		_createEdges: function (map) {
			this.edges = []
			for (let i = 0; i < this.vertices.length; i++) {
				let j = (i + 1) % this.vertices.length
				let line = L.polyline([this.vertices[i].getLatLng(), this.vertices[j].getLatLng()], {
					weight: 36,
					opacity: 0,
					bubblingMouseEvents: false,
					className: "leaflet-edge-handle"
				})
				line._edgeIndex = i
				line.addTo(map)
				line.getElement().style.cursor = "none"
				line.on("mousedown", this._onEdgeClick, this)
				line.on("mousemove", this._onEdgeHover, this)
				line.on("mouseout", this._onEdgeHoverEnd, this)
				this.edges.push(line)
			}
		},

		_updateEdges: function () {
			if (!this.edges || !this.edges.length) return
			this._removeHoverPreview()
			this.edges.forEach((e) => e.remove())
			this._createEdges(this._map)
		},

		_projectOnSegment: function (p, a, b) {
			let dx = b.lng - a.lng
			let dy = b.lat - a.lat
			let len2 = dx * dx + dy * dy
			if (len2 === 0) return a
			let t = ((p.lng - a.lng) * dx + (p.lat - a.lat) * dy) / len2
			t = Math.max(0, Math.min(1, t))
			return L.latLng(a.lat + t * dy, a.lng + t * dx)
		},

		_nearVertex: function (e) {
			let pt = this._map.latLngToContainerPoint(e.latlng)
			for (let v of this.vertices) {
				let vpt = this._map.latLngToContainerPoint(v.getLatLng())
				if (pt.distanceTo(vpt) < 16) return true
			}
			return false
		},

		_onEdgeHover: function (e) {
			if (this._nearVertex(e)) {
				this._removeHoverPreview()
				return
			}
			let pts = e.target.getLatLngs()
			let latlng = this._projectOnSegment(e.latlng, pts[0], pts[1])
			if (!this._hoverPreview) {
				this._hoverPreview = L.circleMarker(latlng, {
					radius: 6,
					color: "#00d4ff",
					fillColor: "#00d4ff",
					fillOpacity: 0.4,
					weight: 2,
					interactive: false
				}).addTo(this._map)
			} else {
				this._hoverPreview.setLatLng(latlng)
			}
			this._map._hidePositionRect = true
		},

		_onEdgeHoverEnd: function () {
			this._removeHoverPreview()
		},

		_removeHoverPreview: function () {
			if (this._hoverPreview) {
				this._hoverPreview.remove()
				this._hoverPreview = null
			}
			if (this._map) {
				this._map._hidePositionRect = false
			}
		},

		_onEdgeClick: function (e) {
			if (this._nearVertex(e)) return
			L.DomEvent.stopPropagation(e.originalEvent)
			L.DomEvent.preventDefault(e.originalEvent)
			let insertAfter = e.target._edgeIndex
			let latlng = this._map.mouseEventToLatLng(e.originalEvent)
			let newVertex = new Vertex(latlng, this, "move")
			newVertex.trunc().addTo(this._map)
			this.vertices.splice(insertAfter + 1, 0, newVertex)
			this.update()
		},

		_onDragStart: function (e) {
			L.DomEvent.stopPropagation(e.originalEvent)
			L.DomEvent.preventDefault(e.originalEvent)
			this._dragging = true
			this._dragStartLatLng = this._map.mouseEventToLatLng(e.originalEvent)
			this._map.dragging.disable()

			this._map.on("mousemove", this._onDragMove)
			this._map.on("mouseup", this._onDragEnd)
			L.DomEvent.on(document, "mouseup", this._onDragEnd)
		},

		_onDragMove: function (e) {
			if (!this._dragging) return
			let current = e.latlng
			let dLat = Math.trunc(current.lat) - Math.trunc(this._dragStartLatLng.lat)
			let dLng = Math.trunc(current.lng) - Math.trunc(this._dragStartLatLng.lng)
			if (dLat === 0 && dLng === 0) return

			this._dragStartLatLng = current

			this.vertices.forEach((v) => {
				let pos = v.getLatLng()
				v.setLatLng(L.latLng(snapQuarterTile(pos.lat + dLat), snapQuarterTile(pos.lng + dLng)))
			})

			this.setLatLngs(this.vertices.map((v) => v.getLatLng()))
			this._updateEdges()
			this.options.owner.updatePoly()
		},

		_onDragEnd: function () {
			if (!this._dragging) return
			this._dragging = false
			this._map.dragging.enable()

			this._map.off("mousemove", this._onDragMove)
			this._map.off("mouseup", this._onDragEnd)
			L.DomEvent.off(document, "mouseup", this._onDragEnd)
		},

		remove: function () {
			if (this._dragging) this._onDragEnd()
			this._removeHoverPreview()
			this.edges.forEach((e) => e.remove())
			this.vertices.forEach((v) => v.remove())
			return L.Polygon.prototype.remove.call(this)
		}
	})

	// --- L.DraggableCircle ---
	L.DraggableCircle = L.Circle.extend({
		initialize: function (centerLatLng, options) {
			let c = snapLatLngQuarter(centerLatLng)
			let r = Math.max(0.25, snapQuarterTile(Number(options && options.radius) || 6))
			this._radiusTiles = r
			this._dragging = false
			this._centerHandle = L.marker(c, {
				draggable: true,
				icon: new VertexIcon()
			})
			this._radiusHandle = L.marker(L.latLng(c.lat, c.lng + r), {
				draggable: true,
				icon: new VertexIcon()
			})
			return L.Circle.prototype.initialize.call(
				this,
				c,
				L.extend({}, options, { radius: r })
			)
		},

		onAdd: function (map) {
			L.Circle.prototype.onAdd.call(this, map)
			this._centerHandle.addTo(map)
			this._radiusHandle.addTo(map)
			if (this._centerHandle._icon) this._centerHandle._icon.style.cursor = "move"
			if (this._radiusHandle._icon) this._radiusHandle._icon.style.cursor = "ew-resize"

			this._onCenterDrag = this._onCenterDrag.bind(this)
			this._onRadiusDrag = this._onRadiusDrag.bind(this)
			this._onBodyDragStart = this._onBodyDragStart.bind(this)
			this._onBodyDragMove = this._onBodyDragMove.bind(this)
			this._onBodyDragEnd = this._onBodyDragEnd.bind(this)

			this._centerHandle.on("drag", this._onCenterDrag)
			this._radiusHandle.on("drag", this._onRadiusDrag)
			this.on("mousedown", this._onBodyDragStart)

			this.options.owner.updateCircle()
			return this
		},

		_onCenterDrag: function () {
			let ll = this._centerHandle.getLatLng()
			let snapped = L.latLng(Math.round(ll.lat), Math.round(ll.lng))
			this._centerHandle.setLatLng(snapped)
			this.setLatLng(snapped)
			this._radiusHandle.setLatLng(L.latLng(snapped.lat, snapped.lng + this._radiusTiles))
			this.options.owner.updateCircle()
		},

		_onRadiusDrag: function () {
			let c = this.getLatLng()
			let p = this._radiusHandle.getLatLng()
			let dist = Math.hypot(p.lng - c.lng, p.lat - c.lat)
			let r = Math.max(0.5, Math.round(dist * 4) / 4)
			this._radiusTiles = r
			this.setRadius(r)
			this._radiusHandle.setLatLng(L.latLng(c.lat, c.lng + r))
			this.options.owner.updateCircle()
		},

		_onBodyDragStart: function (e) {
			L.DomEvent.stopPropagation(e.originalEvent)
			L.DomEvent.preventDefault(e.originalEvent)
			this._dragging = true
			this._dragStartLatLng = this._map.mouseEventToLatLng(e.originalEvent)
			this._map.dragging.disable()

			this._map.on("mousemove", this._onBodyDragMove)
			this._map.on("mouseup", this._onBodyDragEnd)
			L.DomEvent.on(document, "mouseup", this._onBodyDragEnd)
		},

		_onBodyDragMove: function (e) {
			if (!this._dragging) return
			let current = e.latlng
			let dLat = Math.trunc(current.lat) - Math.trunc(this._dragStartLatLng.lat)
			let dLng = Math.trunc(current.lng) - Math.trunc(this._dragStartLatLng.lng)
			if (dLat === 0 && dLng === 0) return

			this._dragStartLatLng = current
			let c = this.getLatLng()
			let next = L.latLng(snapQuarterTile(c.lat + dLat), snapQuarterTile(c.lng + dLng))
			this.setCircle(next, this._radiusTiles)
			this.options.owner.updateCircle()
		},

		_onBodyDragEnd: function () {
			if (!this._dragging) return
			this._dragging = false
			this._map.dragging.enable()

			this._map.off("mousemove", this._onBodyDragMove)
			this._map.off("mouseup", this._onBodyDragEnd)
			L.DomEvent.off(document, "mouseup", this._onBodyDragEnd)
		},

		setCircle: function (centerLatLng, radiusTiles) {
			let c = snapLatLngQuarter(centerLatLng)
			let r = Math.max(0.25, snapQuarterTile(Number(radiusTiles)))
			this._radiusTiles = r
			this.setLatLng(c)
			this.setRadius(r)
			this._centerHandle.setLatLng(c)
			this._radiusHandle.setLatLng(L.latLng(c.lat, c.lng + r))
		},

		getCircleData: function () {
			let c = this.getLatLng()
			return { center: L.latLng(c.lat, c.lng), radiusTiles: this._radiusTiles }
		},

		remove: function () {
			if (this._dragging) this._onBodyDragEnd()
			this._centerHandle.off("drag", this._onCenterDrag)
			this._radiusHandle.off("drag", this._onRadiusDrag)
			this._centerHandle.remove()
			this._radiusHandle.remove()
			return L.Circle.prototype.remove.call(this)
		}
	})

	// --- Shared polygon / circle options ---
	let polyOpts = {
		color: "#00d4ff",
		fillColor: "#00d4ff",
		fillOpacity: 0,
		weight: 3,
		className: "leaflet-draggable-poly",
		bubblingMouseEvents: false
	}

	let circleOpts = {
		color: "#00d4ff",
		fillColor: "#00d4ff",
		fillOpacity: 0.06,
		weight: 3,
		className: "leaflet-draggable-poly",
		bubblingMouseEvents: false
	}

	// --- SVG icons ---
	let copySvg =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'
	let checkSvg =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'

	let boxIconSvg =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="12" height="12" rx="1.2"/></svg>'
	let polyIconSvg =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6"><polygon points="9,2 15.5,6.5 13.5,14.5 4.5,14.5 2.5,6.5"/></svg>'
	let circleIconSvg =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="9" cy="9" r="6"/></svg>'
	let newIconSvg =
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><line x1="9" y1="3.5" x2="9" y2="14.5"/><line x1="3.5" y1="9" x2="14.5" y2="9"/></svg>'

	function formatVertices(verts) {
		return "[" + verts.map((v) => `[${v[0]}, ${v[1]}]`).join(", ") + "]"
	}

	function flashCopyButton(btn, map, text, toastLabel) {
		if (!text) return
		navigator.clipboard.writeText(text).then(function () {
			let prevHtml = btn.innerHTML
			btn.innerHTML = checkSvg
			L.DomUtil.addClass(btn, "is-copied")
			map.addMessage(toastLabel ? `Copied ${toastLabel} to clipboard` : `Copied to clipboard: ${text}`)
			setTimeout(function () {
				btn.innerHTML = prevHtml
				L.DomUtil.removeClass(btn, "is-copied")
			}, 1200)
		})
	}

	function wrapWithCopyBtn(input, map) {
		let wrapper = L.DomUtil.create("div", "leaflet-control-display-input-copy-wrapper")
		input.parentNode.insertBefore(wrapper, input)
		wrapper.appendChild(input)
		input.style.paddingRight = "24px"
		input.style.width = "100%"
		input.style.boxSizing = "border-box"

		let btn = L.DomUtil.create("button", "leaflet-control-display-input-copy-btn", wrapper)
		btn.setAttribute("type", "button")
		btn.innerHTML = copySvg

		L.DomEvent.on(btn, "click", function (e) {
			L.DomEvent.stopPropagation(e)
			flashCopyButton(btn, map, input.value)
		})

		return wrapper
	}

	L.Control.Display.Rect = L.Control.Display.extend({
		onAdd: function (map) {
			this._mode = "box"
			this._drawState = null
			this._drawCursor = null

			this.rect = L.draggableSquare(
				[
					[3232, 3200],
					[3200, 3232]
				],
				{
					owner: this,
					color: "#00d4ff",
					fillColor: "#00d4ff",
					fillOpacity: 0.15,
					weight: 3,
					className: "leaflet-draggable-rect",
					bubblingMouseEvents: false
				}
			)

			this.poly = null
			this._polyLatlngs = null
			this.circle = null
			this._circleData = null
			this._tileHighlight = new TileHighlight()
			this._ctrlDrag = null
			this._pendingExpandBounds = null
			this._skipExpandShape = false
			this._hadSelectionBeforeDraw = false
			this._prevShapeBeforeDraw = null
			this._ignoreNextDrawMapClick = false
			this._boxDrawSession = null
			this._circleDrawSession = null
			this._drawHoverLatLng = null
			this._preview3dBox = null
			this._arrayValue = ""
			try {
				this._walkableOnly = localStorage.getItem("waspMap.areaWalkableOnly") !== "false"
			} catch {
				this._walkableOnly = true
			}
			this._collisionRefreshQueued = false
			map._ctrlDragManaged = true

			map.on("gotobox", this._onGotoBox, this)
			map.on("simbaversionchange osrsformatchange planechange", this._onCoordContextChange, this)
			map.on("layeradd layerremove", this._onMapLayerChange, this)
			map.on("collisionready", this._onCollisionDataReady, this)
			map.on("areadraw3d", this._onAreaDraw3D, this)
			map.on("areacommand3d", this._onAreaCommand3D, this)
			this._bindCtrlDrag(map)

			const el = L.Control.Display.prototype.onAdd.call(this, map)
			if (this.expanded) {
				L.DomUtil.addClass(this.expanded, "leaflet-control-display-panel-rect")
			}
			return el
		},

		onRemove: function (map) {
			map._ctrlDragManaged = false
			map.off("gotobox", this._onGotoBox, this)
			map.off("simbaversionchange osrsformatchange planechange", this._onCoordContextChange, this)
			map.off("layeradd layerremove", this._onMapLayerChange, this)
			map.off("collisionready", this._onCollisionDataReady, this)
			map.off("areadraw3d", this._onAreaDraw3D, this)
			map.off("areacommand3d", this._onAreaCommand3D, this)
			this._unbindCtrlDrag()
			this._cancelDrawing()
			if (L.Control.Display.prototype.onRemove) {
				L.Control.Display.prototype.onRemove.call(this, map)
			}
		},

		_getSimbaVersion: function () {
			return this._map && this._map.getSimbaVersion ? this._map.getSimbaVersion() : "1.4"
		},

		_isOsrsMode: function () {
			return this._getSimbaVersion() === "osrs"
		},

		_getOsrsFormat: function () {
			return this._map && this._map.getOsrsFormat ? this._map.getOsrsFormat() : "plain"
		},

		_selectedToOsrsTiles: function (coordsSource) {
			return coordsSource.map((t) => [
				Math.floor((t[0] + 4096) / 4),
				Math.floor((50430 - t[1]) / 4) - 1
			])
		},

		_getXOffset: function () {
			const plane = this._map && this._map.getPlane ? this._map.getPlane() : 0
			return this._getSimbaVersion() === "2.0" ? 4096 + 25600 * plane : 13056 * plane
		},

		_getActiveCenter: function () {
			const shell = document.getElementById("app-shell")
			const bus = this._map && this._map._sync3dBus
			if (shell && shell.dataset.view === "3d" && bus && bus.lastPlayer) {
				return L.latLng(Math.round(bus.lastPlayer.gy), Math.round(bus.lastPlayer.gx))
			}
			return this._map.getCenter()
		},

		_defaultBoxBounds: function () {
			const shell = document.getElementById("app-shell")
			const bus = this._map && this._map._sync3dBus
			if (shell && shell.dataset.view === "3d" && bus && bus.lastPlayer) {
				const cx = Math.round(bus.lastPlayer.gx)
				const cy = Math.round(bus.lastPlayer.gy)
				return L.latLngBounds([
					[cy - 6, cx - 6],
					[cy + 6, cx + 6]
				])
			}
			return this._map.getBounds().pad(-0.3)
		},

		_defaultCircle: function () {
			const c = this._getActiveCenter()
			const shell = document.getElementById("app-shell")
			const is3d = shell && shell.dataset.view === "3d"
			const zoom = this._map.getZoom()
			const r = is3d ? 7 : Math.max(6, Math.round((64 / Math.pow(2, zoom - 2)) * 0.5))
			return { center: L.latLng(Math.round(c.lat), Math.round(c.lng)), radiusTiles: r }
		},

		_isCollisionLayerVisible: function () {
			const map = this._map
			if (!map) return false
			if (map._collisionLayer && map.hasLayer(map._collisionLayer)) return true
			return Boolean(map._sync3dBus && map._sync3dBus.lastLayers && map._sync3dBus.lastLayers.collision)
		},

		_isCollisionCheckActive: function () {
			return Boolean(this._walkableOnly || this._isCollisionLayerVisible())
		},

		_scheduleCollisionRefresh: function () {
			if (this._collisionRefreshQueued) return
			this._collisionRefreshQueued = true
			requestAnimationFrame(() => {
				this._collisionRefreshQueued = false
				this._onCoordContextChange()
			})
		},

		_onMapLayerChange: function (e) {
			if (!this._expanded || !this._map) return
			if (this._map._collisionLayer && e && e.layer === this._map._collisionLayer) {
				this._onCoordContextChange()
			}
		},

		_onCollisionDataReady: function () {
			if (!this._expanded || !this._isCollisionCheckActive()) return
			this._scheduleCollisionRefresh()
		},

		_classifySelectedTiles: function (selected) {
			if (!this._isCollisionCheckActive() || !selected || selected.length === 0) {
				return { walkable: selected || [], blocked: [] }
			}
			const map = this._map
			const plane = map && map.getPlane ? map.getPlane() : 0
			const onLoaded = () => this._scheduleCollisionRefresh()
			const walkable = []
			const blocked = []
			for (let i = 0; i < selected.length; i++) {
				const t = selected[i]
				const tx = Math.floor((t[0] + 4096) / 4)
				const ty = Math.floor((50430 - t[1]) / 4) - 1
				if (sampleCollisionTileBlocked(tx, ty, plane, map, onLoaded)) {
					blocked.push(t)
				} else {
					walkable.push(t)
				}
			}
			return { walkable, blocked }
		},

		_onCoordContextChange: function () {
			if (!this._expanded) return
			if (this._mode === "box" && this.rect && this.rect._map) {
				this.updateBox(this.rect.getBounds())
			} else if (this._mode === "poly" && this.poly && this.poly._map) {
				this.updatePoly()
			} else if (this._mode === "circle" && this.circle && this.circle._map) {
				this.updateCircle()
			}
		},

		_emitDrawState: function () {
			if (!this._map) return
			let mode = null
			if (this._drawState === "box_first" || this._drawState === "box_second") mode = "box"
			else if (this._drawState === "poly_first" || this._drawState === "poly_drawing") mode = "poly"
			else if (this._drawState === "circle_center" || this._drawState === "circle_radius")
				mode = "circle"
			this._map.fire("areadrawstate", {
				state: mode
					? {
							mode,
							step: this._drawState,
							vertexCount: this._drawPoints ? this._drawPoints.length : 0
						}
					: null
			})
		},

		_emitLiveCirclePreview: function (centerLatLng, radiusTiles) {
			if (!this._map || !centerLatLng) return
			const r = Math.max(0.5, Number(radiusTiles) || 0.5)
			const plane = this._map.getPlane ? this._map.getPlane() : 0
			const b = L.latLngBounds([
				[centerLatLng.lat - r, centerLatLng.lng - r],
				[centerLatLng.lat + r, centerLatLng.lng + r]
			])
			this._map.fire("areaselection", {
				selection: {
					mode: "circle",
					plane,
					bounds: b,
					center: [centerLatLng.lng, centerLatLng.lat],
					radiusTiles: r,
					vertices: [],
					inProgress: true,
					closed: true
				}
			})
		},

		_emitLiveBoxPreview: function (c1, c2) {
			if (!this._map || !c1 || !c2) return
			const b = L.latLngBounds([c1, c2])
			const plane = this._map.getPlane ? this._map.getPlane() : 0
			const minX = b.getWest()
			const maxX = b.getEast()
			const minY = b.getSouth()
			const maxY = b.getNorth()
			const verts =
				minX === maxX && minY === maxY
					? [[minX, minY]]
					: [
							[minX, minY],
							[maxX, minY],
							[maxX, maxY],
							[minX, maxY]
						]
			this._map.fire("areaselection", {
				selection: {
					mode: "box",
					plane,
					bounds: b,
					vertices: verts,
					inProgress: true,
					closed: verts.length === 4
				}
			})
		},

		_emitLivePolyPreview: function (points, cursorLatLng) {
			if (!this._map) return
			const all = cursorLatLng ? points.concat([cursorLatLng]) : points.slice()
			if (all.length === 0) {
				this._clearSelection()
				return
			}
			const plane = this._map.getPlane ? this._map.getPlane() : 0
			const b = L.latLngBounds(all)
			this._map.fire("areaselection", {
				selection: {
					mode: "poly",
					plane,
					bounds: b,
					vertices: all.map((ll) => [ll.lng, ll.lat]),
					inProgress: true,
					closed: false
				}
			})
		},

		_copyTileCoordAt: function (rawLatLng) {
			const map = this._map
			if (!map || !rawLatLng) return
			const x = Math.floor(rawLatLng.lng)
			const y = Math.floor(rawLatLng.lat)
			let copystr
			if (this._isOsrsMode()) {
				copystr = `${x}, ${y}, ${map._plane}`
			} else {
				const pt = map.tileToSimbaCoord
					? map.tileToSimbaCoord(x, y, map._plane)
					: { x: x * 4 - 4096 + 13056 * map._plane, y: 50430 - y * 4 }
				copystr = `[${pt.x}, ${pt.y}]`
			}
			navigator.clipboard.writeText(copystr).then(
				() => map.addMessage(`Copied to clipboard: ${copystr}`),
				() => console.error("Cannot copy text to clipboard")
			)
		},

		_bindCtrlDrag: function (map) {
			const container = map.getContainer()
			const snap = (ll) => L.latLng(Math.round(ll.lat), Math.round(ll.lng))

			const cleanupDrag = (restoreDrag) => {
				if (!this._ctrlDrag) return
				const st = this._ctrlDrag
				this._ctrlDrag = null
				window.removeEventListener("mousemove", st.onMove, true)
				window.removeEventListener("mouseup", st.onUp, true)
				window.removeEventListener("keydown", st.onKey, true)
				if (st.preview) st.preview.remove()
				map._hidePositionRect = false
				container.style.cursor = ""
				if (restoreDrag && st.hadDragging) {
					map.dragging.enable()
				}
			}

			const onMouseDown = (e) => {
				if (e.button !== 0 || !(e.ctrlKey || e.metaKey) || e.altKey) return
				if (e.target && e.target.closest && e.target.closest(".leaflet-control")) return
				e.preventDefault()
				e.stopPropagation()

				cleanupDrag(true)

				// Ctrl+Shift+Click starts a fresh Polygon with Vertex 1 at the clicked tile
				if (e.shiftKey) {
					const firstLl = snap(map.mouseEventToLatLng(e))
					this._ignoreNextDrawMapClick = true
					setTimeout(() => {
						this._ignoreNextDrawMapClick = false
					}, 120)
					this._startPolyDrawingAt(firstLl, false)
					return
				}

				this._cancelDrawing()

				const hadDragging = Boolean(map.dragging && map.dragging.enabled())
				if (hadDragging) map.dragging.disable()

				const startClientX = e.clientX
				const startClientY = e.clientY
				const rawStartLatLng = map.mouseEventToLatLng(e)
				const startLatLng = snap(rawStartLatLng)
				let moved = false
				let preview = null
				let lastLatLng = startLatLng

				const onMove = (ev) => {
					const dx = ev.clientX - startClientX
					const dy = ev.clientY - startClientY
					if (!moved && Math.hypot(dx, dy) < 4) return
					if (!moved) {
						moved = true
						map._hidePositionRect = true
						container.style.cursor = "crosshair"
						preview = L.rectangle([startLatLng, startLatLng], {
							color: "#00d4ff",
							fillColor: "#00d4ff",
							fillOpacity: 0.18,
							weight: 2.5,
							dashArray: "6,4",
							interactive: false
						}).addTo(map)
						if (this._ctrlDrag) this._ctrlDrag.preview = preview
					}
					lastLatLng = snap(map.mouseEventToLatLng(ev))
					if (preview) {
						preview.setBounds(L.latLngBounds([startLatLng, lastLatLng]))
					}
					this._emitLiveBoxPreview(startLatLng, lastLatLng)
				}

				const onUp = (ev) => {
					ev.stopPropagation()
					const finalLatLng = moved ? snap(map.mouseEventToLatLng(ev)) : startLatLng
					cleanupDrag(true)
					if (!moved) {
						// Quick Ctrl+Click copies the exact 2D tile coordinate
						this._copyTileCoordAt(rawStartLatLng)
						return
					}

					let minLat = Math.min(startLatLng.lat, finalLatLng.lat)
					let maxLat = Math.max(startLatLng.lat, finalLatLng.lat)
					let minLng = Math.min(startLatLng.lng, finalLatLng.lng)
					let maxLng = Math.max(startLatLng.lng, finalLatLng.lng)
					if (maxLat === minLat) maxLat += 1
					if (maxLng === minLng) maxLng += 1
					const bounds = L.latLngBounds([
						[minLat, minLng],
						[maxLat, maxLng]
					])

					if (this._mode !== "box") this._switchMode("box")
					if (!this._expanded) {
						this._pendingExpandBounds = bounds
						this.expand()
					} else {
						this.rect.setBounds(bounds)
						if (!this.rect._map) this.rect.addTo(map)
						this.updateBox(bounds)
					}
				}

				const onKey = (ev) => {
					if (ev.key === "Escape") {
						ev.preventDefault()
						ev.stopPropagation()
						cleanupDrag(true)
						this._emitSelection()
					}
				}

				this._ctrlDrag = { hadDragging, preview, onMove, onUp, onKey }
				window.addEventListener("mousemove", onMove, true)
				window.addEventListener("mouseup", onUp, true)
				window.addEventListener("keydown", onKey, true)
			}

			const onDrawKeyDown = (ev) => {
				const tag = ev.target && ev.target.tagName
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
				if (!this._drawState) {
					if (ev.key === "Escape" && this._expanded && !ev.defaultPrevented) {
						// Let higher-priority modals/popovers/pick modes/ACA chip highlights handle Esc first
						if (
							document.querySelector(
								".app-share-backdrop, .v3d-osrs-menu.is-visible, .v3d-view-wrap.is-open, .v3d-area-wrap.is-open, .v3d-mode-banner.is-visible, .v3d-aca-chip.is-selected, .v3d-aca-chip-child.is-selected"
							)
						) {
							return
						}
						ev.preventDefault()
						this.collapse()
					}
					return
				}
				if (ev.key === "Escape") {
					ev.preventDefault()
					this._cancelDrawing()
				} else if (
					ev.key === "Enter" &&
					(this._drawState === "poly_drawing" || this._drawState === "poly_first")
				) {
					if (this._drawPoints && this._drawPoints.length >= 3) {
						ev.preventDefault()
						this._finishPolyDrawing()
					}
				} else if (
					ev.key === "Backspace" &&
					(this._drawState === "poly_drawing" || this._drawState === "poly_first")
				) {
					ev.preventDefault()
					this._undoLastPolyVertex()
				}
			}

			container.addEventListener("mousedown", onMouseDown, true)
			window.addEventListener("keydown", onDrawKeyDown)
			this._ctrlDragCleanup = () => {
				cleanupDrag(true)
				container.removeEventListener("mousedown", onMouseDown, true)
				window.removeEventListener("keydown", onDrawKeyDown)
			}
		},

		_unbindCtrlDrag: function () {
			if (this._ctrlDragCleanup) {
				this._ctrlDragCleanup()
				this._ctrlDragCleanup = null
			}
		},

		options: {
			position: "topleft",
			title: "Area Selection",
			label: "MAP",
			icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4l5-2 6 2 5-2v12l-5 2-6-2-5 2z"/><path d="M6 2v12m6-10v12"/></svg>'
		},

		createInterface: function () {
			let container = L.DomUtil.create(
				"div",
				"leaflet-control-display-expanded leaflet-control-display-expanded-rect area-modal"
			)
			let map = this._map

			// --- 1. Header: Labeled [Box | Polygon | Circle] segmented tabs + Close button ---
			let header = L.DomUtil.create("div", "area-modal-header", container)
			let seg = L.DomUtil.create("div", "area-mode-seg", header)
			seg.setAttribute("role", "tablist")
			seg.setAttribute("aria-label", "Area selection shape")

			const makeTab = (id, label, svg, title) => {
				let btn = L.DomUtil.create("button", "area-mode-tab", seg)
				btn.setAttribute("type", "button")
				btn.setAttribute("role", "tab")
				btn.setAttribute("aria-selected", id === "box" ? "true" : "false")
				btn.title = title
				btn.innerHTML = svg + "<span>" + label + "</span>"
				if (id === "box") L.DomUtil.addClass(btn, "is-active")
				L.DomEvent.on(btn, "click", (e) => {
					L.DomEvent.stopPropagation(e)
					this._switchMode(id)
				})
				return btn
			}

			this._boxBtn = makeTab("box", "Box", boxIconSvg, "Rectangle box selection (Ctrl+Drag)")
			this._polyBtn = makeTab("poly", "Polygon", polyIconSvg, "Custom polygon selection (Ctrl+Shift+Click)")
			this._circleBtn = makeTab("circle", "Circle", circleIconSvg, "Circle / NPC wander radius selection")

			// --- 2. Live stats badges ---
			this._statsBar = L.DomUtil.create("div", "area-stats-bar", container)

			// --- 2b. OSRS Export Format selector (shown only in OSRS mode) ---
			this._osrsFmtBar = L.DomUtil.create("div", "osrs-fmt-bar", container)
			this._osrsFmtBar.setAttribute("role", "group")
			this._osrsFmtBar.setAttribute("aria-label", "OSRS export format")
			this._osrsFmtButtons = {}
			const initialFmt = this._getOsrsFormat()
			for (const fmtId of OSRS_FORMATS) {
				const fbtn = L.DomUtil.create("button", "osrs-fmt-btn", this._osrsFmtBar)
				fbtn.setAttribute("type", "button")
				fbtn.textContent = OSRS_FORMAT_LABELS[fmtId]
				fbtn.dataset.osrsFormat = fmtId
				if (fmtId === initialFmt) L.DomUtil.addClass(fbtn, "is-active")
				fbtn.setAttribute("aria-pressed", fmtId === initialFmt ? "true" : "false")
				L.DomEvent.on(fbtn, "click", (e) => {
					L.DomEvent.stopPropagation(e)
					if (this._map && this._map.setOsrsFormat) {
						this._map.setOsrsFormat(fmtId, "2d")
					}
				})
				this._osrsFmtButtons[fmtId] = fbtn
			}
			this._osrsFmtBar.hidden = !this._isOsrsMode()

			// --- 3. Upfront ready-to-paste outputs (always-visible Copy buttons) ---
			let outputs = L.DomUtil.create("div", "area-outputs", container)

			const makeOutputRow = (labelText, opts) => {
				let row = L.DomUtil.create("div", "area-out-row", outputs)
				let lbl = L.DomUtil.create("span", "area-out-lbl", row)
				lbl.textContent = labelText

				let field = L.DomUtil.create("input", "area-out-input", row)
				field.setAttribute("type", "text")
				field.setAttribute("readOnly", true)

				let btns = L.DomUtil.create("div", "area-out-btns", row)
				let extraBtn = null
				if (opts && opts.secondaryLabel) {
					extraBtn = L.DomUtil.create("button", "area-copy-btn area-copy-btn-alt", btns)
					extraBtn.setAttribute("type", "button")
					extraBtn.textContent = opts.secondaryLabel
					extraBtn.title = opts.secondaryTitle || ""
				}

				let copyBtn = L.DomUtil.create("button", "area-copy-btn", btns)
				copyBtn.setAttribute("type", "button")
				copyBtn.title = "Copy " + labelText
				copyBtn.setAttribute("aria-label", "Copy " + labelText)
				copyBtn.innerHTML = copySvg

				L.DomEvent.on(copyBtn, "click", (e) => {
					L.DomEvent.stopPropagation(e)
					flashCopyButton(copyBtn, map, field.value)
				})
				L.DomEvent.on(field, "click", (e) => {
					L.DomEvent.stopPropagation(e)
					field.select()
					flashCopyButton(copyBtn, map, field.value)
				})

				return { row, lbl, field, copyBtn, extraBtn }
			}

			let chunkRow = makeOutputRow("Chunk")
			this._chunkLabel = chunkRow.lbl
			this._chunkField = chunkRow.field

			let primaryRow = makeOutputRow("Box", {
				secondaryLabel: "[ ]",
				secondaryTitle: "Copy as array [x1, y1, x2, y2]"
			})
			this._primaryLabel = primaryRow.lbl
			this._primaryField = primaryRow.field
			this._arrayCopyBtn = primaryRow.extraBtn
			L.DomEvent.on(this._arrayCopyBtn, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				flashCopyButton(this._arrayCopyBtn, map, this._arrayValue)
			})

			let centerRow = makeOutputRow("Center")
			this._centerField = centerRow.field

			// Coords row (2-line monospace preview, no resize handle, always-visible Copy button)
			let coordsRow = L.DomUtil.create("div", "area-out-row area-out-row-coords", outputs)
			let coordsLbl = L.DomUtil.create("span", "area-out-lbl", coordsRow)
			coordsLbl.textContent = "Coords"
			this._coordsField = L.DomUtil.create("textarea", "area-out-textarea", coordsRow)
			this._coordsField.setAttribute("readOnly", true)
			this._coordsField.setAttribute("rows", "2")
			let coordsCopyBtn = L.DomUtil.create("button", "area-copy-btn area-copy-btn-tall", coordsRow)
			coordsCopyBtn.setAttribute("type", "button")
			coordsCopyBtn.title = "Copy all included tile coordinates"
			coordsCopyBtn.setAttribute("aria-label", "Copy Coords")
			coordsCopyBtn.innerHTML = copySvg
			L.DomEvent.on(coordsCopyBtn, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				flashCopyButton(coordsCopyBtn, map, this._coordsField.value, "tile coordinates")
			})
			L.DomEvent.on(this._coordsField, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				this._coordsField.select()
				flashCopyButton(coordsCopyBtn, map, this._coordsField.value, "tile coordinates")
			})

			// --- 4. Collapsible Fine-tune Disclosure (Edit Bounds / Edit Vertices / Edit Circle) ---
			this._editDetails = L.DomUtil.create("details", "area-edit-details", container)
			this._editSummary = L.DomUtil.create("summary", "area-edit-summary", this._editDetails)
			this._editSummary.textContent = "Edit Bounds"

			const bindAreaWheel = (targetEl, inp, applyNext) => {
				const hint = "Scroll to adjust value · Type exact value"
				inp.title = hint
				if (targetEl !== inp) targetEl.title = hint
				targetEl.addEventListener(
					"wheel",
					(e) => {
						if (inp.disabled) return
						e.preventDefault()
						e.stopPropagation()
						const cur = Math.round(Number(inp.value))
						if (!Number.isFinite(cur)) return
						const step = this._isOsrsMode() ? 1 : e.ctrlKey || e.metaKey ? 1 : 4
						const dir = e.deltaY < 0 ? 1 : -1
						const next = applyNext(cur + dir * step, step, cur)
						if (next === null || next === cur) return
						inp.value = String(next)
					},
					{ passive: false }
				)
			}
			this._bindAreaWheel = bindAreaWheel

			// Box fine-tune body
			this._boxEditBody = L.DomUtil.create("form", "area-edit-body area-edit-grid", this._editDetails)
			const makeNumCell = (parent, label, name) => {
				let cell = L.DomUtil.create("label", "area-num-cell", parent)
				let span = L.DomUtil.create("span", "area-num-lbl", cell)
				span.textContent = label
				let inp = L.DomUtil.create("input", "area-num-input", cell)
				inp.setAttribute("type", "number")
				inp.setAttribute("name", name)
				return { cell, inp }
			}
			const x1Cell = makeNumCell(this._boxEditBody, "X1", "x1")
			const y1Cell = makeNumCell(this._boxEditBody, "Y1", "y1")
			const x2Cell = makeNumCell(this._boxEditBody, "X2", "x2")
			const y2Cell = makeNumCell(this._boxEditBody, "Y2", "y2")
			const wCell = makeNumCell(this._boxEditBody, "Width", "width")
			const hCell = makeNumCell(this._boxEditBody, "Height", "height")
			this.x1 = x1Cell.inp
			this.y1 = y1Cell.inp
			this.x2 = x2Cell.inp
			this.y2 = y2Cell.inp
			this.width = wCell.inp
			this.height = hCell.inp

			const boxFieldSpecs = [
				[x1Cell, "x1"],
				[y1Cell, "y1"],
				[x2Cell, "x2"],
				[y2Cell, "y2"],
				[wCell, "width"],
				[hCell, "height"]
			]
			for (const [spec, fname] of boxFieldSpecs) {
				bindAreaWheel(spec.cell, spec.inp, (candidate) => {
					let next = candidate
					if (fname === "width" || fname === "height") {
						next = Math.max(1, next)
					} else if (fname === "x1") {
						const x2Val = Math.round(Number(this.x2.value))
						if (Number.isFinite(x2Val)) next = Math.min(next, x2Val - 1)
					} else if (fname === "x2") {
						const x1Val = Math.round(Number(this.x1.value))
						if (Number.isFinite(x1Val)) next = Math.max(next, x1Val + 1)
					} else if (fname === "y1") {
						const y2Val = Math.round(Number(this.y2.value))
						if (Number.isFinite(y2Val)) next = Math.min(next, y2Val - 1)
					} else if (fname === "y2") {
						const y1Val = Math.round(Number(this.y1.value))
						if (Number.isFinite(y1Val)) next = Math.max(next, y1Val + 1)
					}
					spec.inp.value = String(next)
					this.changeRect(fname, false)
					return next
				})
				spec.inp.addEventListener("input", () => {
					this.changeRect(fname, true)
				})
			}

			let boxVertsRow = L.DomUtil.create("div", "area-out-row area-edit-span", this._boxEditBody)
			let boxVertsLbl = L.DomUtil.create("span", "area-out-lbl", boxVertsRow)
			boxVertsLbl.textContent = "Vertices"
			this._boxVertices = L.DomUtil.create("input", "area-out-input", boxVertsRow)
			this._boxVertices.setAttribute("type", "text")
			this._boxVertices.setAttribute("readOnly", true)
			let boxVertsCopy = L.DomUtil.create("button", "area-copy-btn", boxVertsRow)
			boxVertsCopy.setAttribute("type", "button")
			boxVertsCopy.title = "Copy 4 corner vertices"
			boxVertsCopy.innerHTML = copySvg
			L.DomEvent.on(boxVertsCopy, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				flashCopyButton(boxVertsCopy, map, this._boxVertices.value)
			})
			L.DomEvent.on(this._boxVertices, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				this._boxVertices.select()
				flashCopyButton(boxVertsCopy, map, this._boxVertices.value)
			})
			this._boxEditBody.addEventListener("change", (e) => {
				this.changeRect(e.target && e.target.name, false)
			})

			// Polygon fine-tune body
			this._polyEditBody = L.DomUtil.create(
				"div",
				"area-edit-body area-poly-edit leaflet-control-display-card-hidden",
				this._editDetails
			)
			this._polyVertexList = L.DomUtil.create("div", "area-poly-vertices", this._polyEditBody)

			// Circle fine-tune body
			this._circleEditBody = L.DomUtil.create(
				"form",
				"area-edit-body area-edit-grid area-circle-edit leaflet-control-display-card-hidden",
				this._editDetails
			)
			const cxCell = makeNumCell(this._circleEditBody, "Center X", "cx")
			const cyCell = makeNumCell(this._circleEditBody, "Center Y", "cy")
			const rCell = makeNumCell(this._circleEditBody, "Radius px", "radius")
			this._circleCxInput = cxCell.inp
			this._circleCyInput = cyCell.inp
			this._circleRadiusInput = rCell.inp
			this._circleRadiusLabel = rCell.cell.querySelector(".area-num-lbl")
			this._circleRadiusInput.setAttribute("min", "1")
			this._circleRadiusInput.setAttribute("step", "1")
			for (const [spec, fname] of [
				[cxCell, "cx"],
				[cyCell, "cy"],
				[rCell, "radius"]
			]) {
				bindAreaWheel(spec.cell, spec.inp, (candidate) => {
					const next = fname === "radius" ? Math.max(1, candidate) : candidate
					spec.inp.value = String(next)
					this.changeCircle(false)
					return next
				})
				spec.inp.addEventListener("input", () => {
					this.changeCircle(true)
				})
			}
			this._circleEditBody.addEventListener("change", () => {
				this.changeCircle(false)
			})

			// --- 5. Footer action bar: [+ Redraw] [Clear] + toggles row ([Walkable only] [3D Tiles]) ---
			let actions = L.DomUtil.create("div", "area-footer-actions", container)

			this._redrawBtn = L.DomUtil.create("button", "area-act-btn area-act-primary", actions)
			this._redrawBtn.setAttribute("type", "button")
			this._redrawBtn.innerHTML = newIconSvg + "<span>Redraw</span>"
			L.DomEvent.on(this._redrawBtn, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				if (this._mode === "box") this._handleNewBox()
				else if (this._mode === "poly") this._handleNewPoly()
				else if (this._mode === "circle") this._handleNewCircle()
			})

			this._clearBtn = L.DomUtil.create("button", "area-act-btn area-act-danger", actions)
			this._clearBtn.setAttribute("type", "button")
			this._clearBtn.textContent = "Clear"
			this._clearBtn.title = "Clear area selection (Esc)"
			L.DomEvent.on(this._clearBtn, "click", (e) => {
				L.DomEvent.stopPropagation(e)
				this.collapse()
			})

			let togglesRow = L.DomUtil.create("div", "area-footer-toggles", container)

			let walkLabel = L.DomUtil.create("label", "area-footer-toggle", togglesRow)
			walkLabel.title =
				"Exclude unwalkable/blocked tiles from Coords and highlight them in 2D & 3D"
			this._walkableOnlyCb = L.DomUtil.create("input", "", walkLabel)
			this._walkableOnlyCb.setAttribute("type", "checkbox")
			this._walkableOnlyCb.checked = Boolean(this._walkableOnly)
			let walkSpan = L.DomUtil.create("span", "", walkLabel)
			walkSpan.textContent = "Walkable only"
			L.DomEvent.on(this._walkableOnlyCb, "change", (e) => {
				L.DomEvent.stopPropagation(e)
				this._walkableOnly = Boolean(this._walkableOnlyCb.checked)
				try {
					localStorage.setItem("waspMap.areaWalkableOnly", String(this._walkableOnly))
				} catch {
					// ignore storage quota / privacy mode errors
				}
				this._onCoordContextChange()
			})

			let tilesLabel = L.DomUtil.create("label", "area-footer-toggle area-3d-tiles-toggle", togglesRow)
			tilesLabel.title = "Show included (cyan), blocked (amber), and excluded (red) ground tiles in 3D"
			this._show3dTilesCb = L.DomUtil.create("input", "", tilesLabel)
			this._show3dTilesCb.setAttribute("type", "checkbox")
			this._show3dTilesCb.checked = true
			let tilesSpan = L.DomUtil.create("span", "", tilesLabel)
			tilesSpan.textContent = "3D Tiles"
			L.DomEvent.on(this._show3dTilesCb, "change", (e) => {
				L.DomEvent.stopPropagation(e)
				this._map.fire("areatilestoggle", { show: Boolean(this._show3dTilesCb.checked) })
			})

			// Ensure initial hidden state doesn't rely solely on CSS
			this._polyEditBody.hidden = true
			this._circleEditBody.hidden = true

			// --- 6. Crisp shortcut hint ---
			this._shortcutHint = L.DomUtil.create("div", "area-shortcut-hint", container)
			this._shortcutHint.textContent =
				"Ctrl+Click: Copy · Ctrl+Drag: Box · Ctrl+Shift+Click: Polygon · Esc: Clear"

			return container
		},

		_syncModeUi: function () {
			const tabs = { box: this._boxBtn, poly: this._polyBtn, circle: this._circleBtn }
			for (const [id, btn] of Object.entries(tabs)) {
				if (!btn) continue
				const active = id === this._mode
				btn.classList.toggle("is-active", active)
				btn.setAttribute("aria-selected", active ? "true" : "false")
			}

			this._boxEditBody.classList.toggle("leaflet-control-display-card-hidden", this._mode !== "box")
			this._polyEditBody.classList.toggle("leaflet-control-display-card-hidden", this._mode !== "poly")
			this._circleEditBody.classList.toggle("leaflet-control-display-card-hidden", this._mode !== "circle")
			this._boxEditBody.hidden = this._mode !== "box"
			this._polyEditBody.hidden = this._mode !== "poly"
			this._circleEditBody.hidden = this._mode !== "circle"
			const isOsrs = this._isOsrsMode()
			this._arrayCopyBtn.style.display = this._mode === "box" && !isOsrs ? "" : "none"
			if (this._osrsFmtBar) {
				this._osrsFmtBar.hidden = !isOsrs
				const activeFmt = this._getOsrsFormat()
				for (const [fid, fbtn] of Object.entries(this._osrsFmtButtons || {})) {
					const active = fid === activeFmt
					fbtn.classList.toggle("is-active", active)
					fbtn.setAttribute("aria-pressed", active ? "true" : "false")
				}
			}
			if (this._circleRadiusLabel) {
				this._circleRadiusLabel.textContent = isOsrs ? "Radius tiles" : "Radius px"
			}

			if (this._mode === "box") {
				this._primaryLabel.textContent = isOsrs ? "Area" : "Box"
				this._editSummary.textContent = "Edit Bounds"
				this._shortcutHint.textContent =
					"Ctrl+Click: Copy · Ctrl+Drag: Box · Ctrl+Shift+Click: Polygon · Esc: Clear"
			} else if (this._mode === "poly") {
				this._primaryLabel.textContent = "Vertices"
				this._shortcutHint.textContent =
					"Ctrl+Shift+Click: New Poly · Click edge: Add · Right-click 3D corner: Del · Esc: Clear"
			} else {
				this._primaryLabel.textContent = "Circle"
				this._editSummary.textContent = "Edit Circle"
				this._shortcutHint.textContent =
					"Drag center to move · Drag edge knob to resize · Esc: Clear"
			}
		},

		_setRedrawButtonState: function (isDrawing) {
			if (!this._redrawBtn) return
			this._redrawBtn.classList.toggle("is-drawing", Boolean(isDrawing))
			this._redrawBtn.innerHTML = isDrawing
				? "<span>Cancel Draw</span>"
				: newIconSvg + "<span>Redraw</span>"
		},

		_renderStats: function (badges) {
			if (!this._statsBar) return
			this._statsBar.innerHTML = ""
			for (const b of badges) {
				let pill = L.DomUtil.create("span", "area-stat-pill " + (b.cls || ""), this._statsBar)
				pill.textContent = b.text
				if (b.title) pill.title = b.title
			}
		},

		_switchMode: function (mode, skipShape) {
			if (mode === this._mode) return
			this._cancelDrawing()

			this._mode = mode
			this._syncModeUi()

			if (this.rect._map && mode !== "box") {
				this.rect.remove()
			}
			if (this.poly && mode !== "poly") {
				this._polyLatlngs = this.poly.getVertexLatLngs()
				this.poly.remove()
				this.poly = null
			}
			if (this.circle && mode !== "circle") {
				this._circleData = this.circle.getCircleData()
				this.circle.remove()
				this.circle = null
			}
			if (this._tileHighlight._map && mode === "box") {
				this._tileHighlight.remove()
			}

			if (!this._expanded || skipShape) return

			if (mode === "box") {
				let bounds = this._defaultBoxBounds()
				this.rect.setBounds(bounds)
				this.rect.addTo(this._map)
			} else if (mode === "poly") {
				let latlngs = this._polyLatlngs || this._defaultPentagon()
				this.poly = new L.DraggablePolygon(latlngs, L.extend({ owner: this }, polyOpts))
				this.poly.addTo(this._map)
				this._tileHighlight.addTo(this._map)
			} else if (mode === "circle") {
				let data = this._circleData || this._defaultCircle()
				this.circle = new L.DraggableCircle(
					data.center,
					L.extend({ owner: this, radius: data.radiusTiles }, circleOpts)
				)
				this.circle.addTo(this._map)
				this._tileHighlight.addTo(this._map)
			}
		},

		_defaultPentagon: function () {
			let center = this._getActiveCenter()
			const shell = document.getElementById("app-shell")
			const is3d = shell && shell.dataset.view === "3d"
			let zoom = this._map.getZoom()
			let r = is3d ? 7 : Math.max(8, 80 / Math.pow(2, zoom - 2)) * (2 / 3)
			let pts = []
			for (let i = 0; i < 5; i++) {
				let angle = Math.PI / 2 + (2 * Math.PI * i) / 5
				pts.push(
					L.latLng(
						Math.trunc(center.lat + r * Math.sin(angle)),
						Math.trunc(center.lng + r * Math.cos(angle))
					)
				)
			}
			return pts
		},

		_updateChunkField: function (chunk, osrsBounds) {
			const plane = this._map.getPlane()
			const ver = this._getSimbaVersion()
			if (ver === "osrs" && osrsBounds) {
				this._chunkLabel.textContent = "Region"
				this._chunkField.value = formatOsrsRegionSummary(osrsBounds, plane)
				return
			}
			this._chunkLabel.textContent = `Chunk ${ver}`
			this._chunkField.value =
				ver === "2.0"
					? `Map.Setup([Chunk(Box(${chunk.x1}, ${chunk.y1}, ${chunk.x2}, ${chunk.y2}), ${plane})]);`
					: `Map.SetupChunk(Chunk([${chunk.x1}, ${chunk.y1}, ${chunk.x2}, ${chunk.y2}], ${plane}));`
		},

		changeRect: function (editedFieldName, fromTyping) {
			const parseIntField = (el) => {
				const raw = String(el.value || "").trim()
				if (!raw || raw === "-" || raw === "+") return null
				const n = Number(raw)
				return Number.isFinite(n) ? Math.round(n) : null
			}
			let width = parseIntField(this.width)
			let height = parseIntField(this.height)
			let x1 = parseIntField(this.x1)
			let x2 = parseIntField(this.x2)
			let y1 = parseIntField(this.y1)
			let y2 = parseIntField(this.y2)
			if (x1 === null || x2 === null || y1 === null || y2 === null) return

			const activeName = editedFieldName || (document.activeElement && document.activeElement.name)
			if (this._isOsrsMode()) {
				if (activeName === "width") {
					if (width === null || width < 1) return
					x2 = x1 + Math.max(1, Math.abs(width)) - 1
				} else if (activeName === "height") {
					if (height === null || height < 1) return
					y2 = y1 + Math.max(1, Math.abs(height)) - 1
				}
				const minX = Math.min(x1, x2)
				const maxX = Math.max(x1, x2)
				const minY = Math.min(y1, y2)
				const maxY = Math.max(y1, y2)
				const bounds = L.latLngBounds([
					[minY, minX],
					[maxY + 1, maxX + 1]
				])
				this._typingSkipField = fromTyping ? document.activeElement : null
				this.rect.setBounds(bounds)
				this.updateBox(bounds)
				this._typingSkipField = null
				return
			}

			if (activeName === "width") {
				if (width === null || width < 1) return
				x2 = x1 + Math.max(1, Math.abs(width))
			} else if (activeName === "height") {
				if (height === null || height < 1) return
				y2 = y1 + Math.max(1, Math.abs(height))
			} else if (x1 === x2 || y1 === y2) {
				if (fromTyping) return
				if (x1 === x2) x2 = x1 + 1
				if (y1 === y2) y2 = y1 + 1
			}

			let xOffset = this._getXOffset()
			let nw = gameToMap(x1 - xOffset, y1)
			let se = gameToMap(x2 - xOffset, y2)
			let bounds = L.latLngBounds([nw, se])
			this._typingSkipField = fromTyping ? document.activeElement : null
			this.rect.setBounds(bounds)
			this.updateBox(bounds)
			this._typingSkipField = null
		},

		changeCircle: function (fromTyping) {
			if (!this.circle) return
			const parseIntField = (el) => {
				const raw = String(el.value || "").trim()
				if (!raw || raw === "-" || raw === "+") return null
				const n = Number(raw)
				return Number.isFinite(n) ? Math.round(n) : null
			}
			let cx = parseIntField(this._circleCxInput)
			let cy = parseIntField(this._circleCyInput)
			let radiusVal = parseIntField(this._circleRadiusInput)
			if (cx === null || cy === null || radiusVal === null || radiusVal < 1) return
			let centerLatLng
			let radiusTiles
			if (this._isOsrsMode()) {
				centerLatLng = L.latLng(cy + 0.5, cx + 0.5)
				radiusTiles = Math.max(1, radiusVal)
			} else {
				let xOffset = this._getXOffset()
				centerLatLng = gameToMap(cx - xOffset, cy)
				radiusTiles = Math.max(0.25, radiusVal / 4)
			}
			this._typingSkipField = fromTyping ? document.activeElement : null
			this.circle.setCircle(centerLatLng, radiusTiles)
			this.updateCircle()
			this._typingSkipField = null
		},

		updateBox: function (bounds) {
			this._syncModeUi()
			let chunk = {
				x1: (Math.floor(bounds.getWest()) >> 6) - 1,
				y1: (Math.floor(bounds.getNorth()) >> 6) + 1,
				x2: (Math.floor(bounds.getEast()) >> 6) + 1,
				y2: (Math.floor(bounds.getSouth()) >> 6) - 1
			}

			let isOsrs = this._isOsrsMode()
			let plane = this._map.getPlane()
			let osrsFmt = this._getOsrsFormat()
			let xOffset = this._getXOffset()
			let global = {
				x1: Math.round(bounds.getWest() * 4 - 4096 + xOffset),
				y1: Math.round(60 - (bounds.getNorth() * 4 - 50370)),
				x2: Math.round(bounds.getEast() * 4 - 4096 + xOffset),
				y2: Math.round(60 - (bounds.getSouth() * 4 - 50370))
			}

			let width = Math.abs(global.x2 - global.x1)
			let height = Math.abs(global.y2 - global.y1)
			let tilesW = Number((bounds.getEast() - bounds.getWest()).toFixed(2))
			let tilesH = Number((bounds.getNorth() - bounds.getSouth()).toFixed(2))

			const setField = (el, val) => {
				if (this._typingSkipField === el) return
				el.value = val
			}

			if (isOsrs) {
				let tx1 = Math.floor(bounds.getWest())
				let tx2 = Math.max(tx1, Math.ceil(bounds.getEast()) - 1)
				let ty1 = Math.floor(bounds.getSouth())
				let ty2 = Math.max(ty1, Math.ceil(bounds.getNorth()) - 1)
				let tw = tx2 - tx1 + 1
				let th = ty2 - ty1 + 1
				let cx = Math.floor((tx1 + tx2) / 2)
				let cy = Math.floor((ty1 + ty2) / 2)
				setField(this.width, tw)
				setField(this.height, th)
				setField(this.x1, tx1)
				setField(this.x2, tx2)
				setField(this.y1, ty1)
				setField(this.y2, ty2)
				this._primaryField.value = formatOsrsBox(tx1, ty1, tx2, ty2, plane, osrsFmt)
				this._arrayValue = `${tx1}, ${ty1}, ${tx2}, ${ty2}, ${plane}`
				this._centerField.value = formatOsrsTile(cx, cy, plane, osrsFmt)
				this._boxVertices.value = formatOsrsTileList(
					[
						[tx1, ty2],
						[tx2, ty2],
						[tx2, ty1],
						[tx1, ty1]
					],
					plane,
					osrsFmt
				)
				this._updateChunkField(chunk, { minX: tx1, maxX: tx2, minY: ty1, maxY: ty2 })
			} else {
				setField(this.width, width)
				setField(this.height, height)
				setField(this.x1, global.x1)
				setField(this.x2, global.x2)
				setField(this.y1, global.y1)
				setField(this.y2, global.y2)
				this._primaryField.value = `Box(${global.x1}, ${global.y1}, ${global.x2}, ${global.y2})`
				this._arrayValue = `[${global.x1}, ${global.y1}, ${global.x2}, ${global.y2}]`
				this._centerField.value = `[${Math.round((global.x1 + global.x2) / 2)}, ${Math.round((global.y1 + global.y2) / 2)}]`
				this._boxVertices.value = formatVertices([
					[global.x1, global.y1],
					[global.x2, global.y1],
					[global.x2, global.y2],
					[global.x1, global.y2]
				])
				this._updateChunkField(chunk)
			}

			let minGx = Math.min(global.x1, global.x2) - xOffset
			let maxGx = Math.max(global.x1, global.x2) - xOffset
			let minGy = Math.min(global.y1, global.y2)
			let maxGy = Math.max(global.y1, global.y2)
			let result = computeTilesInBox(minGx, minGy, maxGx, maxGy)
			if (result === null) {
				this._coordsField.value = "Area too large (>50,000 tiles)"
				this.rect.setStyle({ fillOpacity: 0.15 })
				if (this._tileHighlight._map) this._tileHighlight.setTiles([], [], [], false)
				this._renderStats([
					{ text: `${tilesW} \u00d7 ${tilesH} tiles`, cls: "is-meta" },
					{ text: ">50k tiles", cls: "is-exc" }
				])
			} else {
				let { selected, border } = result
				let { walkable, blocked } = this._classifySelectedTiles(selected)
				let coordsSource = this._walkableOnly ? walkable : selected
				if (isOsrs) {
					this._coordsField.value = formatOsrsTileList(
						this._selectedToOsrsTiles(coordsSource),
						plane,
						osrsFmt
					)
				} else {
					let outputTiles = coordsSource.map((t) => [t[0] + xOffset, t[1] + 4])
					this._coordsField.value = formatVertices(outputTiles)
				}
				if (border.length > 0 || blocked.length > 0) {
					this.rect.setStyle({ fillOpacity: 0 })
					if (!this._tileHighlight._map && this._map) this._tileHighlight.addTo(this._map)
					this._tileHighlight.setTiles(walkable, border, blocked, this._walkableOnly)
				} else {
					this.rect.setStyle({ fillOpacity: 0.15 })
					if (this._tileHighlight._map) {
						this._tileHighlight.setTiles([], [], [], false)
						this._tileHighlight.remove()
					}
				}
				let badges = [
					{ text: `${tilesW} \u00d7 ${tilesH} tiles`, cls: "is-meta" },
					{
						text: this._walkableOnly ? `${walkable.length} walkable` : `${selected.length} included`,
						cls: "is-inc"
					}
				]
				if (blocked.length > 0) {
					badges.push({
						text: `${blocked.length} blocked`,
						cls: "is-blk",
						title: this._walkableOnly
							? "Unwalkable tiles filtered out of Coords"
							: "Unwalkable tiles inside selection — enable Walkable only to exclude from Coords"
					})
				}
				if (border.length > 0) {
					badges.push({
						text: `${border.length} excluded`,
						cls: "is-exc",
						title: "Partial edge tiles excluded from Coords"
					})
				}
				this._renderStats(badges)
			}

			this._emitSelection()
		},

		update: function (boundsOrVertex) {
			if (this._mode === "box") {
				this.updateBox(boundsOrVertex)
			}
		},

		updatePoly: function () {
			if (!this.poly) return
			this._syncModeUi()

			let isOsrs = this._isOsrsMode()
			let plane = this._map.getPlane()
			let osrsFmt = this._getOsrsFormat()
			let latlngs = this.poly.getVertexLatLngs()
			let gameCoords = latlngs.map((ll) => mapToGame(ll))
			let xOffset = this._getXOffset()

			let centroid = polygonCentroidGame(gameCoords)
			if (isOsrs) {
				let tileVerts = latlngs.map((ll) => [Math.floor(ll.lng), Math.floor(ll.lat)])
				this._primaryField.value = formatOsrsTileList(tileVerts, plane, osrsFmt)
				let centLl = gameToMap(centroid.x, centroid.y)
				this._centerField.value = formatOsrsTile(centLl.lng, centLl.lat, plane, osrsFmt)
			} else {
				this._primaryField.value = formatVertices(
					gameCoords.map((c) => [Math.round(c.x + xOffset), Math.round(c.y)])
				)
				this._centerField.value = `[${Math.round(centroid.x + xOffset)}, ${Math.round(centroid.y)}]`
			}
			this._editSummary.textContent = `Edit Vertices (${gameCoords.length})`

			this._updateVertexList(gameCoords, xOffset, latlngs)

			let result = computeTilesInPolygon(gameCoords)
			if (result === null) {
				this._coordsField.value = "Area too large (>50,000 tiles)"
				this._tileHighlight.setTiles([], [])
				this._renderStats([
					{ text: `${gameCoords.length} vertices`, cls: "is-meta" },
					{ text: ">50k tiles", cls: "is-exc" }
				])
			} else {
				let { selected, border } = result
				let { walkable, blocked } = this._classifySelectedTiles(selected)
				let coordsSource = this._walkableOnly ? walkable : selected
				if (isOsrs) {
					this._coordsField.value = formatOsrsTileList(
						this._selectedToOsrsTiles(coordsSource),
						plane,
						osrsFmt
					)
				} else {
					let outputTiles = coordsSource.map((t) => [t[0] + xOffset, t[1] + 4])
					this._coordsField.value = formatVertices(outputTiles)
				}
				this._tileHighlight.setTiles(walkable, border, blocked, this._walkableOnly)
				let badges = [
					{ text: `${gameCoords.length}v`, cls: "is-meta" },
					{
						text: this._walkableOnly ? `${walkable.length} walkable` : `${selected.length} included`,
						cls: "is-inc",
						title: this._walkableOnly
							? "Walkable full tiles included in Coords"
							: "Full tiles included in Coords"
					}
				]
				if (blocked.length > 0) {
					badges.push({
						text: `${blocked.length} blocked`,
						cls: "is-blk",
						title: this._walkableOnly
							? "Unwalkable tiles filtered out of Coords"
							: "Unwalkable tiles inside selection — enable Walkable only to exclude from Coords"
					})
				}
				if (border.length > 0) {
					badges.push({
						text: `${border.length} excluded`,
						cls: "is-exc",
						title: "Partial edge tiles excluded from Coords"
					})
				}
				this._renderStats(badges)
			}

			// Compute bounding box chunk
			let minX = Infinity,
				maxX = -Infinity,
				minY = Infinity,
				maxY = -Infinity
			for (let c of gameCoords) {
				if (c.x < minX) minX = c.x
				if (c.x > maxX) maxX = c.x
				if (c.y < minY) minY = c.y
				if (c.y > maxY) maxY = c.y
			}
			let chunk = {
				x1: (((minX + 4096) / 4) >> 6) - 1,
				y1: (((50430 - minY) / 4) >> 6) + 1,
				x2: (((maxX + 4096) / 4) >> 6) + 1,
				y2: (((50430 - maxY) / 4) >> 6) - 1
			}
			let osrsPolyBounds = {
				minX: (minX + 4096) / 4,
				maxX: (maxX + 4096) / 4,
				minY: (50430 - maxY) / 4,
				maxY: (50430 - minY) / 4
			}
			this._updateChunkField(chunk, osrsPolyBounds)

			this._emitSelection()
		},

		updateCircle: function () {
			if (!this.circle) return
			this._syncModeUi()

			let isOsrs = this._isOsrsMode()
			let plane = this._map.getPlane()
			let osrsFmt = this._getOsrsFormat()
			let data = this.circle.getCircleData()
			this._circleData = data
			let centerGame = mapToGame(data.center)
			let xOffset = this._getXOffset()
			let cx = Math.round(centerGame.x + xOffset)
			let cy = Math.round(centerGame.y)
			let radiusPx = Math.max(1, Math.round(data.radiusTiles * 4))
			let radiusTilesInt = Math.max(1, Math.round(data.radiusTiles))
			let radiusTilesDisplay = Number((radiusPx / 4).toFixed(2))
			let ver = this._getSimbaVersion()

			if (isOsrs) {
				let tileCx = Math.floor(data.center.lng)
				let tileCy = Math.floor(data.center.lat)
				this._primaryField.value = formatOsrsCircle(tileCx, tileCy, radiusTilesInt, plane, osrsFmt)
				this._centerField.value = formatOsrsTile(tileCx, tileCy, plane, osrsFmt)
				if (this._typingSkipField !== this._circleCxInput) this._circleCxInput.value = tileCx
				if (this._typingSkipField !== this._circleCyInput) this._circleCyInput.value = tileCy
				if (this._typingSkipField !== this._circleRadiusInput)
					this._circleRadiusInput.value = radiusTilesInt
			} else {
				this._primaryField.value =
					ver === "2.0" ? `TCircle.Create(${cx}, ${cy}, ${radiusPx})` : `[${cx}, ${cy}, ${radiusPx}]`
				this._centerField.value = `[${cx}, ${cy}]`
				if (this._typingSkipField !== this._circleCxInput) this._circleCxInput.value = cx
				if (this._typingSkipField !== this._circleCyInput) this._circleCyInput.value = cy
				if (this._typingSkipField !== this._circleRadiusInput) this._circleRadiusInput.value = radiusPx
			}

			let result = computeTilesInCircle(centerGame, radiusPx)
			if (result === null) {
				this._coordsField.value = "Area too large (>50,000 tiles)"
				this._tileHighlight.setTiles([], [])
				this._renderStats([
					{
						text: isOsrs ? `r = ${radiusTilesInt} tiles` : `r = ${radiusPx} px (${radiusTilesDisplay}t)`,
						cls: "is-meta"
					},
					{ text: ">50k tiles", cls: "is-exc" }
				])
			} else {
				let { selected, border } = result
				let { walkable, blocked } = this._classifySelectedTiles(selected)
				let coordsSource = this._walkableOnly ? walkable : selected
				if (isOsrs) {
					this._coordsField.value = formatOsrsTileList(
						this._selectedToOsrsTiles(coordsSource),
						plane,
						osrsFmt
					)
				} else {
					let outputTiles = coordsSource.map((t) => [t[0] + xOffset, t[1] + 4])
					this._coordsField.value = formatVertices(outputTiles)
				}
				this._tileHighlight.setTiles(walkable, border, blocked, this._walkableOnly)
				let badges = [
					{
						text: isOsrs
							? `r = ${radiusTilesInt} tiles`
							: `r = ${radiusPx} px (${radiusTilesDisplay}t)`,
						cls: "is-meta",
						title: isOsrs
							? "Radius in native OSRS tiles"
							: "Radius in Simba walker pixels (1 tile = 4 px)"
					},
					{
						text: this._walkableOnly ? `${walkable.length} walkable` : `${selected.length} included`,
						cls: "is-inc"
					}
				]
				if (blocked.length > 0) {
					badges.push({
						text: `${blocked.length} blocked`,
						cls: "is-blk",
						title: this._walkableOnly
							? "Unwalkable tiles filtered out of Coords"
							: "Unwalkable tiles inside selection — enable Walkable only to exclude from Coords"
					})
				}
				if (border.length > 0) {
					badges.push({
						text: `${border.length} excluded`,
						cls: "is-exc",
						title: "Partial edge tiles excluded from Coords"
					})
				}
				this._renderStats(badges)
			}

			let minX = data.center.lng - data.radiusTiles
			let maxX = data.center.lng + data.radiusTiles
			let minY = data.center.lat - data.radiusTiles
			let maxY = data.center.lat + data.radiusTiles
			let chunk = {
				x1: (Math.floor(minX) >> 6) - 1,
				y1: (Math.floor(maxY) >> 6) + 1,
				x2: (Math.floor(maxX) >> 6) + 1,
				y2: (Math.floor(minY) >> 6) - 1
			}
			this._updateChunkField(chunk, { minX, maxX, minY, maxY })

			this._emitSelection()
		},

		// Publishes the current selection (box, poly, or circle) on the map as
		// `map._areaSelection` and fires an "areaselection" event.
		_emitSelection: function () {
			let map = this._map
			if (!map) return
			let sel = null

			if (this._mode === "box" && this.rect && this.rect._map) {
				let b = this.rect.getBounds()
				sel = {
					mode: "box",
					plane: map.getPlane(),
					bounds: b,
					vertices: [
						[b.getWest(), b.getSouth()],
						[b.getEast(), b.getSouth()],
						[b.getEast(), b.getNorth()],
						[b.getWest(), b.getNorth()]
					],
					contains: function (lat, lng) {
						return b.contains([lat, lng])
					}
				}
			} else if (this._mode === "poly" && this.poly && this.poly._map) {
				let verts = this.poly.getVertexLatLngs()
				let pts = verts.map((ll) => ({ x: ll.lng, y: ll.lat }))
				sel = {
					mode: "poly",
					plane: map.getPlane(),
					bounds: L.latLngBounds(verts),
					vertices: verts.map((ll) => [ll.lng, ll.lat]),
					contains: function (lat, lng) {
						return pointInPolygon(lng, lat, pts)
					}
				}
			} else if (this._mode === "circle" && this.circle && this.circle._map) {
				let d = this.circle.getCircleData()
				let r = d.radiusTiles
				let r2 = r * r
				let cLat = d.center.lat
				let cLng = d.center.lng
				sel = {
					mode: "circle",
					plane: map.getPlane(),
					bounds: L.latLngBounds([
						[cLat - r, cLng - r],
						[cLat + r, cLng + r]
					]),
					center: [cLng, cLat],
					radiusTiles: r,
					vertices: [],
					contains: function (lat, lng) {
						let dx = lng - cLng
						let dy = lat - cLat
						return dx * dx + dy * dy <= r2
					}
				}
			}

			if (sel) {
				sel.walkableOnly = Boolean(this._walkableOnly)
			}

			map._areaSelection = sel
			map.fire("areaselection", { selection: sel })
		},

		_clearSelection: function () {
			if (!this._map) return
			this._map._areaSelection = null
			this._map.fire("areaselection", { selection: null })
		},

		_updateVertexList: function (gameCoords, planeOffset, latlngs) {
			const isOsrs = this._isOsrsMode()
			const canDelete = gameCoords.length > 3
			const existingRows = this._polyVertexList.children
			const getDisplayXY = (i) => {
				if (isOsrs && latlngs && latlngs[i]) {
					return [Math.floor(latlngs[i].lng), Math.floor(latlngs[i].lat)]
				}
				return [Math.round(gameCoords[i].x + planeOffset), Math.round(gameCoords[i].y)]
			}
			if (existingRows.length === gameCoords.length) {
				for (let i = 0; i < gameCoords.length; i++) {
					const row = existingRows[i]
					const inputs = row.querySelectorAll("input.area-num-input")
					if (inputs.length >= 2) {
						const [vx, vy] = getDisplayXY(i)
						if (this._typingSkipField !== inputs[0]) {
							inputs[0].value = vx
						}
						if (this._typingSkipField !== inputs[1]) {
							inputs[1].value = vy
						}
					}
					const delBtn = row.querySelector("button.area-vertex-del-btn")
					if (delBtn) {
						delBtn.disabled = !canDelete
						delBtn.title = canDelete ? `Remove V${i + 1}` : "Polygon requires at least 3 vertices"
					}
				}
				return
			}

			this._polyVertexList.innerHTML = ""

			gameCoords.forEach((coord, i) => {
				const [vx, vy] = getDisplayXY(i)
				let row = L.DomUtil.create("div", "area-poly-vertex-row", this._polyVertexList)

				let xLabel = L.DomUtil.create("span", "area-num-lbl", row)
				xLabel.textContent = "V" + (i + 1)

				let xInput = L.DomUtil.create("input", "area-num-input", row)
				xInput.setAttribute("type", "number")
				xInput.value = vx
				xInput.dataset.index = i
				xInput.dataset.axis = "x"

				let yInput = L.DomUtil.create("input", "area-num-input", row)
				yInput.setAttribute("type", "number")
				yInput.value = vy
				yInput.dataset.index = i
				yInput.dataset.axis = "y"

				if (this._bindAreaWheel) {
					this._bindAreaWheel(xInput, xInput, (candidate) => {
						xInput.value = String(candidate)
						this._applyVertexCoord(i, "x", candidate, false)
						return candidate
					})
					this._bindAreaWheel(yInput, yInput, (candidate) => {
						yInput.value = String(candidate)
						this._applyVertexCoord(i, "y", candidate, false)
						return candidate
					})
				}

				let delBtn = L.DomUtil.create("button", "area-vertex-del-btn", row)
				delBtn.setAttribute("type", "button")
				delBtn.textContent = "\u00d7"
				delBtn.disabled = !canDelete
				delBtn.title = canDelete ? `Remove V${i + 1}` : "Polygon requires at least 3 vertices"
				L.DomEvent.on(delBtn, "click", (e) => {
					L.DomEvent.stopPropagation(e)
					if (!this.poly || this.poly.vertices.length <= 3) return
					let next = this.poly.getVertexLatLngs().filter((_, idx) => idx !== i)
					this.poly.setVertices(next)
					this.updatePoly()
				})

				xInput.addEventListener("input", () => this._onVertexInputChange({ target: xInput }, true))
				yInput.addEventListener("input", () => this._onVertexInputChange({ target: yInput }, true))
				L.DomEvent.on(xInput, "change", (e) => this._onVertexInputChange(e, false))
				L.DomEvent.on(yInput, "change", (e) => this._onVertexInputChange(e, false))
			})
		},

		_applyVertexCoord: function (idx, axis, val, fromTyping, inputEl) {
			if (!this.poly || idx >= this.poly.vertices.length) return
			let latlngs = this.poly.getVertexLatLngs()
			let newLatLng
			if (this._isOsrsMode()) {
				const cur = latlngs[idx]
				newLatLng =
					axis === "x" ? L.latLng(cur.lat, val) : L.latLng(val, cur.lng)
			} else {
				let game = mapToGame(latlngs[idx])
				let xOffset = this._getXOffset()

				if (axis === "x") {
					game.x = val - xOffset
				} else {
					game.y = val
				}

				newLatLng = gameToMap(game.x, game.y)
			}
			this._typingSkipField = fromTyping ? inputEl || document.activeElement : null
			this.poly.vertices[idx].setLatLng(newLatLng).snapQuarter()
			this.poly.setLatLngs(this.poly.vertices.map((v) => v.getLatLng()))
			this.poly._updateEdges()
			this.updatePoly()
			this._typingSkipField = null
		},

		_onVertexInputChange: function (e, fromTyping) {
			let input = e.target
			let idx = Number(input.dataset.index)
			let raw = String(input.value || "").trim()
			if (!raw || raw === "-" || raw === "+") return
			let n = Number(raw)
			if (!Number.isFinite(n)) return
			this._applyVertexCoord(idx, input.dataset.axis, Math.round(n), Boolean(fromTyping), input)
		},

		// --- Draw cursor ---
		_createDrawCursor: function (latlng) {
			if (!this._drawCursor) {
				this._drawCursor = L.circleMarker(latlng, {
					radius: 5,
					color: "#00d4ff",
					fillColor: "#00d4ff",
					fillOpacity: 0.4,
					weight: 2,
					interactive: false
				}).addTo(this._map)
			} else {
				this._drawCursor.setLatLng(latlng)
			}
		},

		_removeDrawCursor: function () {
			if (this._drawCursor) {
				this._drawCursor.remove()
				this._drawCursor = null
			}
			if (this._map) {
				this._map._hidePositionRect = false
			}
		},

		// --- Drawing state machine (synced live to 2D & 3D, supports 2D + 3D drawing) ---
		_cleanupBoxDrawSession: function () {
			if (!this._boxDrawSession) return
			const s = this._boxDrawSession
			this._boxDrawSession = null
			s.container.removeEventListener("mousedown", s.onDown, true)
			window.removeEventListener("mousemove", s.onMove, true)
			window.removeEventListener("mouseup", s.onUp, true)
			if (s.hadDragging && this._map && this._map.dragging) {
				this._map.dragging.enable()
			}
		},

		_startBoxCorner1: function (latlng) {
			this._drawCorner1 = latlng
			if (this._drawRect) this._drawRect.remove()
			this._drawRect = L.rectangle([latlng, latlng], {
				color: "#00d4ff",
				fillColor: "#00d4ff",
				fillOpacity: 0.15,
				weight: 3,
				dashArray: "6,4",
				interactive: false
			}).addTo(this._map)
			this._drawState = "box_second"
			this._emitLiveBoxPreview(latlng, latlng)
			this._emitDrawState()
		},

		_cleanupCircleDrawSession: function () {
			if (!this._circleDrawSession) return
			const s = this._circleDrawSession
			this._circleDrawSession = null
			s.container.removeEventListener("mousedown", s.onDown, true)
			window.removeEventListener("mousemove", s.onMove, true)
			window.removeEventListener("mouseup", s.onUp, true)
			if (s.hadDragging && this._map && this._map.dragging) {
				this._map.dragging.enable()
			}
		},

		_startCircleCenter: function (latlng) {
			this._drawCircleCenter = latlng
			if (this._drawCircle) this._drawCircle.remove()
			this._drawCircle = L.circle(latlng, {
				radius: 1,
				color: "#00d4ff",
				fillColor: "#00d4ff",
				fillOpacity: 0.14,
				weight: 3,
				dashArray: "6,4",
				interactive: false
			}).addTo(this._map)
			this._drawState = "circle_radius"
			this._emitLiveCirclePreview(latlng, 1)
			this._emitDrawState()
		},

		_finishCircleDrawing: function (edgeLatLng) {
			this._cleanupCircleDrawSession()
			if (this._drawCircle) {
				this._drawCircle.remove()
				this._drawCircle = null
			}
			this._removeDrawCursor()
			this._map.getContainer().style.cursor = ""
			this._setRedrawButtonState(false)

			const center = this._drawCircleCenter || edgeLatLng
			const dist = Math.hypot(edgeLatLng.lng - center.lng, edgeLatLng.lat - center.lat)
			const r = Math.max(1, Math.round(dist * 4) / 4)

			this._drawState = null
			this._drawCircleCenter = null
			this._emitDrawState()

			this.circle = new L.DraggableCircle(
				center,
				L.extend({ owner: this, radius: r }, circleOpts)
			)
			this.circle.addTo(this._map)
			this._tileHighlight.addTo(this._map)
			this._circleData = { center, radiusTiles: r }
		},

		_handleNewCircle: function (savedPrev) {
			if (this._drawState === "circle_center" || this._drawState === "circle_radius") {
				this._cancelDrawing()
				return
			}
			this._cancelDrawing()

			this._prevShapeBeforeDraw =
				savedPrev !== undefined ? savedPrev : this._capturePrevShapeForCancel()
			this._hadSelectionBeforeDraw = Boolean(this._prevShapeBeforeDraw)
			if (this.circle) {
				this._circleData = this.circle.getCircleData()
				this.circle.remove()
				this.circle = null
			}
			if (this._tileHighlight._map) this._tileHighlight.remove()
			this._clearSelection()
			this._drawState = "circle_center"
			this._drawCircleCenter = null
			this._map._hidePositionRect = true
			const container = this._map.getContainer()
			container.style.cursor = "crosshair"
			this._setRedrawButtonState(true)

			const hadDragging = Boolean(this._map.dragging && this._map.dragging.enabled())
			if (hadDragging) this._map.dragging.disable()

			const snap = (ll) => L.latLng(Math.round(ll.lat), Math.round(ll.lng))
			let downX = 0
			let downY = 0
			let draggingCircle = false

			const onDown = (e) => {
				if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return
				if (e.target && e.target.closest && e.target.closest(".leaflet-control")) return
				e.preventDefault()
				e.stopPropagation()
				const ll = snap(this._map.mouseEventToLatLng(e))
				if (this._drawState === "circle_center") {
					downX = e.clientX
					downY = e.clientY
					draggingCircle = true
					this._startCircleCenter(ll)
				} else if (this._drawState === "circle_radius") {
					draggingCircle = false
					this._finishCircleDrawing(ll)
				}
			}

			const onMove = (e) => {
				if (this._drawState !== "circle_center" && this._drawState !== "circle_radius") return
				const rect = container.getBoundingClientRect()
				if (
					!draggingCircle &&
					(e.clientX < rect.left ||
						e.clientX > rect.right ||
						e.clientY < rect.top ||
						e.clientY > rect.bottom)
				) {
					return
				}
				const ll = snap(this._map.mouseEventToLatLng(e))
				this._createDrawCursor(ll)
				if (this._drawState === "circle_radius" && this._drawCircle && this._drawCircleCenter) {
					const dist = Math.hypot(ll.lng - this._drawCircleCenter.lng, ll.lat - this._drawCircleCenter.lat)
					const r = Math.max(0.5, Math.round(dist * 4) / 4)
					this._drawCircle.setRadius(r)
					this._emitLiveCirclePreview(this._drawCircleCenter, r)
				}
			}

			const onUp = (e) => {
				if (!draggingCircle || e.button !== 0) return
				draggingCircle = false
				if (
					this._drawState === "circle_radius" &&
					Math.hypot(e.clientX - downX, e.clientY - downY) >= 4
				) {
					const ll = snap(this._map.mouseEventToLatLng(e))
					this._finishCircleDrawing(ll)
				}
			}

			this._circleDrawSession = { container, hadDragging, onDown, onMove, onUp }
			container.addEventListener("mousedown", onDown, true)
			window.addEventListener("mousemove", onMove, true)
			window.addEventListener("mouseup", onUp, true)
			this._emitDrawState()
		},

		_finishBoxDrawing: function (corner2) {
			this._cleanupBoxDrawSession()
			if (this._drawMapMove) this._map.off("mousemove", this._drawMapMove)
			if (this._drawMapClick) this._map.off("click", this._drawMapClick)
			if (this._drawRect) {
				this._drawRect.remove()
				this._drawRect = null
			}
			this._removeDrawCursor()
			this._map.getContainer().style.cursor = ""
			this._setRedrawButtonState(false)

			const c1 = this._drawCorner1 || corner2
			let minLat = Math.min(c1.lat, corner2.lat)
			let maxLat = Math.max(c1.lat, corner2.lat)
			let minLng = Math.min(c1.lng, corner2.lng)
			let maxLng = Math.max(c1.lng, corner2.lng)
			if (maxLat === minLat) maxLat += 1
			if (maxLng === minLng) maxLng += 1
			const bounds = L.latLngBounds([
				[minLat, minLng],
				[maxLat, maxLng]
			])

			this._drawState = null
			this._drawCorner1 = null
			this._emitDrawState()

			this.rect.setBounds(bounds)
			this.rect.addTo(this._map)
		},

		_capturePrevShapeForCancel: function () {
			if (this._mode === "box" && this.rect && this.rect._map) {
				return { mode: "box", bounds: this.rect.getBounds() }
			}
			if (this._mode === "poly" && this.poly && this.poly._map) {
				return { mode: "poly", latlngs: this.poly.getVertexLatLngs() }
			}
			if (this._mode === "circle" && this.circle && this.circle._map) {
				return { mode: "circle", data: this.circle.getCircleData() }
			}
			return null
		},

		_startPolyDrawingAt: function (firstLatLng, from3D) {
			if (this._drawState) {
				this._prevShapeBeforeDraw = null
				this._cancelDrawing()
			}
			const savedPrev = this._capturePrevShapeForCancel()
			if (this._mode !== "poly") this._switchMode("poly", true)
			if (!this._expanded) {
				this._skipExpandShape = true
				this.expand()
			}
			this._handleNewPoly(savedPrev)
			if (firstLatLng) {
				this._addPolyVertex(firstLatLng, Boolean(from3D))
			}
		},

		_handleNewBox: function (savedPrev) {
			if (this._drawState === "box_first" || this._drawState === "box_second") {
				this._cancelDrawing()
				return
			}
			this._cancelDrawing()

			this._prevShapeBeforeDraw =
				savedPrev !== undefined ? savedPrev : this._capturePrevShapeForCancel()
			this._hadSelectionBeforeDraw = Boolean(this._prevShapeBeforeDraw)
			this._prevBoxBounds =
				this._prevShapeBeforeDraw && this._prevShapeBeforeDraw.mode === "box"
					? this._prevShapeBeforeDraw.bounds
					: null
			if (this.rect._map) this.rect.remove()
			this._clearSelection()
			this._drawState = "box_first"
			this._drawCorner1 = null
			this._map._hidePositionRect = true
			const container = this._map.getContainer()
			container.style.cursor = "crosshair"
			this._setRedrawButtonState(true)

			// Disable 2D map dragging while drawing a box so click-and-drag draws instead of panning
			const hadDragging = Boolean(this._map.dragging && this._map.dragging.enabled())
			if (hadDragging) this._map.dragging.disable()

			const snap = (ll) => L.latLng(Math.round(ll.lat), Math.round(ll.lng))
			let downX = 0
			let downY = 0
			let draggingBox = false

			const onDown = (e) => {
				if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return
				if (e.target && e.target.closest && e.target.closest(".leaflet-control")) return
				e.preventDefault()
				e.stopPropagation()
				const ll = snap(this._map.mouseEventToLatLng(e))
				if (this._drawState === "box_first") {
					downX = e.clientX
					downY = e.clientY
					draggingBox = true
					this._startBoxCorner1(ll)
				} else if (this._drawState === "box_second") {
					draggingBox = false
					this._finishBoxDrawing(ll)
				}
			}

			const onMove = (e) => {
				if (this._drawState !== "box_first" && this._drawState !== "box_second") return
				const rect = container.getBoundingClientRect()
				if (
					!draggingBox &&
					(e.clientX < rect.left ||
						e.clientX > rect.right ||
						e.clientY < rect.top ||
						e.clientY > rect.bottom)
				) {
					return
				}
				const ll = snap(this._map.mouseEventToLatLng(e))
				this._createDrawCursor(ll)
				if (this._drawState === "box_second" && this._drawRect && this._drawCorner1) {
					this._drawRect.setBounds(L.latLngBounds([this._drawCorner1, ll]))
					this._emitLiveBoxPreview(this._drawCorner1, ll)
				}
			}

			const onUp = (e) => {
				if (!draggingBox || e.button !== 0) return
				draggingBox = false
				if (this._drawState === "box_second" && Math.hypot(e.clientX - downX, e.clientY - downY) >= 4) {
					const ll = snap(this._map.mouseEventToLatLng(e))
					this._finishBoxDrawing(ll)
				}
			}

			this._boxDrawSession = { container, hadDragging, onDown, onMove, onUp }
			container.addEventListener("mousedown", onDown, true)
			window.addEventListener("mousemove", onMove, true)
			window.addEventListener("mouseup", onUp, true)
			this._emitDrawState()
		},

		_handleNewPoly: function (savedPrev) {
			if (this._drawState === "poly_first" || this._drawState === "poly_drawing") {
				this._cancelDrawing()
				return
			}
			this._cancelDrawing()

			this._prevShapeBeforeDraw =
				savedPrev !== undefined ? savedPrev : this._capturePrevShapeForCancel()
			this._hadSelectionBeforeDraw = Boolean(this._prevShapeBeforeDraw)
			if (this.poly) {
				this._polyLatlngs = this.poly.getVertexLatLngs()
				this.poly.remove()
				this.poly = null
			}
			if (this.circle) {
				this._circleData = this.circle.getCircleData()
				this.circle.remove()
				this.circle = null
			}
			if (this._tileHighlight._map) this._tileHighlight.remove()
			this._clearSelection()
			this._drawState = "poly_first"
			this._map._hidePositionRect = true
			this._drawPoints = []
			this._drawHoverLatLng = null
			this._map.getContainer().style.cursor = "crosshair"
			this._setRedrawButtonState(true)

			this._previewLine = L.polyline([], {
				color: "#00d4ff",
				weight: 2,
				dashArray: "6,4",
				bubblingMouseEvents: false
			}).addTo(this._map)

			this._closeIndicator = null

			this._drawMapClick = this._onDrawMapClick.bind(this)
			this._drawMapMove = this._onDrawMapMove.bind(this)
			this._drawMapDblClick = this._onDrawMapDblClick.bind(this)
			this._map.on("click", this._drawMapClick)
			this._map.on("mousemove", this._drawMapMove)
			this._map.on("dblclick", this._drawMapDblClick)
			this._emitDrawState()
		},

		_addPolyVertex: function (latlng, from3D) {
			if (this._drawState === "poly_first") {
				this._drawPoints.push(latlng)
				this._drawState = "poly_drawing"
				this._updateCloseIndicator()
				if (this._previewLine) {
					this._previewLine.setLatLngs(this._drawPoints)
				}
				this._emitLivePolyPreview(this._drawPoints, this._drawHoverLatLng)
				this._emitDrawState()
				return
			}
			if (this._drawState === "poly_drawing") {
				if (this._drawPoints.length >= 3) {
					const first = this._drawPoints[0]
					if (from3D) {
						if (Math.hypot(first.lng - latlng.lng, first.lat - latlng.lat) <= 1.5) {
							this._finishPolyDrawing()
							return
						}
					} else {
						let startPt = this._map.latLngToLayerPoint(first)
						let clickPt = this._map.latLngToLayerPoint(latlng)
						if (startPt.distanceTo(clickPt) <= 10) {
							this._finishPolyDrawing()
							return
						}
					}
				}
				// Ignore duplicate consecutive vertices (e.g. from double-click)
				const prev = this._drawPoints[this._drawPoints.length - 1]
				if (prev && prev.lat === latlng.lat && prev.lng === latlng.lng) return
				this._drawPoints.push(latlng)
				this._updateCloseIndicator()
				if (this._previewLine) {
					const pts = this._drawHoverLatLng
						? this._drawPoints.concat([this._drawHoverLatLng])
						: this._drawPoints
					this._previewLine.setLatLngs(pts)
				}
				this._emitLivePolyPreview(this._drawPoints, this._drawHoverLatLng)
				this._emitDrawState()
			}
		},

		_undoLastPolyVertex: function () {
			if (!this._drawPoints || this._drawPoints.length === 0) return
			this._drawPoints.pop()
			if (this._drawPoints.length === 0) {
				this._drawState = "poly_first"
			}
			this._updateCloseIndicator()
			if (this._previewLine) {
				const pts = this._drawHoverLatLng
					? this._drawPoints.concat([this._drawHoverLatLng])
					: this._drawPoints
				this._previewLine.setLatLngs(pts)
			}
			this._emitLivePolyPreview(this._drawPoints, this._drawHoverLatLng)
			this._emitDrawState()
		},

		_onDrawMapDblClick: function (e) {
			if (this._drawState === "poly_drawing" && this._drawPoints.length >= 3) {
				L.DomEvent.stopPropagation(e)
				L.DomEvent.preventDefault(e)
				this._finishPolyDrawing()
			}
		},

		_onDrawMapClick: function (e) {
			if (this._ignoreNextDrawMapClick) {
				this._ignoreNextDrawMapClick = false
				return
			}
			let latlng = L.latLng(Math.round(e.latlng.lat), Math.round(e.latlng.lng))
			if (this._drawState === "poly_first" || this._drawState === "poly_drawing") {
				this._addPolyVertex(latlng, false)
			}
		},

		_onDrawMapMove: function (e) {
			let latlng = L.latLng(Math.round(e.latlng.lat), Math.round(e.latlng.lng))
			this._drawHoverLatLng = latlng
			this._createDrawCursor(latlng)

			if (this._drawState === "poly_first" || this._drawState === "poly_drawing") {
				let pts = this._drawPoints.concat([latlng])
				if (this._previewLine) {
					this._previewLine.setLatLngs(pts)
				}
				this._emitLivePolyPreview(this._drawPoints, latlng)
			}
		},

		_onAreaDraw3D: function (e) {
			const ev = e && e.payload ? e.payload : e
			if (!ev || !this._drawState) return
			if (ev.type === "cancel") {
				this._cancelDrawing()
				return
			}
			if (ev.type === "poly-finish") {
				if (this._drawState === "poly_drawing" && this._drawPoints.length >= 3) {
					this._finishPolyDrawing()
				}
				return
			}
			if (ev.type === "poly-undo") {
				if (this._drawState === "poly_drawing" || this._drawState === "poly_first") {
					this._undoLastPolyVertex()
				}
				return
			}
			if (typeof ev.gx !== "number" || typeof ev.gy !== "number") return
			const latlng = L.latLng(Math.round(ev.gy), Math.round(ev.gx))

			if (ev.type === "hover") {
				this._drawHoverLatLng = latlng
				this._createDrawCursor(latlng)
				if (this._drawState === "box_second" && this._drawRect && this._drawCorner1) {
					this._drawRect.setBounds(L.latLngBounds([this._drawCorner1, latlng]))
					this._emitLiveBoxPreview(this._drawCorner1, latlng)
				} else if (
					this._drawState === "circle_radius" &&
					this._drawCircle &&
					this._drawCircleCenter
				) {
					const dist = Math.hypot(
						latlng.lng - this._drawCircleCenter.lng,
						latlng.lat - this._drawCircleCenter.lat
					)
					const r = Math.max(0.5, Math.round(dist * 4) / 4)
					this._drawCircle.setRadius(r)
					this._emitLiveCirclePreview(this._drawCircleCenter, r)
				} else if (this._drawState === "poly_first" || this._drawState === "poly_drawing") {
					if (this._previewLine) {
						this._previewLine.setLatLngs(this._drawPoints.concat([latlng]))
					}
					this._emitLivePolyPreview(this._drawPoints, latlng)
				}
			} else if (ev.type === "box-start" && this._drawState === "box_first") {
				this._startBoxCorner1(latlng)
			} else if (ev.type === "box-end" && this._drawState === "box_second") {
				this._finishBoxDrawing(latlng)
			} else if (ev.type === "circle-start" && this._drawState === "circle_center") {
				this._startCircleCenter(latlng)
			} else if (ev.type === "circle-end" && this._drawState === "circle_radius") {
				this._finishCircleDrawing(latlng)
			} else if (
				ev.type === "poly-vertex" &&
				(this._drawState === "poly_first" || this._drawState === "poly_drawing")
			) {
				this._addPolyVertex(latlng, true)
			}
		},

		_clearPreview3dBox: function () {
			if (this._preview3dBox) {
				this._preview3dBox.remove()
				this._preview3dBox = null
			}
		},

		_onAreaCommand3D: function (e) {
			const cmd = e && e.cmd ? e.cmd : e
			if (!cmd || !this._map) return
			if (cmd.type === "preview-box" && cmd.bounds) {
				const b = cmd.bounds
				const bounds = L.latLngBounds([
					[Math.round(Math.min(b.minY, b.maxY)), Math.round(Math.min(b.minX, b.maxX))],
					[Math.round(Math.max(b.minY, b.maxY)), Math.round(Math.max(b.minX, b.maxX))]
				])
				if (!this._preview3dBox) {
					this._preview3dBox = L.rectangle(bounds, {
						color: "#00d4ff",
						fillColor: "#00d4ff",
						fillOpacity: 0.16,
						weight: 2.5,
						dashArray: "6,4",
						interactive: false
					}).addTo(this._map)
				} else {
					this._preview3dBox.setBounds(bounds)
				}
				return
			}
			if (cmd.type === "preview-clear") {
				this._clearPreview3dBox()
				return
			}
			this._clearPreview3dBox()
			if (cmd.type === "start-box") {
				const savedPrev = this._capturePrevShapeForCancel()
				if (this._mode !== "box") this._switchMode("box", true)
				if (!this._expanded) {
					this._skipExpandShape = true
					this.expand()
				}
				this._handleNewBox(savedPrev)
				return
			}
			if (cmd.type === "start-poly") {
				const firstLl =
					Array.isArray(cmd.firstVertex) && cmd.firstVertex.length >= 2
						? L.latLng(Math.round(cmd.firstVertex[1]), Math.round(cmd.firstVertex[0]))
						: null
				this._startPolyDrawingAt(firstLl, true)
				return
			}
			if (cmd.type === "start-circle") {
				const savedPrev = this._capturePrevShapeForCancel()
				if (this._mode !== "circle") this._switchMode("circle", true)
				if (!this._expanded) {
					this._skipExpandShape = true
					this.expand()
				}
				this._handleNewCircle(savedPrev)
				return
			}
			if (cmd.type === "clear") {
				if (this._expanded) {
					this.collapse()
				} else {
					this._cancelDrawing()
					if (this.rect._map) this.rect.remove()
					if (this.poly) {
						this.poly.remove()
						this.poly = null
					}
					if (this.circle) {
						this.circle.remove()
						this.circle = null
					}
					if (this._tileHighlight._map) this._tileHighlight.remove()
					this._clearSelection()
				}
				return
			}
			if (cmd.type === "set-box" && cmd.bounds) {
				const b = cmd.bounds
				const minY = snapQuarterTile(Math.min(b.minY, b.maxY))
				let maxY = snapQuarterTile(Math.max(b.minY, b.maxY))
				const minX = snapQuarterTile(Math.min(b.minX, b.maxX))
				let maxX = snapQuarterTile(Math.max(b.minX, b.maxX))
				if (maxY === minY) maxY += 0.25
				if (maxX === minX) maxX += 0.25
				const bounds = L.latLngBounds([
					[minY, minX],
					[maxY, maxX]
				])
				if (this._drawState) {
					this._prevShapeBeforeDraw = null
					this._hadSelectionBeforeDraw = false
					this._cancelDrawing()
				}
				if (this._mode !== "box") this._switchMode("box", true)
				if (!this._expanded) {
					this._pendingExpandBounds = bounds
					this.expand()
				} else {
					this.rect.setBounds(bounds)
					if (!this.rect._map) this.rect.addTo(this._map)
					this.updateBox(bounds)
				}
				return
			}
			if (cmd.type === "set-poly" && Array.isArray(cmd.vertices) && cmd.vertices.length >= 3) {
				const latlngs = cmd.vertices.map((v) =>
					L.latLng(snapQuarterTile(v[1]), snapQuarterTile(v[0]))
				)
				if (this._drawState) {
					this._prevShapeBeforeDraw = null
					this._hadSelectionBeforeDraw = false
					this._cancelDrawing()
				}
				if (this._mode !== "poly") this._switchMode("poly", true)
				this._polyLatlngs = latlngs
				if (!this._expanded) {
					this.expand()
				} else if (this.poly && this.poly._map) {
					this.poly.setVertices(latlngs)
					this.updatePoly()
				} else {
					this.poly = new L.DraggablePolygon(latlngs, L.extend({ owner: this }, polyOpts))
					this.poly.addTo(this._map)
					this._tileHighlight.addTo(this._map)
				}
				return
			}
			if (
				cmd.type === "set-circle" &&
				Array.isArray(cmd.center) &&
				cmd.center.length >= 2 &&
				typeof cmd.radiusTiles === "number"
			) {
				const center = L.latLng(snapQuarterTile(cmd.center[1]), snapQuarterTile(cmd.center[0]))
				const r = Math.max(0.25, snapQuarterTile(cmd.radiusTiles))
				if (this._drawState) {
					this._prevShapeBeforeDraw = null
					this._hadSelectionBeforeDraw = false
					this._cancelDrawing()
				}
				if (this._mode !== "circle") this._switchMode("circle", true)
				this._circleData = { center, radiusTiles: r }
				if (!this._expanded) {
					this.expand()
				} else if (this.circle && this.circle._map) {
					this.circle.setCircle(center, r)
					this.updateCircle()
				} else {
					this.circle = new L.DraggableCircle(
						center,
						L.extend({ owner: this, radius: r }, circleOpts)
					)
					this.circle.addTo(this._map)
					this._tileHighlight.addTo(this._map)
				}
			}
		},

		_updateCloseIndicator: function () {
			if (this._closeIndicator) {
				this._closeIndicator.remove()
				this._closeIndicator = null
			}
			if (this._drawPoints.length >= 3) {
				this._closeIndicator = L.circleMarker(this._drawPoints[0], {
					radius: 8,
					color: "#00d4ff",
					fillColor: "#00d4ff",
					fillOpacity: 0.3,
					weight: 2,
					bubblingMouseEvents: false
				}).addTo(this._map)
			}
		},

		_finishPolyDrawing: function () {
			if (this._drawMapClick) this._map.off("click", this._drawMapClick)
			if (this._drawMapMove) this._map.off("mousemove", this._drawMapMove)
			if (this._drawMapDblClick) this._map.off("dblclick", this._drawMapDblClick)
			if (this._previewLine) {
				this._previewLine.remove()
				this._previewLine = null
			}
			if (this._closeIndicator) {
				this._closeIndicator.remove()
				this._closeIndicator = null
			}
			this._removeDrawCursor()
			this._map.getContainer().style.cursor = ""
			this._setRedrawButtonState(false)

			const finalPts = this._drawPoints.slice()
			this._drawPoints = []
			this._drawHoverLatLng = null
			this._drawState = null
			this._emitDrawState()

			this.poly = new L.DraggablePolygon(finalPts, L.extend({ owner: this }, polyOpts))
			this.poly.addTo(this._map)
			this._tileHighlight.addTo(this._map)
			this._polyLatlngs = finalPts
		},

		_cancelDrawing: function () {
			if (!this._drawState) return
			const prevState = this._drawState
			this._drawState = null

			this._cleanupBoxDrawSession()
			this._cleanupCircleDrawSession()
			if (this._drawMapClick) this._map.off("click", this._drawMapClick)
			if (this._drawMapMove) this._map.off("mousemove", this._drawMapMove)
			if (this._drawMapDblClick) this._map.off("dblclick", this._drawMapDblClick)
			this._removeDrawCursor()
			this._map.getContainer().style.cursor = ""

			if (this._drawRect) {
				this._drawRect.remove()
				this._drawRect = null
			}
			if (this._drawCircle) {
				this._drawCircle.remove()
				this._drawCircle = null
			}
			if (this._previewLine) {
				this._previewLine.remove()
				this._previewLine = null
			}
			if (this._closeIndicator) {
				this._closeIndicator.remove()
				this._closeIndicator = null
			}

			// Restore previous shape (Box, Polygon, or Circle) if one existed before starting draw, else close cleanly
			const prevShape = this._prevShapeBeforeDraw
			this._prevShapeBeforeDraw = null
			this._hadSelectionBeforeDraw = false
			this._prevBoxBounds = null
			this._setRedrawButtonState(false)

			if (prevShape && prevShape.mode === "box" && prevShape.bounds) {
				if (this._mode !== "box") this._switchMode("box", true)
				this.rect.setBounds(prevShape.bounds)
				this.rect.addTo(this._map)
			} else if (
				prevShape &&
				prevShape.mode === "poly" &&
				prevShape.latlngs &&
				prevShape.latlngs.length >= 3
			) {
				if (this._mode !== "poly") this._switchMode("poly", true)
				this._polyLatlngs = prevShape.latlngs
				this.poly = new L.DraggablePolygon(prevShape.latlngs, L.extend({ owner: this }, polyOpts))
				this.poly.addTo(this._map)
				this._tileHighlight.addTo(this._map)
			} else if (prevShape && prevShape.mode === "circle" && prevShape.data) {
				if (this._mode !== "circle") this._switchMode("circle", true)
				this._circleData = prevShape.data
				this.circle = new L.DraggableCircle(
					prevShape.data.center,
					L.extend({ owner: this, radius: prevShape.data.radiusTiles }, circleOpts)
				)
				this.circle.addTo(this._map)
				this._tileHighlight.addTo(this._map)
			} else if (this._expanded) {
				this._clearSelection()
				L.Control.Display.prototype.collapse.call(this)
				this._map._clickCopyDisabled = false
			}

			this._drawPoints = []
			this._drawCorner1 = null
			this._drawCircleCenter = null
			this._drawHoverLatLng = null
			this._emitDrawState()
		},

		expand: function () {
			this._map._clickCopyDisabled = true
			const skipShape = this._skipExpandShape
			this._skipExpandShape = false
			this._syncModeUi()

			if (!skipShape) {
				if (this._mode === "box") {
					let bounds = this._pendingExpandBounds || this._defaultBoxBounds()
					this._pendingExpandBounds = null
					this.rect.setBounds(bounds)
					this.rect.addTo(this._map)
				} else if (this._mode === "poly") {
					let latlngs = this._polyLatlngs || this._defaultPentagon()
					this.poly = new L.DraggablePolygon(latlngs, L.extend({ owner: this }, polyOpts))
					this.poly.addTo(this._map)
					this._tileHighlight.addTo(this._map)
				} else if (this._mode === "circle") {
					let data = this._circleData || this._defaultCircle()
					this.circle = new L.DraggableCircle(
						data.center,
						L.extend({ owner: this, radius: data.radiusTiles }, circleOpts)
					)
					this.circle.addTo(this._map)
					this._tileHighlight.addTo(this._map)
				}
			}

			return L.Control.Display.prototype.expand.call(this)
		},

		_onGotoBox: function (e) {
			let bounds
			if (e.osrsTiles) {
				let t = e.osrsTiles
				bounds = L.latLngBounds([
					[t.y1, t.x1],
					[t.y2 + 1, t.x2 + 1]
				])
			} else {
				let gc = e.gameCoords
				let xOffset = this._getXOffset()
				let nw = gameToMap(gc.x1 - xOffset, gc.y1)
				let se = gameToMap(gc.x2 - xOffset, gc.y2)
				bounds = L.latLngBounds([nw, se])
			}

			if (this._mode !== "box") this._switchMode("box")
			this._cancelDrawing()
			if (!this._expanded) this.expand()

			this.rect.setBounds(bounds)
			if (!this.rect._map) this.rect.addTo(this._map)
			this.updateBox(bounds)
		},

		collapse: function () {
			this._map._clickCopyDisabled = false
			this._clearPreview3dBox()
			this._cancelDrawing()

			if (this.rect._map) {
				this.rect.remove()
			}
			if (this.poly) {
				this._polyLatlngs = this.poly.getVertexLatLngs()
				this.poly.remove()
				this.poly = null
			}
			if (this.circle) {
				this._circleData = this.circle.getCircleData()
				this.circle.remove()
				this.circle = null
			}
			if (this._tileHighlight._map) this._tileHighlight.remove()

			this._clearSelection()

			return L.Control.Display.prototype.collapse.call(this)
		}
	})

	L.control.display.rect = function (options) {
		return new L.Control.Display.Rect(options)
	}
})

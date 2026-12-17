"use strict"

import "../leaflet.js"
import "../layers.js"
import "../plugins/leaflet.fullscreen.js"
import "../plugins/leaflet.mapSelector.js"
import "../plugins/leaflet.zoom.js"
import "../plugins/leaflet.plane.js"
import "../plugins/leaflet.position.js"
import "../plugins/leaflet.displays.js"
import "../plugins/leaflet.urllayers.js"
import "../plugins/leaflet.objectIcons.js"
import "../plugins/leaflet.rect.js"
import "../plugins/leaflet.clickcopy.js"
import "../plugins/leaflet.graph.js"
import "../plugins/leaflet.maplabels.js"
import "../plugins/leaflet.locationSearch.js"

// Bulk tiles and game data live on the CDN bucket so the app shell stays tiny.
// Pass ?data=local on localhost to preview locally generated tiles and walker graphs.
const CDN_BASE = "https://map-data.orkascripts.com/"
const useLocalData = new URLSearchParams(location.search).get("data") === "local"
const TILES_BASE = useLocalData ? "" : CDN_BASE
const DATA_BASE = CDN_BASE

// The game cache the tiles were made from. It is part of every tile URL, so a browser
// that kept the old tiles asks for the new ones after the map data is refreshed.
const mapData = await fetch(`${TILES_BASE}tiles/version.json`)
	.then((response) => (response.ok ? response.json() : {}))
	.catch(() => ({}))
const tileStamp = mapData.cache ? `?v=${mapData.cache}` : ""

void (function (global) {
	let runescape_map = (global.runescape_map = L.gameMap("map", {
		maxBounds: [
			[-1000, -1000],
			[12800 + 1000, 12800 + 1000]
		],
		maxBoundsViscosity: 0.5,
		customZoomControl: true,
		fullscreenControl: false,
		planeControl: true,
		messageBox: true,
		initialMapId: -1,
		plane: 0,
		x: 3200,
		y: 3200,
		minPlane: 0,
		maxPlane: 3,
		minZoom: -4,
		maxZoom: 8,
		doubleClickZoom: false,
		showMapBorder: true,
		enableUrlLocation: true,
		attributionControl: false
	}))

	L.control.display
		.npcs({
			folder: `${DATA_BASE}data_osrs`,
			show3d: true
		})
		.addTo(runescape_map)

	L.control.display
		.objects({
			folder: `${DATA_BASE}data_osrs`,
			show3d: true,
			displayLayer: L.objects.osrs
		})
		.addTo(runescape_map)

	let rectControl = L.control.display.rect()
	rectControl.addTo(runescape_map)
	rectControl.map1400.addEventListener("click", () => {
		rectControl.map1400.select()
		navigator.clipboard.writeText(rectControl.map1400.value).then(
			() => runescape_map.addMessage(`Copied to clipboard: ${rectControl.map1400.value}`),
			() => console.error("Cannot copy text to clipboard")
		)
	})
	rectControl.map2000.addEventListener("click", () => {
		rectControl.map2000.select()
		navigator.clipboard.writeText(rectControl.map2000.value).then(
			() => runescape_map.addMessage(`Copied to clipboard: ${rectControl.map2000.value}`),
			() => console.error("Cannot copy text to clipboard")
		)
	})

	L.control.locationSearch({ dataUrl: `${DATA_BASE}data_osrs/location_names.json` }).addTo(runescape_map)

	L.control.position().addTo(runescape_map)
	L.control.fullscreen().addTo(runescape_map)

	L.Control.Credits = L.Control.extend({
		options: { position: "bottomleft" },
		onAdd: function () {
			let container = L.DomUtil.create("div", "leaflet-control-credits")
			container.innerHTML = "Credits to Torwent"
			if (mapData.cache) container.title = `Map data: game cache ${mapData.cache}`
			L.DomEvent.disableClickPropagation(container)
			return container
		}
	})
	L.control.credits = function (opts) {
		return new L.Control.Credits(opts)
	}
	L.control.credits().addTo(runescape_map)

	L.tileLayer
		.main(`${TILES_BASE}tiles/map/{zoom}/{plane}/{x}-{y}.png${tileStamp}`, {
			minZoom: -4,
			maxNativeZoom: 4,
			maxZoom: 8
		})
		.addTo(runescape_map)
		.bringToBack()

	let objectTiles = L.tileLayer.main(`${DATA_BASE}layers-osrs/locations/{zoom}/{plane}_{x}_{y}.png`, {
		minZoom: -4,
		maxNativeZoom: 2,
		maxZoom: 8
	})

	// Pins for interactable objects. They render only inside the active area
	// selection (the top-left "MAP" rect card, box or poly), fetched per visible
	// region on demand. Painted tiles + pins share this one toggle.
	let objectPins = L.objectIcons({
		folder: `${DATA_BASE}data_osrs`,
		shardPath: `${DATA_BASE}data_osrs/object_pins`
	})

	let objects = L.layerGroup([objectTiles, objectPins])

	// The walkable space of the game: white can be walked on, black cannot, grey is an
	// object and red is a door. It is laid over the map and only darkens it. The look
	// is set here and not in a stylesheet, so it never depends on a cached one.
	let collision = L.tileLayer.main(`${TILES_BASE}tiles/collision/{zoom}/{plane}/{x}-{y}.png${tileStamp}`, {
		minZoom: -4,
		maxNativeZoom: 2,
		maxZoom: 8,
		opacity: 0.65,
		errorTileUrl: "layers/alpha_pixel.png"
	})
	collision.on("add", () => {
		let style = collision.getContainer().style
		style.mixBlendMode = "multiply"
		style.imageRendering = "pixelated"
	})

	let grid = L.grid({
		bounds: [
			[0, 0],
			[12800, 6400]
		]
	})

	let npcs = L.dynamicIcons({
		dataPath: `${DATA_BASE}data_osrs/NPCList_OSRS.json`,
		minZoom: 2,
		markerClass: "huechange"
	})

	let graph = L.waspWebGraph({
		dataPath: `${DATA_BASE}data_osrs/waspweb-graph.json`,
		v2GraphPath: `${TILES_BASE}data_osrs/graphs`,
		queryStamp: tileStamp
	})

	L.control
		.layerToggles([
			{
				name: "objects",
				layer: objects,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1L2 5v8l7 4 7-4V5z"/><path d="M2 5l7 4m0 0l7-4M9 9v8"/></svg>'
			},
			{
				name: "npcs",
				layer: npcs,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="5" r="3"/><path d="M3 17c0-3.3 2.7-6 6-6s6 2.7 6 6"/></svg>'
			},
			{
				name: "grid",
				layer: grid,
				default: true,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="1" x2="6" y2="17"/><line x1="12" y1="1" x2="12" y2="17"/><line x1="1" y1="6" x2="17" y2="6"/><line x1="1" y1="12" x2="17" y2="12"/></svg>'
			},
			{
				name: "collision",
				layer: collision,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="14" height="14"/><line x1="2" y1="7" x2="16" y2="7"/><line x1="2" y1="12" x2="16" y2="12"/><line x1="9" y1="2" x2="9" y2="7"/><line x1="6" y1="7" x2="6" y2="12"/><line x1="12" y1="7" x2="12" y2="12"/><line x1="9" y1="12" x2="9" y2="16"/></svg>'
			},
			{
				name: "WaspWeb Graph",
				layer: graph,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="4" x2="14" y2="4"/><line x1="14" y1="4" x2="9" y2="14"/><line x1="9" y1="14" x2="4" y2="4"/><circle cx="4" cy="4" r="2" fill="currentColor"/><circle cx="14" cy="4" r="2" fill="currentColor"/><circle cx="9" cy="14" r="2" fill="currentColor"/></svg>'
			}
		])
		.addTo(runescape_map)
})(this || window)

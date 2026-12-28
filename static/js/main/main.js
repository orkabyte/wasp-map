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
import "../plugins/leaflet.transports.js"
import "../plugins/leaflet.maplabels.js"
import "../plugins/leaflet.locationSearch.js"
import "../plugins/leaflet.sync3d.js"

// Bulk tiles and game data live on the CDN bucket so the app shell stays tiny.
// On non-production dev servers with local tiles present, default to same-origin data
// automatically (pass ?data=cdn to force CDN, or ?data=local explicitly).
const CDN_BASE = "https://map-data.orkascripts.com/"
const dataParam = new URLSearchParams(location.search).get("data")
const isProdHost = location.hostname === "map.orkascripts.com"

let useLocalData = dataParam === "local"
let mapData = {}

if (!useLocalData && dataParam !== "cdn" && !isProdHost) {
	const localVersion = await fetch("tiles/version.json")
		.then((response) => (response.ok ? response.json() : null))
		.catch(() => null)
	if (localVersion) {
		useLocalData = true
		mapData = localVersion
	}
}

const TILES_BASE = useLocalData ? "" : CDN_BASE
const DATA_BASE = useLocalData ? "" : CDN_BASE

// The game cache the tiles were made from. It is part of every tile URL, so a browser
// that kept the old tiles asks for the new ones after the map data is refreshed.
if (!mapData.cache) {
	mapData = await fetch(`${TILES_BASE}tiles/version.json`)
		.then((response) => (response.ok ? response.json() : {}))
		.catch(() => ({}))
}
const tileStamp = mapData.cache ? `?v=${mapData.cache}` : ""

void (function (global) {
	let runescape_map = (global.runescape_map = L.gameMap("map", {
		maxBounds: [
			[-1000, -1000],
			[12800 + 1000, 12800 + 1000]
		],
		maxBoundsViscosity: 0.5,
		customZoomControl: { position: "bottomcenter" },
		fullscreenControl: false,
		planeControl: true,
		messageBox: true,
		initialMapId: -1,
		plane: 0,
		x: 3222,
		y: 3218,
		zoom: 2,
		minPlane: 0,
		maxPlane: 3,
		minZoom: -4,
		maxZoom: 8,
		doubleClickZoom: false,
		fadeAnimation: false,
		showMapBorder: true,
		enableUrlLocation: true,
		attributionControl: false
	}))

	runescape_map._tilesBase = TILES_BASE
	runescape_map._tileStamp = tileStamp

	let npcControl = L.control.display
		.npcs({
			folder: `${DATA_BASE}data_osrs`,
			show3d: true
		})
		.addTo(runescape_map)

	let objControl = L.control.display
		.objects({
			folder: `${DATA_BASE}data_osrs`,
			show3d: true,
			displayLayer: L.objects.osrs
		})
		.addTo(runescape_map)

	let rectControl = L.control.display.rect()
	rectControl.addTo(runescape_map)

	let locSearchControl = L.control
		.locationSearch({ dataUrl: `${DATA_BASE}data_osrs/location_names.json` })
		.addTo(runescape_map)

	runescape_map._topLeftControls = [npcControl, objControl, rectControl, locSearchControl]

	L.control.position().addTo(runescape_map)
	runescape_map._fullscreenControl = L.control.fullscreen().addTo(runescape_map)

	L.tileLayer
		.main(`${TILES_BASE}tiles/map/{zoom}/{plane}/{x}-{y}.png${tileStamp}`, {
			minZoom: -4,
			maxNativeZoom: 4,
			maxZoom: 8
		})
		.addTo(runescape_map)
		.bringToBack()

	let objectTiles = L.tileLayer.main(
		`${CDN_BASE}layers-osrs/locations/{zoom}/{plane}_{x}_{y}.png`,
		{
			minZoom: -4,
			maxNativeZoom: 2,
			maxZoom: 8
		}
	)

	// Pins for interactable objects. They render only inside the active area
	// selection (the top-left "MAP" rect card, box or poly), fetched per visible
	// region on demand. Painted tiles + pins share this one toggle.
	let objectPins = L.objectIcons({
		folder: `${DATA_BASE}data_osrs`,
		shardPath: `${DATA_BASE}data_osrs/object_pins`,
		queryStamp: tileStamp
	})

	let objects = L.layerGroup([objectTiles, objectPins])

	// The walkable space of the game: white can be walked on, black cannot, grey is an
	// object and red is a door. It is laid over the map and only darkens it. The look
	// is set here and not in a stylesheet, so it never depends on a cached one.
	let collision = L.tileLayer.main(
		`${TILES_BASE}tiles/collision/{zoom}/{plane}/{x}-{y}.png${tileStamp}`,
		{
			minZoom: -4,
			maxNativeZoom: 2,
			maxZoom: 8,
			opacity: 0.65,
			errorTileUrl: "layers/alpha_pixel.png"
		}
	)
	runescape_map._collisionLayer = collision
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

	let transports = L.transportsLayer({
		dataPath: `${DATA_BASE}data_osrs/transports.json`,
		fallbackPath: "data_osrs/transports.json"
	})

	L.control
		.layerToggles([
			{
				name: "objects",
				scope: "2d",
				layer: objects,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1L2 5v8l7 4 7-4V5z"/><path d="M2 5l7 4m0 0l7-4M9 9v8"/></svg>'
			},
			{
				name: "npcs",
				scope: "2d",
				layer: npcs,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="5" r="3"/><path d="M3 17c0-3.3 2.7-6 6-6s6 2.7 6 6"/></svg>'
			},
			{
				name: "grid",
				scope: "2d",
				layer: grid,
				default: true,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="6" y1="1" x2="6" y2="17"/><line x1="12" y1="1" x2="12" y2="17"/><line x1="1" y1="6" x2="17" y2="6"/><line x1="1" y1="12" x2="17" y2="12"/></svg>'
			},
			{
				name: "collision",
				scope: "shared",
				syncKey: "collision",
				layer: collision,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="14" height="14"/><line x1="2" y1="7" x2="16" y2="7"/><line x1="2" y1="12" x2="16" y2="12"/><line x1="9" y1="2" x2="9" y2="7"/><line x1="6" y1="7" x2="6" y2="12"/><line x1="12" y1="7" x2="12" y2="12"/><line x1="9" y1="12" x2="9" y2="16"/></svg>'
			},
			{
				name: "WaspWeb Graph",
				scope: "shared",
				syncKey: "walker",
				layer: graph,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="4" x2="14" y2="4"/><line x1="14" y1="4" x2="9" y2="14"/><line x1="9" y1="14" x2="4" y2="4"/><circle cx="4" cy="4" r="2" fill="currentColor"/><circle cx="14" cy="4" r="2" fill="currentColor"/><circle cx="9" cy="14" r="2" fill="currentColor"/></svg>'
			},
			{
				name: "Transports",
				scope: "shared",
				syncKey: "transports",
				layer: transports,
				icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="9" r="6.5" stroke-dasharray="3 2"/><path d="M6.5 9h5m0 0L9.2 6.7M11.5 9L9.2 11.3"/></svg>'
			}
		])
		.addTo(runescape_map)

	const activeCacheId = mapData.cache ? String(mapData.cache) : "2807"
	L.control
		.sync3d({
			cacheId: activeCacheId,
			cacheLabel: mapData.cache ? String(mapData.cache) : "",
			tilesBase: TILES_BASE,
			dataBase: useLocalData ? "" : DATA_BASE,
			localCacheUrl: useLocalData ? `caches/${activeCacheId}` : null,
			tileStamp,
			sharedLayers: {
				collision,
				walker: graph,
				transports
			}
		})
		.addTo(runescape_map)
})(this || window)

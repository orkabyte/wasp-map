import "../leaflet.js"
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
	L.Map.addInitHook(function () {
		// Copy 2D coordinate via Ctrl+Click (Cmd+Click on macOS); handled in leaflet.rect.js when
		// paired with Ctrl+Drag box selection so plain clicks and Shift+Click 3D teleports never spam.
		this.on("click", (e) => {
			if (this._ctrlDragManaged) return
			if (!e.originalEvent || !(e.originalEvent.ctrlKey || e.originalEvent.metaKey)) return
			let x = Math.floor(e.latlng.lng)
			let y = Math.floor(e.latlng.lat)
			let ver = this.getSimbaVersion ? this.getSimbaVersion() : "1.4"
			let copystr
			if (ver === "osrs") {
				copystr = `${x}, ${y}, ${this._plane}`
			} else {
				let pt = this.tileToSimbaCoord
					? this.tileToSimbaCoord(x, y, this._plane)
					: { x: x * 4 - 4096 + 13056 * this._plane, y: 50430 - y * 4 }
				copystr = `[${pt.x}, ${pt.y}]`
			}
			navigator.clipboard.writeText(copystr).then(
				() => this.addMessage(`Copied to clipboard: ${copystr}`),
				() => console.error("Cannot copy text to clipboard")
			)
		})
	})
})

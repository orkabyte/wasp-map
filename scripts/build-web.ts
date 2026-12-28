// Copies only the lightweight frontend app shell from static/ into dist/ for static asset hosting.
// Bulk map tiles and game data are served from Cloudflare R2.
import { cp, mkdir, rm } from "node:fs/promises"
import { basename, join } from "node:path"
import { build3d } from "./build-3d.ts"

const ROOT = join(import.meta.dir, "..")
const STATIC = join(ROOT, "static")
const DIST = join(ROOT, "dist")

const ENTRIES = ["index.html", "_headers", "js", "css", "images", "layers", "sprites"]

const EXCLUDED_FILES = new Set([
	".eslintrc.js",
	"leaflet-src.js",
	"leaflet-src.js.map",
	"leaflet.js.map",
	"leaflet.era.js",
	"leaflet.navigator.js"
])

await build3d()

await rm(DIST, { recursive: true, force: true })
await mkdir(DIST, { recursive: true })

for (const entry of ENTRIES) {
	await cp(join(STATIC, entry), join(DIST, entry), {
		recursive: true,
		filter: (src) => !EXCLUDED_FILES.has(basename(src))
	})
}

console.log(`Built web shell in ${DIST} (${ENTRIES.join(", ")})`)

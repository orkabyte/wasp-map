// Copies only the lightweight frontend app shell from static/ into dist/ for static asset hosting.
// Bulk map tiles and game data are served from Cloudflare R2.
import { cp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..")
const STATIC = join(ROOT, "static")
const DIST = join(ROOT, "dist")

const ENTRIES = ["index.html", "js", "css", "images", "layers", "sprites"]

await rm(DIST, { recursive: true, force: true })
await mkdir(DIST, { recursive: true })

for (const entry of ENTRIES) {
	await cp(join(STATIC, entry), join(DIST, entry), { recursive: true })
}

console.log(`Built web shell in ${DIST} (${ENTRIES.join(", ")})`)

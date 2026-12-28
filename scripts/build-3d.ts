import { mkdir, readFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import type { BunPlugin } from "bun"

const INCLUDE_RE = /^\s*#include\s+"([^"]+)"\s*;?\s*$/gm

async function resolveGlslIncludes(filePath: string, seen = new Set<string>()): Promise<string> {
	const absPath = resolve(filePath)
	if (seen.has(absPath)) {
		throw new Error(`Circular GLSL #include detected: ${absPath}`)
	}
	seen.add(absPath)

	const source = await readFile(absPath, "utf8")
	const dir = dirname(absPath)
	const matches = Array.from(source.matchAll(INCLUDE_RE))
	if (matches.length === 0) return source

	let out = ""
	let cursor = 0
	for (const m of matches) {
		const index = m.index ?? 0
		out += source.slice(cursor, index)
		const includeTarget = resolve(dir, m[1])
		const included = await resolveGlslIncludes(includeTarget, new Set(seen))
		out += included
		cursor = index + m[0].length
	}
	out += source.slice(cursor)
	return out
}

const glslPlugin: BunPlugin = {
	name: "glsl-include-loader",
	setup(build) {
		build.onLoad({ filter: /\.glsl$/ }, async (args) => {
			const contents = await resolveGlslIncludes(args.path)
			return {
				contents,
				loader: "text"
			}
		})
	}
}

export async function build3d(): Promise<void> {
	const outDir = join(import.meta.dir, "..", "static", "js", "viewer3d")
	await mkdir(outDir, { recursive: true })

	const isProd = process.env.NODE_ENV === "production"

	const [mainResult, workerResult] = await Promise.all([
		Bun.build({
			entrypoints: [join(import.meta.dir, "..", "viewer3d", "index.ts")],
			outdir: outDir,
			target: "browser",
			format: "esm",
			splitting: true,
			minify: isProd,
			plugins: [glslPlugin]
		}),
		Bun.build({
			entrypoints: [join(import.meta.dir, "..", "viewer3d", "engine", "map-worker.ts")],
			outdir: outDir,
			target: "browser",
			format: "esm",
			splitting: false,
			minify: isProd
		})
	])

	if (!mainResult.success || !workerResult.success) {
		for (const log of [...mainResult.logs, ...workerResult.logs]) console.error(log)
		process.exit(1)
	}

	const allOutputs = [...mainResult.outputs, ...workerResult.outputs]
	const totalBytes = allOutputs.reduce((sum, o) => sum + o.size, 0)
	const kb = (totalBytes / 1024).toFixed(1)
	console.log(`Built 3D viewer bundle in ${outDir} (${allOutputs.length} files, ${kb} KB)`)
}

if (import.meta.main) {
	await build3d()
}

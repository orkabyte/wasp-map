import { describe, expect, test } from "bun:test"
import { mat4 } from "gl-matrix"
import {
	OverlayRenderer,
	convexHull2D,
	entityCoordToGameTile,
	entityCoordToWorldCenter,
	hoverCuboidCenter,
	projectCuboidsToScreenMask,
	projectWorldToScreen,
	rasterizePolygonsToMask,
	type Vec2
} from "./overlays"
import type { SimbaEntityDef } from "./simba/objectv2"

describe("overlays projection & convex hull", () => {
	test("convexHull2D computes minimal CCW hull and ignores interior points", () => {
		const pts: Vec2[] = [
			[0, 0],
			[10, 0],
			[10, 10],
			[0, 10],
			[5, 5],
			[3, 7],
			[5, 0],
			[0, 0]
		]
		const hull = convexHull2D(pts)
		expect(hull).toEqual([
			[0, 0],
			[10, 0],
			[10, 10],
			[0, 10]
		])
	})

	test("projectWorldToScreen projects identity NDC into pixel center and rejects behind-camera points", () => {
		const ident = mat4.create() as Float32Array
		const center = projectWorldToScreen([0, 0, 0], ident, 800, 600)
		expect(center).toEqual([400, 300, 0])

		const topRight = projectWorldToScreen([1, 1, 0], ident, 800, 600)
		expect(topRight).toEqual([800, 0, 0])

		// Negative w rejects point behind camera
		const behindMat = new Float32Array(16)
		behindMat[0] = 1
		behindMat[5] = 1
		behindMat[10] = 1
		behindMat[15] = -1
		expect(projectWorldToScreen([0, 0, 0], behindMat, 800, 600)).toBeNull()
	})

	test("rasterizePolygonsToMask marks exact interior pixels of a rectangle", () => {
		const square: Vec2[] = [
			[2, 2],
			[6, 2],
			[6, 5],
			[2, 5]
		]
		const mask = rasterizePolygonsToMask([square], 10, 10)
		expect(mask.length).toBe(100)
		// Inside: x in [2..5], y in [2..4] => 4 * 3 = 12 pixels
		let count = 0
		for (let i = 0; i < mask.length; i++) count += mask[i]
		expect(count).toBe(12)
		expect(mask[2 * 10 + 2]).toBe(1)
		expect(mask[4 * 10 + 5]).toBe(1)
		expect(mask[1 * 10 + 2]).toBe(0)
		expect(mask[5 * 10 + 2]).toBe(0)
		expect(mask[2 * 10 + 6]).toBe(0)
	})

	test("projectCuboidsToScreenMask projects a world cuboid and produces non-empty hull & insideMask", () => {
		// Perspective camera looking from (3200, 5, 3210) at (3200, 1, 3217)
		const view = mat4.lookAt(mat4.create(), [3200, 5, 3210], [3200, 1, 3217], [0, 1, 0])
		const proj = mat4.perspective(mat4.create(), Math.PI / 3, 4 / 3, 0.1, 200)
		const vp = mat4.multiply(mat4.create(), proj, view) as Float32Array

		const mockViewer = {
			getCameraState: () => ({
				gx: 3200,
				gy: 3217,
				plane: 0,
				yaw: 0,
				pitch: -0.4,
				zoom: 50,
				fov: 60,
				viewProjMatrix: vp,
				width: 200,
				height: 150
			}),
			getTileHeight: () => 0
		}

		const def: SimbaEntityDef = {
			kind: "object",
			varName: "BankBooth",
			size: [1, 1, 2],
			coordinates: [[8704, 37562]], // tile (3200, 3217)
			rotations: [0],
			offset: [0, 0, 0],
			colors: [],
			upText: ["Bank booth"]
		}

		const res = projectCuboidsToScreenMask([def], mockViewer, null, false)
		expect(res.hulls.length).toBe(1)
		expect(res.hulls[0].length).toBeGreaterThanOrEqual(4)
		let insideCount = 0
		for (let i = 0; i < res.insideMask.length; i++) insideCount += res.insideMask[i]
		expect(insideCount).toBeGreaterThan(20)
		expect(insideCount).toBeLessThan(200 * 150)
	})

	test("entityCoordToGameTile decodes plane 0 and plane-offset Simba 1.4 coordinates", () => {
		expect(entityCoordToGameTile("object", 8704, 37562)).toEqual({ gx: 3200, gy: 3217, plane: 0 })
		expect(entityCoordToGameTile("object", 8704 + 13056, 37562)).toEqual({
			gx: 3200,
			gy: 3217,
			plane: 1
		})
	})

	test("hoverCuboidCenter centers footprints and swaps sizeX/sizeY on rotations 1 and 3", () => {
		expect(hoverCuboidCenter(3200, 3210, [1, 1, 2], 0)).toEqual([3200.5, 3210.5])
		expect(hoverCuboidCenter(3200, 3210, [2, 1, 2], 0)).toEqual([3201, 3210.5])
		expect(hoverCuboidCenter(3200, 3210, [2, 1, 2], 1)).toEqual([3200.5, 3211])
		expect(hoverCuboidCenter(3200, 3210, [2, 1, 2], 2)).toEqual([3201, 3210.5])
		expect(hoverCuboidCenter(3200, 3210, [2, 1, 2], 3)).toEqual([3200.5, 3211])
		expect(hoverCuboidCenter(3200, 3210, [2, 2, 2], 0)).toEqual([3201, 3211])
	})

	test("entityCoordToWorldCenter aligns Simba object and NPC dump coordinates with hoverCuboidCenter", () => {
		// 1x1 object at tile (3200, 3217) -> dump [8704, 37562]
		expect(entityCoordToWorldCenter("object", 8704, 37562)).toEqual({
			gx: 3200.5,
			gy: 3217.5,
			plane: 0
		})
		expect(hoverCuboidCenter(3200, 3217, [1, 1, 2], 0)).toEqual([3200.5, 3217.5])

		// 2x2 Tree #1276 at SW tile (3217, 3241) -> dump [8774, 37464]
		expect(entityCoordToWorldCenter("object", 8774, 37464)).toEqual({
			gx: 3218,
			gy: 3242,
			plane: 0
		})
		expect(hoverCuboidCenter(3217, 3241, [2, 2, 2.27], 0)).toEqual([3218, 3242])

		// 3x3 Oak tree at SW tile (3203, 3246) -> dump [8720, 37442]
		expect(entityCoordToWorldCenter("object", 8720, 37442)).toEqual({
			gx: 3204.5,
			gy: 3247.5,
			plane: 0
		})
		expect(hoverCuboidCenter(3203, 3246, [3, 3, 3.4], 0)).toEqual([3204.5, 3247.5])

		// 1x1 GE Clerk NPC #2151 at tile (3164, 3491) -> dump [8560, 36464]
		expect(entityCoordToWorldCenter("npc", 8560, 36464)).toEqual({
			gx: 3164.5,
			gy: 3491.5,
			plane: 0
		})
		expect(hoverCuboidCenter(3164, 3491, [1, 1, 1.57], 0)).toEqual([3164.5, 3491.5])
	})

	test("OverlayRenderer caches static buffers while updating hoverTile and hoverCuboid instantaneously", () => {
		let bufferUploads = 0
		let drawCalls = 0
		const mockGl = {
			VERTEX_SHADER: 1,
			FRAGMENT_SHADER: 2,
			COMPILE_STATUS: 3,
			LINK_STATUS: 4,
			ARRAY_BUFFER: 5,
			FLOAT: 6,
			STATIC_DRAW: 7,
			DYNAMIC_DRAW: 8,
			CULL_FACE: 9,
			DEPTH_TEST: 10,
			BLEND: 11,
			SRC_ALPHA: 12,
			ONE_MINUS_SRC_ALPHA: 13,
			LEQUAL: 14,
			TRIANGLES: 15,
			LINES: 16,
			createShader: () => ({}),
			shaderSource: () => {},
			compileShader: () => {},
			getShaderParameter: () => true,
			deleteShader: () => {},
			createProgram: () => ({}),
			attachShader: () => {},
			linkProgram: () => {},
			getProgramParameter: () => true,
			deleteProgram: () => {},
			getUniformLocation: () => ({}),
			createVertexArray: () => ({}),
			deleteVertexArray: () => {},
			bindVertexArray: () => {},
			createBuffer: () => ({}),
			deleteBuffer: () => {},
			bindBuffer: () => {},
			bufferData: () => {
				bufferUploads++
			},
			enableVertexAttribArray: () => {},
			vertexAttribPointer: () => {},
			isEnabled: () => false,
			enable: () => {},
			disable: () => {},
			blendFunc: () => {},
			depthFunc: () => {},
			depthMask: () => {},
			useProgram: () => {},
			uniformMatrix4fv: () => {},
			drawArrays: () => {
				drawCalls++
			}
		} as unknown as WebGL2RenderingContext

		const vp = mat4.create() as Float32Array
		const ctx = {
			gl: mockGl,
			viewProj: vp,
			width: 800,
			height: 600,
			camera: {
				gx: 3200,
				gy: 3217,
				plane: 0,
				yaw: 0,
				pitch: -0.4,
				zoom: 50,
				fov: 50,
				viewProjMatrix: vp,
				width: 800,
				height: 600
			}
		}

		const renderer = new OverlayRenderer()
		renderer.setCuboids([
			{
				kind: "object",
				varName: "BankBooth",
				size: [1, 1, 2],
				coordinates: [[8704, 37562]],
				rotations: [0],
				offset: [0, 0, 0],
				colors: [],
				upText: ["Bank booth"]
			}
		])

		// Frame 1: builds static + hover buffers once
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(1)
		expect(renderer.hoverBuildCount).toBe(1)
		const uploadsAfterFirst = bufferUploads
		expect(uploadsAfterFirst).toBeGreaterThan(0)
		expect(drawCalls).toBeGreaterThan(0)

		// Frame 2: zero rebuilds & zero GPU buffer uploads when state unchanged
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(1)
		expect(renderer.hoverBuildCount).toBe(1)
		expect(bufferUploads).toBe(uploadsAfterFirst)

		// Hover tile change: rebuilds ONLY hover buffer, static untouched
		renderer.setHoverTile({ gx: 3201, gy: 3218, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(1)
		expect(renderer.hoverBuildCount).toBe(2)

		// Duplicate setHoverTile is a no-op
		renderer.setHoverTile({ gx: 3201, gy: 3218, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.hoverBuildCount).toBe(2)

		// Hover cuboid update: rebuilds ONLY hover buffer, static untouched
		renderer.setHoverCuboid({
			kind: "npc",
			gx: 3202,
			gy: 3218,
			plane: 0,
			size: [1, 1, 1.8],
			rotation: 0
		})
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(1)
		expect(renderer.hoverBuildCount).toBe(3)

		// Toggling showCuboids rebuilds ONLY static buffer
		renderer.showCuboids = false
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(2)
		expect(renderer.hoverBuildCount).toBe(3)

		// Invalidate static marks both dirty for streamed map terrain updates
		renderer.invalidateStatic()
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(3)
		expect(renderer.hoverBuildCount).toBe(4)

		// Pinned tile & selected entity cuboid update dynamic buffer without touching static buffer
		renderer.setPinnedTile({ gx: 3205, gy: 3219, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(3)
		expect(renderer.hoverBuildCount).toBe(5)

		// Duplicate pinned tile is a no-op
		renderer.setPinnedTile({ gx: 3205, gy: 3219, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.hoverBuildCount).toBe(5)

		// Selected entity cuboid rebuilds dynamic buffer and deduplicates repeats
		const selCuboid = {
			kind: "object" as const,
			gx: 3206,
			gy: 3220,
			plane: 0,
			size: [1, 1, 2] as [number, number, number],
			rotation: 1
		}
		renderer.setSelectedEntityCuboid(selCuboid)
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(3)
		expect(renderer.hoverBuildCount).toBe(6)

		renderer.setSelectedEntityCuboid({ ...selCuboid })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.hoverBuildCount).toBe(6)

		renderer.setPinnedTile(null)
		renderer.setSelectedEntityCuboid(null)
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.hoverBuildCount).toBe(7)

		renderer.destroy()
	})

	test("hover and pinned tile markers render crisp perimeter ribbon quads with zero 1px LINES and deduplicate same tile", () => {
		const drawLog: { mode: number; count: number }[] = []
		const mockGl = {
			VERTEX_SHADER: 1,
			FRAGMENT_SHADER: 2,
			COMPILE_STATUS: 3,
			LINK_STATUS: 4,
			ARRAY_BUFFER: 5,
			FLOAT: 6,
			STATIC_DRAW: 7,
			DYNAMIC_DRAW: 8,
			CULL_FACE: 9,
			DEPTH_TEST: 10,
			BLEND: 11,
			SRC_ALPHA: 12,
			ONE_MINUS_SRC_ALPHA: 13,
			LEQUAL: 14,
			TRIANGLES: 15,
			LINES: 16,
			createShader: () => ({}),
			shaderSource: () => {},
			compileShader: () => {},
			getShaderParameter: () => true,
			deleteShader: () => {},
			createProgram: () => ({}),
			attachShader: () => {},
			linkProgram: () => {},
			getProgramParameter: () => true,
			getUniformLocation: () => ({}),
			createVertexArray: () => ({}),
			createBuffer: () => ({}),
			bindVertexArray: () => {},
			bindBuffer: () => {},
			enableVertexAttribArray: () => {},
			vertexAttribPointer: () => {},
			bufferData: () => {},
			isEnabled: () => false,
			enable: () => {},
			disable: () => {},
			blendFunc: () => {},
			depthFunc: () => {},
			depthMask: () => {},
			useProgram: () => {},
			uniformMatrix4fv: () => {},
			drawArrays: (mode: number, _first: number, count: number) => {
				drawLog.push({ mode, count })
			},
			deleteBuffer: () => {},
			deleteVertexArray: () => {},
			deleteProgram: () => {}
		} as unknown as WebGL2RenderingContext

		const ctx = {
			gl: mockGl,
			viewProj: new Float32Array(16),
			width: 800,
			height: 600,
			camera: {
				gx: 3222,
				gy: 3218,
				plane: 0,
				yaw: 0,
				pitch: 0,
				zoom: 50,
				fov: 50,
				viewProjMatrix: new Float32Array(16),
				width: 800,
				height: 600
			}
		}

		const renderer = new OverlayRenderer()

		// 1 tile marker = 1 fill quad + 4 border ribbon quads = 5 quads = 30 triangle vertices, 0 lines
		renderer.setPinnedTile({ gx: 3222, gy: 3218, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(drawLog).toEqual([{ mode: 15, count: 30 }])

		// Hovering the exact same pinned tile does not double-draw
		drawLog.length = 0
		renderer.setHoverTile({ gx: 3222, gy: 3218, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(drawLog).toEqual([{ mode: 15, count: 30 }])

		// Hovering a different tile draws both markers (60 triangle vertices, 0 lines)
		drawLog.length = 0
		renderer.setHoverTile({ gx: 3223, gy: 3218, plane: 0 })
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(drawLog).toEqual([{ mode: 15, count: 60 }])

		// NPC with live tracking keeps spawn marker + radius ring in static buffer and moves cuboid in dynamic hover buffer
		renderer.setPinnedTile(null)
		renderer.setHoverTile(null)
		renderer.setCuboids([
			{
				kind: "npc",
				varName: "Hans",
				size: [1, 1, 1.63],
				coordinates: [[8732, 37496]],
				rotations: [0],
				radius: 30,
				offset: [0, 0, 0],
				colors: [],
				upText: ["Hans"]
			}
		])
		renderer.setLiveNpcCuboids([
			{ coordIndex: 0, cx: 3207.5, cz: 3235.5, plane: 0, size: [1, 1, 1.63] }
		])
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		const staticCountBeforeMove = renderer.staticBuildCount
		const hoverCountBeforeMove = renderer.hoverBuildCount

		// Moving live NPC updates ONLY dynamic hover buffer, never static buffer
		renderer.setLiveNpcCuboids([
			{ coordIndex: 0, cx: 3208.5, cz: 3235.5, plane: 0, size: [1, 1, 1.63] }
		])
		renderer.render(
			ctx,
			() => 0,
			() => 0
		)
		expect(renderer.staticBuildCount).toBe(staticCountBeforeMove)
		expect(renderer.hoverBuildCount).toBe(hoverCountBeforeMove + 1)

		renderer.destroy()
	})
})

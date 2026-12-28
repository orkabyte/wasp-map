import type { OpenRS2BootstrapContext } from "../../../../cache/openrs2-adapter"
import type { BasTypeLoader } from "../../../rs/config/bastype/BasTypeLoader"
import type { ContourGroundInfo, LocModelLoader } from "../../../rs/config/loctype/LocModelLoader"
import type { LocType } from "../../../rs/config/loctype/LocType"
import type { NpcType } from "../../../rs/config/npctype/NpcType"
import type { VarManager } from "../../../rs/config/vartype/VarManager"
import { Scene } from "../../../rs/scene/Scene"
import { getIdFromTag } from "../../../rs/scene/entity/EntityTag"
import type { LocEntity } from "../../../rs/scene/entity/LocEntity"
import type { TextureLoader } from "../../../rs/texture/TextureLoader"
import type { AnimationFrames } from "../AnimationFrames"
import { type DrawRange, NULL_DRAW_RANGE, newDrawRange } from "../DrawRange"
import { ModelHashBuffer, getModelHash } from "../buffer/ModelHashBuffer"
import {
	type DrawCommand,
	type ModelFace,
	type ModelMergeGroup,
	SceneBuffer,
	type SceneModel,
	createModelInfoTextureData,
	getModelFaces,
	isModelFaceTransparent
} from "../buffer/SceneBuffer"
import type { LocAnimatedGroup } from "../loc/LocAnimatedGroup"
import type { SceneLocEntity } from "../loc/SceneLocEntity"
import { getSceneLocs, isLowDetail } from "../loc/SceneLocs"
import type { NpcData } from "../npc/NpcData"
import type { LocPlacement, NpcPlacement, SdMapData } from "./SdMapData"

function loadHeightMapTextureData(scene: Scene): Int16Array {
	const heightMapTextureData = new Int16Array(Scene.MAX_LEVELS * scene.sizeX * scene.sizeY)
	let dataIndex = 0
	for (let level = 0; level < scene.levels; level++) {
		for (let y = 0; y < scene.sizeY; y++) {
			for (let x = 0; x < scene.sizeX; x++) {
				heightMapTextureData[dataIndex++] =
					(-scene.tileHeights[level][x][y] / Scene.UNITS_TILE_HEIGHT_BASIS) | 0
			}
		}
	}
	return heightMapTextureData
}

function collectLocPlacements(
	ctx: OpenRS2BootstrapContext,
	scene: Scene,
	mapX: number,
	mapY: number,
	borderSize: number,
	maxLevel: number
): LocPlacement[] {
	const placements: LocPlacement[] = []
	const startX = borderSize
	const startY = borderSize
	const endX = borderSize + Scene.MAP_SQUARE_SIZE
	const endY = borderSize + Scene.MAP_SQUARE_SIZE
	const resolvedCache = new Map<number, number | undefined>()

	const resolveTransformedId = (id: number): number | undefined => {
		if (resolvedCache.has(id)) return resolvedCache.get(id)
		let resolved: number | undefined
		try {
			const locType = ctx.locTypeLoader.load(id)
			if (locType.transforms) {
				const transformed = locType.transform(ctx.varManager, ctx.locTypeLoader)
				if (transformed && transformed.id !== id) {
					resolved = transformed.id
				}
			}
		} catch {
			// Leave undefined if locType lookup fails
		}
		resolvedCache.set(id, resolved)
		return resolved
	}

	const pushPlacement = (
		id: number,
		flags: number,
		tileX: number,
		tileY: number,
		level: number
	) => {
		const resolvedId = resolveTransformedId(id)
		placements.push({
			id,
			...(resolvedId !== undefined ? { resolvedId } : {}),
			type: flags & 0x3f,
			rotation: (flags >> 6) & 0x3,
			tileX,
			tileY,
			level
		})
	}

	for (let level = 0; level <= maxLevel && level < scene.levels; level++) {
		for (let tileX = startX; tileX < endX; tileX++) {
			for (let tileY = startY; tileY < endY; tileY++) {
				const tile = scene.tiles[level][tileX][tileY]
				if (!tile) continue
				const gx = mapX * Scene.MAP_SQUARE_SIZE + (tileX - borderSize)
				const gy = mapY * Scene.MAP_SQUARE_SIZE + (tileY - borderSize)

				if (tile.floorDecoration) {
					pushPlacement(
						getIdFromTag(tile.floorDecoration.tag),
						tile.floorDecoration.flags,
						gx,
						gy,
						level
					)
				}
				if (tile.wall) {
					pushPlacement(getIdFromTag(tile.wall.tag), tile.wall.flags, gx, gy, level)
				}
				if (tile.wallDecoration) {
					pushPlacement(
						getIdFromTag(tile.wallDecoration.tag),
						tile.wallDecoration.flags,
						gx,
						gy,
						level
					)
				}
				for (const loc of tile.locs) {
					if (loc.startX !== tileX || loc.startY !== tileY) continue
					pushPlacement(getIdFromTag(loc.tag), loc.flags, gx, gy, level)
				}
			}
		}
	}
	return placements
}

function createModelGroups(
	modelGroupMap: Map<number, ModelMergeGroup>,
	sceneModels: SceneModel[],
	transparent: boolean
): void {
	for (const sceneModel of sceneModels) {
		const key =
			Number(transparent) |
			((sceneModel.lowDetail ? 1 : 0) << 1) |
			(sceneModel.level << 2) |
			(sceneModel.priority << 4)

		const group = modelGroupMap.get(key)
		if (group) {
			group.models.push(sceneModel)
		} else {
			modelGroupMap.set(key, {
				transparent,
				lowDetail: sceneModel.lowDetail,
				level: sceneModel.level,
				priority: sceneModel.priority,
				models: [sceneModel]
			})
		}
	}
}

function addSceneModels(
	modelHashBuf: ModelHashBuffer,
	textureLoader: TextureLoader,
	sceneBuf: SceneBuffer,
	sceneModels: SceneModel[],
	minimizeDrawCalls: boolean
): void {
	const groupedModels = new Map<number, SceneModel[]>()
	for (const sceneModel of sceneModels) {
		const model = sceneModel.model
		const hash = getModelHash(modelHashBuf, model)
		const locs = groupedModels.get(hash)
		if (locs) {
			locs.push(sceneModel)
		} else {
			groupedModels.set(hash, [sceneModel])
		}
	}

	const modelGroupMap = new Map<number, ModelMergeGroup>()
	for (const models of groupedModels.values()) {
		const model = models[0].model
		const faces = getModelFaces(model)

		const opaqueFaces: ModelFace[] = []
		const transparentFaces: ModelFace[] = []
		for (const face of faces) {
			if (isModelFaceTransparent(textureLoader, face)) {
				transparentFaces.push(face)
			} else {
				opaqueFaces.push(face)
			}
		}

		const mergeModels: SceneModel[] = []
		const instancedModels: SceneModel[] = []
		const lodModels: SceneModel[] = []
		for (const sceneModel of models) {
			if (sceneModel.forceMerge) {
				mergeModels.push(sceneModel)
			} else {
				instancedModels.push(sceneModel)
				if (!sceneModel.lowDetail) {
					lodModels.push(sceneModel)
				}
			}
		}

		createModelGroups(modelGroupMap, mergeModels, false)
		if (transparentFaces.length > 0) {
			createModelGroups(modelGroupMap, mergeModels, true)
		}

		const instanceCount = instancedModels.length
		const mergeOpaque =
			instanceCount === 1 || instanceCount * opaqueFaces.length < 100 || minimizeDrawCalls
		const mergeTransparent =
			instanceCount === 1 || instanceCount * transparentFaces.length < 100 || minimizeDrawCalls

		if (mergeOpaque) {
			createModelGroups(modelGroupMap, instancedModels, false)
		} else if (opaqueFaces.length > 0) {
			const indexOffset = sceneBuf.indexByteOffset()
			sceneBuf.addModel(model, opaqueFaces)
			const elementCount = (sceneBuf.indexByteOffset() - indexOffset) / 4

			const drawCommand: DrawCommand = {
				offset: indexOffset,
				elements: elementCount,
				instances: models
			}
			sceneBuf.drawCommands.push(drawCommand)
			sceneBuf.drawCommandsInteract.push(drawCommand)
			if (lodModels.length > 0) {
				const drawCommandLod: DrawCommand = {
					offset: indexOffset,
					elements: elementCount,
					instances: lodModels
				}
				sceneBuf.drawCommandsLod.push(drawCommandLod)
				sceneBuf.drawCommandsInteractLod.push(drawCommandLod)
			}
		}

		if (mergeTransparent && transparentFaces.length > 0) {
			createModelGroups(modelGroupMap, instancedModels, true)
		} else if (transparentFaces.length > 0) {
			const indexOffset = sceneBuf.indexByteOffset()
			sceneBuf.addModel(model, transparentFaces)
			const elementCount = (sceneBuf.indexByteOffset() - indexOffset) / 4

			const drawCommand: DrawCommand = {
				offset: indexOffset,
				elements: elementCount,
				instances: models
			}
			sceneBuf.drawCommandsAlpha.push(drawCommand)
			sceneBuf.drawCommandsInteractAlpha.push(drawCommand)
			if (lodModels.length > 0) {
				const drawCommandLod: DrawCommand = {
					offset: indexOffset,
					elements: elementCount,
					instances: lodModels
				}
				sceneBuf.drawCommandsLodAlpha.push(drawCommandLod)
				sceneBuf.drawCommandsInteractLodAlpha.push(drawCommandLod)
			}
		}
	}

	for (const group of modelGroupMap.values()) {
		sceneBuf.addModelGroup(group)
	}
}

function addLocAnimationFrames(
	locModelLoader: LocModelLoader,
	sceneBuf: SceneBuffer,
	entity: LocEntity,
	locType: LocType
): AnimationFrames | undefined {
	try {
		const seqType = locModelLoader.seqTypeLoader.load(entity.seqId)
		let frameCount: number
		if (seqType.isSkeletalSeq()) {
			frameCount = seqType.getSkeletalDuration()
		} else {
			if (!seqType.frameIds) return undefined
			frameCount = seqType.frameIds.length
		}
		if (frameCount === 0) return undefined

		const frames = new Array<DrawRange>(frameCount)
		const framesAlpha = new Array<DrawRange>(frameCount)
		let alphaFrameCount = 0
		for (let i = 0; i < frameCount; i++) {
			const model = locModelLoader.getModelAnimated(
				locType,
				entity.type,
				entity.rotation,
				entity.seqId,
				i
			)
			if (model) {
				frames[i] = sceneBuf.addModelAnimFrame(model, false)
				framesAlpha[i] = sceneBuf.addModelAnimFrame(model, true)
				if (framesAlpha[i][1] > 0) alphaFrameCount++
			} else {
				frames[i] = NULL_DRAW_RANGE
				framesAlpha[i] = NULL_DRAW_RANGE
			}
		}

		return {
			frames,
			framesAlpha: alphaFrameCount > 0 ? framesAlpha : undefined
		}
	} catch {
		return undefined
	}
}

function addLocEntities(
	centerLocHeightWithSize: boolean,
	locModelLoader: LocModelLoader,
	varManager: VarManager,
	scene: Scene,
	sceneModels: SceneModel[],
	sceneBuf: SceneBuffer,
	locEntities: SceneLocEntity[]
): Iterable<LocAnimatedGroup> {
	const locAnimatedGroupMap = new Map<number, LocAnimatedGroup>()

	for (const sceneLocEntity of locEntities) {
		const entity = sceneLocEntity.entity
		const { id, type, rotation, tileX, tileY, level } = entity

		let locType = locModelLoader.locTypeLoader.load(id)
		let sizeX = locType.sizeX
		let sizeY = locType.sizeY
		if (rotation === 1 || rotation === 3) {
			sizeX = locType.sizeY
			sizeY = locType.sizeX
		}

		if (locType.transforms) {
			const transformed = locType.transform(varManager, locModelLoader.locTypeLoader)
			if (!transformed) continue
			locType = transformed
		}

		let startX = (sizeX >> 1) + tileX
		let endX = ((sizeX + 1) >> 1) + tileX
		let startY = (sizeY >> 1) + tileY
		let endY = ((sizeY + 1) >> 1) + tileY

		if (!centerLocHeightWithSize) {
			startX = tileX
			endX = tileX + 1
			startY = tileY
			endY = tileY + 1
		}

		const heightMap = scene.tileHeights[level]
		const heightMapAbove = level < scene.levels - 1 ? scene.tileHeights[level + 1] : undefined

		const centerHeight =
			(heightMap[endX][endY] +
				heightMap[startX][endY] +
				heightMap[startX][startY] +
				heightMap[endX][startY]) >>
			2
		const entityX = (tileX << 7) + (sizeX << 6)
		const entityZ = (tileY << 7) + (sizeY << 6)

		const contourGroundInfo: ContourGroundInfo = {
			type: locType.contourGroundType,
			param: locType.contourGroundParam,
			heightMap,
			heightMapAbove,
			entityX,
			entityY: centerHeight,
			entityZ
		}
		const lowDetail = isLowDetail(scene, level, tileX, tileY, locType, type)

		let animated = false
		if (entity.seqId !== -1) {
			const key = rotation + (type << 3) + (locType.id << 10)
			const group = locAnimatedGroupMap.get(key)
			if (group) {
				group.locs.push({ ...sceneLocEntity, lowDetail, interactId: locType.id })
				animated = true
			} else {
				const anim = addLocAnimationFrames(locModelLoader, sceneBuf, entity, locType)
				if (anim) {
					locAnimatedGroupMap.set(key, {
						anim,
						locs: [{ ...sceneLocEntity, lowDetail, interactId: locType.id }]
					})
					animated = true
				}
			}
		}

		if (!animated) {
			const model = locModelLoader.getModelAnimated(
				locType,
				type,
				rotation,
				-1,
				-1,
				contourGroundInfo
			)
			if (!model) continue
			sceneModels.push({
				...sceneLocEntity,
				model,
				sceneHeight: centerHeight,
				lowDetail,
				forceMerge: locType.contourGroundType > 1,
				interactId: locType.id
			})
		}
	}

	return locAnimatedGroupMap.values()
}

export interface NpcSpawnPoint {
	id: number
	tileX: number
	tileY: number
	level: number
}

export interface BuildMapSquareOptions {
	mapX: number
	mapY: number
	maxLevel: number
	smoothTerrain: boolean
	minimizeDrawCalls: boolean
	loadedTextureIds: Set<number>
	npcSpawns?: NpcSpawnPoint[]
}

function buildNpcAnimationFrames(
	ctx: OpenRS2BootstrapContext,
	sceneBuf: SceneBuffer,
	npcType: NpcType,
	seqId: number
): AnimationFrames | undefined {
	try {
		const seqType = ctx.seqTypeLoader.load(seqId)
		if (!seqType) return undefined
		let frameCount: number
		if (seqType.isSkeletalSeq()) {
			frameCount = seqType.getSkeletalDuration()
		} else {
			if (!seqType.frameIds) return undefined
			frameCount = seqType.frameIds.length
		}
		if (frameCount <= 0) return undefined

		const frames = new Array<DrawRange>(frameCount)
		const framesAlpha = new Array<DrawRange>(frameCount)
		let validFrameCount = 0
		let alphaFrameCount = 0
		for (let i = 0; i < frameCount; i++) {
			let model
			try {
				model = ctx.npcModelLoader.getModel(npcType, seqId, i)
			} catch {
				model = undefined
			}
			if (model && model.faceCount > 0) {
				frames[i] = sceneBuf.addModelAnimFrame(model, false)
				framesAlpha[i] = sceneBuf.addModelAnimFrame(model, true)
				if (frames[i][1] > 0 || framesAlpha[i][1] > 0) validFrameCount++
				if (framesAlpha[i][1] > 0) alphaFrameCount++
			} else {
				frames[i] = NULL_DRAW_RANGE
				framesAlpha[i] = NULL_DRAW_RANGE
			}
		}

		if (validFrameCount === 0) return undefined
		return {
			frames,
			framesAlpha: alphaFrameCount > 0 ? framesAlpha : undefined
		}
	} catch {
		return undefined
	}
}

function buildStaticNpcAnimationFrames(
	ctx: OpenRS2BootstrapContext,
	sceneBuf: SceneBuffer,
	npcType: NpcType
): AnimationFrames | undefined {
	try {
		const model = ctx.npcModelLoader.getModel(npcType, -1, -1)
		if (!model || model.faceCount === 0) return undefined
		const opaque = sceneBuf.addModelAnimFrame(model, false)
		const alpha = sceneBuf.addModelAnimFrame(model, true)
		if (opaque[1] === 0 && alpha[1] === 0) return undefined
		return {
			frames: [opaque],
			framesAlpha: alpha[1] > 0 ? [alpha] : undefined
		}
	} catch {
		return undefined
	}
}

function addAnimatedNpcs(
	ctx: OpenRS2BootstrapContext,
	scene: Scene,
	mapX: number,
	mapY: number,
	maxLevel: number,
	sceneBuf: SceneBuffer,
	npcSpawns: NpcSpawnPoint[] | undefined
): { npcs: NpcData[]; placements: NpcPlacement[] } {
	if (!npcSpawns || npcSpawns.length === 0) {
		return { npcs: [], placements: [] }
	}
	const npcs: NpcData[] = []
	const placements: NpcPlacement[] = []
	const animCache = new Map<string, AnimationFrames | undefined>()
	const mapBaseX = mapX * Scene.MAP_SQUARE_SIZE
	const mapBaseY = mapY * Scene.MAP_SQUARE_SIZE

	const getAnimFrames = (npcType: NpcType, seqId: number): AnimationFrames | undefined => {
		const key = `${npcType.id}:${seqId}`
		if (animCache.has(key)) return animCache.get(key)
		const anim = buildNpcAnimationFrames(ctx, sceneBuf, npcType, seqId)
		animCache.set(key, anim)
		return anim
	}

	const getStaticAnimFrames = (npcType: NpcType): AnimationFrames | undefined => {
		const key = `${npcType.id}:-1`
		if (animCache.has(key)) return animCache.get(key)
		const anim = buildStaticNpcAnimationFrames(ctx, sceneBuf, npcType)
		animCache.set(key, anim)
		return anim
	}

	for (const spawn of npcSpawns) {
		const level = spawn.level
		if (level < 0 || level > maxLevel || level >= scene.levels) continue

		const localX = spawn.tileX - mapBaseX
		const localY = spawn.tileY - mapBaseY
		if (
			localX < 0 ||
			localX >= Scene.MAP_SQUARE_SIZE ||
			localY < 0 ||
			localY >= Scene.MAP_SQUARE_SIZE
		) {
			continue
		}

		try {
			const baseNpcType = ctx.npcTypeLoader.load(spawn.id)
			let npcType = baseNpcType
			if (npcType.transforms) {
				let transformed = npcType.transform(ctx.varManager, ctx.npcTypeLoader)
				if (!transformed) {
					const fallbackId = npcType.transforms.find((t) => t >= 0 && t !== npcType.id)
					if (fallbackId !== undefined) {
						const candidate = ctx.npcTypeLoader.load(fallbackId)
						// Skip Deadman Mode safe-zone guards (level 1337) that are hidden on normal worlds
						if (candidate && candidate.combatLevel !== 1337) {
							transformed = candidate
						}
					}
				}
				if (!transformed) continue
				npcType = transformed
			}

			const { idleSeqId, walkSeqId } = resolveNpcSeqIds(npcType, baseNpcType, ctx.basTypeLoader)

			let idleAnim = idleSeqId !== -1 ? getAnimFrames(npcType, idleSeqId) : undefined
			if (!idleAnim) {
				idleAnim = getStaticAnimFrames(npcType)
			}
			if (!idleAnim) continue

			let walkAnim: AnimationFrames | undefined = idleAnim
			if (walkSeqId !== -1 && walkSeqId !== idleSeqId) {
				walkAnim = getAnimFrames(npcType, walkSeqId) ?? idleAnim
			}

			npcs.push({
				id: npcType.id,
				tileX: localX,
				tileY: localY,
				level,
				idleAnim,
				walkAnim,
				idleSeqId,
				walkSeqId
			})

			placements.push({
				id: npcType.id,
				tileX: spawn.tileX,
				tileY: spawn.tileY,
				level,
				size: Math.max(1, npcType.size | 0)
			})
		} catch {
			// Skip NPCs with missing/corrupt definitions or models
		}
	}

	return { npcs, placements }
}

export interface SeqIdNpcLike {
	idleSeqId: number
	walkSeqId: number
	getIdleSeqId: (basTypeLoader: BasTypeLoader) => number
	getWalkSeqId: (basTypeLoader: BasTypeLoader) => number
}

/**
 * Resolves idle/walk animation sequence IDs for an NPC, falling back to its
 * pre-transform base definition when the transformed child leaves seq IDs unset (`-1`).
 */
export function resolveNpcSeqIds(
	npcType: SeqIdNpcLike,
	baseNpcType: SeqIdNpcLike | null,
	basTypeLoader: BasTypeLoader
): { idleSeqId: number; walkSeqId: number } {
	const readSeqs = (def: SeqIdNpcLike) => {
		try {
			return {
				idle: def.getIdleSeqId(basTypeLoader),
				walk: def.getWalkSeqId(basTypeLoader)
			}
		} catch {
			return { idle: def.idleSeqId, walk: def.walkSeqId }
		}
	}

	const primary = readSeqs(npcType)
	let idleSeqId = primary.idle
	let walkSeqId = primary.walk

	if ((idleSeqId === -1 || walkSeqId === -1) && baseNpcType && baseNpcType !== npcType) {
		const fallback = readSeqs(baseNpcType)
		if (idleSeqId === -1) idleSeqId = fallback.idle
		if (walkSeqId === -1) walkSeqId = fallback.walk
	}

	return { idleSeqId, walkSeqId }
}

export class SdMapBuilder {
	private readonly modelHashBuf = new ModelHashBuffer(5000)

	build(ctx: OpenRS2BootstrapContext, opts: BuildMapSquareOptions): SdMapData {
		const { mapX, mapY, maxLevel, smoothTerrain, minimizeDrawCalls, loadedTextureIds, npcSpawns } =
			opts
		const { locTypeLoader, textureLoader, locModelLoader, varManager, sceneBuilder } = ctx

		let textureIds = textureLoader.getTextureIds().filter((id) => textureLoader.isSd(id))
		textureIds = textureIds.slice(0, 2047)
		const textureIdIndexMap = new Map<number, number>()
		for (let i = 0; i < textureIds.length; i++) {
			textureIdIndexMap.set(textureIds[i], i)
		}

		const borderSize = 6
		const baseX = mapX * Scene.MAP_SQUARE_SIZE - borderSize
		const baseY = mapY * Scene.MAP_SQUARE_SIZE - borderSize
		const mapSize = Scene.MAP_SQUARE_SIZE + borderSize * 2

		const scene = sceneBuilder.buildScene(baseX, baseY, mapSize, mapSize, smoothTerrain)

		const sceneBuf = new SceneBuffer(textureLoader, textureIdIndexMap, 100000)
		sceneBuf.addTerrain(scene, borderSize, maxLevel)

		const sceneLocs = getSceneLocs(locTypeLoader, scene, borderSize, maxLevel)
		const sceneModels = sceneLocs.locs

		const locAnimatedGroups = addLocEntities(
			sceneBuilder.centerLocHeightWithSize,
			locModelLoader,
			varManager,
			scene,
			sceneModels,
			sceneBuf,
			sceneLocs.locEntities
		)

		addSceneModels(this.modelHashBuf, textureLoader, sceneBuf, sceneModels, minimizeDrawCalls)

		const locsAnimated = sceneBuf.addLocAnimatedGroups(locAnimatedGroups)
		const { npcs, placements: npcPlacements } = addAnimatedNpcs(
			ctx,
			scene,
			mapX,
			mapY,
			maxLevel,
			sceneBuf,
			npcSpawns
		)
		const locPlacements = collectLocPlacements(ctx, scene, mapX, mapY, borderSize, maxLevel)

		const toRanges = (cmds: DrawCommand[]) =>
			cmds.map((cmd) => newDrawRange(cmd.offset, cmd.elements, cmd.instances.length))

		const loadedTextures = new Map<number, Int32Array>()
		for (const textureId of sceneBuf.usedTextureIds) {
			if (!loadedTextureIds.has(textureId)) {
				try {
					const pixels = textureLoader.getPixelsArgb(textureId, 128, true, 1.0)
					loadedTextures.set(textureId, pixels)
				} catch {
					// Ignore missing texture sprite
				}
			}
		}

		return {
			mapX,
			mapY,
			cacheName: ctx.cacheInfo.name,
			maxLevel,
			loadObjs: false,
			loadNpcs: true,
			smoothTerrain,
			borderSize,
			tileRenderFlags: scene.tileRenderFlags,
			collisionDatas: scene.collisionMaps.map((m) => ({
				sizeX: m.sizeX,
				sizeY: m.sizeY,
				flags: m.flags
			})),
			locPlacements,
			npcPlacements,
			vertices: sceneBuf.vertexBuf.byteArray(),
			indices: new Int32Array(sceneBuf.indices),
			modelTextureData: createModelInfoTextureData(sceneBuf.drawCommands),
			modelTextureDataAlpha: createModelInfoTextureData(sceneBuf.drawCommandsAlpha),
			modelTextureDataLod: createModelInfoTextureData(sceneBuf.drawCommandsLod),
			modelTextureDataLodAlpha: createModelInfoTextureData(sceneBuf.drawCommandsLodAlpha),
			modelTextureDataInteract: createModelInfoTextureData(sceneBuf.drawCommandsInteract),
			modelTextureDataInteractAlpha: createModelInfoTextureData(sceneBuf.drawCommandsInteractAlpha),
			modelTextureDataInteractLod: createModelInfoTextureData(sceneBuf.drawCommandsInteractLod),
			modelTextureDataInteractLodAlpha: createModelInfoTextureData(
				sceneBuf.drawCommandsInteractLodAlpha
			),
			heightMapTextureData: loadHeightMapTextureData(scene),
			drawRanges: toRanges(sceneBuf.drawCommands),
			drawRangesAlpha: toRanges(sceneBuf.drawCommandsAlpha),
			drawRangesLod: toRanges(sceneBuf.drawCommandsLod),
			drawRangesLodAlpha: toRanges(sceneBuf.drawCommandsLodAlpha),
			drawRangesInteract: toRanges(sceneBuf.drawCommandsInteract),
			drawRangesInteractAlpha: toRanges(sceneBuf.drawCommandsInteractAlpha),
			drawRangesInteractLod: toRanges(sceneBuf.drawCommandsInteractLod),
			drawRangesInteractLodAlpha: toRanges(sceneBuf.drawCommandsInteractLodAlpha),
			locsAnimated,
			npcs,
			loadedTextures
		}
	}
}

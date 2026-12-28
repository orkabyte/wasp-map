// Simba 1.4 (SRL-T RSTranslator: Scope = [16, 19, 66, 196], MapWidth = 51 * 256 = 13056)
export const PLANE_X_OFFSET = 13056
export const WALKER_ORIGIN_X = 4096
export const WALKER_ORIGIN_Y = 50428 // Raw north-edge Y origin (used by SRL-T npcs1400 dumps)
export const OBJECT_ORIGIN_Y = 50430 // Normalized tile-center Y origin (RSTranslator.Normalize & objects1400)

// Simba 2.0 (WaspLib-2000 RSTranslator: Scope = [0, 19, 99, 196], MapWidth = 100 * 256 = 25600)
export const SIMBA2_PLANE_X_OFFSET = 25600
export const SIMBA2_ORIGIN_X = 0
export const SIMBA2_ORIGIN_Y = 50430

/**
 * Converts an OSRS game tile `(gx, gy, plane)` to a normalized Simba 1.4 (`SRL-T`) global walker
 * coordinate matching `RSTranslator.Normalize(RSCoordinate2Coordinate(tile))` and the 2D map.
 */
export function gameTileToWalker1400(gx: number, gy: number, plane = 0) {
	return {
		x: Math.round(gx * 4 - WALKER_ORIGIN_X + plane * PLANE_X_OFFSET),
		y: Math.round(OBJECT_ORIGIN_Y - gy * 4),
		plane
	}
}

export function walker1400ToGameTile(wx: number, wy: number) {
	const plane = Math.max(0, Math.min(3, Math.floor(wx / PLANE_X_OFFSET)))
	const localX = wx - plane * PLANE_X_OFFSET
	return {
		gx: (localX + WALKER_ORIGIN_X) / 4,
		gy: (OBJECT_ORIGIN_Y - wy) / 4,
		plane
	}
}

export function objectWalkerToGameTile(centerX: number, centerY: number) {
	const plane = centerX >= PLANE_X_OFFSET ? Math.min(3, Math.floor(centerX / PLANE_X_OFFSET)) : 0
	const localX = centerX - plane * PLANE_X_OFFSET
	return {
		gx: (localX + WALKER_ORIGIN_X) / 4,
		gy: (OBJECT_ORIGIN_Y - centerY) / 4
	}
}

/**
 * Converts an OSRS game tile `(gx, gy, plane)` to a Simba 2.0 (`WaspLib-2000`) global coordinate
 * matching `TMapObjects.Coordinate([gx, gy], [1, 1], plane)` and `RSTranslator.Normalize`.
 */
export function gameTileToSimba2000(gx: number, gy: number, plane = 0) {
	return {
		x: Math.round(gx * 4 - SIMBA2_ORIGIN_X + plane * SIMBA2_PLANE_X_OFFSET),
		y: Math.round(SIMBA2_ORIGIN_Y - gy * 4),
		plane
	}
}

export function simba2000ToGameTile(wx: number, wy: number) {
	const plane = Math.max(0, Math.min(3, Math.floor(wx / SIMBA2_PLANE_X_OFFSET)))
	const localX = wx - plane * SIMBA2_PLANE_X_OFFSET
	return {
		gx: (localX + SIMBA2_ORIGIN_X) / 4,
		gy: (SIMBA2_ORIGIN_Y - wy) / 4,
		plane
	}
}

/**
 * Converts a Simba 1.4 (`SRL-T`) entity/walker coordinate `[wx, wy]` into the exact Simba 2.0
 * (`WaspLib-2000`) `TMapObjects.Coordinate` / `MapNPCs` global coordinate.
 * - Plane 0 shifts X by `+4096` (`Scope.X1` changed from `16` to `0`).
 * - Upper planes shift X by `25600 * plane` instead of `13056 * plane`.
 * - Simba 1.4 NPC dumps use `50428` for Y while `WaspLib-2000` uses `50430` (`+2`).
 */
export function walker1400CoordToSimba2000(
	wx14: number,
	wy14: number,
	kind: "object" | "npc" = "object"
): [number, number] {
	const plane = wx14 >= PLANE_X_OFFSET ? Math.min(3, Math.floor(wx14 / PLANE_X_OFFSET)) : 0
	const localX = wx14 - plane * PLANE_X_OFFSET
	const wx20 = Math.round(localX + WALKER_ORIGIN_X - SIMBA2_ORIGIN_X + plane * SIMBA2_PLANE_X_OFFSET)
	const wy20 = Math.round(kind === "npc" ? wy14 + (SIMBA2_ORIGIN_Y - WALKER_ORIGIN_Y) : wy14)
	return [wx20, wy20]
}

/** Inverse of `walker1400CoordToSimba2000`: converts a `WaspLib-2000` global coordinate to Simba 1.4. */
export function simba2000CoordToWalker1400(
	wx20: number,
	wy20: number,
	kind: "object" | "npc" = "object"
): [number, number] {
	const plane =
		wx20 >= SIMBA2_PLANE_X_OFFSET ? Math.min(3, Math.floor(wx20 / SIMBA2_PLANE_X_OFFSET)) : 0
	const localX = wx20 - plane * SIMBA2_PLANE_X_OFFSET
	const wx14 = Math.round(localX + SIMBA2_ORIGIN_X - WALKER_ORIGIN_X + plane * PLANE_X_OFFSET)
	const wy14 = Math.round(kind === "npc" ? wy20 - (SIMBA2_ORIGIN_Y - WALKER_ORIGIN_Y) : wy20)
	return [wx14, wy14]
}

export function gameTileToLeaflet(gx: number, gy: number) {
	return { lat: gy + 0.5, lng: gx + 0.5 }
}

export function leafletToGameTile(lat: number, lng: number) {
	return { gx: Math.floor(lng), gy: Math.floor(lat) }
}

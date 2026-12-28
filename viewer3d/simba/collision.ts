/** Standard OSRS collision bitflags matching the game client. */
export const CollisionFlag = {
	WALL_NORTH: 0x2,
	WALL_EAST: 0x8,
	WALL_SOUTH: 0x20,
	WALL_WEST: 0x80,
	OBJECT: 0x100,
	WALL_NORTH_PROJECTILE: 0x400,
	WALL_EAST_PROJECTILE: 0x1000,
	WALL_SOUTH_PROJECTILE: 0x4000,
	WALL_WEST_PROJECTILE: 0x10000,
	OBJECT_PROJECTILE_BLOCKER: 0x20000,
	FLOOR_DECORATION: 0x40000,
	FLOOR: 0x200000
} as const

/** Bitmask of full-tile blockers (unwalkable objects or floor/void; excludes directional edge walls). */
export const TILE_BLOCKED_MASK =
	CollisionFlag.OBJECT |
	CollisionFlag.OBJECT_PROJECTILE_BLOCKER |
	CollisionFlag.FLOOR |
	CollisionFlag.FLOOR_DECORATION

/** Returns true when a tile cannot be stood on (solid object or blocked floor/void). */
export function isTileWalkableBlocked(flags: number): boolean {
	return (flags & TILE_BLOCKED_MASK) !== 0
}

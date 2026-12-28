export type RenderPresetId = "vanilla" | "enhanced"
export type EntityBehavior = "moving" | "frozen" | "hidden"

export interface RenderPreset {
	id: RenderPresetId
	label: string
	drawDistance: number
	skybox: boolean
	fogColor: [number, number, number]
	hideRoofs: boolean
	brightness: 0.6 | 0.7 | 0.8 | 0.9
	cameraMode: "orbit" | "freecam"
	osrsZoom: number // 0..100 matches Options.GetZoomLevel(); -100..0 extends orbit zoom-out
	npcBehavior: EntityBehavior
	monsterBehavior: EntityBehavior
}

export const BRIGHTNESS_OPTIONS = [
	{ label: "100%", value: 0.6 },
	{ label: "75%", value: 0.7 },
	{ label: "50%", value: 0.8 },
	{ label: "25%", value: 0.9 }
] as const

export const PRESETS: Record<RenderPresetId, RenderPreset> = {
	vanilla: {
		id: "vanilla",
		label: "Vanilla OSRS",
		drawDistance: 64,
		skybox: false,
		fogColor: [0, 0, 0],
		hideRoofs: true,
		brightness: 0.6,
		cameraMode: "orbit",
		osrsZoom: 50,
		npcBehavior: "moving",
		monsterBehavior: "moving"
	},
	enhanced: {
		id: "enhanced",
		label: "Enhanced 3D",
		drawDistance: 110,
		skybox: true,
		fogColor: [0.58, 0.72, 0.86],
		hideRoofs: false,
		brightness: 0.6,
		cameraMode: "freecam",
		osrsZoom: 50,
		npcBehavior: "moving",
		monsterBehavior: "moving"
	}
}

/** Returns true when an NPC definition represents a combatant/monster rather than a passive NPC. */
export function isMonsterNpc(npcType: {
	combatLevel?: number
	actions?: Array<string | null | undefined>
}): boolean {
	return (
		(npcType.combatLevel ?? 0) > 0 ||
		(npcType.actions ?? []).some((a) => typeof a === "string" && a.toLowerCase() === "attack")
	)
}

export const OSRS_ZOOM_MIN = -100
export const OSRS_ZOOM_MAX = 100

/**
 * Converts OSRS Options.GetZoomLevel() to camera orbit radius in tiles.
 * - `0..100` matches vanilla OSRS (`24`..`6` tiles).
 * - `-100..0` extends zoom-out (`24`..`76` tiles, RuneLite-style) for mountains & tall areas.
 */
export function osrsZoomToOrbitDistance(zoom: number): number {
	const clamped = Math.max(OSRS_ZOOM_MIN, Math.min(OSRS_ZOOM_MAX, zoom))
	if (clamped >= 0) {
		return 24 - (clamped / 100) * 18
	}
	return 24 + (-clamped / 100) * 52
}

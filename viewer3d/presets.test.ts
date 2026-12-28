import { describe, expect, test } from "bun:test"
import { BRIGHTNESS_OPTIONS, PRESETS, isMonsterNpc, osrsZoomToOrbitDistance } from "./presets"

describe("presets", () => {
	test("vanilla preset uses OSRS 100% brightness and full-chunk draw distance", () => {
		expect(PRESETS.vanilla).toEqual({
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
		})
	})

	test("enhanced preset enables skybox, 110-tile draw distance, 100% brightness, roofs, and freecam", () => {
		expect(PRESETS.enhanced.drawDistance).toBe(110)
		expect(PRESETS.enhanced.brightness).toBe(0.6)
		expect(PRESETS.enhanced.skybox).toBe(true)
		expect(PRESETS.enhanced.fogColor).toEqual([0.58, 0.72, 0.86])
		expect(PRESETS.enhanced.hideRoofs).toBe(false)
		expect(PRESETS.enhanced.cameraMode).toBe("freecam")
		expect(PRESETS.enhanced.npcBehavior).toBe("moving")
		expect(PRESETS.enhanced.monsterBehavior).toBe("moving")
	})

	test("isMonsterNpc classifies combat NPCs and Attack-action NPCs as monsters", () => {
		expect(isMonsterNpc({ combatLevel: 2, actions: [undefined, "Attack"] })).toBe(true)
		expect(isMonsterNpc({ combatLevel: 0, actions: ["Attack"] })).toBe(true)
		expect(isMonsterNpc({ combatLevel: -1, actions: [null, "attack"] })).toBe(true)
		expect(isMonsterNpc({ combatLevel: 126, actions: [] })).toBe(true)
		expect(isMonsterNpc({ combatLevel: -1, actions: ["Talk-to", "Bank"] })).toBe(false)
		expect(isMonsterNpc({ combatLevel: 0, actions: [undefined, undefined] })).toBe(false)
		expect(isMonsterNpc({})).toBe(false)
	})

	test("BRIGHTNESS_OPTIONS maps 100%..25% to OSRS gamma exponents 0.6..0.9", () => {
		expect(BRIGHTNESS_OPTIONS).toEqual([
			{ label: "100%", value: 0.6 },
			{ label: "75%", value: 0.7 },
			{ label: "50%", value: 0.8 },
			{ label: "25%", value: 0.9 }
		])
	})

	test("osrsZoomToOrbitDistance maps vanilla [0..100] and extended [-100..0] zoom cleanly", () => {
		expect(osrsZoomToOrbitDistance(100)).toBeCloseTo(6)
		expect(osrsZoomToOrbitDistance(50)).toBeCloseTo(15)
		expect(osrsZoomToOrbitDistance(0)).toBeCloseTo(24)
		expect(osrsZoomToOrbitDistance(-50)).toBeCloseTo(50)
		expect(osrsZoomToOrbitDistance(-100)).toBeCloseTo(76)
		expect(osrsZoomToOrbitDistance(-200)).toBeCloseTo(76)
		expect(osrsZoomToOrbitDistance(200)).toBeCloseTo(6)
	})
})

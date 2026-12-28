const ua = typeof navigator !== "undefined" ? navigator.userAgent : ""

export const checkIphone = () => /iPhone/i.test(ua)
export const checkAndroid = () => /Android/i.test(ua)
export const checkIpad = () => /iPad/i.test(ua)
export const checkMobile = () => /Android/i.test(ua) || /iPhone/i.test(ua)

export function checkIos() {
	if (typeof navigator === "undefined") return false
	const isIpad = ua.includes("Macintosh") && navigator.maxTouchPoints >= 1
	return /iPad|iPhone|iPod/.test(ua) || isIpad
}

export const isIos = checkIos()

export const isTouchDevice =
	typeof navigator !== "undefined" &&
	typeof document !== "undefined" &&
	!!(navigator.maxTouchPoints || "ontouchstart" in document.documentElement)

export const isWebGL2Supported =
	typeof document !== "undefined" && !!document.createElement("canvas").getContext("webgl2")

export const pixelRatio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1

import { describe, expect, test } from "bun:test"
import { resolveNpcSeqIds } from "./SdMapBuilder"

describe("resolveNpcSeqIds", () => {
	const fakeBasLoader = {} as never

	test("inherits parent idle and walk seq IDs when transformed child has -1 (e.g. Guard #6709 -> #6583)", () => {
		const parent = {
			idleSeqId: 808,
			walkSeqId: 819,
			getIdleSeqId: () => 808,
			getWalkSeqId: () => 819
		}
		const transformedChild = {
			idleSeqId: -1,
			walkSeqId: -1,
			getIdleSeqId: () => -1,
			getWalkSeqId: () => -1
		}

		expect(resolveNpcSeqIds(transformedChild, parent, fakeBasLoader)).toEqual({
			idleSeqId: 808,
			walkSeqId: 819
		})
	})

	test("prefers transformed child seq IDs when defined", () => {
		const parent = {
			idleSeqId: 808,
			walkSeqId: 819,
			getIdleSeqId: () => 808,
			getWalkSeqId: () => 819
		}
		const transformedChild = {
			idleSeqId: 900,
			walkSeqId: 901,
			getIdleSeqId: () => 900,
			getWalkSeqId: () => 901
		}

		expect(resolveNpcSeqIds(transformedChild, parent, fakeBasLoader)).toEqual({
			idleSeqId: 900,
			walkSeqId: 901
		})
	})

	test("handles partial override (child sets idle, inherits walk from parent)", () => {
		const parent = {
			idleSeqId: 808,
			walkSeqId: 819,
			getIdleSeqId: () => 808,
			getWalkSeqId: () => 819
		}
		const transformedChild = {
			idleSeqId: 900,
			walkSeqId: -1,
			getIdleSeqId: () => 900,
			getWalkSeqId: () => -1
		}

		expect(resolveNpcSeqIds(transformedChild, parent, fakeBasLoader)).toEqual({
			idleSeqId: 900,
			walkSeqId: 819
		})
	})
})

import { xxHash32 } from "js-xxhash"

export class Hasher {
	static async init(): Promise<void> {}

	static hash32Int(n: number): number {
		const buf = new Int32Array([n])
		return this.hash32(new Uint8Array(buf.buffer))
	}

	static hash32(data: Uint8Array): number {
		return xxHash32(data)
	}

	static hash32js(data: Uint8Array): number {
		return xxHash32(data)
	}

	static hash64(data: Uint8Array): bigint {
		return Hasher.hash64js(data)
	}

	static hash64js(data: Uint8Array): bigint {
		const v0 = xxHash32(data, 0) >>> 0
		const v1 = xxHash32(data, 0x9e3779b1) >>> 0
		return (BigInt(v0) << 32n) | BigInt(v1)
	}

	static bufToBigInt(data: Uint8Array): bigint {
		const bits = 8n
		let ret = 0n
		for (const i of data.values()) {
			const bi = BigInt(i)
			ret = (ret << bits) + bi
		}
		return ret
	}
}

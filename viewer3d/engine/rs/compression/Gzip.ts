import { ungzip } from "pako"

export class Gzip {
	static async initWasm(): Promise<void> {}

	static decompress(compressed: Uint8Array): Int8Array {
		const out = ungzip(compressed)
		return new Int8Array(out.buffer, out.byteOffset, out.byteLength)
	}
}

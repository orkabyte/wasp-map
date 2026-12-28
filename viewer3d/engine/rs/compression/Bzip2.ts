import bzip2 from "bzip2"

export class Bzip2 {
	static bzip2Header = new Uint8Array([0x42, 0x5a, 0x68, 0x31])

	static async initWasm(): Promise<void> {}

	static decompress(compressed: Uint8Array, _actualSize: number): Int8Array {
		const compressedBzip = new Uint8Array(compressed.length + 4)
		compressedBzip.set(Bzip2.bzip2Header, 0)
		compressedBzip.set(compressed, 4)
		const out = bzip2.simple(bzip2.array(compressedBzip))
		return new Int8Array(out.buffer, out.byteOffset, out.byteLength)
	}
}

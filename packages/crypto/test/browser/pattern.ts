// Test data for the browser tests: a repeatable byte stream, so a received file is checked without
// keeping or hashing it.
/** xorshift32. Pieces must be whole 4-byte words. */
export class Pattern {
  private state = 0x9e3779b9;
  fill(out: Uint8Array): void {
    if (out.length % 4 !== 0 || out.byteOffset % 4 !== 0)
      throw new Error("pattern pieces must be whole words");
    const words = new Uint32Array(out.buffer, out.byteOffset, out.length / 4);
    let x = this.state;
    for (let i = 0; i < words.length; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      words[i] = x;
    }
    this.state = x;
  }
}

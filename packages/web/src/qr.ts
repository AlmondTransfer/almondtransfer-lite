// A QR code for the link to share (D42): byte mode, error correction level M, versions 1 to 40 (the
// QR Code standard, ISO/IEC 18004). Written for this project and checked module by module against
// another implementation's output (packages/web/test/vectors/qr.json). Pure: no DOM.

// Level M, versions 1 to 40: error correction codewords per block, and the number of blocks.
const ECC_PER_BLOCK = [
  10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26,
  26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
  28, 28,
];
const BLOCKS = [
  1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18,
  20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
];

export interface Qr {
  readonly version: number;
  readonly mask: number;
  /** Modules per side. */
  readonly size: number;
  /** Row by row, 1 for dark. */
  readonly modules: Uint8Array;
}

/** Modules left for data and error correction once the fixed patterns are placed. */
function rawModules(version: number): number {
  let count = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2;
    count -= (25 * align - 10) * align - 55;
    if (version >= 7) count -= 36;
  }
  return count;
}

const eccPerBlock = (version: number) => ECC_PER_BLOCK[version - 1] ?? 0;
const blocks = (version: number) => BLOCKS[version - 1] ?? 0;
const dataCodewords = (version: number) =>
  Math.floor(rawModules(version) / 8) - eccPerBlock(version) * blocks(version);
const countBits = (version: number) => (version < 10 ? 8 : 16);
const fits = (version: number, length: number) =>
  4 + countBits(version) + 8 * length <= 8 * dataCodewords(version);

// ---- Reed–Solomon over GF(256), with the polynomial x^8 + x^4 + x^3 + x^2 + 1 ----

const EXP = new Uint8Array(510);
const LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = value;
    EXP[i + 255] = value;
    LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
}
const multiply = (a: number, b: number) =>
  a === 0 || b === 0 ? 0 : (EXP[(LOG[a] ?? 0) + (LOG[b] ?? 0)] ?? 0);

/** The generator (x - α^0)(x - α^1)…(x - α^(degree-1)), highest power first, its leading 1 left out. */
function generator(degree: number): Uint8Array {
  const poly = new Uint8Array(degree);
  poly[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      poly[j] = multiply(poly[j] ?? 0, root) ^ (poly[j + 1] ?? 0);
    }
    root = multiply(root, 2);
  }
  return poly;
}

function remainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const result = new Uint8Array(divisor.length);
  for (const byte of data) {
    const factor = byte ^ (result[0] ?? 0);
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let i = 0; i < result.length; i++)
      result[i] = (result[i] ?? 0) ^ multiply(divisor[i] ?? 0, factor);
  }
  return result;
}

// ---- The codewords ----

function codewords(bytes: Uint8Array, version: number): Uint8Array {
  const capacity = dataCodewords(version);
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4); // byte mode
  put(bytes.length, countBits(version));
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, capacity * 8 - bits.length)); // terminator
  put(0, (8 - (bits.length % 8)) % 8);
  const data = new Uint8Array(capacity);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] ?? 0);
    data[i / 8] = byte;
  }
  for (
    let i = bits.length / 8, pad = 0xec;
    i < capacity;
    i++, pad ^= 0xec ^ 0x11
  )
    data[i] = pad;

  // Split into blocks, the short ones first; add each block's error correction; interleave.
  const count = blocks(version);
  const ecc = eccPerBlock(version);
  const total = Math.floor(rawModules(version) / 8);
  const short = count - (total % count);
  const shortLength = Math.floor(total / count) - ecc;
  const divisor = generator(ecc);
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];
  for (let i = 0, at = 0; i < count; i++) {
    const length = shortLength + (i < short ? 0 : 1);
    const block = data.subarray(at, at + length);
    at += length;
    dataBlocks.push(block);
    eccBlocks.push(remainder(block, divisor));
  }
  const result: number[] = [];
  for (let i = 0; i <= shortLength; i++)
    for (const block of dataBlocks)
      if (i < block.length) result.push(block[i] ?? 0);
  for (let i = 0; i < ecc; i++)
    for (const block of eccBlocks) result.push(block[i] ?? 0);
  return Uint8Array.from(result);
}

// ---- The symbol ----

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

class Grid {
  readonly version: number;
  readonly size: number;
  readonly modules: Uint8Array;
  /** 1 where a fixed pattern or format information is: never data, never masked. */
  readonly fixed: Uint8Array;

  constructor(version: number) {
    this.version = version;
    this.size = version * 4 + 17;
    this.modules = new Uint8Array(this.size * this.size);
    this.fixed = new Uint8Array(this.size * this.size);
  }

  get(x: number, y: number): boolean {
    return this.modules[y * this.size + x] === 1;
  }

  set(x: number, y: number, dark: boolean, fixed = true): void {
    this.modules[y * this.size + x] = dark ? 1 : 0;
    if (fixed) this.fixed[y * this.size + x] = 1;
  }

  drawFixed(): void {
    const size = this.size;
    for (let i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0); // timing
      this.set(i, 6, i % 2 === 0);
    }
    for (const [x, y] of [
      [3, 3],
      [size - 4, 3],
      [3, size - 4],
    ] as const)
      this.drawFinder(x, y);
    const centres = alignmentCentres(this.version);
    const last = centres.length - 1;
    centres.forEach((cx, i) => {
      centres.forEach((cy, j) => {
        const nearFinder =
          (i === 0 && j === 0) ||
          (i === 0 && j === last) ||
          (i === last && j === 0);
        if (!nearFinder) this.drawAlignment(cx, cy);
      });
    });
    this.drawFormat(0); // reserves its modules; drawn again once the mask is chosen
    this.drawVersion();
  }

  /** A finder at centre (x, y), with its light separator. */
  private drawFinder(x: number, y: number): void {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= this.size || yy >= this.size) continue;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        this.set(xx, yy, ring !== 2 && ring !== 4);
      }
  }

  private drawAlignment(x: number, y: number): void {
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++)
        this.set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }

  /** Level M (00) and the mask, with their BCH code, in both places; and the dark module. */
  drawFormat(mask: number): void {
    const data = mask; // level M's two bits are 00
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    const size = this.size;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, size - 15 + i, bit(i));
    this.set(8, size - 8, true);
  }

  private drawVersion(): void {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (this.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.set(a, b, dark);
      this.set(b, a, dark);
    }
  }

  /** The codewords' bits, in two-column strips from the bottom right, up and down in turn. */
  drawData(data: Uint8Array): void {
    const size = this.size;
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5; // the vertical timing pattern is skipped
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step++) {
        const y = upward ? size - 1 - step : step;
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          if (this.fixed[y * size + x] === 1) continue;
          const byte = data[i >>> 3] ?? 0;
          this.set(
            x,
            y,
            i < data.length * 8 && ((byte >>> (7 - (i & 7))) & 1) === 1,
            false,
          );
          i++;
        }
      }
    }
  }

  applyMask(mask: number): void {
    const test = MASKS[mask];
    if (!test) throw new RangeError("no such mask");
    for (let y = 0; y < this.size; y++)
      for (let x = 0; x < this.size; x++) {
        const at = y * this.size + x;
        if (this.fixed[at] === 0 && test(x, y))
          this.modules[at] = (this.modules[at] ?? 0) ^ 1;
      }
  }

  /** The standard's penalty score for a masked symbol: lower is easier to read. */
  penalty(): number {
    const size = this.size;
    let score = 0;
    const line = (get: (i: number) => boolean) => {
      let run = 1;
      for (let i = 1; i <= size; i++) {
        if (i < size && get(i) === get(i - 1)) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      // 1:1:3:1:1, with four light modules on one side; past the edge counts as light.
      const light = (i: number) => i < 0 || i >= size || !get(i);
      for (let i = 0; i + 7 <= size; i++) {
        const finder =
          get(i) &&
          !get(i + 1) &&
          get(i + 2) &&
          get(i + 3) &&
          get(i + 4) &&
          !get(i + 5) &&
          get(i + 6);
        if (!finder) continue;
        const before =
          light(i - 1) && light(i - 2) && light(i - 3) && light(i - 4);
        const after =
          light(i + 7) && light(i + 8) && light(i + 9) && light(i + 10);
        if (before || after) score += 40;
      }
    };
    for (let y = 0; y < size; y++) line((x) => this.get(x, y));
    for (let x = 0; x < size; x++) line((y) => this.get(x, y));
    for (let y = 0; y + 1 < size; y++)
      for (let x = 0; x + 1 < size; x++) {
        const dark = this.get(x, y);
        if (
          dark === this.get(x + 1, y) &&
          dark === this.get(x, y + 1) &&
          dark === this.get(x + 1, y + 1)
        )
          score += 3;
      }
    let dark = 0;
    for (const module of this.modules) dark += module;
    const percent = (dark * 100) / this.modules.length;
    score += 10 * Math.floor(Math.abs(percent - 50) / 5);
    return score;
  }
}

/** The centres of the alignment patterns along each axis. */
export function alignmentCentres(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const last = version * 4 + 10;
  const step =
    version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const centres = [6];
  for (let i = count - 2; i >= 0; i--) centres.push(last - i * step);
  return centres;
}

/**
 * Encodes `bytes` in the smallest version that holds them, or the one given, with the mask given or
 * else the one with the lowest penalty. Throws a RangeError if they do not fit.
 */
export function encodeQr(
  bytes: Uint8Array,
  options: { version?: number; mask?: number } = {},
): Qr {
  let version = options.version;
  if (version === undefined) {
    version = 1;
    while (version <= 40 && !fits(version, bytes.length)) version++;
  }
  if (
    !Number.isInteger(version) ||
    version < 1 ||
    version > 40 ||
    !fits(version, bytes.length)
  )
    throw new RangeError("too long for a QR code");
  const symbol = new Grid(version);
  symbol.drawFixed();
  symbol.drawData(codewords(bytes, version));
  let mask = options.mask;
  if (mask === undefined) {
    let best = Infinity;
    for (let candidate = 0; candidate < 8; candidate++) {
      symbol.applyMask(candidate);
      symbol.drawFormat(candidate);
      const score = symbol.penalty();
      if (score < best) {
        best = score;
        mask = candidate;
      }
      symbol.applyMask(candidate); // undoes it
    }
  }
  if (mask === undefined || !MASKS[mask]) throw new RangeError("no such mask");
  symbol.applyMask(mask);
  symbol.drawFormat(mask);
  return { version, mask, size: symbol.size, modules: symbol.modules };
}

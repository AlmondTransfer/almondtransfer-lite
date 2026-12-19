// A streaming ZIP writer, for saving several files as one. Files are stored, not compressed, and read
// one at a time a chunk at a time, so memory stays flat whatever the archive's size. Section numbers
// are from PKWARE's APPNOTE.TXT, version 6.3.11.

export interface ZipEntry {
  /** "/"-separated and relative. Folders are kept through it. */
  path: string;
  /** The exact number of bytes the stream from `open` gives. */
  size: number;
  modified: Date;
  /** Called only when the archive reaches this entry. */
  open: () => Promise<ReadableStream<Uint8Array>>;
}

export interface ZipOptions {
  /** "always" writes every ZIP64 structure even when nothing needs it, for tests. */
  zip64?: "auto" | "always";
}

interface File {
  readonly name: Uint8Array;
  readonly size: number;
  readonly time: number;
  readonly date: number;
  readonly open: () => Promise<ReadableStream<Uint8Array>>;
  offset: number;
  crc: number;
  zip64: boolean;
}

const MAX16 = 0xffff;
const MAX32 = 0xffffffff;
// 4.4.4: bit 3, the CRC-32 and sizes follow the data in a data descriptor; bit 11, UTF-8 names.
const FLAGS = 0x0808;
// 4.4.2: made on UNIX (3), to version 4.5; 4.4.15: so the attributes say a regular file, rw-r--r--.
const MADE_BY = (3 << 8) | 45;
const ATTRIBUTES = 0o100644 * 0x10000;
const EMPTY = new Uint8Array(0);
const utf8 = new TextEncoder();

/**
 * A ZIP archive of `entries`, in order. Throws at once on a path or size it refuses. The stream errors
 * if an entry's `open` fails, its stream fails, or it gives more or fewer bytes than its `size`.
 */
export function zipStream(
  entries: Iterable<ZipEntry>,
  options: ZipOptions = {},
): ReadableStream<Uint8Array> {
  const always = options.zip64 === "always";
  const files = prepare(entries);
  let offset = 0;
  let next = 0;
  let listed = 0;
  let centralStart: number | undefined;
  let current: File | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let crc = 0;
  let read = 0;
  let cancelled: { reason: unknown } | undefined;

  return new ReadableStream<Uint8Array>(
    {
      // Each call enqueues a chunk, closes or throws: one that did none would leave the reader waiting.
      async pull(controller) {
        const emit = (bytes: Uint8Array) => {
          controller.enqueue(bytes);
          offset += bytes.length;
        };
        for (;;) {
          if (current && reader) {
            const file = current;
            const source = reader;
            const { done, value } = await source.read();
            if (cancelled) return;
            if (done) {
              current = reader = undefined;
              if (read !== file.size)
                throw new Error("zip: a file gave fewer bytes than its size");
              file.crc = crc;
              emit(dataDescriptor(file));
              return;
            }
            let problem: Error | undefined;
            if (!(value instanceof Uint8Array))
              problem = new Error(
                "zip: a file gave something other than bytes",
              );
            else if (read + value.length > file.size)
              problem = new Error("zip: a file gave more bytes than its size");
            if (problem) {
              current = reader = undefined;
              void source.cancel(problem).catch(() => undefined);
              throw problem;
            }
            read += value.length;
            if (value.length === 0) continue;
            crc = crc32(value, crc);
            emit(value);
            return;
          }
          const file = files[next];
          if (file) {
            next += 1;
            const stream = await file.open();
            if (cancelled) {
              await stream.cancel(cancelled.reason);
              return;
            }
            file.offset = offset;
            file.zip64 = always || file.size >= MAX32 || offset >= MAX32;
            current = file;
            reader = stream.getReader();
            crc = 0;
            read = 0;
            emit(localHeader(file));
            return;
          }
          centralStart ??= offset;
          const listing = files[listed];
          if (listing) {
            listed += 1;
            emit(centralHeader(listing, always));
            return;
          }
          emit(
            endRecords(
              files.length,
              centralStart,
              offset - centralStart,
              always,
            ),
          );
          controller.close();
          return;
        }
      },
      async cancel(reason) {
        cancelled = { reason };
        const source = reader;
        current = reader = undefined;
        await source?.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

function prepare(entries: Iterable<ZipEntry>): File[] {
  const files: File[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const path = entry.path;
    checkPath(path);
    if (seen.has(path)) throw new Error("zip: path is repeated");
    seen.add(path);
    const name = utf8.encode(path);
    if (name.length > MAX16) throw new Error("zip: path is too long");
    const size = entry.size;
    if (!Number.isSafeInteger(size) || size < 0)
      throw new Error("zip: size is not a whole number of bytes");
    files.push({
      name,
      size,
      ...dosDateTime(entry.modified),
      open: () => entry.open(),
      offset: 0,
      crc: 0,
      zip64: false,
    });
  }
  return files;
}

// 4.4.17.1: no drive letter, no leading slash, forward slashes only. The rest keeps extraction inside
// the folder it is extracted to.
function checkPath(path: string): void {
  if (path === "") throw new Error("zip: path is empty");
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
    throw new Error("zip: path is absolute");
  if (path.includes("\\")) throw new Error("zip: path has a backslash");
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f)
      throw new Error("zip: path has a control character");
  }
  // UTF-8 cannot hold an unpaired surrogate: the encoder would replace it, changing the name.
  if (/\p{Cs}/u.test(path))
    throw new Error("zip: path has an unpaired surrogate");
  for (const part of path.split("/")) {
    if (part === "") throw new Error("zip: path has an empty part");
    if (part === "." || part === "..")
      throw new Error('zip: path has a "." or ".." part');
  }
}

// 4.4.6: MS-DOS date and time, in local time: seconds / 2, minutes and hours; day, month and years
// since 1980, which it cannot go before nor more than 127 years past.
function dosDateTime(modified: Date): { time: number; date: number } {
  let d = modified;
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 1980)
    d = new Date(1980, 0, 1);
  else if (d.getFullYear() > 2107) d = new Date(2107, 11, 31, 23, 59, 58);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date:
      ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// 4.4.3.2: 4.5 for ZIP64; 2.0 otherwise, as most writers use for data descriptors.
const versionNeeded = (file: File) => (file.zip64 ? 45 : 20);

// 4.3.7. Bit 3 puts zeros in the CRC-32 and size fields (4.4.4, 4.4.8). For ZIP64 the size fields are
// 0xFFFFFFFF and the zip64 extra field holds both sizes, zero too (4.5.3); its presence tells a reader
// that the data descriptor's sizes are 8 bytes (4.3.9.2).
function localHeader(file: File): Uint8Array {
  const extra = file.zip64
    ? fields([2, 0x0001], [2, 16], [8, 0], [8, 0])
    : EMPTY;
  const size = file.zip64 ? MAX32 : 0;
  return concat(
    fields(
      [4, 0x04034b50],
      [2, versionNeeded(file)],
      [2, FLAGS],
      [2, 0],
      [2, file.time],
      [2, file.date],
      [4, 0],
      [4, size],
      [4, size],
      [2, file.name.length],
      [2, extra.length],
    ),
    file.name,
    extra,
  );
}

// 4.3.9, with the signature 4.3.9.3 and 4.3.9.4 recommend; 8-byte sizes for ZIP64 (4.3.9.1).
function dataDescriptor(file: File): Uint8Array {
  const width = file.zip64 ? 8 : 4;
  return fields(
    [4, 0x08074b50],
    [4, file.crc],
    [width, file.size],
    [width, file.size],
  );
}

// 4.3.12. A size or offset that does not fit is 0xFFFFFFFF here (4.4.8, 4.4.9, 4.4.16), and only those
// go in the zip64 extra field, in its fixed order: uncompressed size, compressed size, offset (4.5.3).
function centralHeader(file: File, always: boolean): Uint8Array {
  const tooBig = (value: number) => always || value >= MAX32;
  const inExtra: number[] = [];
  if (tooBig(file.size)) inExtra.push(file.size, file.size);
  if (tooBig(file.offset)) inExtra.push(file.offset);
  const extra =
    inExtra.length > 0
      ? fields(
          [2, 0x0001],
          [2, 8 * inExtra.length],
          ...inExtra.map((value): Field => [8, value]),
        )
      : EMPTY;
  const size = tooBig(file.size) ? MAX32 : file.size;
  return concat(
    fields(
      [4, 0x02014b50],
      [2, MADE_BY],
      [2, versionNeeded(file)],
      [2, FLAGS],
      [2, 0],
      [2, file.time],
      [2, file.date],
      [4, file.crc],
      [4, size],
      [4, size],
      [2, file.name.length],
      [2, extra.length],
      [2, 0],
      [2, 0],
      [2, 0],
      [4, ATTRIBUTES],
      [4, tooBig(file.offset) ? MAX32 : file.offset],
    ),
    file.name,
    extra,
  );
}

// 4.3.16, after the zip64 end of central directory record (4.3.14) and its locator (4.3.15) when a
// count, size or offset does not fit; those fields are then all ones (4.4.1.4, 4.4.21 to 4.4.24).
function endRecords(
  count: number,
  start: number,
  size: number,
  always: boolean,
): Uint8Array {
  const cap = (value: number, max: number) =>
    always || value >= max ? max : value;
  const zip64 = always || count >= MAX16 || start >= MAX32 || size >= MAX32;
  const end = fields(
    [4, 0x06054b50],
    [2, 0],
    [2, 0],
    [2, cap(count, MAX16)],
    [2, cap(count, MAX16)],
    [4, cap(size, MAX32)],
    [4, cap(start, MAX32)],
    [2, 0],
  );
  if (!zip64) return end;
  return concat(
    // The record's size leaves out its first 12 bytes (4.3.14.1).
    fields(
      [4, 0x06064b50],
      [8, 56 - 12],
      [2, MADE_BY],
      [2, 45],
      [4, 0],
      [4, 0],
      [8, count],
      [8, count],
      [8, size],
      [8, start],
    ),
    fields([4, 0x07064b50], [4, 0], [8, start + size], [4, 1]),
    end,
  );
}

type Field = [width: 2 | 4 | 8, value: number];

/** Little-endian fields (4.4.1.1). A value that does not fit throws rather than being cut. */
function fields(...values: Field[]): Uint8Array {
  const out = new Uint8Array(values.reduce((sum, [width]) => sum + width, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [width, value] of values) {
    if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** (8 * width))
      throw new RangeError("zip: a field is out of range");
    if (width === 2) view.setUint16(at, value, true);
    else if (width === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += width;
  }
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

/**
 * CRC-32 (4.4.7): preset to all ones and complemented at the end, with the usual polynomial,
 * 0x04C11DB7, in its bit-reversed form. Continues from `crc`, as zlib's crc32 does.
 */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc;
  // An indexed loop: twice as fast as for...of in V8 (2026-12-18, Node 26).
  for (let i = 0; i < bytes.length; i++)
    c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return ~c >>> 0;
}

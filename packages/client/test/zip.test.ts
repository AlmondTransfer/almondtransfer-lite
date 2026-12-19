// The ZIP writer (src/zip.ts). Archives are checked by readers that are not ours: Python's zipfile and
// Info-ZIP's unzip, both on macOS and on GitHub's Ubuntu runners. Apple's unzip prints some UTF-8 names
// with "?" in its listings, so unzip's names are checked by extracting.
//
// Seen failing on 2026-12-18, each break against the tests named:
// - the size checked only when a file ends: "fails at the first byte too many" (the extra bytes went
//   out) and "its stream is cancelled" (it waited for more until the test timed out).
// - no cancel of a file's stream when it gives too much: "its stream is cancelled".
// - the end-of-file size check removed: "fewer bytes than its size".
// - a stream that fails taken as its end: "a stream that fails after all its bytes" (the archive
//   completed).
// - the bytes check removed: "something other than bytes".
// - a rejected open() taken as an empty file: "open() rejecting".
// - each path check removed in turn (empty, leading "/", drive letter, backslash, control characters,
//   unpaired surrogate, empty part, "." and "..", length), and the control range cut to below 0x1f: the
//   "refuses" tests for that check. A leading "/" also makes an empty part, so these check the message.
// - the repeated-path and size checks removed: "a path given twice", "not a whole number of bytes".
// - the archive's cancel not passed on: "cancels the file being read"; to a stream that opens after:
//   "cancels its stream once it opens".
// - every file opened up front: "only when the one before has ended", "open() rejecting", and every
//   "refuses" test (a file was opened before the refusal).
// - a pull reading a whole file: "no faster than the archive is read" (pulled 101 times for 6 reads).
// - a pull that enqueues nothing after an empty chunk: "many chunks of odd sizes" (hung until timeout).
// - every chunk kept: "200 MiB at flat memory" (retained memory grew from 36.2 to 205.6 MiB).
// - the CRC-32 not complemented at the end: the CRC-32 tests and every archive check.
// - the date clamps removed: "dates are local MS-DOS dates".
// - zip64: "always" ignored: each test "with ZIP64 forced".
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createWriteStream,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { Writable } from "node:stream";
import { after, describe, test } from "node:test";
import { crc32 as zlibCrc32 } from "node:zlib";
import {
  crc32,
  zipStream,
  type ZipEntry,
  type ZipOptions,
} from "../src/zip.ts";

const MiB = 1 << 20;
const MAX32 = 0xffffffff;
const SIG = {
  local: 0x04034b50,
  descriptor: 0x08074b50,
  central: 0x02014b50,
  end: 0x06054b50,
};
const dir = mkdtempSync(join(tmpdir(), "zip-"));
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const WHEN = new Date(2024, 5, 15, 13, 45, 31);
const WHEN_DOS = [2024, 6, 15, 13, 45, 30]; // two-second steps
const utf8 = (text: string) => new TextEncoder().encode(text);
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let at = 0; at < length; at += 65536)
    crypto.getRandomValues(out.subarray(at, Math.min(at + 65536, length)));
  return out;
}

/** A stream of `bytes` in pieces whose sizes cycle through `pieces`. */
function streamOf(
  bytes: Uint8Array,
  pieces: number[] = [65536],
): ReadableStream<Uint8Array> {
  let at = 0;
  let index = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (at >= bytes.length) {
          controller.close();
          return;
        }
        const size = pieces[index++ % pieces.length] ?? 1;
        controller.enqueue(bytes.slice(at, at + size));
        at += size;
      },
    },
    { highWaterMark: 0 },
  );
}

interface Item {
  path: string;
  bytes: Uint8Array;
  pieces?: number[];
  modified?: Date;
}

const entryOf = (item: Item): ZipEntry => ({
  path: item.path,
  size: item.bytes.length,
  modified: item.modified ?? WHEN,
  open: () => Promise.resolve(streamOf(item.bytes, item.pieces)),
});

async function save(
  name: string,
  entries: Iterable<ZipEntry>,
  options?: ZipOptions,
): Promise<string> {
  const file = join(dir, name);
  await zipStream(entries, options).pipeTo(
    Writable.toWeb(createWriteStream(file)),
  );
  return file;
}

/** Everything a stream gives until it ends or fails. */
async function collect(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let error: unknown;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  } catch (caught) {
    error = caught;
  }
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { bytes, error };
}

function hasSignature(bytes: Uint8Array, signature: number): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let at = 0; at + 4 <= bytes.length; at++)
    if (view.getUint32(at, true) === signature) return true;
  return false;
}

// Python's zipfile reads the central directory, every entry (testzip checks each CRC-32) and, if asked,
// extracts them. The script also reads each local header and the data descriptor after the data,
// which readers that stream rely on, and whether the archive ends with a ZIP64 locator.
const PYTHON = `
import hashlib, json, os, struct, sys, zipfile

def zip64_extra(extra):
    while len(extra) >= 4:
        tag, size = struct.unpack("<HH", extra[:4])
        if tag == 1:
            return True
        extra = extra[4 + size:]
    return False

archive = sys.argv[1]
out = sys.argv[2] if len(sys.argv) > 2 else None
report = {"entries": [], "files": {}}
with zipfile.ZipFile(archive) as z, open(archive, "rb") as raw:
    report["bad"] = z.testzip()
    for info in z.infolist():
        digest = hashlib.sha256()
        with z.open(info) as f:
            while block := f.read(1 << 20):
                digest.update(block)
        raw.seek(info.header_offset)
        sig, version, flags, method, _, _, crc, csize, usize, nlen, elen = struct.unpack("<IHHHHHIIIHH", raw.read(30))
        name = raw.read(nlen)
        extra = raw.read(elen)
        wide = zip64_extra(extra)
        raw.seek(info.header_offset + 30 + nlen + elen + info.compress_size)
        dsig, dcrc, dcsize, dusize = struct.unpack("<IIQQ" if wide else "<IIII", raw.read(24 if wide else 16))
        report["entries"].append({
            "name": info.filename, "size": info.file_size, "compressed": info.compress_size,
            "sha256": digest.hexdigest(), "crc": info.CRC, "date_time": list(info.date_time),
            "version": info.extract_version, "flags": info.flag_bits, "method": info.compress_type,
            "offset": info.header_offset, "central_zip64": zip64_extra(info.extra),
            "local": {"sig": sig, "version": version, "flags": flags, "method": method, "crc": crc,
                      "sizes": [csize, usize], "name_matches": name == info.filename.encode(), "zip64": wide,
                      "extra": extra.hex()},
            "descriptor": {"sig": dsig, "crc": dcrc, "sizes": [dcsize, dusize]},
        })
    raw.seek(0, 2)
    end = raw.tell()
    raw.seek(max(0, end - 42))
    report["zip64_end"] = end >= 42 and raw.read(4) == b"PK\\x06\\x07"
    if out:
        z.extractall(out)
        for root, _, names in os.walk(out):
            for n in names:
                with open(os.path.join(root, n), "rb") as f:
                    rel = os.path.relpath(os.path.join(root, n), out).replace(os.sep, "/")
                    report["files"][rel] = hashlib.sha256(f.read()).hexdigest()
print(json.dumps(report))
`;

interface PythonEntry {
  name: string;
  size: number;
  compressed: number;
  sha256: string;
  crc: number;
  date_time: number[];
  version: number;
  flags: number;
  method: number;
  offset: number;
  central_zip64: boolean;
  local: {
    sig: number;
    version: number;
    flags: number;
    method: number;
    crc: number;
    sizes: number[];
    name_matches: boolean;
    zip64: boolean;
    extra: string;
  };
  descriptor: { sig: number; crc: number; sizes: number[] };
}

interface PythonReport {
  bad: string | null;
  entries: PythonEntry[];
  files: Record<string, string>;
  zip64_end: boolean;
}

function python(file: string, extractTo?: string): PythonReport {
  const args = ["-I", "-c", PYTHON, file];
  if (extractTo) args.push(extractTo);
  const run = spawnSync("python3", args, {
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout) as PythonReport;
}

/** Info-ZIP's unzip, in a UTF-8 locale so that Linux builds keep UTF-8 names. */
function unzip(args: string[]) {
  return spawnSync("unzip", args, {
    encoding: "utf8",
    maxBuffer: 1 << 30,
    env: { ...process.env, LC_ALL: "C.UTF-8" },
  });
}

/** The files under `root`, by "/"-separated path, with the SHA-256 of their contents. */
function tree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const found of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!found.isFile()) continue;
    const path = join(found.parentPath, found.name);
    files[relative(root, path).split(sep).join("/")] = sha256(
      readFileSync(path),
    );
  }
  return files;
}

let fresh = 0;
const newDir = () => mkdtempSync(join(dir, `out-${String(fresh++)}-`));

/** Checks an archive of `items` with Python's zipfile and Info-ZIP's unzip, extracting with both. */
function checkArchive(file: string, items: Item[], zip64: boolean) {
  const expectedTree = Object.fromEntries(
    items.map((item) => [item.path, sha256(item.bytes)]),
  );
  const report = python(file, newDir());
  assert.equal(report.bad, null);
  assert.deepEqual(
    report.entries.map((e) => e.name),
    items.map((item) => item.path),
  );
  items.forEach((item, i) => {
    const e = report.entries[i];
    assert.ok(e);
    const crc = zlibCrc32(item.bytes);
    assert.equal(e.size, item.bytes.length);
    assert.equal(e.compressed, item.bytes.length);
    assert.equal(e.sha256, sha256(item.bytes));
    assert.equal(e.crc, crc);
    assert.equal(e.method, 0);
    assert.equal(e.flags, 0x0808);
    assert.equal(e.version, zip64 ? 45 : 20);
    assert.equal(e.central_zip64, zip64);
    assert.deepEqual(e.local, {
      sig: SIG.local,
      version: zip64 ? 45 : 20,
      flags: 0x0808,
      method: 0,
      crc: 0,
      sizes: zip64 ? [MAX32, MAX32] : [0, 0],
      name_matches: true,
      zip64,
      extra: zip64 ? "0100100000000000000000000000000000000000" : "",
    });
    assert.deepEqual(e.descriptor, {
      sig: SIG.descriptor,
      crc,
      sizes: [item.bytes.length, item.bytes.length],
    });
  });
  assert.equal(report.zip64_end, zip64);
  assert.deepEqual(report.files, expectedTree);

  const tested = unzip(["-tq", file]);
  if (items.length === 0) {
    // unzip answers this for any archive with no entries, Python's own included (test below).
    assert.equal(tested.status, 1);
    assert.match(tested.stdout + tested.stderr, /zipfile is empty/);
    return;
  }
  assert.equal(tested.status, 0, tested.stdout + tested.stderr);
  assert.match(tested.stdout, /No errors detected/);
  const out = newDir();
  const extracted = unzip(["-q", file, "-d", out]);
  assert.equal(extracted.status, 0, extracted.stdout + extracted.stderr);
  assert.deepEqual(tree(out), expectedTree);
}

describe("CRC-32", () => {
  test("the check value for 123456789", () => {
    assert.equal(crc32(utf8("123456789")), 0xcbf43926);
    assert.equal(crc32(new Uint8Array(0)), 0);
  });

  test("agrees with zlib's, whole and in pieces", () => {
    const data = randomBytes(70000);
    for (let length = 0; length <= 1100; length++) {
      const piece = data.subarray(0, length);
      assert.equal(crc32(piece), zlibCrc32(piece), `length ${String(length)}`);
    }
    for (const length of [4095, 4096, 4097, 65535, 65536, 65537, 70000]) {
      const piece = data.subarray(0, length);
      assert.equal(crc32(piece), zlibCrc32(piece), `length ${String(length)}`);
      const cut = Math.floor(length / 3);
      const continued = crc32(
        piece.subarray(cut),
        crc32(piece.subarray(0, cut)),
      );
      assert.equal(continued, zlibCrc32(piece));
    }
  });
});

const CASES: { name: string; items: () => Item[] }[] = [
  { name: "an empty archive", items: () => [] },
  {
    name: "a zero-byte file",
    items: () => [{ path: "empty.txt", bytes: new Uint8Array(0) }],
  },
  {
    name: "one small file",
    items: () => [{ path: "hello.txt", bytes: utf8("Hello, world!\n") }],
  },
  {
    name: "files in nested folders with UTF-8 names",
    items: () => [
      { path: "README", bytes: randomBytes(5) },
      {
        path: "Clients/Zoë Müller/2025 taxes/receipt 1.pdf",
        bytes: randomBytes(1000),
      },
      {
        path: "Clients/Zoë Müller/2025 taxes/receipt 2.pdf",
        bytes: randomBytes(70000),
      },
      { path: "Clients/日本語/メモ.txt", bytes: randomBytes(10) },
      { path: "Clients/Ελληνικά/αρχείο.csv", bytes: new Uint8Array(0) },
      { path: "Photos 📷/2025/IMG 0001.jpg", bytes: randomBytes(300000) },
    ],
  },
  {
    name: "a file in many chunks of odd sizes, some empty",
    items: () => [
      {
        path: "odd/chunks.bin",
        bytes: randomBytes(3 * MiB + 7),
        pieces: [1, 0, 3, 4093, 65537, 0, 7, 131071, 2, 99991],
      },
    ],
  },
];

for (const zip64 of [false, true]) {
  describe(zip64 ? "with ZIP64 forced" : "without ZIP64", () => {
    CASES.forEach(({ name, items }, i) => {
      test(name, async () => {
        const list = items();
        const file = await save(
          `case-${String(i)}-${String(zip64)}.zip`,
          list.map(entryOf),
          { zip64: zip64 ? "always" : "auto" },
        );
        checkArchive(file, list, zip64);
      });
    });
  });
}

test("an empty archive is the same as Python's, and unzip calls both empty", async () => {
  const ours = await save("empty-ours.zip", []);
  const theirs = join(dir, "empty-python.zip");
  const made = spawnSync("python3", [
    "-I",
    "-c",
    "import sys, zipfile; zipfile.ZipFile(sys.argv[1], 'w').close()",
    theirs,
  ]);
  assert.equal(made.status, 0);
  assert.deepEqual(readFileSync(ours), readFileSync(theirs));
  const tested = unzip(["-tq", theirs]);
  assert.equal(tested.status, 1);
  assert.match(tested.stdout + tested.stderr, /zipfile is empty/);
});

test("65,535 files: the count alone needs the ZIP64 end record", async () => {
  const count = 0xffff;
  const one = new Uint8Array([0x61]);
  const entries = Array.from({ length: count }, (_, i): ZipEntry => ({
    path: `many/${String(i)}.txt`,
    size: 1,
    modified: WHEN,
    open: () => Promise.resolve(streamOf(one)),
  }));
  const file = await save("many.zip", entries);
  const report = python(file);
  assert.equal(report.bad, null);
  assert.equal(report.entries.length, count);
  assert.equal(report.entries.at(-1)?.name, `many/${String(count - 1)}.txt`);
  assert.ok(report.zip64_end);
  // The entries themselves fit in 32 bits, so they have no ZIP64 fields (positive control above).
  assert.ok(report.entries.every((e) => !e.central_zip64 && !e.local.zip64));
  const tested = unzip(["-tq", file]);
  assert.equal(tested.status, 0, tested.stdout + tested.stderr);
  assert.match(tested.stdout, /No errors detected/);
});

test("dates are local MS-DOS dates, kept between 1980 and 2107", async () => {
  const cases: [Date, number[]][] = [
    [WHEN, WHEN_DOS],
    [new Date(1980, 0, 1, 0, 0, 1), [1980, 1, 1, 0, 0, 0]],
    [new Date(1979, 11, 31, 23, 59, 59), [1980, 1, 1, 0, 0, 0]],
    [new Date(0), [1980, 1, 1, 0, 0, 0]],
    [new Date(Number.NaN), [1980, 1, 1, 0, 0, 0]],
    [new Date(2107, 11, 31, 23, 59, 59), [2107, 12, 31, 23, 59, 58]],
    [new Date(2108, 0, 1), [2107, 12, 31, 23, 59, 58]],
  ];
  const file = await save(
    "dates.zip",
    cases.map(([modified], i) =>
      entryOf({ path: `${String(i)}.txt`, bytes: utf8("x"), modified }),
    ),
  );
  const report = python(file);
  assert.deepEqual(
    report.entries.map((e) => e.date_time),
    cases.map(([, expected]) => expected),
  );
});

describe("paths and sizes it refuses", () => {
  const refused: [string, RegExp][] = [
    ["", /path is empty/],
    ["/etc/passwd", /absolute/],
    ["/", /absolute/],
    ["C:/Windows/notepad.exe", /absolute/],
    ["c:notes.txt", /absolute/],
    ["a\\b.txt", /backslash/],
    ["..\\escape.txt", /backslash/],
    ["a\u0000b", /control character/],
    ["a\nb", /control character/],
    ["a\u001fb", /control character/],
    ["a\u007fb", /control character/],
    ["a\ud800b", /unpaired surrogate/],
    ["a\udc00", /unpaired surrogate/],
    ["a//b", /empty part/],
    ["a/", /empty part/],
    [".", /"\." or "\.\." part/],
    ["..", /"\." or "\.\." part/],
    ["../escape.txt", /"\." or "\.\." part/],
    ["a/../../escape.txt", /"\." or "\.\." part/],
    ["a/./b", /"\." or "\.\." part/],
    ["a/..", /"\." or "\.\." part/],
    ["x".repeat(0x10000), /too long/],
    ["é".repeat(0x8000), /too long/],
  ];
  // Positive control: names that only look like these are accepted.
  const accepted = [
    "a.txt",
    "...",
    "..a/a..",
    ".hidden/.env",
    "Folder/Sub folder/file name.pdf",
    "2025: notes.txt",
    "ab:c.txt",
    "😀.txt",
    "x".repeat(0xffff),
    "é".repeat(0x7fff) + "x",
  ];

  /** A test name for `path`: shortened, and with DEL shown too. */
  const label = (path: string) =>
    JSON.stringify(
      path.length > 20
        ? `${path.slice(0, 8)}… (${String(path.length)} characters)`
        : path,
    ).replaceAll("\u007f", "\\u007f");

  for (const [path, message] of refused) {
    test(`refuses ${label(path)}`, () => {
      let opened = 0;
      const good: ZipEntry = {
        ...entryOf({ path: "first.txt", bytes: utf8("x") }),
        open: () => {
          opened += 1;
          return Promise.resolve(streamOf(utf8("x")));
        },
      };
      const bad = entryOf({ path, bytes: utf8("x") });
      assert.throws(() => zipStream([good, bad]), { message });
      assert.equal(opened, 0);
    });
  }

  test("accepts names that only look like those", async () => {
    let opened = 0;
    const entries = accepted.map((path) => ({
      ...entryOf({ path, bytes: utf8("x") }),
      open: () => {
        opened += 1;
        return Promise.resolve(streamOf(utf8("x")));
      },
    }));
    const { bytes, error } = await collect(zipStream(entries));
    assert.equal(error, undefined);
    assert.ok(hasSignature(bytes, SIG.end));
    assert.equal(opened, accepted.length);
  });

  test("refuses a path given twice", () => {
    const a = entryOf({ path: "a/b.txt", bytes: utf8("1") });
    const b = entryOf({ path: "a/b.txt", bytes: utf8("2") });
    assert.throws(() => zipStream([a, b]), { message: /path is repeated/ });
    zipStream([a, entryOf({ path: "a/c.txt", bytes: utf8("2") })]);
  });

  test("refuses a size that is not a whole number of bytes", () => {
    for (const size of [-1, 1.5, Number.NaN, Infinity, 2 ** 53]) {
      const entry = { ...entryOf({ path: "a", bytes: utf8("x") }), size };
      assert.throws(() => zipStream([entry]), {
        message: /size is not a whole number/,
      });
    }
    for (const size of [0, 2 ** 53 - 1]) {
      zipStream([{ ...entryOf({ path: "a", bytes: utf8("x") }), size }]);
    }
  });
});

describe("a file that does not match its entry", () => {
  const bytes = new Uint8Array(10).fill(0x61);
  const headerLength = 30 + "a.txt".length;

  /** An entry of `size` whose stream gives `pieces` and then ends as `ending` says. */
  function entryWith(
    size: number,
    pieces: Uint8Array[],
    ending: "close" | "stay open" | Error = "close",
  ) {
    const state = { cancelled: [] as unknown[] };
    const entry: ZipEntry = {
      path: "a.txt",
      size,
      modified: WHEN,
      open: () => {
        let index = 0;
        return Promise.resolve(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                const piece = pieces[index++];
                if (piece) controller.enqueue(piece);
                else if (ending === "close") controller.close();
                else if (ending instanceof Error) controller.error(ending);
              },
              cancel(reason) {
                state.cancelled.push(reason);
              },
            },
            { highWaterMark: 0 },
          ),
        );
      },
    };
    return { entry, state };
  }

  test("positive control: the same file with the right size", async () => {
    const { entry } = entryWith(10, [bytes.subarray(0, 6), bytes.subarray(6)]);
    const { bytes: out, error } = await collect(zipStream([entry]));
    assert.equal(error, undefined);
    assert.ok(hasSignature(out, SIG.descriptor));
    assert.ok(hasSignature(out, SIG.end));
  });

  test("more bytes than its size: fails at the first byte too many", async () => {
    const { entry } = entryWith(10, [
      bytes.subarray(0, 6),
      bytes.subarray(0, 6),
    ]);
    const { bytes: out, error } = await collect(zipStream([entry]));
    assert.match(String(error), /more bytes than its size/);
    assert.equal(out.length, headerLength + 6);
    assert.ok(!hasSignature(out, SIG.descriptor));
    assert.ok(!hasSignature(out, SIG.end));
  });

  test("more bytes than its size: its stream is cancelled", async () => {
    const { entry, state } = entryWith(10, [new Uint8Array(11)], "stay open");
    const { error } = await collect(zipStream([entry]));
    assert.match(String(error), /more bytes than its size/);
    assert.deepEqual(state.cancelled, [error]);
  });

  test("fewer bytes than its size", async () => {
    const { entry } = entryWith(10, [bytes.subarray(0, 9)]);
    const { bytes: out, error } = await collect(zipStream([entry]));
    assert.match(String(error), /fewer bytes than its size/);
    assert.ok(!hasSignature(out, SIG.descriptor));
    assert.ok(!hasSignature(out, SIG.end));
  });

  test("a stream that fails after all its bytes", async () => {
    const failure = new Error("decryption failed");
    const { entry } = entryWith(10, [bytes], failure);
    const { bytes: out, error } = await collect(zipStream([entry]));
    assert.equal(error, failure);
    assert.ok(!hasSignature(out, SIG.descriptor));
    assert.ok(!hasSignature(out, SIG.end));
  });

  test("a stream that gives something other than bytes", async () => {
    const { entry } = entryWith(3, ["abc" as unknown as Uint8Array]);
    const { bytes: out, error } = await collect(zipStream([entry]));
    assert.match(String(error), /other than bytes/);
    assert.ok(!hasSignature(out, SIG.end));
  });

  test("open() rejecting fails the archive, and later files are not opened", async () => {
    const failure = new Error("download refused");
    let laterOpened = 0;
    const entries: ZipEntry[] = [
      entryOf({ path: "first.txt", bytes }),
      {
        path: "second.txt",
        size: 0,
        modified: WHEN,
        open: () => Promise.reject(failure),
      },
      {
        ...entryOf({ path: "third.txt", bytes }),
        open: () => {
          laterOpened += 1;
          return Promise.resolve(streamOf(bytes));
        },
      },
    ];
    const { bytes: out, error } = await collect(zipStream(entries));
    assert.equal(error, failure);
    assert.ok(hasSignature(out, SIG.descriptor)); // the first file was written
    assert.ok(!hasSignature(out, SIG.end));
    assert.equal(laterOpened, 0);
  });
});

describe("streaming", () => {
  test("opens each file only when the one before has ended", async () => {
    const events: string[] = [];
    const entries = [0, 1, 2].map((i): ZipEntry => ({
      path: `${String(i)}.bin`,
      size: 3 * 1000,
      modified: WHEN,
      open: () => {
        events.push(`open ${String(i)}`);
        const inner = streamOf(randomBytes(3000), [1000]).getReader();
        return Promise.resolve(
          new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                const { done, value } = await inner.read();
                if (done) {
                  events.push(`end ${String(i)}`);
                  controller.close();
                } else controller.enqueue(value);
              },
            },
            { highWaterMark: 0 },
          ),
        );
      },
    }));
    const { error } = await collect(zipStream(entries));
    assert.equal(error, undefined);
    assert.deepEqual(events, [
      "open 0",
      "end 0",
      "open 1",
      "end 1",
      "open 2",
      "end 2",
    ]);
  });

  test("reads a file no faster than the archive is read", async () => {
    let pulls = 0;
    const entry: ZipEntry = {
      path: "slow.bin",
      size: 100 * 1000,
      modified: WHEN,
      open: () =>
        Promise.resolve(
          new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                pulls += 1;
                if (pulls > 100) controller.close();
                else controller.enqueue(new Uint8Array(1000));
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    };
    const reader = zipStream([entry]).getReader();
    for (let i = 0; i < 6; i++) await reader.read(); // the header, then 5 chunks
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(pulls >= 5, `pulled ${String(pulls)} times`); // positive control
    assert.ok(pulls <= 7, `pulled ${String(pulls)} times`);
    await reader.cancel();
  });

  test("cancelling the archive cancels the file being read, and opens no more", async () => {
    const cancelled: unknown[] = [];
    let opened = 0;
    const entries = [0, 1].map((i): ZipEntry => ({
      path: `${String(i)}.bin`,
      size: 10 * 1000,
      modified: WHEN,
      open: () => {
        opened += 1;
        const inner = streamOf(randomBytes(10000), [1000]).getReader();
        return Promise.resolve(
          new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                const { done, value } = await inner.read();
                if (done) controller.close();
                else controller.enqueue(value);
              },
              cancel(reason) {
                cancelled.push(reason);
              },
            },
            { highWaterMark: 0 },
          ),
        );
      },
    }));
    const reader = zipStream(entries).getReader();
    for (let i = 0; i < 3; i++) await reader.read();
    assert.equal(opened, 1); // positive control: the first file is being read
    const reason = new Error("the user stopped the download");
    await reader.cancel(reason);
    assert.deepEqual(cancelled, [reason]);
    assert.equal(opened, 1);
  });
});

describe("cancelling while a file is being opened", () => {
  test("cancels its stream once it opens", async () => {
    const cancelled: unknown[] = [];
    const opening: { resolve?: (stream: ReadableStream<Uint8Array>) => void } =
      {};
    const entry: ZipEntry = {
      path: "a.bin",
      size: 1,
      modified: WHEN,
      open: () =>
        new Promise((resolve) => {
          opening.resolve = resolve;
        }),
    };
    const reader = zipStream([entry]).getReader();
    const pending = reader.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const reason = new Error("the user stopped the download");
    await reader.cancel(reason);
    assert.deepEqual(await pending, { done: true, value: undefined });
    assert.ok(opening.resolve); // positive control: open() was called
    opening.resolve(
      new ReadableStream<Uint8Array>({
        cancel(why) {
          cancelled.push(why);
        },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(cancelled, [reason]);
  });
});

// Memory stays flat: 200 MiB pass through and are dropped as they come out, while the memory still
// held after a forced garbage collection is sampled. Each source chunk is a fresh array, so a writer
// that kept them would show.
test("200 MiB at flat memory", async () => {
  const gc = (globalThis as { gc?: () => void }).gc;
  assert.ok(gc, "run with node --expose-gc");
  const SIZE = 200 * MiB;
  const SAMPLE_EVERY = 25 * MiB;
  const retained: number[] = [];
  const sample = () => {
    gc();
    gc();
    const { heapUsed, arrayBuffers } = process.memoryUsage();
    retained.push((heapUsed + arrayBuffers) / MiB);
  };

  let produced = 0;
  let sentCrc = 0;
  const big: ZipEntry = {
    path: "memory/big.bin",
    size: SIZE,
    modified: WHEN,
    open: () =>
      Promise.resolve(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (produced >= SIZE) {
              controller.close();
              return;
            }
            const index = produced / MiB;
            const chunk = new Uint8Array(MiB).fill(index & 0xff);
            new DataView(chunk.buffer).setUint32(0, index);
            sentCrc = zlibCrc32(chunk, sentCrc);
            produced += chunk.length;
            controller.enqueue(chunk);
          },
        }),
      ),
  };
  const small = entryOf({ path: "memory/after.txt", bytes: utf8("after\n") });

  // Where the big file's data and its data descriptor lie in the archive (4.3.7, 4.3.9).
  const dataStart = 30 + big.path.length;
  const dataEnd = dataStart + SIZE;
  const descriptor = new Uint8Array(16);
  let outCrc = 0;
  let total = 0;
  await zipStream([big, small]).pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        const start = total;
        const end = start + chunk.length;
        const from = Math.max(start, dataStart);
        const to = Math.min(end, dataEnd);
        if (from < to)
          outCrc = zlibCrc32(chunk.subarray(from - start, to - start), outCrc);
        for (
          let at = Math.max(start, dataEnd);
          at < Math.min(end, dataEnd + 16);
          at++
        )
          descriptor[at - dataEnd] = chunk[at - start] ?? 0;
        total = end;
        if (Math.floor(end / SAMPLE_EVERY) > Math.floor(start / SAMPLE_EVERY))
          sample();
      },
    }),
  );

  // The fixture is the size asked for.
  assert.equal(produced, SIZE);
  const entryBytes = (path: string, size: number) =>
    30 + path.length + size + 16 + 46 + path.length;
  assert.equal(
    total,
    entryBytes(big.path, SIZE) + entryBytes(small.path, small.size) + 22,
  );
  assert.equal(outCrc, sentCrc);
  const view = new DataView(descriptor.buffer);
  assert.equal(view.getUint32(0, true), SIG.descriptor);
  assert.equal(view.getUint32(4, true), sentCrc);
  assert.equal(view.getUint32(8, true), SIZE);
  assert.equal(view.getUint32(12, true), SIZE);

  assert.ok(retained.length >= 7, `only ${String(retained.length)} samples`);
  const [low, high] = [Math.min(...retained), Math.max(...retained)];
  assert.ok(
    high - low < 32,
    `retained memory grew from ${low.toFixed(1)} to ${high.toFixed(1)} MiB`,
  );
  console.log(
    `retained after GC, MiB: ${retained.map((m) => m.toFixed(1)).join(" ")}`,
  );
});

// Opt in with ZIP_LARGE=1: a 4.25 GiB file, then two small ones whose headers lie past 4 GiB, written to
// disk and read back by both readers. Needs about 4.3 GiB of free disk space.
test(
  "4.25 GiB, then two small files past 4 GiB",
  {
    skip: process.env["ZIP_LARGE"] !== "1" && "set ZIP_LARGE=1 to run it",
    timeout: 30 * 60 * 1000,
  },
  async () => {
    const SIZE = 4 * 1024 * MiB + 256 * MiB;
    let produced = 0;
    const sent = createHash("sha256");
    let sentCrc = 0;
    const big: ZipEntry = {
      path: "large/big.bin",
      size: SIZE,
      modified: WHEN,
      open: () =>
        Promise.resolve(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (produced >= SIZE) {
                controller.close();
                return;
              }
              const index = produced / MiB;
              const chunk = new Uint8Array(MiB).fill((index * 37) & 0xff);
              new DataView(chunk.buffer).setUint32(0, index);
              sent.update(chunk);
              sentCrc = zlibCrc32(chunk, sentCrc);
              produced += chunk.length;
              controller.enqueue(chunk);
            },
          }),
        ),
    };
    const smalls: Item[] = [
      { path: "large/after 1.txt", bytes: randomBytes(1000) },
      { path: "large/after 2.txt", bytes: utf8("the end\n") },
    ];
    const started = Date.now();
    const file = await save("large.zip", [big, ...smalls.map(entryOf)]);
    const written = Date.now();
    assert.equal(produced, SIZE);
    assert.ok(statSync(file).size > SIZE);

    const report = python(file);
    const read = Date.now();
    assert.equal(report.bad, null);
    assert.ok(report.zip64_end);
    assert.deepEqual(
      report.entries.map((e) => [e.name, e.size, e.sha256, e.crc]),
      [
        [big.path, SIZE, sent.digest("hex"), sentCrc],
        ...smalls.map((s) => [
          s.path,
          s.bytes.length,
          sha256(s.bytes),
          zlibCrc32(s.bytes),
        ]),
      ],
    );
    for (const e of report.entries) {
      assert.equal(e.version, 45);
      assert.ok(e.central_zip64 && e.local.zip64);
      assert.equal(e.descriptor.crc, e.crc);
      assert.deepEqual(e.descriptor.sizes, [e.size, e.size]);
    }
    // ZIP64 for its size, then for their offsets alone.
    assert.ok(report.entries.slice(1).every((e) => e.offset > MAX32));

    const tested = unzip(["-tq", file]);
    assert.equal(tested.status, 0, tested.stdout + tested.stderr);
    assert.match(tested.stdout, /No errors detected/);
    const listed = unzip(["-Z1", file]);
    assert.equal(listed.status, 0);
    assert.deepEqual(listed.stdout.trim().split("\n"), [
      big.path,
      ...smalls.map((s) => s.path),
    ]);
    console.log(
      `ZIP_LARGE: ${String(statSync(file).size)} bytes; written in ${String((written - started) / 1000)} s, Python in ${String((read - written) / 1000)} s, unzip in ${String((Date.now() - read) / 1000)} s`,
    );
    console.log(`ZIP_LARGE unzip -tq: ${tested.stdout.trim()}`);
    rmSync(file);
  },
);

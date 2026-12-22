// Names for saved files and for the entries of a .zip. They come from senders, so they are made safe to
// save on every system, and made unique within one .zip, whose writer refuses two entries with one path.

// Separators, control characters, lone surrogates and the characters Windows refuses in a name; and the
// characters that turn the direction of the text around them, with which "x\u202efdp.exe" reads
// "xexe.pdf". Names in any script, right-to-left ones too, need none of these.
const UNSAFE =
  // eslint-disable-next-line no-control-regex
  /[/\\<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\u{d800}-\u{dfff}]/gu;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/iu;

/** A name safe to save as a file, or as one folder name. */
export function safeName(name: string): string {
  const cleaned = name.replace(UNSAFE, "_").replace(/[. ]+$/u, "");
  if (cleaned === "") return "file";
  return RESERVED.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Two names that one system or another would take for the same. */
const key = (path: string) => path.normalize("NFC").toLowerCase();

/** "name (2).ext", the way a computer names a second copy. */
function numbered(path: string, n: number): string {
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const [stem, ext] =
    dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return `${path.slice(0, slash + 1)}${stem} (${String(n)})${ext}`;
}

/**
 * Each file's path in a .zip, from its folder names and name: made safe, and unique even ignoring case
 * and Unicode form. A file is renamed, never a folder, so the folders stay as sent.
 */
export function zipPaths(
  files: readonly { path: string; name: string }[],
): string[] {
  const paths = files.map((file) =>
    [...(file.path === "" ? [] : file.path.split("/")), file.name]
      .map(safeName)
      .join("/"),
  );
  const taken = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; depth++)
      taken.add(key(parts.slice(0, depth).join("/")));
  }
  return paths.map((path) => {
    let unique = path;
    for (let n = 2; taken.has(key(unique)); n++) unique = numbered(path, n);
    taken.add(key(unique));
    return unique;
  });
}

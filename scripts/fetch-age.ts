// Downloads the pinned age command-line tool into .tools/age/, for the interoperability tests.
// The archive hashes were recorded from the age v1.4.0 GitHub release on 2026-12-17.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

const VERSION = "v1.4.0";
const ARCHIVE_SHA256: Record<string, string> = {
  "darwin-arm64":
    "4df1e454ac5385da12332df159e74c1c834cd59aac80dc084d0dcac3a9ce4876",
  "linux-amd64":
    "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd",
};

const platform = `${process.platform}-${process.arch === "x64" ? "amd64" : process.arch}`;
const expected = ARCHIVE_SHA256[platform];
if (!expected) {
  console.error(`fetch-age: no pinned age archive for ${platform}`);
  process.exit(1);
}
const marker = `.tools/age/${VERSION}`;
if (existsSync(marker)) process.exit(0);

const name = `age-${VERSION}-${platform}.tar.gz`;
const response = await fetch(
  `https://github.com/FiloSottile/age/releases/download/${VERSION}/${name}`,
);
if (!response.ok)
  throw new Error(`fetch-age: download failed with ${String(response.status)}`);
const archive = new Uint8Array(await response.arrayBuffer());
const actual = createHash("sha256").update(archive).digest("hex");
if (actual !== expected)
  throw new Error(
    `fetch-age: ${name} has SHA-256 ${actual}, expected ${expected}`,
  );

rmSync(".tools/age", { recursive: true, force: true });
mkdirSync(".tools", { recursive: true });
writeFileSync(`.tools/${name}`, archive);
const tar = spawnSync("tar", ["-xzf", name, "age/age", "age/age-keygen"], {
  cwd: ".tools",
  stdio: "inherit",
});
rmSync(`.tools/${name}`);
if (tar.status !== 0)
  throw new Error("fetch-age: extracting the archive failed");
writeFileSync(marker, "");
console.log(`fetch-age: age ${VERSION} is in .tools/age/`);

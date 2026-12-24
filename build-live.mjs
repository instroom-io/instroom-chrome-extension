// build-live.mjs — make the Chrome Web Store (live) build of the extension.
//
//   node build-live.mjs
//
// The repo folder itself is the STAGING build: load it unpacked and it talks
// to staging-instroom.vercel.app (and localhost:3000 for local dev).
// This script copies it to dist/live/, points it at https://instroom.io only,
// and zips it as dist/instroom-extension-<version>.zip for the store upload.

import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const LIVE_ORIGIN = "https://instroom.io";
const TEST_ORIGINS = ["https://staging-instroom.vercel.app", "http://localhost:3000"];
const FILES = ["manifest.json", "background.js", "content.js", "instroom.html", "instroom.css", "instroom.js", "images", "LICENSE"];

const out = join("dist", "live");
rmSync("dist", { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of FILES) if (existsSync(f)) cpSync(f, join(out, f), { recursive: true });

// manifest: drop the staging/localhost addresses.
const manifestPath = join(out, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const isTest = (p) => TEST_ORIGINS.some((o) => p.startsWith(o));
manifest.host_permissions = manifest.host_permissions.filter((p) => !isTest(p));
manifest.externally_connectable.matches = manifest.externally_connectable.matches.filter((p) => !isTest(p));
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

// background.js: only instroom.io may connect, and Connect opens instroom.io.
const bgPath = join(out, "background.js");
let bg = readFileSync(bgPath, "utf8");
const swap = (re, line) => {
  if (!re.test(bg)) throw new Error(`build-live: couldn't find ${re} in background.js`);
  bg = bg.replace(re, line);
};
swap(/^const APP_ORIGINS = \[.*\];$/m, `const APP_ORIGINS = ["${LIVE_ORIGIN}"];`);
swap(/^const DEFAULT_APP_ORIGIN = ".*";$/m, `const DEFAULT_APP_ORIGIN = "${LIVE_ORIGIN}";`);
writeFileSync(bgPath, bg);

// Safety check: nothing in the live build may point at staging or localhost.
for (const f of ["manifest.json", "background.js", "content.js", "instroom.js", "instroom.html"]) {
  const text = readFileSync(join(out, f), "utf8");
  for (const o of TEST_ORIGINS) {
    if (text.includes(o)) throw new Error(`build-live: ${f} still mentions ${o}`);
  }
}

const zip = join("dist", `instroom-extension-${manifest.version}.zip`);
const entries = FILES.filter((f) => existsSync(join(out, f)));
execFileSync("tar", ["-a", "-c", "-f", join("..", "..", zip), ...entries], { cwd: out, stdio: "inherit" });

console.log(`Live build ready (version ${manifest.version}):`);
console.log(`  folder: ${out}`);
console.log(`  zip:    ${zip}  <- upload this to the Chrome Web Store`);

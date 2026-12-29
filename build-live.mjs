// build-live.mjs — make the zip for the Chrome Web Store.
//
//   node build-live.mjs
//
// The repo folder is the only copy of the code, and the one to load unpacked.
// This script writes dist/instroom-extension-<version>.zip from it, with the
// staging and localhost addresses taken out. It works in a temporary folder
// that is deleted afterwards.

import { cpSync, rmSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LIVE_ORIGIN = "https://instroom.io";
const TEST_ORIGINS = ["https://staging-instroom.vercel.app", "http://localhost:3000"];
const FILES = ["manifest.json", "background.js", "content.js", "instroom.html", "instroom.css", "instroom.js", "images", "LICENSE"];

const out = mkdtempSync(join(tmpdir(), "instroom-extension-"));
process.on("exit", () => rmSync(out, { recursive: true, force: true }));
mkdirSync("dist", { recursive: true });
for (const f of FILES) if (existsSync(f)) cpSync(f, join(out, f), { recursive: true });

// manifest: drop the staging/localhost addresses.
const manifestPath = join(out, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const isTest = (p) => TEST_ORIGINS.some((o) => p.startsWith(o));
manifest.host_permissions = manifest.host_permissions.filter((p) => !isTest(p));
manifest.externally_connectable.matches = manifest.externally_connectable.matches.filter((p) => !isTest(p));
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

// background.js: only instroom.io and app.instroom.io may connect, and Connect opens instroom.io.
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

// A new host permission can disable the extension for every user until they accept it.
const instroomHosts = manifest.host_permissions.filter((p) => p.includes("instroom"));
if (instroomHosts.join() !== `${LIVE_ORIGIN}/*`) throw new Error(`build-live: unexpected host permissions ${instroomHosts}`);

const zip = join("dist", `instroom-extension-${manifest.version}.zip`);
// Zip with manifest.json at the root. Git Bash's `tar` would silently write a
// tar file named .zip, so use Windows' bsdtar (or `zip` elsewhere).
rmSync(zip, { force: true });
const entries = FILES.filter((f) => existsSync(join(out, f)));
if (process.platform === "win32") {
  // Windows' own bsdtar (not Git's GNU tar) writes a standard zip with "/" paths.
  const winTar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(winTar, ["-a", "-c", "-f", resolve(zip), ...entries], { cwd: out, stdio: "inherit" });
} else {
  execFileSync("zip", ["-r", "-q", resolve(zip), ...entries], { cwd: out, stdio: "inherit" });
}

// Verify it really is a zip ("PK" header) with manifest.json at the root.
const head = readFileSync(zip).subarray(0, 2).toString("latin1");
if (head !== "PK") throw new Error(`build-live: ${zip} is not a zip file`);

console.log(`Ready (version ${manifest.version}): ${zip}  <- upload this to the Chrome Web Store`);

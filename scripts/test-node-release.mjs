import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

const repoRoot = process.cwd();
const egg = YAML.parse(
  fs.readFileSync(path.join(repoRoot, "eggs/nodejs-24/egg.yaml"), "utf8"),
);
const installRaw = egg.scripts.installation.script;
const startupRaw = egg.startup_commands.Default;

assert.ok(
  typeof startupRaw === "string" &&
    startupRaw.length > 0 &&
    !startupRaw.includes("\n"),
  "node egg startup command must be a single line",
);

const workspace = fs.mkdtempSync(
  path.join(process.env.TMPDIR || os.tmpdir(), "pelican-node-release-"),
);
const sandbox = path.join(workspace, "sandbox");
const volume = path.join(sandbox, "volume");
const binDir = path.join(sandbox, "bin");
const fakeBinDir = path.join(sandbox, "fakebin");
const assetsDir = path.join(sandbox, "assets");
const caFile = path.join(sandbox, "ca-certificates.crt");
const latestFile = path.join(sandbox, "latest.txt");
const ghLog = path.join(sandbox, "gh.log");
const fakeGhPath = path.join(fakeBinDir, "gh");
const realMv = execFileSync("which", ["mv"], { encoding: "utf8" }).trim();

fs.mkdirSync(volume, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(fakeBinDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(caFile, "SYNTHETIC_CA\n");
fs.writeFileSync(ghLog, "");
fs.symlinkSync(process.execPath, path.join(binDir, "node"));

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function readFile(file) {
  return fs.readFileSync(file, "utf8");
}

function writeExecutable(file, content) {
  writeFile(file, content);
  fs.chmodSync(file, 0o755);
}

const fakeGh = `#!/bin/bash
set -euo pipefail
[ "\${1:-}" = "release" ] || { echo "unexpected gh command: \$*" >&2; exit 2; }
shift
cmd="\${1:-}"
shift || true
[ -n "\${GH_TOKEN:-}" ] || { echo "missing GH_TOKEN" >&2; exit 3; }
[ -n "\${GH_CONFIG_DIR:-}" ] || { echo "missing GH_CONFIG_DIR" >&2; exit 3; }
[ -n "\${SSL_CERT_FILE:-}" ] && [ -f "\$SSL_CERT_FILE" ] || { echo "missing SSL_CERT_FILE" >&2; exit 4; }
case "\$cmd" in
  view)
    cat "\$FAKE_GH_LATEST"
    ;;
  download)
    tag="\${1:-}"
    shift || true
    dir=""
    asset=""
    while [ "\$#" -gt 0 ]; do
      case "\$1" in
        --repo) shift 2 ;;
        --pattern) asset="\${2:-}"; shift 2 ;;
        --dir) dir="\${2:-}"; shift 2 ;;
        --clobber) shift ;;
        *) echo "unexpected gh download argument: \$1" >&2; exit 2 ;;
      esac
    done
    [ -n "\$tag" ] && [ -n "\$dir" ] && [ -n "\$asset" ] || { echo "incomplete gh download" >&2; exit 2; }
    printf '%s %s\\n' "\$tag" "\$asset" >> "\$FAKE_GH_LOG"
    src="\$FAKE_GH_ASSETS/\$tag/\$asset"
    [ -f "\$src" ] || { echo "missing fake asset \$src" >&2; exit 1; }
    cp "\$src" "\$dir/\$asset"
    ;;
  *)
    echo "unexpected gh release command: \$cmd" >&2
    exit 2
    ;;
esac
`;
writeExecutable(fakeGhPath, fakeGh);
writeExecutable(
  path.join(fakeBinDir, "apt"),
  `#!/bin/bash
exit 0
`,
);
writeExecutable(
  path.join(fakeBinDir, "update-ca-certificates"),
  `#!/bin/bash
exit 0
`,
);
writeExecutable(
  path.join(fakeBinDir, "mv"),
  `#!/bin/bash
if [ -n "\${FAIL_MV_TARGET:-}" ] && [ "\$#" -ge 2 ]; then
  src="\${@: -2:1}"
  dst="\${@: -1}"
  if [ "\$dst" = "\$FAIL_MV_TARGET" ] && [[ "\$src" == *"/stage/"* ]]; then
    echo "simulated promotion failure for \$dst" >&2
    exit 1
  fi
fi
exec "${realMv}" "$@"
`,
);

function adapt(script) {
  return script
    .replaceAll("/mnt/server", volume)
    .replaceAll("/home/container", volume)
    .replaceAll("/usr/bin/gh", fakeGhPath)
    .replaceAll("/etc/ssl/certs/ca-certificates.crt", caFile);
}

const installScriptPath = path.join(sandbox, "install.sh");
writeFile(installScriptPath, adapt(installRaw));
const startupScript = adapt(startupRaw);

function baseEnv(extra = {}) {
  return {
    PATH: `${binDir}:${fakeBinDir}:/usr/bin:/bin`,
    HOME: sandbox,
    LC_ALL: "C",
    ACCESS_TOKEN: "synthetic-token",
    RELEASE_REPO: "owner/repo",
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "",
    RELEASE_STRIP_COMPONENTS: "0",
    AUTO_UPDATE: "0",
    MAIN_FILE: "index.js",
    NODE_ARGS: "",
    FAKE_GH_LATEST: latestFile,
    FAKE_GH_ASSETS: assetsDir,
    FAKE_GH_LOG: ghLog,
    FAIL_MV_TARGET: "",
    ...extra,
  };
}

function runInstall(options = {}, extraEnv = {}) {
  return spawnSync("bash", [installScriptPath], {
    cwd: volume,
    encoding: "utf8",
    env: baseEnv({ ...options, ...extraEnv }),
  });
}

function runStartup(options = {}, extraEnv = {}) {
  return spawnSync("bash", ["-c", startupScript], {
    cwd: volume,
    encoding: "utf8",
    env: baseEnv({ ...options, ...extraEnv }),
  });
}

function assertSuccess(result, label) {
  assert.equal(
    result.status,
    0,
    `${label}: exit ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
}

function combined(result) {
  return `${result.stdout}\n${result.stderr}`;
}

function writeLatest(tag) {
  writeFile(latestFile, `${tag}\n`);
}

function assetPath(tag, asset) {
  return path.join(assetsDir, tag, asset);
}

function createArchive(tag, asset, files, entries, symlinks = []) {
  const stage = path.join(workspace, "stages", `${tag}-${asset}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    writeFile(path.join(stage, file), content);
  }
  for (const [link, target] of symlinks) {
    fs.mkdirSync(path.dirname(path.join(stage, link)), { recursive: true });
    fs.symlinkSync(target, path.join(stage, link));
  }
  const output = assetPath(tag, asset);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  execFileSync("tar", ["-czf", output, "-C", stage, ...entries]);
  return output;
}

function indexSource(version) {
  return `console.log("node-ready ${version}");\n`;
}

function readManifest() {
  return readFile(path.join(volume, ".pelican/release-entries"));
}

function assertManifest(entries) {
  assert.equal(readManifest(), `${[...entries].sort().join("\n")}\n`);
}

function assertProtectedState() {
  assert.equal(readFile(path.join(volume, ".env")), "LOCAL_ENV\n");
  assert.equal(readFile(path.join(volume, "data/keep.txt")), "LOCAL_DATA\n");
  assert.equal(
    readFile(path.join(volume, ".pelican/sentinel.txt")),
    "LOCAL_PELICAN\n",
  );
  assert.equal(readFile(path.join(volume, "operator-note.txt")), "KEEP\n");
  assert.equal(fs.existsSync(path.join(volume, "data/evil.txt")), false);
  assert.equal(fs.existsSync(path.join(volume, ".pelican/evil.txt")), false);
}

function assertNoTemporaryState() {
  const pelican = path.join(volume, ".pelican");
  const leftovers = fs
    .readdirSync(pelican)
    .filter(
      (name) =>
        name.startsWith("update.") ||
        name.startsWith("release-version.tmp.") ||
        name.startsWith("release-entries.tmp."),
    );
  assert.deepEqual(leftovers, [], `temporary files left behind: ${leftovers}`);
}

try {
  writeFile(path.join(volume, ".env"), "LOCAL_ENV\n");
  writeFile(path.join(volume, "data/keep.txt"), "LOCAL_DATA\n");
  writeFile(path.join(volume, "operator-note.txt"), "KEEP\n");
  writeFile(path.join(volume, ".pelican/sentinel.txt"), "LOCAL_PELICAN\n");
  writeFile(path.join(volume, ".pelican/gh"), "OLD_GH\n");
  writeFile(path.join(volume, ".pelican/ca-certificates.crt"), "OLD_CA\n");

  // 1. Install release with a directory, nested symlink and reserved paths
  // in the archive.
  createArchive(
    "v1.0.0",
    "app-v1.0.0.tar.gz",
    {
      "index.js": indexSource("v1.0.0"),
      "dist/a.txt": "DIST_V1\n",
      "dist/.hidden": "HIDDEN\n",
      ".env": "ARCHIVE_ENV\n",
      "data/keep.txt": "ARCHIVE_DATA\n",
      "data/evil.txt": "ARCHIVE_EVIL\n",
      ".pelican/evil.txt": "ARCHIVE_PELICAN\n",
    },
    ["index.js", "dist", ".env", "data", ".pelican"],
    [["dist/link.txt", "a.txt"]],
  );
  writeLatest("v1.0.0");
  let result = runInstall({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.0.0.tar.gz",
    RELEASE_STRIP_COMPONENTS: "0",
  });
  assertSuccess(result, "install malicious node release");
  assert.ok(result.stdout.includes("installed v1.0.0"));
  assert.equal(readFile(path.join(volume, "index.js")), indexSource("v1.0.0"));
  assert.equal(readFile(path.join(volume, "dist/a.txt")), "DIST_V1\n");
  assert.equal(readFile(path.join(volume, "dist/.hidden")), "HIDDEN\n");
  assert.ok(fs.lstatSync(path.join(volume, "dist/link.txt")).isSymbolicLink());
  assert.equal(fs.readlinkSync(path.join(volume, "dist/link.txt")), "a.txt");
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.0.0\n",
  );
  assertManifest(["dist", "index.js"]);
  assertProtectedState();
  assertNoTemporaryState();

  // 2. Startup executes the current release without updating.
  result = runStartup({ AUTO_UPDATE: "0" });
  assertSuccess(result, "node startup without update");
  assert.ok(result.stdout.includes("node-ready v1.0.0"), combined(result));

  // 3. Update replaces top-level directories and removes obsolete entries.
  createArchive(
    "v2.0.0",
    "app-v2.0.0.tar.gz",
    {
      "index.js": indexSource("v2.0.0"),
      "assets/b.txt": "ASSETS_V2\n",
    },
    ["index.js", "assets"],
  );
  writeLatest("v2.0.0");
  result = runStartup({
    AUTO_UPDATE: "1",
    RELEASE_ASSET: "app-v2.0.0.tar.gz",
  });
  assertSuccess(result, "node auto-update v2");
  assert.ok(result.stdout.includes("node-ready v2.0.0"), combined(result));
  assert.equal(fs.existsSync(path.join(volume, "dist")), false);
  assert.equal(readFile(path.join(volume, "assets/b.txt")), "ASSETS_V2\n");
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v2.0.0\n",
  );
  assertManifest(["assets", "index.js"]);
  assertProtectedState();
  assertNoTemporaryState();

  // 4. Rollback restores the removed directory and its symlink.
  result = runStartup({
    AUTO_UPDATE: "1",
    RELEASE_TAG: "v1.0.0",
    RELEASE_ASSET: "app-v1.0.0.tar.gz",
  });
  assertSuccess(result, "node rollback to v1");
  assert.ok(result.stdout.includes("node-ready v1.0.0"), combined(result));
  assert.equal(fs.existsSync(path.join(volume, "assets")), false);
  assert.equal(readFile(path.join(volume, "dist/a.txt")), "DIST_V1\n");
  assert.ok(fs.lstatSync(path.join(volume, "dist/link.txt")).isSymbolicLink());
  assert.equal(fs.readlinkSync(path.join(volume, "dist/link.txt")), "a.txt");
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.0.0\n",
  );
  assertManifest(["dist", "index.js"]);
  assertProtectedState();
  assertNoTemporaryState();

  // 5. Promotion failure restores replaced and removed entries.
  createArchive(
    "v3.0.0",
    "app-v3.0.0.tar.gz",
    {
      "index.js": indexSource("v3.0.0"),
      "newdir/file.txt": "NEW\n",
    },
    ["index.js", "newdir"],
  );
  writeLatest("v3.0.0");
  result = runStartup(
    {
      AUTO_UPDATE: "1",
      RELEASE_ASSET: "app-v3.0.0.tar.gz",
    },
    { FAIL_MV_TARGET: path.join(volume, "newdir") },
  );
  assertSuccess(result, "node promotion failure");
  assert.ok(combined(result).includes("simulated promotion failure"));
  assert.ok(result.stdout.includes("node-ready v1.0.0"), combined(result));
  assert.equal(readFile(path.join(volume, "index.js")), indexSource("v1.0.0"));
  assert.equal(readFile(path.join(volume, "dist/a.txt")), "DIST_V1\n");
  assert.ok(fs.lstatSync(path.join(volume, "dist/link.txt")).isSymbolicLink());
  assert.equal(fs.existsSync(path.join(volume, "newdir")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.0.0\n",
  );
  assertManifest(["dist", "index.js"]);
  assertProtectedState();
  assertNoTemporaryState();

  // 6. Invalid manifest aborts before changing the volume.
  createArchive(
    "v4.0.0",
    "app-v4.0.0.tar.gz",
    { "index.js": indexSource("v4.0.0") },
    ["index.js"],
  );
  writeFile(path.join(volume, ".pelican/release-entries"), "../escape\n");
  writeLatest("v4.0.0");
  result = runStartup({
    AUTO_UPDATE: "1",
    RELEASE_ASSET: "app-v4.0.0.tar.gz",
  });
  assertSuccess(result, "node corrupt manifest update");
  assert.ok(
    combined(result).includes("invalid release manifest entry"),
    combined(result),
  );
  assert.ok(result.stdout.includes("node-ready v1.0.0"), combined(result));
  assert.equal(readFile(path.join(volume, "index.js")), indexSource("v1.0.0"));
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.0.0\n",
  );
  assertProtectedState();
  assertNoTemporaryState();

  process.stdout.write("ok node synthetic release contract tests\n");
} finally {
  fs.rmSync(workspace, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import YAML from "yaml";

const repoRoot = process.cwd();
const egg = YAML.parse(
  fs.readFileSync(path.join(repoRoot, "eggs/python-3.13/egg.yaml"), "utf8"),
);
const installRaw = egg.scripts.installation.script;
const startupRaw = egg.startup_commands.Default;

assert.ok(
  typeof startupRaw === "string" &&
    startupRaw.length > 0 &&
    !startupRaw.includes("\n"),
  "python egg startup command must be a single line",
);

const workspace = fs.mkdtempSync(
  path.join(process.env.TMPDIR || os.tmpdir(), "pelican-python-release-"),
);
const sandbox = path.join(workspace, "sandbox");
const volume = path.join(sandbox, "volume");
const binDir = path.join(sandbox, "bin");
const fakeBinDir = path.join(sandbox, "fakebin");
const assetsDir = path.join(sandbox, "assets");
const caFile = path.join(sandbox, "ca-certificates.crt");
const latestFile = path.join(sandbox, "latest.txt");
const ghLog = path.join(sandbox, "gh.log");
const cmdLog = path.join(sandbox, "cmd.log");
const pythonLog = path.join(sandbox, "python.log");
const fakeGhPath = path.join(fakeBinDir, "gh");
const realMv = execFileSync("which", ["mv"], { encoding: "utf8" }).trim();
const realPython = execFileSync("which", ["python3"], {
  encoding: "utf8",
}).trim();

fs.mkdirSync(volume, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(fakeBinDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(caFile, "SYNTHETIC_CA\n");
fs.writeFileSync(ghLog, "");
fs.writeFileSync(cmdLog, "");
fs.writeFileSync(pythonLog, "");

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
    if [ "\$tag" = "\${FAKE_GH_FAIL_TAG:-}" ]; then
      echo "simulated download failure for \$tag" >&2
      exit 1
    fi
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
echo "apt $*" >> "$FAKE_CMD_LOG"
`,
);
writeExecutable(
  path.join(fakeBinDir, "update-ca-certificates"),
  `#!/bin/bash
echo "update-ca-certificates $*" >> "$FAKE_CMD_LOG"
`,
);
writeExecutable(
  path.join(binDir, "python"),
  `#!/bin/bash
printf '%s\\n' "$*" >> "$SANDBOX_PYTHON_LOG"
exec "${realPython}" "$@"
`,
);
writeExecutable(
  path.join(binDir, "mv"),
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
    MAIN_FILE: "app.py",
    PY_ARGS: "",
    FAKE_GH_LATEST: latestFile,
    FAKE_GH_ASSETS: assetsDir,
    FAKE_GH_LOG: ghLog,
    FAKE_GH_FAIL_TAG: "",
    FAKE_CMD_LOG: cmdLog,
    SANDBOX_PYTHON_LOG: pythonLog,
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

function createArchive(tag, asset, files, entries) {
  const stage = path.join(workspace, "stages", `${tag}-${asset}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    writeFile(path.join(stage, file), content);
  }
  const output = assetPath(tag, asset);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  execFileSync("tar", ["-czf", output, "-C", stage, ...entries]);
  return output;
}

function createMaliciousArchive(tag, asset, version) {
  const stage = path.join(workspace, "stages", `malicious-${tag}`);
  fs.rmSync(stage, { recursive: true, force: true });
  writeFile(
    path.join(stage, "app.py"),
    `import sys\nprint(f"Ready in 0.1s ${version} args={sys.argv[1:]}")\n`,
  );
  writeFile(path.join(stage, ".env"), "ARCHIVE_ENV\n");
  writeFile(path.join(stage, "data/keep.txt"), "ARCHIVE_DATA\n");
  writeFile(path.join(stage, "data/x.txt"), "ARCHIVE_X\n");
  writeFile(path.join(stage, "data/evil.txt"), "ARCHIVE_EVIL\n");
  writeFile(path.join(stage, ".pelican/gh"), "ARCHIVE_GH\n");
  writeFile(
    path.join(stage, ".pelican/ca-certificates.crt"),
    "ARCHIVE_CA\n",
  );
  writeFile(path.join(stage, ".pelican/evil.txt"), "ARCHIVE_PELICAN\n");
  const raw = path.join(workspace, `malicious-${tag}.tar`);
  execFileSync("tar", [
    "--hard-dereference",
    "-cf",
    raw,
    "-C",
    stage,
    "app.py",
    ".env",
    "data",
    "data/keep.txt",
    "data/x.txt",
    "data/evil.txt",
    ".pelican",
    ".pelican/gh",
    ".pelican/ca-certificates.crt",
    ".pelican/evil.txt",
  ]);
  execFileSync("tar", [
    "--hard-dereference",
    "-rf",
    raw,
    "-C",
    stage,
    "./.env",
    "./data",
    "./data/keep.txt",
    "./data/x.txt",
    "./data/evil.txt",
    "./.pelican",
    "./.pelican/gh",
    "./.pelican/ca-certificates.crt",
    "./.pelican/evil.txt",
  ]);
  const output = assetPath(tag, asset);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, zlib.gzipSync(fs.readFileSync(raw), { level: 9 }));
  const members = execFileSync("tar", ["-tzf", output], { encoding: "utf8" });
  for (const member of [
    "app.py",
    ".env",
    "./.env",
    "data/",
    "./data/",
    ".pelican/gh",
    "./.pelican/gh",
  ]) {
    assert.ok(
      members.split("\n").includes(member),
      `malicious archive must contain ${member}`,
    );
  }
  return output;
}

function assertProtectedState(expectedGh, expectedCa) {
  assert.equal(readFile(path.join(volume, ".env")), "LOCAL_ENV\n");
  assert.equal(readFile(path.join(volume, "data/keep.txt")), "LOCAL_DATA\n");
  assert.equal(readFile(path.join(volume, "data/x.txt")), "LOCAL_X\n");
  assert.equal(
    readFile(path.join(volume, ".pelican/sentinel.txt")),
    "LOCAL_PELICAN\n",
  );
  assert.equal(readFile(path.join(volume, "operator-note.txt")), "KEEP\n");
  assert.equal(fs.existsSync(path.join(volume, "data/evil.txt")), false);
  assert.equal(fs.existsSync(path.join(volume, ".pelican/evil.txt")), false);
  assert.equal(readFile(path.join(volume, ".pelican/gh")), expectedGh);
  assert.equal(
    readFile(path.join(volume, ".pelican/ca-certificates.crt")),
    expectedCa,
  );
}

function assertManifest(entries) {
  assert.equal(
    readFile(path.join(volume, ".pelican/release-entries")),
    `${[...entries].sort().join("\n")}\n`,
  );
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

function assertNoTokenWritten() {
  const stack = [volume];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        assert.ok(
          !fs.readFileSync(full, "utf8").includes("synthetic-token"),
          `token leaked into ${full}`,
        );
      }
    }
  }
}

function appSource(version, message = "Ready in 0.1s") {
  return `import sys\nprint(f"${message} ${version} args={sys.argv[1:]}")\n`;
}

try {
  // Initial protected user data and installer-managed files.
  writeFile(path.join(volume, ".env"), "LOCAL_ENV\n");
  writeFile(path.join(volume, "data/keep.txt"), "LOCAL_DATA\n");
  writeFile(path.join(volume, "data/x.txt"), "LOCAL_X\n");
  writeFile(path.join(volume, "operator-note.txt"), "KEEP\n");
  writeFile(path.join(volume, ".pelican/sentinel.txt"), "LOCAL_PELICAN\n");
  writeFile(path.join(volume, ".pelican/gh"), "OLD_GH\n");
  writeFile(path.join(volume, ".pelican/ca-certificates.crt"), "OLD_CA\n");

  // 1. Installer with an archive that tries to overwrite reserved paths.
  writeLatest("v1.0.0");
  createMaliciousArchive("v1.0.0", "app-v1.0.0.tar.gz", "v1.0.0");
  let result = runInstall({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.0.0.tar.gz",
    RELEASE_STRIP_COMPONENTS: "0",
  });
  assertSuccess(result, "install malicious release");
  assert.ok(result.stdout.includes("installed v1.0.0"));
  assert.equal(readFile(path.join(volume, "app.py")), appSource("v1.0.0"));
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.0.0\n",
  );
  assertManifest(["app.py"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 2. Normal startup without auto-update.
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.0.0.tar.gz",
    AUTO_UPDATE: "0",
    MAIN_FILE: "app.py",
    PY_ARGS: "",
  });
  assertSuccess(result, "startup without update");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.0.0 args=[]"),
    combined(result),
  );

  // 3. AUTO_UPDATE installs a newer .tgz release and preserves user data.
  createArchive(
    "v1.1.0",
    "app-v1.1.0.tgz",
    {
      "app.py": appSource("v1.1.0"),
      "custom.py": appSource("v1.1.0-custom", "Listening on 127.0.0.1:8000"),
    },
    ["app.py", "custom.py"],
  );
  writeLatest("v1.1.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.1.0.tgz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--mode prod",
  });
  assertSuccess(result, "auto-update v1.1.0");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.1.0 args=['--mode', 'prod']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.1.0\n",
  );
  assertManifest(["app.py", "custom.py"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 4. MAIN_FILE and PY_ARGS select and feed another Python entrypoint.
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.1.0.tgz",
    AUTO_UPDATE: "0",
    MAIN_FILE: "custom.py",
    PY_ARGS: "--from-custom",
  });
  assertSuccess(result, "startup with MAIN_FILE");
  assert.ok(
    result.stdout.includes(
      "Listening on 127.0.0.1:8000 v1.1.0-custom args=['--from-custom']",
    ),
    combined(result),
  );

  // 5. Rollback by explicit tag.
  result = runStartup({
    RELEASE_TAG: "v1.0.0",
    RELEASE_ASSET: "app-v1.0.0.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--rollback",
  });
  assertSuccess(result, "rollback by tag");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.0.0 args=['--rollback']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.0.0\n",
  );
  assert.equal(fs.existsSync(path.join(volume, "custom.py")), false);
  assertManifest(["app.py"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 6. Malicious update must not overwrite reserved paths.
  writeLatest("v1.2.0");
  createMaliciousArchive("v1.2.0", "app-v1.2.0.tar.gz", "v1.2.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.2.0.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--malicious",
  });
  assertSuccess(result, "malicious update");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.2.0 args=['--malicious']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.2.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 7. Download failure cleans temporary files and starts the previous version.
  writeLatest("v1.9.0");
  result = runStartup(
    {
      RELEASE_TAG: "latest",
      RELEASE_ASSET: "missing.tar.gz",
      AUTO_UPDATE: "1",
      MAIN_FILE: "app.py",
      PY_ARGS: "--downfail",
    },
    { FAKE_GH_FAIL_TAG: "v1.9.0" },
  );
  assertSuccess(result, "download failure");
  assert.ok(
    combined(result).includes("release download failed; starting current version"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.2.0 args=['--downfail']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.2.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 8. Corrupted archive fails validation before promotion.
  writeFile(assetPath("v1.3.0", "corrupt.tar.gz"), "not a gzip archive\n");
  writeLatest("v1.3.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "corrupt.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--corrupt",
  });
  assertSuccess(result, "corrupted archive update");
  assert.ok(
    combined(result).includes("release extraction failed; starting current version"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.2.0 args=['--corrupt']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.2.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 9. Archive without MAIN_FILE is rejected by staging validation.
  createArchive(
    "v1.3.1",
    "missing-main.tar.gz",
    { "other.py": appSource("v1.3.1") },
    ["other.py"],
  );
  writeLatest("v1.3.1");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "missing-main.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--missingmain",
  });
  assertSuccess(result, "missing MAIN_FILE update");
  assert.ok(
    combined(result).includes("release extraction failed; starting current version"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.2.0 args=['--missingmain']"),
    combined(result),
  );
  assert.equal(fs.existsSync(path.join(volume, "other.py")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.2.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 10. Symlink entries in an archive are rejected before extraction.
  const symlinkStage = path.join(workspace, "symlink-stage");
  writeFile(path.join(symlinkStage, "app.py"), appSource("v1.3.2"));
  fs.symlinkSync("/tmp", path.join(symlinkStage, "link"));
  fs.mkdirSync(path.dirname(assetPath("v1.3.2", "symlink.tar.gz")), {
    recursive: true,
  });
  execFileSync("tar", [
    "-czf",
    assetPath("v1.3.2", "symlink.tar.gz"),
    "-C",
    symlinkStage,
    "app.py",
    "link",
  ]);
  writeLatest("v1.3.2");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "symlink.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--symlink",
  });
  assertSuccess(result, "symlink archive update");
  assert.ok(
    combined(result).includes("release archive contains unsupported entries"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.2.0 args=['--symlink']"),
    combined(result),
  );
  assert.equal(fs.existsSync(path.join(volume, "link")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.2.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 11. Path traversal entries are rejected before extraction.
  const traversalStage = path.join(workspace, "traversal-stage");
  writeFile(path.join(traversalStage, "app.py"), appSource("v1.3.3"));
  fs.mkdirSync(path.dirname(assetPath("v1.3.3", "traversal.tar.gz")), {
    recursive: true,
  });
  const traversalTar = spawnSync(
    "tar",
    [
      "-czf",
      assetPath("v1.3.3", "traversal.tar.gz"),
      "--transform=s,^,../,",
      "-C",
      traversalStage,
      "app.py",
    ],
    { encoding: "utf8" },
  );
  assert.equal(traversalTar.status, 0, traversalTar.stderr);
  writeLatest("v1.3.3");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "traversal.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--traversal",
  });
  assertSuccess(result, "path traversal archive update");
  assert.ok(
    combined(result).includes("release archive contains unsafe paths"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.2.0 args=['--traversal']"),
    combined(result),
  );
  assert.equal(fs.existsSync(path.join(volume, "..", "app.py")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.2.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 12. RELEASE_STRIP_COMPONENTS extracts a nested release layout.
  createArchive(
    "v1.4.0",
    "app-v1.4.0.tar.gz",
    { "pkg/app.py": appSource("v1.4.0") },
    ["pkg"],
  );
  writeLatest("v1.4.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.4.0.tar.gz",
    RELEASE_STRIP_COMPONENTS: "1",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--stripped",
  });
  assertSuccess(result, "strip components update");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.4.0 args=['--stripped']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.4.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 13. Promotion failure rolls back replaced files and removes newly promoted ones.
  createArchive(
    "v1.5.0",
    "app-v1.5.0.tar.gz",
    {
      "a_new.py": appSource("v1.5.0-new"),
      "app.py": appSource("v1.5.0"),
      "z_fail.py": appSource("v1.5.0-fail"),
    },
    ["a_new.py", "app.py", "z_fail.py"],
  );
  writeLatest("v1.5.0");
  result = runStartup(
    {
      RELEASE_TAG: "latest",
      RELEASE_ASSET: "app-v1.5.0.tar.gz",
      AUTO_UPDATE: "1",
      MAIN_FILE: "app.py",
      PY_ARGS: "--rollbackpromo",
    },
    { FAIL_MV_TARGET: path.join(volume, "z_fail.py") },
  );
  assertSuccess(result, "promotion failure rollback");
  assert.ok(
    combined(result).includes("simulated promotion failure"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.4.0 args=['--rollbackpromo']"),
    combined(result),
  );
  assert.equal(readFile(path.join(volume, "app.py")), appSource("v1.4.0"));
  assert.equal(fs.existsSync(path.join(volume, "a_new.py")), false);
  assert.equal(fs.existsSync(path.join(volume, "z_fail.py")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.4.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 14. A failed reinstall leaves the current release untouched.
  result = runInstall({
    RELEASE_TAG: "v1.3.0",
    RELEASE_ASSET: "corrupt.tar.gz",
    RELEASE_STRIP_COMPONENTS: "0",
  });
  assert.notEqual(result.status, 0, "corrupt reinstall must fail");
  assert.ok(
    combined(result).includes("release archive validation failed"),
    combined(result),
  );
  assert.equal(readFile(path.join(volume, "app.py")), appSource("v1.4.0"));
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.4.0\n",
  );
  assertManifest(["app.py"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 14b. A release that removes top-level entries deletes only previous
  // manifest entries and preserves unmanaged files.
  createArchive(
    "v1.6.0",
    "app-v1.6.0.tar.gz",
    {
      "app.py": appSource("v1.6.0"),
      "obsolete.txt": "OBSOLETE\n",
      "olddir/keep.txt": "OLD_DIR\n",
    },
    ["app.py", "obsolete.txt", "olddir"],
  );
  writeLatest("v1.6.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.6.0.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--add-old",
  });
  assertSuccess(result, "install release with removable entries");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.6.0 args=['--add-old']"),
    combined(result),
  );
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.6.0\n",
  );
  assertManifest(["app.py", "obsolete.txt", "olddir"]);
  assert.equal(readFile(path.join(volume, "obsolete.txt")), "OBSOLETE\n");
  assert.equal(readFile(path.join(volume, "olddir/keep.txt")), "OLD_DIR\n");
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 14c. Promotion failure restores entries removed from the manifest set.
  createArchive(
    "v1.7.0",
    "app-v1.7.0.tar.gz",
    {
      "app.py": appSource("v1.7.0"),
      "fresh.txt": "FRESH\n",
    },
    ["app.py", "fresh.txt"],
  );
  writeLatest("v1.7.0");
  result = runStartup(
    {
      RELEASE_TAG: "latest",
      RELEASE_ASSET: "app-v1.7.0.tar.gz",
      AUTO_UPDATE: "1",
      MAIN_FILE: "app.py",
      PY_ARGS: "--rollback-removal",
    },
    { FAIL_MV_TARGET: path.join(volume, "fresh.txt") },
  );
  assertSuccess(result, "promotion failure with removed entries rollback");
  assert.ok(
    combined(result).includes("simulated promotion failure"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.6.0 args=['--rollback-removal']"),
    combined(result),
  );
  assert.equal(readFile(path.join(volume, "app.py")), appSource("v1.6.0"));
  assert.equal(readFile(path.join(volume, "obsolete.txt")), "OBSOLETE\n");
  assert.equal(readFile(path.join(volume, "olddir/keep.txt")), "OLD_DIR\n");
  assert.equal(fs.existsSync(path.join(volume, "fresh.txt")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.6.0\n",
  );
  assertManifest(["app.py", "obsolete.txt", "olddir"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 14d. Successful update removes only entries from the previous manifest.
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.7.0.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--remove-old",
  });
  assertSuccess(result, "remove stale top-level entries");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.7.0 args=['--remove-old']"),
    combined(result),
  );
  assert.equal(fs.existsSync(path.join(volume, "obsolete.txt")), false);
  assert.equal(fs.existsSync(path.join(volume, "olddir")), false);
  assert.equal(readFile(path.join(volume, "fresh.txt")), "FRESH\n");
  assert.equal(readFile(path.join(volume, "operator-note.txt")), "KEEP\n");
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.7.0\n",
  );
  assertManifest(["app.py", "fresh.txt"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 14e. Legacy volumes without a manifest preserve unknown entries and
  // bootstrap the manifest on the next successful update.
  fs.rmSync(path.join(volume, ".pelican/release-entries"));
  writeFile(path.join(volume, "legacy-note.txt"), "LEGACY\n");
  createArchive(
    "v1.8.0",
    "app-v1.8.0.tar.gz",
    { "app.py": appSource("v1.8.0") },
    ["app.py"],
  );
  writeLatest("v1.8.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.8.0.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--legacy",
  });
  assertSuccess(result, "legacy update without manifest");
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.8.0 args=['--legacy']"),
    combined(result),
  );
  assert.equal(readFile(path.join(volume, "fresh.txt")), "FRESH\n");
  assert.equal(readFile(path.join(volume, "legacy-note.txt")), "LEGACY\n");
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.8.0\n",
  );
  assertManifest(["app.py"]);
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  // 14f. A corrupt manifest aborts before changing files.
  writeFile(path.join(volume, ".pelican/release-entries"), "../escape\n");
  createArchive(
    "v1.9.0",
    "app-v1.9.0.tar.gz",
    { "app.py": appSource("v1.9.0") },
    ["app.py"],
  );
  writeLatest("v1.9.0");
  result = runStartup({
    RELEASE_TAG: "latest",
    RELEASE_ASSET: "app-v1.9.0.tar.gz",
    AUTO_UPDATE: "1",
    MAIN_FILE: "app.py",
    PY_ARGS: "--corrupt-manifest",
  });
  assertSuccess(result, "corrupt manifest update");
  assert.ok(
    combined(result).includes("invalid release manifest entry"),
    combined(result),
  );
  assert.ok(
    result.stdout.includes("Ready in 0.1s v1.8.0 args=['--corrupt-manifest']"),
    combined(result),
  );
  assert.equal(readFile(path.join(volume, "app.py")), appSource("v1.8.0"));
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v1.8.0\n",
  );
  assertProtectedState(fakeGh, "SYNTHETIC_CA\n");
  assertNoTemporaryState();

  assertNoTokenWritten();
  assert.ok(readFile(pythonLog).includes("custom.py"));
  assert.ok(fs.existsSync(path.join(volume, "app.py")));
  process.stdout.write("ok python synthetic release contract tests\n");
} finally {
  fs.rmSync(workspace, { recursive: true, force: true });
}

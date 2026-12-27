import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

function readEgg(name) {
  return YAML.parse(fs.readFileSync(`eggs/${name}/egg.yaml`, "utf8"));
}

// The installer follows the same transaction as the Python egg.
const python = readEgg("python-3.13");
const dotnet = readEgg("dotnet-10");
const startup = dotnet.startup_commands.Default;
const prefix = python.startup_commands.Default.split("exec python ")[0];
assert.equal(
  dotnet.scripts.installation.script,
  python.scripts.installation.script.replaceAll("app.py", "app.dll"),
);
assert.doesNotMatch(startup, /[\r\n]/);

const workspace = fs.mkdtempSync(
  path.join(process.env.TMPDIR || os.tmpdir(), "pelican-dotnet-"),
);
const volume = path.join(workspace, "volume");
const binDir = path.join(workspace, "bin");
const fakeBinDir = path.join(workspace, "fakebin");
const assetsDir = path.join(workspace, "assets");
const latestFile = path.join(workspace, "latest.txt");
const ghLog = path.join(workspace, "gh.log");
const fakeGhPath = path.join(volume, ".pelican/gh");
const caFile = path.join(volume, ".pelican/ca-certificates.crt");
const ghConfigDir = path.join(volume, ".pelican/gh-config");
const realMv = execFileSync("which", ["mv"], { encoding: "utf8" }).trim();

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

try {
  for (const dir of [volume, binDir, fakeBinDir, assetsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(ghLog, "");

  // Mirror dotnet/entrypoint.sh: echo -e decodes escapes and unquoted eval
  // folds whitespace. The manifest and release marker must retain literal \n.
  const rendered = execFileSync(
    "bash",
    ["-c", "cmd=$(echo -e ${STARTUP} | sed -e 's/{{/${/g' -e 's/}}/}/g'); echo $cmd"],
    { cwd: volume, env: { STARTUP: startup }, encoding: "utf8" },
  ).trimEnd();
  assert.ok(rendered.startsWith(prefix.replaceAll("app.py", "app.dll")));
  const startupScript = rendered.replaceAll("/home/container", volume);
  assert.ok(!startupScript.includes("/home/container"));

  const fakeGh = `#!/bin/bash
set -euo pipefail
[ "\${1:-}" = "release" ] || { echo "unexpected gh command: \$*" >&2; exit 2; }
shift
cmd="\${1:-}"
shift || true
[ -n "\${GH_TOKEN:-}" ] && [ "\${GH_TOKEN}" = "\${FAKE_GH_TOKEN:-}" ] || { echo "missing GH_TOKEN" >&2; exit 3; }
[ "\${GH_CONFIG_DIR:-}" = "\${FAKE_GH_CONFIG_DIR:-}" ] || { echo "missing GH_CONFIG_DIR" >&2; exit 3; }
[ "\${SSL_CERT_FILE:-}" = "\${FAKE_GH_CA:-}" ] && [ -f "\$SSL_CERT_FILE" ] || { echo "missing SSL_CERT_FILE" >&2; exit 4; }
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
    path.join(binDir, "dotnet"),
    `#!/bin/bash
set -eu
[[ ! -v GH_TOKEN && ! -v ACCESS_TOKEN ]]
printf '%s\\n' "$@"
exit "\${FAKE_DOTNET_EXIT:-0}"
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

  function baseEnv(extra = {}) {
    return {
      PATH: `${binDir}:${fakeBinDir}:/usr/bin:/bin`,
      HOME: workspace,
      LC_ALL: "C",
      ACCESS_TOKEN: "synthetic-token",
      GH_TOKEN: "synthetic-inherited",
      RELEASE_REPO: "owner/repo",
      RELEASE_TAG: "latest",
      RELEASE_ASSET: "",
      RELEASE_STRIP_COMPONENTS: "0",
      AUTO_UPDATE: "0",
      MAIN_FILE: "app.dll",
      APP_ARGS: "",
      FAKE_GH_LATEST: latestFile,
      FAKE_GH_ASSETS: assetsDir,
      FAKE_GH_LOG: ghLog,
      FAKE_GH_TOKEN: "synthetic-token",
      FAKE_GH_CONFIG_DIR: ghConfigDir,
      FAKE_GH_CA: caFile,
      FAKE_GH_FAIL_TAG: "",
      FAIL_MV_TARGET: "",
      ...extra,
    };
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

  function launch(env = {}) {
    const result = runStartup(env);
    assertSuccess(result, "startup contract");
    return result.stdout.trimEnd().split("\n");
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

  function dllSource(version) {
    return `DLL ${version}\n`;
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

  // Initial protected user data, installer-managed files and current release.
  writeFile(path.join(volume, ".env"), "LOCAL_ENV\n");
  writeFile(path.join(volume, "data/keep.txt"), "LOCAL_DATA\n");
  writeFile(path.join(volume, "operator-note.txt"), "KEEP\n");
  writeFile(path.join(volume, ".pelican/sentinel.txt"), "LOCAL_PELICAN\n");
  writeFile(caFile, "SYNTHETIC_CA\n");
  writeFile(path.join(volume, "app.dll"), dllSource("v1.0.0"));
  writeFile(path.join(volume, "old.txt"), "OLD\n");
  writeFile(path.join(volume, ".pelican/release-version"), "v1.0.0\n");
  writeFile(path.join(volume, ".pelican/release-entries"), "app.dll\nold.txt\n");
  const preservedMtime = new Date("2020-01-02T03:04:05.000Z");
  const preservedSecond = Math.floor(preservedMtime.getTime() / 1000);
  const preservedPaths = [
    path.join(volume, ".env"),
    path.join(volume, "data"),
    path.join(volume, "data/keep.txt"),
    path.join(volume, "operator-note.txt"),
    path.join(volume, ".pelican/sentinel.txt"),
  ];
  for (const file of preservedPaths) {
    fs.utimesSync(file, preservedMtime, preservedMtime);
  }

  function assertProtectedState() {
    assert.equal(readFile(path.join(volume, ".env")), "LOCAL_ENV\n");
    assert.equal(readFile(path.join(volume, "data/keep.txt")), "LOCAL_DATA\n");
    assert.equal(readFile(path.join(volume, "operator-note.txt")), "KEEP\n");
    assert.equal(
      readFile(path.join(volume, ".pelican/sentinel.txt")),
      "LOCAL_PELICAN\n",
    );
    assert.equal(readFile(fakeGhPath), fakeGh);
    assert.equal(readFile(caFile), "SYNTHETIC_CA\n");
    assert.equal(fs.existsSync(path.join(volume, "data/evil.txt")), false);
    assert.equal(fs.existsSync(path.join(volume, ".pelican/evil.txt")), false);
    for (const file of preservedPaths) {
      assert.equal(
        Math.floor(fs.statSync(file).mtimeMs / 1000),
        preservedSecond,
        `preserved timestamp changed for ${file}`,
      );
    }
  }

  // Baseline startup contract without updating.
  assert.deepEqual(launch(), [path.join(volume, "app.dll")]);
  assert.deepEqual(launch({ MAIN_FILE: "Sample.dll", APP_ARGS: "--service" }), [
    path.join(volume, "Sample.dll"),
    "--service",
  ]);
  assert.equal(readFile(ghLog), "");

  // AUTO_UPDATE=1 resolves latest with synthetic gh, promotes the release,
  // removes obsolete manifest entries and preserves user data.
  createArchive(
    "v2.0.0",
    "app-v2.0.0.tar.gz",
    {
      "app.dll": dllSource("v2.0.0"),
      "lib/dep.dll": "DEP_V2\n",
      "extra.txt": "EXTRA\n",
      ".env": "ARCHIVE_ENV\n",
      "data/keep.txt": "ARCHIVE_DATA\n",
      "data/evil.txt": "ARCHIVE_EVIL\n",
      ".pelican/gh": "ARCHIVE_GH\n",
      ".pelican/ca-certificates.crt": "ARCHIVE_CA\n",
      ".pelican/evil.txt": "ARCHIVE_PELICAN\n",
    },
    ["app.dll", "lib", "extra.txt", ".env", "data", ".pelican"],
  );
  writeLatest("v2.0.0");
  let result = runStartup({
    AUTO_UPDATE: "1",
    RELEASE_ASSET: "app-v2.0.0.tar.gz",
    MAIN_FILE: "app.dll",
    APP_ARGS: "--service --flag",
  });
  assertSuccess(result, "auto-update v2.0.0");
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    path.join(volume, "app.dll"),
    "--service",
    "--flag",
  ]);
  assert.equal(readFile(path.join(volume, "app.dll")), dllSource("v2.0.0"));
  assert.equal(readFile(path.join(volume, "lib/dep.dll")), "DEP_V2\n");
  assert.equal(readFile(path.join(volume, "extra.txt")), "EXTRA\n");
  assert.equal(fs.existsSync(path.join(volume, "old.txt")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v2.0.0\n",
  );
  assertManifest(["app.dll", "extra.txt", "lib"]);
  assertProtectedState();
  assertNoTemporaryState();

  // Promotion failure rolls back replaced and removed entries, keeps the
  // manifest/release marker, and still starts the current version.
  createArchive(
    "v3.0.0",
    "app-v3.0.0.tar.gz",
    {
      "app.dll": dllSource("v3.0.0"),
      "a_new.dll": "NEW\n",
      "lib/dep.dll": "DEP_V3\n",
      "z_fail.dll": "FAIL\n",
    },
    ["app.dll", "a_new.dll", "lib", "z_fail.dll"],
  );
  writeLatest("v3.0.0");
  result = runStartup(
    {
      AUTO_UPDATE: "1",
      RELEASE_ASSET: "app-v3.0.0.tar.gz",
      MAIN_FILE: "app.dll",
      APP_ARGS: "--failpromo",
    },
    { FAIL_MV_TARGET: path.join(volume, "z_fail.dll") },
  );
  assertSuccess(result, "promotion failure rollback");
  assert.ok(combined(result).includes("simulated promotion failure"));
  assert.ok(
    combined(result).includes(
      "release extraction failed; starting current version",
    ),
  );
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "release extraction failed; starting current version",
    path.join(volume, "app.dll"),
    "--failpromo",
  ]);
  assert.equal(readFile(path.join(volume, "app.dll")), dllSource("v2.0.0"));
  assert.equal(readFile(path.join(volume, "lib/dep.dll")), "DEP_V2\n");
  assert.equal(readFile(path.join(volume, "extra.txt")), "EXTRA\n");
  assert.equal(fs.existsSync(path.join(volume, "a_new.dll")), false);
  assert.equal(fs.existsSync(path.join(volume, "z_fail.dll")), false);
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v2.0.0\n",
  );
  assertManifest(["app.dll", "extra.txt", "lib"]);
  assertProtectedState();
  assertNoTemporaryState();

  // Download failure removes temporary files and starts the current version.
  writeLatest("v4.0.0");
  result = runStartup(
    {
      AUTO_UPDATE: "1",
      RELEASE_ASSET: "missing.tar.gz",
      MAIN_FILE: "app.dll",
      APP_ARGS: "--downfail",
    },
    { FAKE_GH_FAIL_TAG: "v4.0.0" },
  );
  assertSuccess(result, "download failure");
  assert.ok(combined(result).includes("simulated download failure"));
  assert.ok(
    combined(result).includes("release download failed; starting current version"),
  );
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    "release download failed; starting current version",
    path.join(volume, "app.dll"),
    "--downfail",
  ]);
  assert.equal(readFile(path.join(volume, "app.dll")), dllSource("v2.0.0"));
  assert.equal(
    readFile(path.join(volume, ".pelican/release-version")),
    "v2.0.0\n",
  );
  assertManifest(["app.dll", "extra.txt", "lib"]);
  assertProtectedState();
  assertNoTemporaryState();

  // The dotnet process exit status is returned unchanged.
  result = runStartup(
    {
      AUTO_UPDATE: "0",
      MAIN_FILE: "app.dll",
      APP_ARGS: "--crash",
    },
    { FAKE_DOTNET_EXIT: "7" },
  );
  assert.equal(result.status, 7, combined(result));
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [
    path.join(volume, "app.dll"),
    "--crash",
  ]);

  assert.equal(
    readFile(ghLog),
    "v2.0.0 app-v2.0.0.tar.gz\nv3.0.0 app-v3.0.0.tar.gz\nv4.0.0 missing.tar.gz\n",
  );
  assertNoTokenWritten();
  process.stdout.write("ok dotnet-10 synthetic release contract tests\n");
} finally {
  fs.rmSync(workspace, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

const repoRoot = process.cwd();
const egg = YAML.parse(
  fs.readFileSync(path.join(repoRoot, "eggs/postgres-18/egg.yaml"), "utf8"),
);
const installRaw = egg.scripts.installation.script;
const startupRaw = egg.startup_commands.Default;

assert.ok(
  typeof startupRaw === "string" &&
    startupRaw.length > 0 &&
    !startupRaw.includes("\n"),
  "postgres egg startup command must be a single line",
);

const workspace = fs.mkdtempSync(
  path.join(process.env.TMPDIR || os.tmpdir(), "pelican-postgres-egg-"),
);
const sandbox = path.join(workspace, "sandbox");
const volume = path.join(sandbox, "volume");
const tmpDir = path.join(sandbox, "tmp");
const fakeBinDir = path.join(sandbox, "fakebin");
const logsDir = path.join(sandbox, "logs");
const suLog = path.join(logsDir, "su.log");
const initdbLog = path.join(logsDir, "initdb.log");
const chownLog = path.join(logsDir, "chown.log");
const postgresLog = path.join(logsDir, "postgres.log");
const pwSeen = path.join(logsDir, "pw-seen.txt");
const installPath = path.join(sandbox, "install.sh");

for (const dir of [volume, tmpDir, fakeBinDir, logsDir]) {
  fs.mkdirSync(dir, { recursive: true });
}
for (const file of [suLog, initdbLog, chownLog, postgresLog]) {
  fs.writeFileSync(file, "");
}

function writeExecutable(file, content) {
  fs.writeFileSync(file, content);
  fs.chmodSync(file, 0o755);
}

function readFile(file) {
  return fs.readFileSync(file, "utf8");
}

function lineCount(file, prefix) {
  return readFile(file)
    .split("\n")
    .filter((line) => line.startsWith(prefix)).length;
}

function countOccurrences(content, needle) {
  return content.split(needle).length - 1;
}

for (const command of ["addgroup", "adduser", "id"]) {
  writeExecutable(
    path.join(fakeBinDir, command),
    `#!/bin/bash
printf '${command} %s\\n' "$*" >> "$FAKE_CMD_LOG"
case "${command}" in
  id) exit 1 ;;
  *) exit 0 ;;
esac
`,
  );
}

writeExecutable(
  path.join(fakeBinDir, "chown"),
  `#!/bin/bash
printf 'chown %s\\n' "$*" >> "$FAKE_CHOWN_LOG"
exit 0
`,
);

writeExecutable(
  path.join(fakeBinDir, "su"),
  `#!/bin/bash
set -euo pipefail
printf 'su %s\\n' "$*" >> "$FAKE_SU_LOG"
cmd=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -c) cmd="\${2:-}"; shift 2 ;;
    -s) shift 2 ;;
    *) shift ;;
  esac
done
[ -n "$cmd" ] || { echo "missing su -c command" >&2; exit 2; }
exec /bin/bash -c "$cmd"
`,
);

writeExecutable(
  path.join(fakeBinDir, "initdb"),
  `#!/bin/bash
set -euo pipefail
printf 'initdb %s\\n' "$*" >> "$FAKE_INITDB_LOG"
data=""
pw=""
user=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -D) data="\${2:-}"; shift 2 ;;
    -U) user="\${2:-}"; shift 2 ;;
    --pwfile=*) pw="\${1#--pwfile=}"; shift ;;
    -A|--encoding) shift 2 ;;
    --encoding=*) shift ;;
    *) echo "unexpected initdb argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$data" ] && [ -n "$pw" ] && [ -n "$user" ] || { echo "missing initdb arguments" >&2; exit 2; }
[ -f "$pw" ] || { echo "missing pwfile" >&2; exit 3; }
[ "$(stat -c '%a' "$pw")" = "600" ] || { echo "pwfile mode must be 600" >&2; exit 4; }
cp -- "$pw" "$FAKE_PW_SEEN"
mkdir -p -- "$data"
printf '18\\n' > "$data/PG_VERSION"
cat > "$data/postgresql.conf" <<'EOF'
#port = 5432
#external_pid_file = ''
#unix_socket_directories = '/tmp'
EOF
cat > "$data/pg_hba.conf" <<'EOF'
# TYPE  DATABASE        USER            ADDRESS                 METHOD
local   all             all                                     trust
host    all             all             127.0.0.1/32            scram-sha-256
EOF
`,
);

writeExecutable(
  path.join(fakeBinDir, "postgres"),
  `#!/bin/bash
printf 'postgres %s\\n' "$*" >> "$FAKE_POSTGRES_LOG"
printf 'database system is ready to accept connections\\n'
`,
);

const commandLog = path.join(logsDir, "commands.log");
fs.writeFileSync(commandLog, "");

function adapt(script, targetVolume, targetTmpDir) {
  return script
    .replaceAll("/mnt/server", targetVolume)
    .replaceAll("/home/container", targetVolume)
    .replaceAll(
      "/tmp/pelican-pgpw.XXXXXX",
      path.join(targetTmpDir, "pelican-pgpw.XXXXXX"),
    );
}

function baseEnv(extra = {}) {
  return {
    PATH: `${fakeBinDir}:/usr/bin:/bin`,
    HOME: sandbox,
    LC_ALL: "C",
    PGUSER: "pelican",
    PGPASSWORD: "SyntheticPass123!",
    FAKE_CMD_LOG: commandLog,
    FAKE_SU_LOG: suLog,
    FAKE_INITDB_LOG: initdbLog,
    FAKE_CHOWN_LOG: chownLog,
    FAKE_POSTGRES_LOG: postgresLog,
    FAKE_PW_SEEN: pwSeen,
    ...extra,
  };
}

function runInstall(scriptPath, cwd, extraEnv = {}) {
  return spawnSync("bash", [scriptPath], {
    cwd,
    encoding: "utf8",
    env: baseEnv(extraEnv),
  });
}

function assertSuccess(result, label) {
  assert.equal(
    result.status,
    0,
    `${label}: exit ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
  );
}

fs.writeFileSync(installPath, adapt(installRaw, volume, tmpDir));
const installScript = readFile(installPath);
assert.ok(
  !installScript.includes("/mnt/server") &&
    !installScript.includes("/home/container"),
  "postgres install test must rewrite container paths",
);

const first = runInstall(installPath, volume);
assertSuccess(first, "postgres initial install");

const dataDir = path.join(volume, "postgres_db");
const runDir = path.join(dataDir, "run");
assert.ok(fs.existsSync(path.join(dataDir, "PG_VERSION")), "initdb must create PG_VERSION");
assert.ok(fs.existsSync(runDir), "installer must create the run directory");
assert.equal(
  readFile(pwSeen),
  "SyntheticPass123!\n",
  "initdb pwfile must receive exactly the configured password",
);
assert.equal(
  countOccurrences(readFile(initdbLog), "initdb -D"),
  1,
  "initial install must run initdb exactly once",
);
assert.ok(
  readFile(suLog).includes("--pwfile="),
  "initdb must use --pwfile",
);
assert.ok(
  !readFile(suLog).includes("SyntheticPass123!") &&
    !readFile(initdbLog).includes("SyntheticPass123!"),
  "password must not appear in command arguments or logs",
);
assert.match(
  readFile(chownLog),
  /chown 1000:1000 -- .*postgres_db\/run/,
  "run directory must be chowned to the runtime UID/GID",
);
assert.equal(
  fs.readdirSync(tmpDir).length,
  0,
  "temporary password file must be removed after initdb",
);

const pgHbaPath = path.join(dataDir, "pg_hba.conf");
const customRule =
  "host    all             all             0.0.0.0/0               scram-sha-256";
let pgHba = readFile(pgHbaPath);
assert.equal(
  countOccurrences(pgHba, customRule),
  1,
  "pg_hba.conf must include one custom allow rule",
);
assert.equal(
  countOccurrences(pgHba, "# Custom rules"),
  1,
  "pg_hba.conf must include one custom rules marker",
);
assert.ok(!pgHba.includes("md5"), "pg_hba.conf must not use md5 auth");

fs.writeFileSync(path.join(dataDir, "preserved.txt"), "keep\n");
const initdbRunsBefore = lineCount(initdbLog, "initdb ");
const second = runInstall(installPath, volume);
assertSuccess(second, "postgres reinstall");
assert.equal(
  lineCount(initdbLog, "initdb "),
  initdbRunsBefore,
  "reinstall must not rerun initdb when PG_VERSION exists",
);
assert.ok(
  fs.existsSync(path.join(dataDir, "preserved.txt")),
  "reinstall must preserve existing database files",
);
pgHba = readFile(pgHbaPath);
assert.equal(
  countOccurrences(pgHba, customRule),
  1,
  "reinstall must not duplicate the custom pg_hba rule",
);
assert.equal(
  countOccurrences(pgHba, "# Custom rules"),
  1,
  "reinstall must not duplicate the custom rules marker",
);

const startupScript = adapt(startupRaw, volume, tmpDir);
fs.rmSync(runDir, { recursive: true, force: true });
const startup = spawnSync("bash", ["-c", startupScript], {
  cwd: volume,
  encoding: "utf8",
  env: baseEnv(),
});
assertSuccess(startup, "postgres startup");
assert.ok(
  fs.existsSync(runDir),
  "startup command must recreate the run directory",
);
assert.ok(
  readFile(postgresLog).includes(`-D ${dataDir}/`),
  "startup command must point postgres at the persistent data directory",
);

const failureSandbox = path.join(workspace, "failure");
const failureVolume = path.join(failureSandbox, "volume");
const failureTmpDir = path.join(failureSandbox, "tmp");
const failureInstallPath = path.join(failureSandbox, "install.sh");
fs.mkdirSync(failureVolume, { recursive: true });
fs.mkdirSync(failureTmpDir, { recursive: true });
fs.writeFileSync(
  failureInstallPath,
  adapt(installRaw, failureVolume, failureTmpDir),
);
const missingPassword = runInstall(
  failureInstallPath,
  failureVolume,
  { PGPASSWORD: "" },
);
assert.notEqual(
  missingPassword.status,
  0,
  "installer must reject an empty PGPASSWORD",
);
assert.match(
  `${missingPassword.stdout}\n${missingPassword.stderr}`,
  /PGPASSWORD is required/,
  "installer must explain that PGPASSWORD is required",
);
assert.ok(
  !fs.existsSync(path.join(failureVolume, "postgres_db")),
  "failed validation must not initialize a data directory",
);

fs.rmSync(workspace, { recursive: true, force: true });
process.stdout.write("ok postgres-18 postgres egg contract\n");

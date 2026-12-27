import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

function readEgg(name) {
  return YAML.parse(fs.readFileSync(`eggs/${name}/egg.yaml`, "utf8"));
}

// Reuse the Python suite's coverage of installation, updates and rollback.
const python = readEgg("python-3.13");
const dotnet = readEgg("dotnet-10");
const startup = dotnet.startup_commands.Default;
const prefix = python.startup_commands.Default.split("exec python ")[0];
assert.equal(
  dotnet.scripts.installation.script,
  python.scripts.installation.script.replaceAll("app.py", "app.dll"),
);
assert.doesNotMatch(startup, /[\r\n]/);

const volume = fs.mkdtempSync(path.join(os.tmpdir(), "pelican-dotnet-"));
try {
  // Mirror dotnet/entrypoint.sh: echo -e decodes escapes and unquoted eval
  // folds whitespace. The manifest and release marker must retain literal \n.
  const rendered = execFileSync(
    "bash",
    ["-c", "cmd=$(echo -e ${STARTUP} | sed -e 's/{{/${/g' -e 's/}}/}/g'); echo $cmd"],
    { cwd: volume, env: { STARTUP: startup }, encoding: "utf8" },
  ).trimEnd();
  assert.ok(rendered.startsWith(prefix.replaceAll("app.py", "app.dll")));
  fs.writeFileSync(
    path.join(volume, "dotnet"),
    `#!/bin/bash
set -eu
[[ ! -v GH_TOKEN && ! -v ACCESS_TOKEN ]]
printf '%s\\n' "$@"
`,
    { mode: 0o700 },
  );
  function launch(env = {}) {
    const output = execFileSync(
      "bash",
      ["-c", rendered.replaceAll("/home/container", volume)],
      {
        encoding: "utf8",
        env: {
          PATH: `${volume}:/usr/bin:/bin`,
          HOME: volume,
          GH_TOKEN: "synthetic",
          ACCESS_TOKEN: "synthetic",
          ...env,
        },
      },
    );
    return output.trimEnd().split("\n");
  }
  assert.deepEqual(launch(), [path.join(volume, "app.dll")]);
  assert.deepEqual(launch({ MAIN_FILE: "Cortex.dll", APP_ARGS: "--service" }), [
    path.join(volume, "Cortex.dll"),
    "--service",
  ]);
  process.stdout.write("ok dotnet-10 synthetic release contract tests\n");
} finally {
  fs.rmSync(volume, { recursive: true, force: true });
}

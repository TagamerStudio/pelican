import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const root = process.cwd();
const eggs = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => {
    const nodeMatch = /^nodejs-(\d+)$/.exec(entry.name);
    if (nodeMatch) {
      return { directory: entry.name, family: "nodejs", version: nodeMatch[1] };
    }
    const pythonMatch = /^python-(\d+\.\d+)$/.exec(entry.name);
    if (pythonMatch) {
      return {
        directory: entry.name,
        family: "python",
        version: pythonMatch[1],
      };
    }
    return null;
  })
  .filter(Boolean)
  .sort((left, right) => left.directory.localeCompare(right.directory));

assert.ok(eggs.length > 0, "no egg directories found");

const commonRequiredVariables = [
  "ACCESS_TOKEN",
  "AUTO_UPDATE",
  "MAIN_FILE",
  "RELEASE_ASSET",
  "RELEASE_REPO",
  "RELEASE_STRIP_COMPONENTS",
  "RELEASE_TAG",
];
const commonForbiddenVariables = [
  "BRANCH",
  "GIT_ADDRESS",
  "USERNAME",
  "USER_UPLOAD",
];

const families = {
  nodejs: {
    argsVariable: "NODE_ARGS",
    defaultMainFile: "index.js",
    forbiddenVariables: ["NODE_PACKAGES", "UNNODE_PACKAGES"],
    imageRegex: (version) => new RegExp(`nodejs_${version}$`),
    installContainerRegex: (version) => new RegExp(`^node:${version}-`),
    validateStartup(startup, file) {
      assert.ok(
        startup.includes("npm start"),
        `${file}: startup command must prefer npm start`,
      );
      assert.ok(
        startup.includes("NODE_ARGS"),
        `${file}: startup command must use NODE_ARGS`,
      );
      assert.ok(
        startup.includes("exec node"),
        `${file}: startup command must execute node explicitly`,
      );
    },
  },
  python: {
    argsVariable: "PY_ARGS",
    defaultMainFile: "app.py",
    forbiddenVariables: ["PY_FILE", "PY_PACKAGES", "REQUIREMENTS_FILE"],
    imageRegex: (version) =>
      new RegExp(`python_${version.replaceAll(".", "\\.")}$`),
    installContainerRegex: (version) => new RegExp(`^python:${version.replaceAll(".", "\\.")}-`),
    validateStartup(startup, file) {
      assert.ok(
        startup.includes("exec python"),
        `${file}: startup command must execute python explicitly`,
      );
      assert.ok(
        startup.includes('"/home/container/${MAIN_FILE:-app.py}"'),
        `${file}: startup command must run MAIN_FILE with app.py default`,
      );
      assert.ok(
        startup.includes("PY_ARGS"),
        `${file}: startup command must use PY_ARGS`,
      );
      assert.ok(
        !startup.includes("npm"),
        `${file}: startup command must not use npm`,
      );
      assert.ok(
        !startup.includes("pip "),
        `${file}: startup command must not install packages with pip`,
      );
    },
  },
};

const protectedExcludePatterns = [
  ".env",
  "./.env",
  "data",
  "data/*",
  "./data",
  "./data/*",
  ".pelican",
  ".pelican/*",
  "./.pelican",
  "./.pelican/*",
];

function assertReleaseTransaction(label, script) {
  for (const pattern of protectedExcludePatterns) {
    assert.ok(
      script.includes(`--exclude=${pattern}`) ||
        script.includes(`--exclude="${pattern}"`),
      `${label}: must explicitly exclude ${pattern} from tar extraction`,
    );
  }
  assert.ok(
    script.includes("mktemp -d"),
    `${label}: must use a private temporary work directory`,
  );
  assert.ok(
    script.includes("trap "),
    `${label}: must clean temporary files with trap`,
  );
  assert.ok(
    script.includes("tar -tzf") && script.includes("tar -tvzf"),
    `${label}: must validate archive listing and entry types before extraction`,
  );
  assert.ok(
    script.includes("release-version.tmp"),
    `${label}: must write release-version atomically`,
  );
  for (const marker of [
    "install_release()",
    "rollback_release()",
    "release-entries",
    "release-entries.tmp",
    "old-release-entries",
  ]) {
    assert.ok(
      script.includes(marker),
      `${label}: must track and restore the top-level release manifest (${marker})`,
    );
  }
}

function assertShellSyntax(label, script) {
  try {
    execFileSync("bash", ["-n"], {
      input: script,
      stdio: ["pipe", "ignore", "pipe"],
    });
  } catch (error) {
    const stderr = error.stderr?.toString().trim() || error.message;
    assert.fail(`${label}: shell syntax check failed: ${stderr}`);
  }
}

const uuids = new Set();
const sharedInstallScripts = new Map();
const sharedStartupCommands = new Map();

for (const spec of eggs) {
  const file = path.join(root, spec.directory, "egg.yaml");
  const egg = YAML.parse(fs.readFileSync(file, "utf8"));
  const family = families[spec.family];
  const requiredVariables = [...commonRequiredVariables, family.argsVariable];
  const forbiddenVariables = [
    ...commonForbiddenVariables,
    ...family.forbiddenVariables,
  ];

  assert.equal(
    egg.meta?.version,
    "PLCN_v3",
    `${file}: meta.version must be PLCN_v3`,
  );
  assert.equal(
    egg.meta?.update_url,
    `https://raw.githubusercontent.com/TagamerStudio/pelican-eggs/main/${spec.directory}/egg.yaml`,
    `${file}: meta.update_url is incorrect`,
  );
  assert.ok(egg.name, `${file}: name is required`);
  assert.ok(egg.author, `${file}: author is required`);
  assert.ok(egg.description, `${file}: description is required`);
  assert.match(
    egg.uuid,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    `${file}: uuid is invalid`,
  );
  assert.ok(!uuids.has(egg.uuid), `${file}: uuid is duplicated`);
  uuids.add(egg.uuid);

  const dockerImages = Object.entries(egg.docker_images ?? {});
  assert.equal(
    dockerImages.length,
    1,
    `${file}: exactly one docker image is required`,
  );
  const [imageName, imageUrl] = dockerImages[0];
  assert.match(
    String(imageUrl),
    family.imageRegex(spec.version),
    `${file}: runtime image must match ${spec.family} ${spec.version}`,
  );

  const installContainer = String(egg.scripts?.installation?.container ?? "");
  assert.match(
    installContainer,
    family.installContainerRegex(spec.version),
    `${file}: install container must match ${spec.family} ${spec.version}`,
  );
  assert.equal(
    egg.scripts?.installation?.entrypoint,
    "bash",
    `${file}: install entrypoint must be bash`,
  );

  const install = egg.scripts?.installation?.script;
  assert.ok(install, `${file}: install script is required`);
  assert.ok(
    !install.includes("\r"),
    `${file}: install script contains CR characters`,
  );
  for (const forbidden of [
    "git clone",
    "git pull",
    "npm ci",
    "npm install",
    "npm run build",
    "pip install",
    "pip3 install",
  ]) {
    assert.ok(
      !install.includes(forbidden),
      `${file}: install script must not contain ${forbidden}`,
    );
  }
  assert.ok(
    install.includes("ca-certificates"),
    `${file}: install script must install ca-certificates`,
  );
  assert.ok(
    install.includes("update-ca-certificates"),
    `${file}: install script must update ca-certificates`,
  );
  assert.ok(
    install.includes(".pelican/gh"),
    `${file}: install script must install the gh binary into .pelican`,
  );
  assert.ok(
    install.includes(".pelican/ca-certificates.crt"),
    `${file}: install script must copy the CA bundle into .pelican`,
  );
  assert.ok(
    install.includes("SSL_CERT_FILE"),
    `${file}: install script must use the copied CA bundle for gh`,
  );
  assert.match(
    install,
    /gh["']?\s+release download/,
    `${file}: install script must download a GitHub release asset`,
  );
  assert.ok(
    install.includes("tar -xzf"),
    `${file}: install script must extract the release asset`,
  );
  assert.ok(
    install.includes("RELEASE_TAG"),
    `${file}: install script must use RELEASE_TAG`,
  );
  assert.ok(
    install.includes("RELEASE_STRIP_COMPONENTS"),
    `${file}: install script must use RELEASE_STRIP_COMPONENTS`,
  );
  assert.ok(
    install.includes("release-version"),
    `${file}: install script must write the release marker`,
  );
  assertReleaseTransaction(`${file} install script`, install);
  assertShellSyntax(`${file} install script`, install);

  const startup = egg.startup_commands?.Default;
  assert.ok(
    typeof startup === "string" && startup.length > 0,
    `${file}: startup command is required`,
  );
  assert.ok(
    !startup.includes("\n"),
    `${file}: startup command must be a single line`,
  );
  assert.ok(
    !startup.includes("\r"),
    `${file}: startup command contains CR characters`,
  );
  assert.ok(
    startup.includes("AUTO_UPDATE"),
    `${file}: startup command must handle AUTO_UPDATE`,
  );
  assert.ok(
    startup.includes("RELEASE_REPO"),
    `${file}: startup command must use RELEASE_REPO`,
  );
  assert.ok(
    startup.includes("RELEASE_ASSET"),
    `${file}: startup command must use RELEASE_ASSET`,
  );
  assert.ok(
    startup.includes("RELEASE_TAG"),
    `${file}: startup command must use RELEASE_TAG`,
  );
  assert.ok(
    startup.includes(".pelican/ca-certificates.crt"),
    `${file}: startup command must use the copied CA bundle`,
  );
  assert.ok(
    startup.includes("SSL_CERT_FILE"),
    `${file}: startup command must set SSL_CERT_FILE for gh`,
  );
  assert.match(
    startup,
    /gh["']?\s+release download/,
    `${file}: startup command must download release assets`,
  );
  assert.ok(
    startup.includes("tar -xzf"),
    `${file}: startup command must extract release assets`,
  );
  assert.ok(
    startup.includes("MAIN_FILE"),
    `${file}: startup command must use MAIN_FILE as fallback`,
  );
  for (const forbidden of [
    "git clone",
    "git pull",
    "npm run build",
    "pip install",
    "pip3 install",
  ]) {
    assert.ok(
      !startup.includes(forbidden),
      `${file}: startup command must not contain ${forbidden}`,
    );
  }
  family.validateStartup(startup, file);
  assertReleaseTransaction(`${file} startup command`, startup);
  assertShellSyntax(`${file} startup command`, startup);

  const done = egg.config?.startup?.done;
  assert.ok(
    Array.isArray(done) && done.length > 0,
    `${file}: config.startup.done is required`,
  );
  assert.ok(
    done.includes("Ready in"),
    `${file}: config.startup.done must include Ready in`,
  );
  assert.ok(
    done.includes("Listening on"),
    `${file}: config.startup.done must include Listening on`,
  );
  if (spec.family === "python") {
    assert.ok(
      done.includes("Listening at"),
      `${file}: config.startup.done must include Listening at for gunicorn`,
    );
  }

  assert.ok(Array.isArray(egg.variables), `${file}: variables must be a list`);
  const variables = egg.variables;
  const variableNames = new Set(variables.map((variable) => variable.env_variable));
  assert.equal(
    variableNames.size,
    variables.length,
    `${file}: variable names must be unique`,
  );
  for (const name of requiredVariables) {
    assert.ok(variableNames.has(name), `${file}: ${name} variable is required`);
  }
  for (const name of forbiddenVariables) {
    assert.ok(
      !variableNames.has(name),
      `${file}: ${name} variable must be removed`,
    );
  }
  const defaults = Object.fromEntries(
    variables.map((variable) => [
      variable.env_variable,
      variable.default_value,
    ]),
  );
  assert.equal(
    defaults.RELEASE_TAG,
    "latest",
    `${file}: RELEASE_TAG default must be latest`,
  );
  assert.equal(
    defaults.AUTO_UPDATE,
    "0",
    `${file}: AUTO_UPDATE default must be 0`,
  );
  assert.equal(
    defaults.MAIN_FILE,
    family.defaultMainFile,
    `${file}: MAIN_FILE default must be ${family.defaultMainFile}`,
  );
  assert.equal(
    defaults.RELEASE_STRIP_COMPONENTS,
    "0",
    `${file}: RELEASE_STRIP_COMPONENTS default must be 0`,
  );
  assert.equal(
    defaults[family.argsVariable],
    "",
    `${file}: ${family.argsVariable} default must be empty`,
  );
  const argsVariable = variables.find(
    (variable) => variable.env_variable === family.argsVariable,
  );
  assert.ok(
    argsVariable.rules?.includes("max:64"),
    `${file}: ${family.argsVariable} must be limited to 64 characters`,
  );

  const sharedInstallScript = sharedInstallScripts.get(spec.family);
  if (sharedInstallScript === undefined) {
    sharedInstallScripts.set(spec.family, install);
  } else {
    assert.equal(
      install,
      sharedInstallScript,
      `${file}: install script differs between ${spec.family} eggs`,
    );
  }

  const sharedStartupCommand = sharedStartupCommands.get(spec.family);
  if (sharedStartupCommand === undefined) {
    sharedStartupCommands.set(spec.family, startup);
  } else {
    assert.equal(
      startup,
      sharedStartupCommand,
      `${file}: startup command differs between ${spec.family} eggs`,
    );
  }

  process.stdout.write(`ok ${spec.directory} ${imageName}\n`);
}

process.stdout.write(`validated ${eggs.length} eggs\n`);

if (eggs.some((egg) => egg.family === "python")) {
  execFileSync(process.execPath, ["scripts/test-python-release.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
}
if (eggs.some((egg) => egg.family === "nodejs")) {
  execFileSync(process.execPath, ["scripts/test-node-release.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
}

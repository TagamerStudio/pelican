import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const root = process.cwd();
const eggsRoot = path.join(root, "eggs");
const yolksRoot = path.join(root, "yolks");
const workflowsRoot = path.join(root, ".github", "workflows");

const entries = fs
  .readdirSync(eggsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory());

const eggs = entries
  .map((entry) => {
    const dotnetMatch = /^dotnet-(\d+)$/.exec(entry.name);
    if (dotnetMatch) {
      return {
        directory: entry.name,
        family: "dotnet",
        version: dotnetMatch[1],
      };
    }
    const nodeMatch = /^nodejs-(\d+)$/.exec(entry.name);
    if (nodeMatch) {
      return {
        directory: entry.name,
        family: "nodejs",
        version: nodeMatch[1],
      };
    }
    const pythonMatch = /^python-(\d+\.\d+)$/.exec(entry.name);
    if (pythonMatch) {
      return {
        directory: entry.name,
        family: "python",
        version: pythonMatch[1],
      };
    }
    const postgresMatch = /^postgres-(\d+)$/.exec(entry.name);
    if (postgresMatch) {
      return {
        directory: entry.name,
        family: "postgres",
        version: postgresMatch[1],
      };
    }
    return null;
  })
  .filter(Boolean)
  .sort((left, right) => left.directory.localeCompare(right.directory));

assert.equal(
  eggs.length,
  entries.length,
  `unrecognized egg directories: ${entries
    .map((entry) => entry.name)
    .filter((name) => !eggs.some((egg) => egg.directory === name))
    .join(", ")}`,
);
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
  dotnet: {
    argsVariable: "APP_ARGS",
    defaultMainFile: "app.dll",
    forbiddenVariables: ["PY_ARGS", "NODE_ARGS"],
    imageRegex: (version) =>
      new RegExp(`^ghcr\\.io/pelican-eggs/yolks:dotnet_${version}$`),
    installContainerRegex: () => /^debian:trixie-slim$/,
    validateStartup(startup, file) {
      assert.ok(
        startup.endsWith(
          'exec dotnet "/home/container/${MAIN_FILE:-app.dll}" ${APP_ARGS:-}',
        ),
        `${file}: startup must execute the published assembly with APP_ARGS`,
      );
    },
  },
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
    installContainerRegex: (version) =>
      new RegExp(`^python:${version.replaceAll(".", "\\.")}-`),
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
  postgres: {
    imageRegex: (version) =>
      new RegExp(`^ghcr\\.io/tagamerstudio/pelican/yolks:postgres_${version}$`),
    installContainerRegex: (version) =>
      new RegExp(`^postgres:${version}-alpine$`),
    imageUrl: (version) =>
      `ghcr.io/tagamerstudio/pelican/yolks:postgres_${version}`,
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

function validateReleaseEgg(spec, egg, file, family, install, startup) {
  const requiredVariables = [...commonRequiredVariables, family.argsVariable];
  const forbiddenVariables = [
    ...commonForbiddenVariables,
    ...family.forbiddenVariables,
  ];

  for (const forbidden of [
    "dotnet build",
    "dotnet publish",
    "dotnet restore",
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
    "dotnet build",
    "dotnet publish",
    "dotnet restore",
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

  const done = egg.config?.startup?.done;
  const markers = spec.family === "dotnet"
    ? ["Now listening on:", "Application started.", "Cortex pronto."]
    : ["Ready in", "Listening on"];
  for (const marker of markers) {
    assert.ok(
      done.includes(marker),
      `${file}: config.startup.done must include ${marker}`,
    );
  }
  if (spec.family === "python") {
    assert.ok(
      done.includes("Listening at"),
      `${file}: config.startup.done must include Listening at for gunicorn`,
    );
  }

  assert.ok(Array.isArray(egg.variables), `${file}: variables must be a list`);
  const variables = egg.variables;
  const variableNames = new Set(
    variables.map((variable) => variable.env_variable),
  );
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
}

function validatePostgresEgg(spec, egg, file, install, startup) {
  const expectedStartup =
    "mkdir -p /home/container/postgres_db/run && exec postgres -D /home/container/postgres_db/";
  assert.equal(
    startup,
    expectedStartup,
    `${file}: startup command must create the run directory and execute postgres`,
  );
  assert.ok(!startup.includes("\n"), `${file}: startup must be a single line`);
  assert.ok(!startup.includes("\r"), `${file}: startup contains CR characters`);

  for (const marker of [
    "PG_UID=1000",
    "PG_GID=1000",
    "PG_VERSION",
    "initdb",
    "--pwfile",
    "scram-sha-256",
    "mktemp",
    "trap ",
    'su container -c',
    'mkdir -p -- "$RUN_DIR"',
    'chown "$PG_UID:$PG_GID" -- "$RUN_DIR"',
    "# Custom rules",
  ]) {
    assert.ok(
      install.includes(marker),
      `${file}: install script must include ${marker}`,
    );
  }
  assert.ok(
    !install.includes("<("),
    `${file}: install script must not rely on process substitution`,
  );
  assert.ok(
    !install.includes("md5"),
    `${file}: install script must use scram-sha-256 instead of md5`,
  );
  assert.ok(
    !install.includes("gh release download"),
    `${file}: database install script must not download release assets`,
  );
  assert.ok(
    install.includes('chown -R "$PG_UID:$PG_GID" -- "$VOLUME"'),
    `${file}: install script must fix volume ownership`,
  );
  assert.ok(
    install.includes("PGPASSWORD"),
    `${file}: install script must require a superuser password`,
  );

  const done = egg.config?.startup?.done;
  assert.ok(
    Array.isArray(done) &&
      done.includes("database system is ready to accept connections"),
    `${file}: config.startup.done must detect PostgreSQL readiness`,
  );
  assert.equal(
    egg.config?.stop,
    "^C",
    `${file}: config.stop must remain ^C`,
  );

  const files = egg.config?.files;
  assert.ok(
    files && typeof files === "object" && !Array.isArray(files),
    `${file}: config.files must be a mapping`,
  );
  const postgresConfig = files["postgres_db/postgresql.conf"];
  assert.ok(postgresConfig, `${file}: postgresql.conf config entry is required`);
  assert.equal(
    postgresConfig.parser,
    "file",
    `${file}: postgresql.conf parser must be file`,
  );
  const find = postgresConfig.find;
  assert.equal(
    find?.["#port ="],
    "port = {{server.allocations.default.port}}",
    `${file}: postgres port must use server.allocations.default.port`,
  );
  assert.ok(
    !JSON.stringify(find).includes("server.build"),
    `${file}: config must not use the legacy server.build placeholder`,
  );
  assert.ok(
    find?.["#external_pid_file ="]?.includes(
      "/home/container/postgres_db/run/postgres.pid",
    ),
    `${file}: external_pid_file must point to postgres_db/run`,
  );
  assert.ok(
    find?.["#unix_socket_directories ="]?.includes(
      "/home/container/postgres_db/run/",
    ),
    `${file}: unix_socket_directories must point to postgres_db/run`,
  );

  assert.ok(Array.isArray(egg.variables), `${file}: variables must be a list`);
  const variables = egg.variables;
  const names = variables.map((variable) => variable.env_variable).sort();
  assert.deepEqual(
    names,
    ["PGPASSWORD", "PGUSER"],
    `${file}: variables must be exactly PGUSER and PGPASSWORD`,
  );
  const pgUser = variables.find(
    (variable) => variable.env_variable === "PGUSER",
  );
  const pgPassword = variables.find(
    (variable) => variable.env_variable === "PGPASSWORD",
  );
  assert.equal(pgUser.default_value, "pelican", `${file}: PGUSER default must be pelican`);
  assert.equal(pgUser.user_editable, false, `${file}: PGUSER must not be user editable`);
  for (const rule of ["required", "string", "max:20"]) {
    assert.ok(pgUser.rules?.includes(rule), `${file}: PGUSER must include rule ${rule}`);
  }
  assert.equal(
    pgPassword.default_value,
    "",
    `${file}: PGPASSWORD must not ship a shared default password`,
  );
  assert.equal(
    pgPassword.user_editable,
    true,
    `${file}: PGPASSWORD must be editable before install`,
  );
  for (const rule of ["required", "string", "min:8", "max:20"]) {
    assert.ok(
      pgPassword.rules?.includes(rule),
      `${file}: PGPASSWORD must include rule ${rule}`,
    );
  }

  const yolkDir = path.join(yolksRoot, spec.directory);
  const dockerfilePath = path.join(yolkDir, "Dockerfile");
  const entrypointPath = path.join(yolkDir, "entrypoint.sh");
  assert.ok(
    fs.existsSync(dockerfilePath),
    `${file}: missing yolk Dockerfile at ${dockerfilePath}`,
  );
  assert.ok(
    fs.existsSync(entrypointPath),
    `${file}: missing yolk entrypoint at ${entrypointPath}`,
  );
  const dockerfile = fs.readFileSync(dockerfilePath, "utf8");
  assert.ok(
    dockerfile.includes(
      `FROM --platform=$TARGETOS/$TARGETARCH postgres:${spec.version}-alpine`,
    ),
    `${dockerfilePath}: base image must match postgres:${spec.version}-alpine`,
  );
  assert.ok(
    dockerfile.includes("addgroup -g 1000 container") &&
      dockerfile.includes(
        "adduser -D -u 1000 -G container -h /home/container container",
      ),
    `${dockerfilePath}: container user must be pinned to UID/GID 1000`,
  );
  assert.ok(
    dockerfile.includes("COPY") &&
      dockerfile.includes("entrypoint.sh /entrypoint.sh"),
    `${dockerfilePath}: entrypoint.sh must be copied into the image`,
  );
  assert.ok(
    dockerfile.includes("USER container"),
    `${dockerfilePath}: image must run as the container user`,
  );
  assert.ok(
    dockerfile.includes("ENTRYPOINT") &&
      dockerfile.includes("tini") &&
      dockerfile.includes("CMD"),
    `${dockerfilePath}: image must use tini and the entrypoint script`,
  );

  const workflowPath = path.join(
    workflowsRoot,
    `yolks-${spec.directory}.yml`,
  );
  assert.ok(
    fs.existsSync(workflowPath),
    `${file}: missing image workflow at ${workflowPath}`,
  );
  const workflow = YAML.parse(fs.readFileSync(workflowPath, "utf8"));
  assert.ok(
    Array.isArray(workflow.on?.schedule) &&
      Object.hasOwn(workflow.on ?? {}, "workflow_dispatch"),
    `${workflowPath}: workflow must support schedule and workflow_dispatch`,
  );
  assert.ok(
    workflow.on?.push?.paths?.some(
      (pattern) => pattern === `yolks/${spec.directory}/**`,
    ),
    `${workflowPath}: workflow must trigger on yolk changes`,
  );
  assert.equal(
    workflow.permissions?.packages,
    "write",
    `${workflowPath}: workflow must allow package writes`,
  );
  const steps = workflow.jobs?.build?.steps ?? [];
  const loginStep = steps.find((step) =>
    String(step.uses ?? "").startsWith("docker/login-action@"),
  );
  assert.equal(
    loginStep?.with?.registry,
    "ghcr.io",
    `${workflowPath}: workflow must log in to GHCR`,
  );
  const buildStep = steps.find((step) =>
    String(step.uses ?? "").startsWith("docker/build-push-action@"),
  );
  assert.ok(buildStep, `${workflowPath}: missing build-push step`);
  assert.equal(
    buildStep.with?.context,
    `./yolks/${spec.directory}`,
    `${workflowPath}: build context is incorrect`,
  );
  assert.equal(
    buildStep.with?.file,
    `./yolks/${spec.directory}/Dockerfile`,
    `${workflowPath}: Dockerfile path is incorrect`,
  );
  assert.ok(
    String(buildStep.with?.platforms ?? "").includes("linux/amd64") &&
      String(buildStep.with?.platforms ?? "").includes("linux/arm64"),
    `${workflowPath}: image must be built for amd64 and arm64`,
  );
  assert.equal(
    buildStep.with?.push,
    true,
    `${workflowPath}: image build must push`,
  );
  assert.ok(
    String(buildStep.with?.tags ?? "")
      .split(/[\s,]+/)
      .includes(`ghcr.io/tagamerstudio/pelican/yolks:postgres_${spec.version}`),
    `${workflowPath}: workflow must publish ghcr.io/tagamerstudio/pelican/yolks:postgres_${spec.version}`,
  );
}

const uuids = new Set();
const sharedInstallScripts = new Map();
const sharedStartupCommands = new Map();

for (const spec of eggs) {
  const file = path.join(eggsRoot, spec.directory, "egg.yaml");
  const egg = YAML.parse(fs.readFileSync(file, "utf8"));
  const family = families[spec.family];

  assert.equal(
    egg.meta?.version,
    "PLCN_v3",
    `${file}: meta.version must be PLCN_v3`,
  );
  assert.equal(
    egg.meta?.update_url,
    `https://raw.githubusercontent.com/TagamerStudio/pelican/main/eggs/${spec.directory}/egg.yaml`,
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
  if (family.imageUrl) {
    assert.equal(
      String(imageUrl),
      family.imageUrl(spec.version),
      `${file}: runtime image URL is incorrect`,
    );
  }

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
  assertShellSyntax(`${file} install script`, install);

  const startup = egg.startup_commands?.Default;
  assert.ok(
    typeof startup === "string" && startup.length > 0,
    `${file}: startup command is required`,
  );
  assert.ok(
    !startup.includes("\r"),
    `${file}: startup command contains CR characters`,
  );
  assertShellSyntax(`${file} startup command`, startup);

  const done = egg.config?.startup?.done;
  assert.ok(
    Array.isArray(done) && done.length > 0,
    `${file}: config.startup.done is required`,
  );

  if (spec.family === "postgres") {
    validatePostgresEgg(spec, egg, file, install, startup);
  } else {
    validateReleaseEgg(spec, egg, file, family, install, startup);
  }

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

if (eggs.some((egg) => egg.family === "dotnet")) {
  execFileSync(process.execPath, ["scripts/test-dotnet-release.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
}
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
if (eggs.some((egg) => egg.family === "postgres")) {
  execFileSync(process.execPath, ["scripts/test-postgres-egg.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
}

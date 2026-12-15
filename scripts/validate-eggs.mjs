import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

const root = process.cwd();
const eggDirectories = fs
  .readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^nodejs-\d+$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();

assert.ok(eggDirectories.length > 0, "no nodejs-* egg directories found");

const requiredVariables = [
  "ACCESS_TOKEN",
  "AUTO_UPDATE",
  "MAIN_FILE",
  "NODE_ARGS",
  "RELEASE_ASSET",
  "RELEASE_REPO",
  "RELEASE_STRIP_COMPONENTS",
  "RELEASE_TAG",
];
const forbiddenVariables = [
  "BRANCH",
  "GIT_ADDRESS",
  "NODE_PACKAGES",
  "UNNODE_PACKAGES",
  "USERNAME",
  "USER_UPLOAD",
];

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
let sharedInstallScript;
let sharedStartupCommand;

for (const directory of eggDirectories) {
  const file = path.join(root, directory, "egg.yaml");
  const egg = YAML.parse(fs.readFileSync(file, "utf8"));
  const expectedMajor = Number(directory.slice("nodejs-".length));

  assert.equal(
    egg.meta?.version,
    "PLCN_v3",
    `${file}: meta.version must be PLCN_v3`,
  );
  assert.equal(
    egg.meta?.update_url,
    `https://raw.githubusercontent.com/TagamerStudio/pelican-eggs/main/${directory}/egg.yaml`,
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
    new RegExp(`nodejs_${expectedMajor}$`),
    `${file}: runtime image must be Node ${expectedMajor}`,
  );

  const installContainer = String(egg.scripts?.installation?.container ?? "");
  assert.match(
    installContainer,
    new RegExp(`^node:${expectedMajor}-`),
    `${file}: install container must match Node ${expectedMajor}`,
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
  assert.ok(
    !install.includes("git clone"),
    `${file}: install script must not clone Git repositories`,
  );
  assert.ok(
    !install.includes("npm ci"),
    `${file}: install script must not run npm ci`,
  );
  assert.ok(
    !install.includes("npm install"),
    `${file}: install script must not run npm install`,
  );
  assert.ok(
    !install.includes("npm run build"),
    `${file}: install script must not build the application`,
  );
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
  assert.ok(
    install.includes("gh release download"),
    `${file}: install script must download a GitHub release asset`,
  );
  assert.ok(
    install.includes("tar -xzf"),
    `${file}: install script must extract the release asset`,
  );
  assert.ok(
    install.includes("release-version"),
    `${file}: install script must write the release marker`,
  );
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
    startup.includes(".pelican/ca-certificates.crt"),
    `${file}: startup command must use the copied CA bundle`,
  );
  assert.ok(
    startup.includes("SSL_CERT_FILE"),
    `${file}: startup command must set SSL_CERT_FILE for gh`,
  );
  assert.ok(
    startup.includes("gh release download"),
    `${file}: startup command must download release assets`,
  );
  assert.ok(
    startup.includes("tar -xzf"),
    `${file}: startup command must extract release assets`,
  );
  assert.ok(
    startup.includes("npm start"),
    `${file}: startup command must prefer npm start`,
  );
  assert.ok(
    startup.includes("MAIN_FILE"),
    `${file}: startup command must use MAIN_FILE as fallback`,
  );
  assert.ok(
    !startup.includes("git clone"),
    `${file}: startup command must not clone Git repositories`,
  );
  assert.ok(
    !startup.includes("npm run build"),
    `${file}: startup command must not build the application`,
  );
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

  assert.ok(Array.isArray(egg.variables), `${file}: variables must be a list`);
  const variableNames = new Set(
    egg.variables.map((variable) => variable.env_variable),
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
    egg.variables.map((variable) => [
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
    "index.js",
    `${file}: MAIN_FILE default must be index.js`,
  );
  assert.equal(
    defaults.RELEASE_STRIP_COMPONENTS,
    "0",
    `${file}: RELEASE_STRIP_COMPONENTS default must be 0`,
  );

  if (sharedInstallScript === undefined) sharedInstallScript = install;
  else
    assert.equal(
      install,
      sharedInstallScript,
      `${file}: install script differs between eggs`,
    );

  if (sharedStartupCommand === undefined) sharedStartupCommand = startup;
  else
    assert.equal(
      startup,
      sharedStartupCommand,
      `${file}: startup command differs between eggs`,
    );

  process.stdout.write(`ok ${directory} ${imageName}\n`);
}

process.stdout.write(`validated ${eggDirectories.length} eggs\n`);

# Tagamer Pelican Eggs

Generic Node.js eggs for Pelican.

Each egg pins one Node.js major. The install container and the runtime image use
the same major, so native modules are built and loaded with a compatible ABI.

## Eggs

| Egg                | Node.js | Path                 |
| ------------------ | ------- | -------------------- |
| Tagamer Node.js 24 | 24      | `nodejs-24/egg.yaml` |
| Tagamer Node.js 26 | 26      | `nodejs-26/egg.yaml` |

## Import

Import `egg.yaml` from the Pelican Eggs page. The egg update URL points to the
raw file in this repository, so the panel can check for updates.

## Release contract

The eggs install and update a prebuilt release artifact from GitHub Releases.
The installer never clones Git, runs npm, or builds the application.

The release asset must be a `.tar.gz` or `.tgz` archive. Files must be at the
archive root, or set `RELEASE_STRIP_COMPONENTS` to strip a leading directory.
Install and update extract the archive over the server volume. `.env`, `data/`,
and `.pelican/` are preserved; files not present in the archive are left in
place.

## Install behavior

- Installs/updates `ca-certificates`, `gh` and `tar` in the install container.
- Copies the `gh` binary to `.pelican/gh` and the CA bundle to
  `.pelican/ca-certificates.crt` for runtime updates.
- Resolves `RELEASE_TAG`; `latest` follows the newest GitHub release.
- Downloads `RELEASE_ASSET` with `gh release download` and `ACCESS_TOKEN`
  using the copied CA bundle via `SSL_CERT_FILE`.
- Extracts the asset into `/mnt/server` and writes `.pelican/release-version`.
- Never runs Git, npm, or an application build.

## Startup behavior

- If `AUTO_UPDATE=1`, compares the selected release tag with
  `.pelican/release-version` and downloads/extracts the asset when it changed.
  If the update fails, it logs and starts the current version.
- If `AUTO_UPDATE=0`, starts the current version without updating.
- Starts with `npm start` when `package.json` defines a start script.
- Otherwise starts `MAIN_FILE` with `node`, or with `ts-node` for TypeScript.
- The startup command is a single line because the Pelican yolk entrypoint
  evaluates `STARTUP` after flattening whitespace.

## Rollback

Set `RELEASE_TAG` to an older release tag and restart or reinstall. The
installer/updater downloads that release asset.

## Variables

| Variable                   | Description                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ACCESS_TOKEN`             | GitHub token with `contents:read`. Required for private repositories. Set it in the panel, never in Git. |
| `AUTO_UPDATE`              | Update the release on restart when set to `1`. Default `0`.                                              |
| `MAIN_FILE`                | Fallback entrypoint when there is no `start` script. Default `index.js`.                                 |
| `NODE_ARGS`                | Extra arguments for the fallback entrypoint.                                                             |
| `RELEASE_ASSET`            | Exact name of the `.tar.gz` or `.tgz` release asset.                                                     |
| `RELEASE_REPO`             | GitHub repository in `owner/repo` format.                                                                |
| `RELEASE_STRIP_COMPONENTS` | Number of leading path components to strip on extraction. Default `0`.                                   |
| `RELEASE_TAG`              | Release tag to install, or `latest` to follow the newest GitHub release. Default `latest`.               |

## Requirements

- The release repository must publish GitHub Releases with the configured
  asset.
- The asset must be a `.tar.gz` or `.tgz` archive.
- Each egg uses Debian Trixie for both install and runtime, so the `gh` binary
  copied during install is compatible with the runtime. Keep this compatibility
  if you fork the eggs to another runtime.
- Node.js 24 or 26 runtime pin, matching the egg.

## Security

- Never commit secrets, `.env` files or credentials.
- Configure repository tokens and application secrets in the Pelican panel, not
  in this repository.
- `ACCESS_TOKEN` is only referenced by the install and startup commands; its
  value is provided by the server owner.
- `gh` configuration is stored in `.pelican/gh-config`; the token is passed
  through the environment and is not written to the repository.

## Development

```bash
npm install
npm run validate
```

The validator checks the YAML, shell syntax, variable contract and shared
scripts between the eggs.

Based on the Pelican generic Node.js egg from `pelican-eggs/generic` (MIT).

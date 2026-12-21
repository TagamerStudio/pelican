# Tagamer Pelican Eggs

Generic Node.js and Python eggs for Pelican.

Each egg pins one runtime version. The install container and the runtime image use
the same runtime family and base distribution, so native modules and the `gh`
binary copied during install remain compatible with the runtime.

## Eggs

| Egg                 | Runtime    | Path                   |
| ------------------- | ---------- | ---------------------- |
| Tagamer Node.js 24  | Node.js 24 | `nodejs-24/egg.yaml`   |
| Tagamer Node.js 26  | Node.js 26 | `nodejs-26/egg.yaml`   |
| Tagamer Python 3.13 | Python 3.13 | `python-3.13/egg.yaml` |

## Import

Import `egg.yaml` from the Pelican Eggs page. The egg update URL points to the
raw file in this repository, so the panel can check for updates.

## Usage and releases

1. Publish a GitHub Release in the application repository with the asset named
   by `RELEASE_ASSET`. The asset must contain the application and its
   prebuilt dependencies.
2. Import the egg and set `RELEASE_REPO`, `RELEASE_ASSET`, `RELEASE_TAG` and
   `ACCESS_TOKEN` in the server variables. `ACCESS_TOKEN` is mandatory for the
   installer, even for public repositories. Keep tokens in the panel, never in
   Git.
3. Run the installer. It installs the selected release into the server volume.
4. Optionally set `AUTO_UPDATE=1` to install a newer release on the next
   restart. The release tag is compared with `.pelican/release-version`.
5. To roll back with `AUTO_UPDATE=1`, set `RELEASE_TAG` to the older tag and
   restart. With `AUTO_UPDATE=0`, set the older tag and reinstall; a restart
   does not update.

## Release contract

The eggs install and update a prebuilt release artifact from GitHub Releases.
The installer never clones Git, runs npm or pip, or builds the application.

The release asset must be a `.tar.gz` or `.tgz` archive. Files must be at the
archive root, or set `RELEASE_STRIP_COMPONENTS` to strip a leading directory.
`.env`, `data/`, and `.pelican/` are reserved: extraction explicitly excludes
their root and `./` forms, so a release cannot overwrite them. Archives must
not contain hardlinks, absolute paths or `..` path traversal entries. Top-level
symlinks are rejected; Python releases reject all symlinks, while Node.js
releases preserve nested symlinks from the archive.

Install and update are transactional. The asset is downloaded to a private
temporary directory under `.pelican/`, extracted into staging, and validated
for a non-empty payload and the configured `MAIN_FILE`. Each successful release
records its sorted top-level application entries (files and directories, never
`.env`, `data`, or `.pelican`) in `.pelican/release-entries`. On update,
entries from the previous manifest that are absent from the new release are
removed together with replaced paths; unmanaged files and the reserved paths
are left in place. On failure, newly promoted files are removed and replaced
or removed paths plus the previous manifest are restored. The release marker
and manifest are written atomically only after promotion succeeds. Legacy
volumes without a manifest are handled conservatively and receive the new
manifest on their next successful update.

Python releases must contain dependencies prebuilt for the runtime Python 3.13
interpreter and compatible with the `python` provided by the Pelican image. The
application entrypoint must locate those dependencies itself (for example via
paths relative to the app or `PYTHONPATH`). The egg does not install
requirements at boot or bundle a separate Python runtime. Node.js releases must
include prebuilt `node_modules` or bundle their dependencies.

## Install behavior

- Installs/updates `ca-certificates`, `gh` and `tar` in the install container.
- Copies the `gh` binary to `.pelican/gh` and the CA bundle to
  `.pelican/ca-certificates.crt` for runtime updates.
- Resolves `RELEASE_TAG`; `latest` follows the newest GitHub release.
- Downloads `RELEASE_ASSET` with `gh release download` and `ACCESS_TOKEN`
  using the copied CA bundle via `SSL_CERT_FILE`.
- All eggs download to a private temporary directory, extract to staging,
  reject unsafe archive entries, and promote application files with backup,
  manifest tracking and rollback; `.env`, `data/`, and `.pelican/` are never
  promoted.
- Writes `.pelican/release-version` and `.pelican/release-entries` atomically
  into `/mnt/server/.pelican`.
- Never runs Git, npm, pip, or an application build.

## Startup behavior

- If `AUTO_UPDATE=1`, compares the selected release tag with
  `.pelican/release-version` and downloads/extracts the asset when it changed.
  Python and Node.js updaters use the same staged promotion, manifest cleanup
  and rollback as install. If the update fails, they remove temporary files,
  log the error, and start the current version.
- If `AUTO_UPDATE=0`, starts the current version without updating.
- Node.js starts with `npm start` when `package.json` defines a start script.
  Otherwise it starts `MAIN_FILE` with `node`, or with `ts-node` for
  TypeScript.
- Python executes `python /home/container/$MAIN_FILE` with an explicit
  interpreter, using `app.py` as the default `MAIN_FILE` and `PY_ARGS` as extra
  arguments.
- The startup command is a single line because the Pelican yolk entrypoint
  evaluates `STARTUP` after flattening whitespace.

## Rollback

Set `RELEASE_TAG` to an older release tag. When `AUTO_UPDATE=1`, the next
restart downloads and installs that tag. When `AUTO_UPDATE=0`, reinstall the
server; a restart alone keeps the current installed release.

## Variables

| Variable                   | Description                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ACCESS_TOKEN`             | GitHub token with `contents:read`. Required by the installer for public and private repositories; also used for runtime updates. Set it in the panel. |
| `AUTO_UPDATE`              | Update the release on restart when set to `1`. Default `0`.                                              |
| `MAIN_FILE`                | Entrypoint file. Default `index.js` for Node.js and `app.py` for Python.                                 |
| `NODE_ARGS`                | Extra arguments for the Node.js fallback entrypoint.                                                     |
| `PY_ARGS`                  | Extra arguments for the Python interpreter.                                                              |
| `RELEASE_ASSET`            | Exact name of the `.tar.gz` or `.tgz` release asset.                                                     |
| `RELEASE_REPO`             | GitHub repository in `owner/repo` format.                                                                |
| `RELEASE_STRIP_COMPONENTS` | Number of leading path components to strip on extraction. Default `0`.                                   |
| `RELEASE_TAG`              | Release tag to install, or `latest` to follow the newest GitHub release. Default `latest`.               |

## Requirements

- The release repository must publish GitHub Releases with the configured
  asset.
- The asset must be a `.tar.gz` or `.tgz` archive; Python releases may contain
  only regular files and directories, while Node.js releases may also contain
  nested symlinks. Hardlinks, absolute paths, `..` entries and top-level
  symlinks are rejected in all releases.
- Node.js eggs use Debian Trixie and the Python 3.13 egg uses Debian Bookworm
  for both install and runtime, matching the Pelican runtime images so the `gh`
  binary copied during install is compatible. Keep this compatibility if you
  fork the eggs to another runtime.
- Node.js 24 or 26 runtime pin, matching the egg, or Python 3.13 runtime pin,
  matching the egg.

## Security

- Never commit secrets, `.env` files or credentials.
- Configure repository tokens and application secrets in the Pelican panel, not
  in this repository.
- `ACCESS_TOKEN` is only referenced by the install and startup commands; its
  value is provided by the server owner.
- Update staging and backups live in a private temporary directory under
  `.pelican/` and are removed on success or failure; the release cannot write
  into `.pelican/`, `.env` or `data/`.
- `gh` configuration is stored in `.pelican/gh-config`; the token is passed
  through the environment and is not written to the repository.

## Development

```bash
npm install
npm run validate
npm run test:python-release
npm run test:node-release
```

`npm run validate` checks the YAML, shell syntax, variable contract and shared
scripts for the Node.js and Python eggs, then runs the synthetic Python and
Node.js release tests. `npm run test:python-release` and
`npm run test:node-release` run each contract suite alone.

Based on the Pelican generic Node.js egg and Python egg from
`pelican-eggs/generic` (MIT). The Python egg adapts the upstream Git/pip flow to
the release-only contract.

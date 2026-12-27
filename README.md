# Tagamer Pelican Eggs

Pelican eggs and runtime yolk images maintained by TagamerStudio.

The repository is split into `eggs/`, with `PLCN_v3` Pelican eggs, and `yolks/`,
with the image sources published to `ghcr.io/tagamerstudio/pelican/yolks`.

## Eggs

| Egg                    | Runtime        | Path                             |
| ---------------------- | -------------- | -------------------------------- |
| Tagamer .NET 10        | .NET 10        | `eggs/dotnet-10/egg.yaml`        |
| Tagamer Node.js 24     | Node.js 24     | `eggs/nodejs-24/egg.yaml`        |
| Tagamer Node.js 26     | Node.js 26     | `eggs/nodejs-26/egg.yaml`        |
| Tagamer Python 3.13    | Python 3.13    | `eggs/python-3.13/egg.yaml`      |
| Tagamer PostgreSQL 18  | PostgreSQL 18  | `eggs/postgres-18/egg.yaml`      |

## Yolks

| Image                                    | Source                       | Workflow                                  |
| ---------------------------------------- | ---------------------------- | ----------------------------------------- |
| `ghcr.io/tagamerstudio/pelican/yolks:postgres_18` | `yolks/postgres-18/`       | `.github/workflows/yolks-postgres-18.yml` |

Images are built for `linux/amd64` and `linux/arm64` on pushes to `main`, on a
weekly schedule and by manual dispatch. The GHCR package must be public so
Pelican nodes can pull the runtime image without registry credentials.

## Import

Import the `egg.yaml` file from the Pelican Eggs page. The egg update URL points
to the raw file under `eggs/` in this repository, so the panel can check for
updates. If an egg was imported before the move to `eggs/`, reimport it so the
stored `update_url` changes to the new path.

## Application eggs: usage and releases

The .NET, Node.js and Python eggs are release-only eggs.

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

### Release contract

The eggs install and update a prebuilt release artifact from GitHub Releases.
The installer never clones Git, runs npm or pip, or builds the application.

The release asset must be a `.tar.gz` or `.tgz` archive. Files must be at the
archive root, or set `RELEASE_STRIP_COMPONENTS` to strip a leading directory.
`.env`, `data/`, and `.pelican/` are reserved: extraction explicitly excludes
their root and `./` forms, so a release cannot overwrite them. Archives must
not contain hardlinks, absolute paths or `..` path traversal entries. Top-level
symlinks are rejected; .NET and Python releases reject all symlinks, while Node.js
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

### Install behavior

- Installs/updates `ca-certificates`, `gh` and `tar` in the install container.
- Copies the `gh` binary to `.pelican/gh` and the CA bundle to
  `.pelican/ca-certificates.crt` for runtime updates.
- Resolves `RELEASE_TAG`; `latest` follows the newest GitHub release.
- Downloads `RELEASE_ASSET` with `gh release download` and `ACCESS_TOKEN`
  using the copied CA bundle via `SSL_CERT_FILE`.
- All application eggs download to a private temporary directory, extract to
  staging, reject unsafe archive entries, and promote application files with
  backup, manifest tracking and rollback; `.env`, `data/`, and `.pelican/` are
  never promoted.
- Writes `.pelican/release-version` and `.pelican/release-entries` atomically
  into `/mnt/server/.pelican`.
- Never runs Git, npm, pip, or an application build.

### Startup behavior

- If `AUTO_UPDATE=1`, compares the selected release tag with
  `.pelican/release-version` and downloads/extracts the asset when it changed.
  All application updaters use the same staged promotion, manifest cleanup
  and rollback as install. If the update fails, they remove temporary files,
  log the error, and start the current version.
- If `AUTO_UPDATE=0`, starts the current version without updating.
- .NET launches the published assembly with `dotnet` and passes `APP_ARGS`
  after the assembly name. Use space-separated arguments, not shell syntax.
  The application does not inherit `ACCESS_TOKEN` or `GH_TOKEN`.
- Node.js starts with `npm start` when `package.json` defines a start script.
  Otherwise it starts `MAIN_FILE` with `node`, or with `ts-node` for
  TypeScript.
- Python executes `python /home/container/$MAIN_FILE` with an explicit
  interpreter, using `app.py` as the default `MAIN_FILE` and `PY_ARGS` as extra
  arguments.
- The startup command is a single line because the Pelican yolk entrypoint
  evaluates `STARTUP` after flattening whitespace. The .NET yolk also runs
  `echo -e` first. Keep `\\n` and `\\r` doubled in its startup command only,
  so the manifest still has one entry per line after this pass.

### Rollback

Set `RELEASE_TAG` to an older release tag. When `AUTO_UPDATE=1`, the next
restart downloads and installs that tag. When `AUTO_UPDATE=0`, reinstall the
server; a restart alone keeps the current installed release.

### Release variables

| Variable                   | Description                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ACCESS_TOKEN`             | GitHub token with `contents:read`. Required by the installer for public and private repositories; also used for runtime updates. Set it in the panel. |
| `AUTO_UPDATE`              | Update the release on restart when set to `1`. Default `0`.                                              |
| `MAIN_FILE`                | Entrypoint file. Default `app.dll` for .NET, `index.js` for Node.js and `app.py` for Python.             |
| `APP_ARGS`                 | Arguments for the .NET application.                                                                     |
| `NODE_ARGS`                | Extra arguments for the Node.js fallback entrypoint.                                                     |
| `PY_ARGS`                  | Extra arguments for the Python interpreter.                                                              |
| `RELEASE_ASSET`            | Exact name of the `.tar.gz` or `.tgz` release asset.                                                     |
| `RELEASE_REPO`             | GitHub repository in `owner/repo` format.                                                                |
| `RELEASE_STRIP_COMPONENTS` | Number of leading path components to strip on extraction. Default `0`.                                   |
| `RELEASE_TAG`              | Release tag to install, or `latest` to follow the newest GitHub release. Default `latest`.               |

### Framework-dependent .NET 10 releases

The egg reuses the [Generic C#](https://github.com/pelican-eggs/generic/blob/main/c%23/egg-generic-c.yaml)
runtime image `ghcr.io/pelican-eggs/yolks:dotnet_10` (Linux amd64 and arm64).
Instead of restoring a source project, it starts a framework-dependent
release. Verify `Microsoft.AspNetCore.App 10.x` and `Microsoft.NETCore.App 10.x`
with `dotnet --list-runtimes` on the target before enabling traffic.

Use the published application directory as the archive root, including
`app.dll`, `app.deps.json`, `app.runtimeconfig.json`, dependencies and static
files. Select the release built for the node architecture. Set `MAIN_FILE`
to the entry assembly and `APP_ARGS` to any startup arguments. For a pinned
installation set `RELEASE_TAG` to an exact tag and keep `AUTO_UPDATE=0`.

Configure the service environment separately from the release variables.
The generic egg does not read `.env`. Add service variables to the imported
egg in the panel or inject them via the supervisor. Wings uppercases variable
names and supplies `SERVER_PORT` from the primary allocation. Check the exact
names expected by your Linux application. The administrator supplies
`ACCESS_TOKEN` in the panel; restrict it to read-only access to the release
repository. Keep credentials out of `APP_ARGS`, the archive and console.

Prepare any required database schema and persistent keys before starting.
Use `data/` for persistent files and verify ownership and permissions for
the runtime user. Match a startup marker to the application console output
and check application readiness separately before enabling traffic.

## PostgreSQL 18 egg

The PostgreSQL egg is a database server egg, not a release-only application
egg. It uses `ghcr.io/tagamerstudio/pelican/yolks:postgres_18` and installs with the
matching `postgres:18-alpine` container.

- Allocate a port to the server; the primary allocation port is written into
  `postgres_db/postgresql.conf` as the PostgreSQL port.
- Database files persist in `/home/container/postgres_db`. Reinstalling the
  server preserves existing data: `initdb` only runs when `PG_VERSION` is
  absent.
- The installer initializes the cluster with `scram-sha-256`, creates the
  `postgres_db/run` directory owned by the runtime UID/GID `1000`, and adds an
  allow rule for remote connections in `pg_hba.conf`.
- The startup command recreates `postgres_db/run` if needed and executes
  `postgres -D /home/container/postgres_db/`.
- Use a unique superuser password per server. The old shared default password
  is not shipped; `PGPASSWORD` is required and editable before the first
  install. Changing `PGPASSWORD` later does not change an existing database
  role password; use `ALTER USER` inside PostgreSQL when rotating it.

### PostgreSQL variables

| Variable     | Description                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `PGUSER`     | PostgreSQL superuser name. Default `pelican`; not editable by the server owner.                          |
| `PGPASSWORD` | PostgreSQL superuser password, 8 to 20 characters. Required and editable; no shared default is provided.  |

## Requirements

- The release repository must publish GitHub Releases with the configured
  asset for .NET, Node.js and Python eggs.
- The asset must be a `.tar.gz` or `.tgz` archive; .NET and Python releases may contain
  only regular files and directories, while Node.js releases may also contain
  nested symlinks. Hardlinks, absolute paths, `..` entries and top-level
  symlinks are rejected in all releases.
- The .NET and Node.js installers use Debian Trixie; the Python 3.13
  installer uses Debian Bookworm. Before enabling runtime updates, check
  that `.pelican/gh --version` works in the runtime image and that the
  runtime user can write to the volume and `.pelican/`.
- Match the runtime to the selected egg: .NET 10, Node.js 24 or 26, or
  Python 3.13.
- PostgreSQL 18 needs a port allocation; at least 2 GB of RAM is recommended
  for production workloads.

## Security

- Never commit secrets, `.env` files or credentials.
- Configure repository tokens and application secrets in the Pelican panel, not
  in this repository.
- Supply `ACCESS_TOKEN` through the server settings. On the .NET egg the
  variable is hidden from non-admin users and is not user-editable.
- Update staging and backups live in a private temporary directory under
  `.pelican/` and are removed on success or failure; the release cannot write
  into `.pelican/`, `.env` or `data/`.
- `gh` configuration is stored in `.pelican/gh-config`; the token is passed
  through the environment and is not written to the repository.
- The PostgreSQL installer passes the superuser password to `initdb` through a
  private temporary `--pwfile`, never through command arguments, and removes
  the file on exit.
- Use a unique PostgreSQL password for every server and restrict access to the
  allocated port at the network/firewall level.

## Development

```bash
npm install
npm run validate
npm run test:dotnet-release
npm run test:python-release
npm run test:node-release
npm run test:postgres
```

`npm run validate` checks the YAML, shell syntax, variable contracts, shared
scripts, PostgreSQL yolk/workflow wiring, then runs the synthetic .NET, Python,
Node.js and PostgreSQL contract tests. The individual `test:*` scripts run each
suite alone.

Based on the Pelican generic C#, Node.js and Python eggs from
`pelican-eggs/generic` (MIT), the PostgreSQL egg from `pelican-eggs/database`
(MIT), and the PostgreSQL yolk from `pelican-eggs/yolks` (MIT, see
`yolks/LICENSE.md`). The Python egg adapts the upstream Git/pip flow to the
release-only contract.

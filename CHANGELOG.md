# Changelog

## 2026-12-27

- Added a generic .NET 10 release egg, startup instructions and
  contract tests using the existing transactional release flow.

## 2026-12-21

- Renamed the repository to `TagamerStudio/pelican` and the image package to
  `ghcr.io/tagamerstudio/pelican/yolks`; updated `update_url`, validator,
  workflows, Dockerfile source label, docs, and package metadata.
- Reorganized the repository into `eggs/` (Pelican eggs) and `yolks/` (runtime
  image sources), updating `meta.update_url`, validator, tests, and docs.
- Added the `postgres-18` egg in `PLCN_v3` format, migrated from
  `ferreyr9/database`, using `ghcr.io/tagamerstudio/pelican/yolks:postgres_18`.
- Added the PostgreSQL 18 yolk source and GitHub Actions workflow that builds
  and publishes `ghcr.io/tagamerstudio/pelican/yolks:postgres_18` for `linux/amd64` and
  `linux/arm64` on pushes, weekly schedule, and manual dispatch.
- Fixed the PostgreSQL installer: current
  `{{server.allocations.default.port}}` placeholder, idempotent data
  initialization, `scram-sha-256` authentication, private temporary `--pwfile`
  instead of process substitution, `postgres_db/run` ownership, UID/GID 1000
  pinning, and no shared default `PGPASSWORD`.
- Extended the egg validator for the PostgreSQL family and added
  `scripts/test-postgres-egg.mjs` covering initial install, idempotent
  reinstall, password handling, `pg_hba.conf`, startup, and missing-password
  rejection.
- Added a top-level release manifest at `.pelican/release-entries` for all
  eggs. Updates remove top-level entries from the previous manifest that are
  absent from the new release, preserve unmanaged root files and reserved
  paths, and restore both entries and the previous manifest on rollback.
- Made manifest and release marker writes atomic and kept temporary paths
  under `.pelican/`; legacy volumes without a manifest bootstrap it on the
  next successful update without deleting unknown files.
- Extended transactional staging, archive validation, reserved-path exclusions,
  backup, manifest cleanup and rollback to the Node.js 24 and 26 eggs. Node.js
  releases preserve nested symlinks while top-level symlinks, hardlinks,
  absolute paths and `..` entries are rejected.
- Added synthetic Node.js release contract tests and expanded Python tests for
  removed top-level entries, rollback restoration, unmanaged files, legacy
  manifests and corrupt manifests.
- Extended the egg validator to require the transactional manifest contract in
  install and startup scripts of every egg.

## 2026-12-20

- Added a generic Python 3.13 egg based on the `pelican-eggs/generic` Python
  egg, adapted to GitHub Releases.
- Python uses the same release-only contract as Node.js: `RELEASE_REPO`,
  `RELEASE_ASSET`, `RELEASE_TAG`, `RELEASE_STRIP_COMPONENTS`, `ACCESS_TOKEN`
  and `AUTO_UPDATE`, with `.env`, `data/` and `.pelican/` preserved.
- Python starts with an explicit `python /home/container/$MAIN_FILE` command
  (`app.py` by default, `PY_ARGS` optional) and never clones Git or runs
  npm/pip at boot.
- Kept the refreshed CA bundle handling and Debian base compatibility between
  the install container and runtime image.
- Extended the validator to discover Python eggs and check their variables,
  startup command, image pin and shared installer.
- Made Python install/update transactional: private staging under `.pelican/`,
  archive validation, backup and rollback of affected top-level application
  paths, atomic release marker, and explicit tar exclusions that protect
  `.env`, `data/` and `.pelican/` (including `.pelican/gh` and the CA bundle).
- Rejects symlinks, hardlinks, absolute paths and `..` entries before
  extraction, and cleans temporary files on download, validation or promotion
  failure while keeping the previous release running.
- Added reusable synthetic Python release contract tests
  (`scripts/test-python-release.mjs`), wired into `npm run validate`.
- Documented mandatory installer token, Python dependency expectations,
  rollback behavior (`AUTO_UPDATE=1` or reinstall), and the transactional
  release contract.

## 2026-12-15

- Install updates `ca-certificates` before installing `gh`.
- The install step copies the CA bundle to `.pelican/ca-certificates.crt`.
- `gh` release calls use `SSL_CERT_FILE` pointing to that bundle in install and
  runtime updates.

## 2026-12-14

- Changed the Node.js eggs to a release-only model: the installer downloads a
  GitHub Release asset instead of cloning Git or running npm/build.
- Added `RELEASE_REPO`, `RELEASE_TAG`, `RELEASE_ASSET` and
  `RELEASE_STRIP_COMPONENTS` variables.
- The startup command updates the release on restart when `AUTO_UPDATE=1`.
- The installer copies the `gh` binary to `.pelican/gh` for private release
  downloads at runtime.
- Removed Git-specific variables, `NODE_PACKAGES`, and `USER_UPLOAD`.
- Kept the startup command as a single line for the Pelican yolk `STARTUP`
  evaluation.
- Updated the validator to check release settings, shell syntax and the shared
  install/startup scripts.

## 2026-12-10

- Added Node.js 24 and Node.js 26 eggs.
- Pinned each egg to a single runtime that matches its install container.
- Added non-interactive Git updates and deterministic `npm ci` installs.
- Added optional build support and `NODE_PACKAGES` handling.
- Added local YAML validation.

### Build ownership

- The installation script no longer runs the application build.
- The startup update path no longer runs the application build.
- The start command is responsible for building the application when needed.
- Removed the installer's `.build-version` write; the application owns its
  build marker.

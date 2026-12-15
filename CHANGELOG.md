# Changelog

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

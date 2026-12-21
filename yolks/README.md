# Yolks

Runtime images used by the eggs in this repository. Images are built and
published to GHCR by GitHub Actions from the `yolks/` directory.

| Image                                | Source                     | Workflow                      |
| ------------------------------------ | -------------------------- | ----------------------------- |
| `ghcr.io/tagamerstudio/pelican/yolks:postgres_18` | `postgres-18/Dockerfile` | `.github/workflows/yolks-postgres-18.yml` |

The Postgres 18 image is based on the `pelican-eggs/yolks` Postgres 18 image
(MIT, see `LICENSE.md`), with an explicit UID/GID 1000 for the `container`
user so install and runtime permissions stay aligned.

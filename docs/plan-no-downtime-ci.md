# Zero-Downtime CI/CD Transition Plan

## Objectives
- Remove deployment-time rebuilds on the production VPS by producing immutable Docker images in GitLab CI.
- Eliminate `docker compose down`/global cleanup to keep services available while rolling out new versions.
- Achieve deterministic, traceable releases by tagging, storing, and promoting build artifacts.
- Preserve current feature set (backend Rust service, Next.js frontend, integration runner, Mosquitto) while improving deploy reliability.

## Current State Snapshot
- `.gitlab-ci.yml` deploy job SSHes to the VPS, executes `git pull`, `docker compose down`, `scripts/cleanup`, `docker compose build`, and `docker compose up`. Services are offline during the full rebuild.
- Docker images are built on the VPS using local `build:` contexts (`backend`, `frontend`, `backend/integration_runner`). The `mosquitto` service already pulls a registry image.
- `scripts/cleanup` wipes all containers/images/volumes, so every deploy redownloads bases and invalidates the PlatformIO cache volume.
- Production secrets live in `.env.production` on the server; CI has SSH credentials only.

## Target Architecture
1. **CI builds once, deploys many.** GitLab runners build the `backend`, `frontend`, and `integration_runner` images, run smoke tests, and push images to the GitLab Container Registry (`registry.gitlab.com/<group>/<project>/<service>`).
2. **Versioned immutable tags.** Each built image gets a commit-SHA tag (primary) and a moving environment tag (e.g. `production`) managed via release jobs.
3. **Image-based compose.** `docker-compose.yml` (or an environment-specific overlay) references remote images instead of `build:` contexts. The VPS only pulls/tag-switches.
4. **Rolling restart on the VPS.** A deploy script pulls target tags, runs `docker compose up -d --wait`, leverages healthchecks, and removes the cleanup step. Optional: scale critical services (`backend`, `frontend`) to 2 replicas during rollout for true zero downtime.
5. **Release visibility.** Pipeline outputs attach image digests/metadata; deploy job receives the target tag via artifacts or environment variable.

## Implementation Phases

### Phase 0 – Prerequisites
- Enable GitLab Container Registry for the project and create deploy tokens/personal access token for the VPS to `docker login`.
- Document required environment variables (existing `.env.production`, plus registry credentials) in `docs/ARCHITECTURE.md` or a new OPS doc.
- Decide on tag naming (e.g. `backend:${CI_COMMIT_SHA}` + `backend:production`).

### Phase 1 – CI Pipeline Restructure
- Add `build:backend`, `build:frontend`, `build:integration_runner` jobs in stage `build` (between `test` and `deploy`) that:
  - Use `docker:27.1.1` + `docker:dind` to mirror existing Dockerfiles and push to the project registry.
  - Source `frontend/.env.production` for build args so the Next.js bundle bakes the prod URLs.
  - Inject OCI labels (`org.opencontainers.image.source`, `revision`, `nexora.managed=true`) for traceability and safe pruning.
- Tag every image with `$CI_COMMIT_SHA`, and retag the default branch build as `:production` for the long-lived pointer.
- Skip a manifest artifact; the deploy job recomputes the tag from `$CI_COMMIT_SHA` so no extra handoff is required.

### Phase 2 – Deploy Job Overhaul
- Update the SSH deploy script to:
  ```sh
  git fetch --prune origin && git reset --hard origin/main
  printf '%s' "$CI_REGISTRY_PASSWORD" | docker login "$CI_REGISTRY" -u "$CI_REGISTRY_USER" --password-stdin
  BACKEND_IMAGE=".../backend:$CI_COMMIT_SHA" \
  FRONTEND_IMAGE=".../frontend:$CI_COMMIT_SHA" \
  INTEGRATION_RUNNER_IMAGE=".../integration-runner:$CI_COMMIT_SHA" \
    docker compose --env-file .env.production pull backend frontend integration_runner
  BACKEND_IMAGE=... docker compose --env-file .env.production up -d --wait --remove-orphans
  docker image prune -f --filter "label=nexora.managed=true" --filter "until=168h"
  ```
  which keeps existing containers running until the replacements report healthy.
- Remove `scripts/cleanup` from the deploy path; keep PlatformIO volume (`pio_cache`) persistent.
- Ensure the VPS has Compose v2.20+ for `--wait` support.
- While the commit SHA tag is used for each rollout, the `:production` tag remains available for manual rollbacks.

### Phase 3 – Compose & Repository Updates
- Update `docker-compose.yml` so services use `image:` references (`BACKEND_IMAGE`, `FRONTEND_IMAGE`, `INTEGRATION_RUNNER_IMAGE`) with defaults pointing to `registry.gitlab.com/tomkolron/nexora/...:production`.
- Keep the standalone `docker-compose.dev.yml` for local builds; production relies solely on pulled images.
- Add a `frontend` healthcheck (`curl -sf http://localhost:3000/api/health`) so `docker compose up --wait` blocks until Next.js is ready.

### Phase 4 – Deployment Validation
- Dry-run the new pipeline against a staging VPS (or temporary namespace) to verify registry auth, image pulls, and compose behavior.
- On production, perform the first rollout during a maintenance window, monitor logs/metrics to confirm no downtime.
- After rollout, remove legacy commands (`docker compose build`, `scripts/cleanup`) from any runbooks and update onboarding docs.

## Testing & Observability
- Add a smoke test job that launches the compose stack with the freshly built images using GitLab Review Apps or ephemeral runners to ensure compatibility before promotion.
- Extend monitoring/alerting to watch service health endpoints during deployment. Consider hooking `curl` health checks into the deploy job with retries to assert availability.
- Record image digests in release notes (Git tags or GitLab Releases) for traceability.

## Risks & Mitigations
- **Registry authentication failures:** Pre-provision and rotate deploy tokens; add retry logic around `docker login`/`docker compose pull`.
- **Stateful data migrations:** Coordinate DB migrations by running them separately (e.g. new CI job calling `cargo run --bin migrate`) before composing new containers.
- **PlatformIO downloads:** Without `scripts/cleanup`, the `pio_cache` named volume remains warmed; document manual cleanup steps if corruption occurs.
- **Service restarts still momentarily drop connections:** For truly zero downtime, scale replicas >1 during deploy or adopt blue/green (two compose projects, Nginx upstream switch). Capture this as a follow-up enhancement.

## Follow-Up Enhancements
1. Automate blue/green swaps using two compose project names (`app-a`, `app-b`) behind Nginx upstream weights.
2. Add canary environment (deploy to staging first, run automated checks, then promote tag to production via manual job).
3. Integrate infrastructure-as-code (Terraform/Ansible) to manage VPS provisioning, environment files, and secrets storage.

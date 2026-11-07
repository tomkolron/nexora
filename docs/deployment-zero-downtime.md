# Zero-Downtime Deployment Runbook

## Overview
- GitLab pipelines now build production images for `backend`, `frontend`, and `integration_runner` in the `build` stage and push them to `registry.gitlab.com/tomkolron/nexora/<service>` tagged with both the commit SHA and `production` (default-branch pointer).
- The `deploy:production` job (main branch) SSHes into the VPS, resets the checkout to `origin/main`, logs into the registry, pulls the images (SHA-tagged for services this pipeline rebuilt, `:production` for the rest), and runs `docker compose up -d --wait` without stopping existing containers first.
- Health checks on `backend` and `frontend` ensure Compose waits for readiness before old containers are stopped, eliminating the multi-minute downtime previously caused by `docker compose down && build`.

## Required GitLab CI/CD Variables
Set these in **Settings → CI/CD → Variables** (masked + protected where possible):

| Variable | Scope | Purpose |
|---|---|---|
| `SSH_PRIVATE_KEY` | Protected | Base64-encoded private key for the deploy user (fingerprint already on the VPS). |
| `DEPLOY_HOST` | Protected | Public hostname/IP of the production VPS. |
| `DEPLOY_USER` | Protected | SSH username on the VPS. |
| `DEPLOY_PATH` | Protected | Absolute path to the repository checkout on the VPS (e.g. `/home/nexora/app`). |
| `CI_REGISTRY_USER` | Protected (predefined) | Automatically injected by GitLab; keep available for deploy job. |
| `CI_REGISTRY_PASSWORD` | Protected (predefined) | Token used for `docker login` from both the runner and VPS. |

Optional (set if overriding defaults):

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_FORCE_CONNECTED`, `NEXT_PUBLIC_DEVICE_MQTT_PORT`, `NEXT_PUBLIC_DEVICE_MQTT_BROKER` | Frontend build overrides; default to `false`, `1883`, and blank, respectively. |

## Server Prerequisites
- Docker Engine ≥ 24 and Docker Compose Plugin ≥ 2.20 (required for `--wait`).
- `.env.production` file at `$DEPLOY_PATH` containing existing runtime secrets (`MQTT_USER`, `GOOGLE_CLIENT_ID`, etc.).
- Optional defaults for image tags in `.env.production`:
  ```env
  BACKEND_IMAGE=registry.gitlab.com/tomkolron/nexora/backend:production
  WEB_IMAGE=registry.gitlab.com/tomkolron/nexora/web:production
  INTEGRATION_RUNNER_IMAGE=registry.gitlab.com/tomkolron/nexora/integration-runner:production
  ```
  The deploy job overrides these per-pipeline with the commit SHA tag; keeping the `:production` defaults enables manual rollbacks.

## Deployment Flow
1. Developer merges to `main`.
2. `build:*` jobs run `docker build --pull` for each service whose files changed (see the path filters in `.gitlab-ci.yml`), push `:<SHA>` and `:production` tags, and label images with `nexora.managed=true`.
3. `deploy:production` (only when server-side files changed) waits for the builds and tests that ran (via optional `needs`), then connects to the VPS and executes:
   - `git fetch --prune origin && git reset --hard origin/main`
   - `docker login` using `$CI_REGISTRY_USER/$CI_REGISTRY_PASSWORD`
   - `docker compose --env-file .env.production pull backend web integration_runner`
   - `docker compose --env-file .env.production up -d --wait --remove-orphans`
   - `docker image prune -f --filter "label=nexora.managed=true" --filter "until=168h"`
4. Health checks confirm readiness; Compose swaps containers transparently.
   The web app has no container of its own: the one-shot `web` service copies
   the static export into the `web_root` volume that nginx serves, and nginx
   waits for it (`service_completed_successfully`) without being restarted.

## Rollback Procedure
- Locate the desired commit SHA (GitLab pipeline ID or `git rev-list`).
- Manually run the deploy job with the `COMMIT_SHA` of the target pipeline (or create a temporary job that sets `BACKEND_IMAGE`, etc., to `:production`).
- Alternatively, SSH to the server and run:
  ```sh
  cd $DEPLOY_PATH
  docker login registry.gitlab.com -u "$CI_REGISTRY_USER" --password-stdin <<<"$CI_REGISTRY_PASSWORD"
  docker compose --env-file .env.production pull backend web integration_runner
  BACKEND_IMAGE=registry.gitlab.com/tomkolron/nexora/backend:production \
  WEB_IMAGE=registry.gitlab.com/tomkolron/nexora/web:production \
  INTEGRATION_RUNNER_IMAGE=registry.gitlab.com/tomkolron/nexora/integration-runner:production \
    docker compose --env-file .env.production up -d --wait --remove-orphans
  ```

## Manual Cache Maintenance
- The automatic prune step removes managed images older than 7 days.
- `scripts/cleanup` remains available for catastrophic recovery but should not run as part of normal deploys.

## Verification Checklist
- ✅ Pipeline `build:*` jobs succeed and publish new SHA tags.
- ✅ `deploy:production` log shows `docker compose up -d --wait` completing without bringing the stack down.
- ✅ `docker ps` on the VPS lists new containers with `IMAGE` pointing at the expected SHA.
- ✅ Backouts use `:production` tags without rebuilding.

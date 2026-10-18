#!/bin/sh
# Runs this project's GitLab CI jobs on this machine instead of GitLab's
# shared runners, so pipelines don't use CI minutes.
#
# 1. GitLab → Settings → CI/CD → Runners → New project runner:
#      Tags: nexora-local   (leave "Run untagged jobs" unchecked)
#    Copy the token it shows (glrt-...).
# 2. GITLAB_RUNNER_TOKEN=glrt-... scripts/ci-runner/setup.sh
#
# The runner itself runs in a container that restarts with Docker, so it
# comes back after a reboot. Re-running the script restarts the container but
# keeps the existing registration.

set -eu

RUNNER_IMAGE="gitlab/gitlab-runner:alpine-v19.4.1"
CONTAINER="gitlab-runner-nexora"
# A host directory rather than a Docker volume, so scripts/cleanup
# (`docker volume prune`) can't delete the registration.
CONFIG_DIR="${CONFIG_DIR:-$HOME/.config/gitlab-runner-nexora}"
# Jobs that may run at once. Two parallel Rust builds already use most of
# 12 cores.
CONCURRENT="${CONCURRENT:-2}"

DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
  DOCKER="sudo docker"
fi

mkdir -p "$CONFIG_DIR"

if [ -f "$CONFIG_DIR/config.toml" ] && grep -q '^\[\[runners\]\]' "$CONFIG_DIR/config.toml"; then
  echo "Runner already registered in $CONFIG_DIR/config.toml; skipping registration."
else
  if [ -z "${GITLAB_RUNNER_TOKEN:-}" ]; then
    echo "GITLAB_RUNNER_TOKEN is not set. See the steps at the top of this script." >&2
    exit 1
  fi

  # privileged: the image build jobs run docker-in-docker.
  # /cache: CI caches (cargo, npm, pip) persist between jobs on this machine.
  # if-not-present: reuse job images already pulled instead of pulling each job.
  $DOCKER run --rm -v "$CONFIG_DIR:/etc/gitlab-runner" "$RUNNER_IMAGE" register \
    --non-interactive \
    --url https://gitlab.com \
    --token "$GITLAB_RUNNER_TOKEN" \
    --name "$(hostname)-nexora" \
    --executor docker \
    --docker-image alpine:3.20 \
    --docker-privileged \
    --docker-volumes /cache \
    --docker-pull-policy if-not-present
fi

$DOCKER run --rm -v "$CONFIG_DIR:/etc/gitlab-runner" --entrypoint sh "$RUNNER_IMAGE" \
  -c "sed -i 's/^concurrent = .*/concurrent = $CONCURRENT/' /etc/gitlab-runner/config.toml"

$DOCKER rm -f "$CONTAINER" >/dev/null 2>&1 || true
$DOCKER run -d \
  --name "$CONTAINER" \
  --restart unless-stopped \
  -v "$CONFIG_DIR:/etc/gitlab-runner" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  "$RUNNER_IMAGE" >/dev/null

echo "Runner is running. Check it with: $DOCKER logs -f $CONTAINER"
echo "Then disable instance runners for this project in GitLab → Settings → CI/CD → Runners."

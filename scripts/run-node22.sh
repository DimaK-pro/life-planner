#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
PROJECT_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)"
DOCKER_BIN='/usr/local/bin/docker'
MODULES_VOLUME='life-planner-tududi-hermes-node22-modules'
BROWSERS_VOLUME='life-planner-tududi-hermes-playwright-browsers'
ARTIFACT_DIR='/private/tmp/life-planner-node22-artifacts'
OPERATIONS_IMAGE='life-planner-node22-operations:local'
PLAYWRIGHT_IMAGE='life-planner-node22-playwright:1.57.0'
NODE_BASE='node:22.23.2-bookworm@sha256:8a34c4ab3ea2c5cd194f07e317b2a8f09461d3c8b05c4e34c8ccd56d56024c4d'
MODE="${1:-}"; test "$#" -gt 0 && shift
OPERATIONS_MOUNT=()
NETWORK_ARGS=()
if [ "$MODE" = ops-exec ]; then
    test "$#" -ge 2 || { printf '%s\n' 'usage: scripts/run-node22.sh ops-exec ABSOLUTE_OPERATIONS_ROOT COMMAND [ARG...]' >&2; exit 64; }
    REQUESTED_OPERATIONS_ROOT="$1";shift
    case "$REQUESTED_OPERATIONS_ROOT" in /*) ;; *) printf '%s\n' 'absolute operations root required' >&2;exit 64;; esac
    OPERATIONS_ROOT="$(CDPATH= cd -- "$REQUESTED_OPERATIONS_ROOT" && pwd -P)"
    case "$OPERATIONS_ROOT" in /|/tmp|/private/tmp|"$PROJECT_ROOT"|"$PROJECT_ROOT"/*) printf '%s\n' 'narrow external operations root required' >&2;exit 64;; esac
    OPERATIONS_MOUNT=(--mount "type=bind,src=$OPERATIONS_ROOT,dst=/operations")
    NETWORK_ARGS=(--add-host host.docker.internal:host-gateway)
elif [ "$MODE" = loopback-exec ]; then
    test "$#" -gt 0 || { printf '%s\n' 'loopback-exec requires a command' >&2; exit 64; }
    [[ "${LIFE_PLANNER_SMOKE_TOKEN:-}" =~ ^tt_[0-9a-f]{64}$ ]] || { printf '%s\n' 'valid LIFE_PLANNER_SMOKE_TOKEN required' >&2; exit 64; }
    NETWORK_ARGS=(--network host --env LIFE_PLANNER_SMOKE_TOKEN)
elif [ "$MODE" = playwright-exec ]; then
    test "$#" -gt 0 || { printf '%s\n' 'playwright-exec requires a command' >&2; exit 64; }
elif { [ "$MODE" = shell ] && [ "$#" -ne 0 ]; } || { [ "$MODE" != shell ] && [ "$MODE" != exec ]; } || { [ "$MODE" = exec ] && [ "$#" -eq 0 ]; }; then
    printf '%s\n' 'usage: scripts/run-node22.sh shell | scripts/run-node22.sh exec COMMAND [ARG...] | scripts/run-node22.sh playwright-exec COMMAND [ARG...] | scripts/run-node22.sh loopback-exec COMMAND [ARG...] | scripts/run-node22.sh ops-exec ABSOLUTE_OPERATIONS_ROOT COMMAND [ARG...]' >&2
    exit 64
fi
test -x "$DOCKER_BIN"
"$DOCKER_BIN" info >/dev/null
"$DOCKER_BIN" image inspect "$NODE_BASE" >/dev/null
RUNTIME_IMAGE="$OPERATIONS_IMAGE"
if [ "$MODE" = playwright-exec ]; then
    "$DOCKER_BIN" build --pull=false --file "$PROJECT_ROOT/deploy/node22-playwright.Dockerfile" --tag "$PLAYWRIGHT_IMAGE" "$PROJECT_ROOT"
    RUNTIME_IMAGE="$PLAYWRIGHT_IMAGE"
else
    "$DOCKER_BIN" build --pull=false --file "$PROJECT_ROOT/deploy/node22-operations.Dockerfile" --tag "$OPERATIONS_IMAGE" "$PROJECT_ROOT"
fi
HOST_UID="$(id -u)"; HOST_GID="$(id -g)"
mkdir -p "$ARTIFACT_DIR"
"$DOCKER_BIN" volume inspect "$MODULES_VOLUME" >/dev/null 2>&1 || "$DOCKER_BIN" volume create "$MODULES_VOLUME" >/dev/null
"$DOCKER_BIN" volume inspect "$BROWSERS_VOLUME" >/dev/null 2>&1 || "$DOCKER_BIN" volume create "$BROWSERS_VOLUME" >/dev/null
if [ "$MODE" = playwright-exec ]; then
    "$DOCKER_BIN" run --pull=never --rm --user 0:0 --mount "type=volume,src=$MODULES_VOLUME,dst=/node_modules" --mount "type=volume,src=$BROWSERS_VOLUME,dst=/browser-cache" "$PLAYWRIGHT_IMAGE" bash -lc "if [ ! -f /browser-cache/.playwright-1.57.0 ]; then cp -a /ms-playwright/. /browser-cache/ && touch /browser-cache/.playwright-1.57.0; fi; chown -R $HOST_UID:$HOST_GID /node_modules /browser-cache"
else
    "$DOCKER_BIN" run --pull=never --rm --user 0:0 --mount "type=volume,src=$MODULES_VOLUME,dst=/node_modules" --mount "type=volume,src=$BROWSERS_VOLUME,dst=/ms-playwright" "$OPERATIONS_IMAGE" bash -lc "chown -R $HOST_UID:$HOST_GID /node_modules /ms-playwright"
fi
LOCK_HASH="$(git -C "$PROJECT_ROOT" hash-object package-lock.json)"; DEPS_MARKER=".life-planner-npm-ci-$LOCK_HASH"
"$DOCKER_BIN" run --pull=never --rm --init --user "$HOST_UID:$HOST_GID" --mount "type=bind,src=$PROJECT_ROOT,dst=/workspace" --mount "type=volume,src=$MODULES_VOLUME,dst=/workspace/node_modules" --mount "type=volume,src=$BROWSERS_VOLUME,dst=/ms-playwright" --workdir /workspace --env HOME=/tmp/life-planner-home --env npm_config_cache=/tmp/life-planner-npm-cache --env PLAYWRIGHT_BROWSERS_PATH=/ms-playwright --env PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 "$RUNTIME_IMAGE" bash -lc "test -f node_modules/$DEPS_MARKER || { npm ci --no-audit --no-fund && touch node_modules/$DEPS_MARKER; }"
COMMON=(--rm --init --user "$HOST_UID:$HOST_GID" --mount "type=bind,src=$PROJECT_ROOT,dst=/workspace" --mount "type=volume,src=$MODULES_VOLUME,dst=/workspace/node_modules" --mount "type=volume,src=$BROWSERS_VOLUME,dst=/ms-playwright" --mount "type=bind,src=$ARTIFACT_DIR,dst=/artifacts" ${OPERATIONS_MOUNT[@]+"${OPERATIONS_MOUNT[@]}"} ${NETWORK_ARGS[@]+"${NETWORK_ARGS[@]}"} --workdir /workspace --env HOME=/tmp/life-planner-home --env npm_config_cache=/tmp/life-planner-npm-cache --env PLAYWRIGHT_BROWSERS_PATH=/ms-playwright --env "LIFE_PLANNER_HOST_UID=$HOST_UID" --env "LIFE_PLANNER_HOST_GID=$HOST_GID")
if [ "$MODE" = shell ]; then
    exec "$DOCKER_BIN" run --pull=never "${COMMON[@]}" --interactive --tty "$RUNTIME_IMAGE" bash --noprofile --norc
fi
exec "$DOCKER_BIN" run --pull=never "${COMMON[@]}" "$RUNTIME_IMAGE" "$@"

#!/usr/bin/env bash
set -euo pipefail
test "$#" -eq 2 || { printf '%s\n' 'usage: scripts/run-hermes-scenarios.sh ABSOLUTE_CLEAN_HERMES_SOURCE ABSOLUTE_OUTPUT_JSON' >&2;exit 64; }
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"
PROJECT_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)"
SOURCE="$1";OUTPUT="$2";EXPECTED='d8778557d325ba4ad5c7da02ec9717c7e7b72e66';TAG='v1.1.2';ARTIFACT_DIR='/private/tmp/life-planner-node22-artifacts';DOCKER_BIN='/usr/local/bin/docker';IMAGE='life-planner-hermes-scenarios:v1.1.2'
case "$SOURCE" in /*) ;; *) printf '%s\n' 'absolute Hermes source required' >&2;exit 64;; esac
case "$OUTPUT" in "$ARTIFACT_DIR"/*.json) ;; *) printf '%s\n' 'output must be a direct JSON child of the artifact directory' >&2;exit 64;; esac
SOURCE="$(CDPATH= cd -- "$SOURCE" && pwd -P)";mkdir -p "$ARTIFACT_DIR"
test "$(git -C "$SOURCE" rev-parse HEAD)" = "$EXPECTED"
test "$(git -C "$SOURCE" describe --tags --exact-match)" = "$TAG"
test -z "$(git -C "$SOURCE" status --porcelain --untracked-files=all)"
test -x "$DOCKER_BIN";"$DOCKER_BIN" info >/dev/null
"$DOCKER_BIN" build --build-arg "HERMES_GIT_SHA=$EXPECTED" --file "$PROJECT_ROOT/deploy/hermes-scenarios.Dockerfile" --tag "$IMAGE" "$SOURCE"
HOST_UID="$(id -u)";HOST_GID="$(id -g)";OUTPUT_NAME="$(basename "$OUTPUT")"
[[ "$OUTPUT_NAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.json$ ]] || { printf '%s\n' 'unsafe output basename' >&2;exit 64; }
"$DOCKER_BIN" run --pull=never --rm --init --network none --entrypoint /opt/hermes/.venv/bin/python "$IMAGE" -c "import importlib.metadata as m,sys;sys.exit(0 if (m.version('hermes-agent'),m.version('mcp'))==('0.21.0','2.0.0') else 1)"
"$DOCKER_BIN" run --pull=never --rm --init --network none --user "$HOST_UID:$HOST_GID" --mount "type=bind,src=$PROJECT_ROOT,dst=/workspace,readonly" --mount "type=bind,src=$SOURCE,dst=/hermes-source,readonly" --mount "type=bind,src=$ARTIFACT_DIR,dst=/artifacts" --workdir /workspace --env HOME=/tmp/hermes-scenario-home --entrypoint /opt/hermes/.venv/bin/python "$IMAGE" scripts/run-hermes-scenarios.py --hermes-source /hermes-source --output "/artifacts/$OUTPUT_NAME"
test -s "$OUTPUT";test -z "$(git -C "$SOURCE" status --porcelain --untracked-files=all)"

#!/usr/bin/env bash
set -euo pipefail
MODE=${1:-}; shift || true
OPERATIONS_ROOT=''; RESTORE_ID=''; PORT=''; OWNER_EMAIL_FILE=''; OWNER_PASSWORD_FILE=''; OLD_SESSION_COOKIE_FILE=''; OLD_API_TOKEN_FILE=''; PUSH_REENROLLMENT_REQUIRED=''
while (($#)); do case "$1" in --operations-root) OPERATIONS_ROOT=$2;; --restore-id) RESTORE_ID=$2;; --port) PORT=$2;; --owner-email-file) OWNER_EMAIL_FILE=$2;; --owner-password-file) OWNER_PASSWORD_FILE=$2;; --old-session-cookie-file) OLD_SESSION_COOKIE_FILE=$2;; --old-api-token-file) OLD_API_TOKEN_FILE=$2;; --push-reenrollment-required) PUSH_REENROLLMENT_REQUIRED=$2;; *) printf '%s\n' "unknown argument: $1" >&2; exit 64;; esac; shift 2; done
[[ "$MODE" = stage || "$MODE" = post-promote || "$MODE" = rollback ]]
[[ "$OPERATIONS_ROOT" = /* && "$RESTORE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$ && "$PORT" =~ ^[0-9]+$ ]] || exit 64
((PORT>=1024&&PORT<=65535)); [[ "$PUSH_REENROLLMENT_REQUIRED" = true || "$PUSH_REENROLLMENT_REQUIRED" = false ]] || exit 64
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)"; REPO_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd -P)"; DOCKER_BIN=/usr/local/bin/docker
OPERATIONS_ROOT="$(realpath -- "$OPERATIONS_ROOT")"; ARTIFACT_ROOT=/private/tmp/life-planner-node22-artifacts
test -x "$DOCKER_BIN"; test "$(<"$OPERATIONS_ROOT/.life-planner-operations-root")" = life-planner-operations-root-v1
OPS=("$REPO_ROOT/scripts/run-node22.sh" ops-exec "$OPERATIONS_ROOT")
ops_script(){ local code; code="$(cat)"; "${OPS[@]}" node -e "$code" task30-script "$@"; }
ops_path(){ local value=$1 parent; parent="$(realpath -- "$(dirname -- "$value")")"; case "$parent" in "$OPERATIONS_ROOT"|"$OPERATIONS_ROOT"/*) printf '/operations%s' "${value#"$OPERATIONS_ROOT"}";; *) exit 64;; esac; }
test -n "$OWNER_EMAIL_FILE"; test -n "$OWNER_PASSWORD_FILE"; OWNER_EMAIL_OP="$(ops_path "$OWNER_EMAIL_FILE")"; OWNER_PASSWORD_OP="$(ops_path "$OWNER_PASSWORD_FILE")"
for file in "$OWNER_EMAIL_FILE" "$OWNER_PASSWORD_FILE"; do test -f "$file"; test ! -L "$file"; done
if [ "$MODE" = stage ]; then CHILD="restore-staged-$RESTORE_ID"; RECOVERY_MODE=stage; OUTPUT="$OPERATIONS_ROOT/$CHILD/stage-acceptance.json"; elif [ "$MODE" = post-promote ]; then CHILD=live-instance; RECOVERY_MODE=post-promote; OUTPUT="$OPERATIONS_ROOT/restore-post-promote-$RESTORE_ID.json"; else CHILD=live-instance; RECOVERY_MODE=rollback; OUTPUT="$OPERATIONS_ROOT/restore-post-rollback-$RESTORE_ID.json"; fi
OUTPUT_OP="$(ops_path "$OUTPUT")"; SHUTTLE_NAME="recovery-smoke-$RESTORE_ID-$MODE-$$"; SHUTTLE_HOST="$ARTIFACT_ROOT/$SHUTTLE_NAME"; SHUTTLE="/artifacts/$SHUTTLE_NAME"; RECOVERY_SMOKE_SHUTTLE=life-planner-recovery-smoke-shuttle-v1
OLD_COOKIE_OP=-; OLD_TOKEN_OP=-; EXISTING_HERMES_TOKEN_OP=-; TOKEN_OUTPUT_OP=-
if [ "$MODE" = post-promote ]; then
  test -n "$OLD_SESSION_COOKIE_FILE"; test -n "$OLD_API_TOKEN_FILE"; OLD_COOKIE_OP="$(ops_path "$OLD_SESSION_COOKIE_FILE")"; OLD_TOKEN_OP="$(ops_path "$OLD_API_TOKEN_FILE")"
  TOKEN_OUTPUT_OP=/operations/secrets/restored-hermes-$RESTORE_ID.token
  if [ -e "$OPERATIONS_ROOT/secrets/restored-hermes-$RESTORE_ID.token" ]; then EXISTING_HERMES_TOKEN_OP="$TOKEN_OUTPUT_OP"; fi
fi
remove_shuttle(){ "${OPS[@]}" node -e 'const fs=require("node:fs"),path=require("node:path"),directory=process.argv[1];if(path.dirname(directory)!=="/artifacts"||!/^recovery-smoke-[A-Za-z0-9._-]+-(?:stage|post-promote|rollback)-[0-9]+$/.test(path.basename(directory))||fs.readFileSync(path.join(directory,".life-planner-recovery-smoke-shuttle"),"utf8")!=="life-planner-recovery-smoke-shuttle-v1\n")throw new Error("RECOVERY_SMOKE_SHUTTLE_DELETE");const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink())throw new Error("RECOVERY_SMOKE_SHUTTLE_TYPE");fs.rmSync(directory,{recursive:true});const parent=fs.openSync("/artifacts",fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);fs.fsyncSync(parent);fs.closeSync(parent);' "$SHUTTLE"; }
PROJECT="lp-restore-${RESTORE_ID//[^A-Za-z0-9]/}-${MODE}"; COMPOSE="$REPO_ROOT/deploy/docker-compose.local-release.yml"; ACTIVE=0
cleanup(){ local code=$?; if [ "${ACTIVE:-0}" = 1 ]; then "$DOCKER_BIN" compose --project-name "$PROJECT" --file "$COMPOSE" down --volumes --remove-orphans >/dev/null 2>&1 || true; fi; if [ -e "$SHUTTLE_HOST" ]; then remove_shuttle >/dev/null 2>&1 || true; fi; return "$code"; }
trap cleanup EXIT INT TERM
test ! -e "$SHUTTLE_HOST"
ops_script "$SHUTTLE" "$OWNER_EMAIL_OP" "$OWNER_PASSWORD_OP" "$OLD_COOKIE_OP" "$OLD_TOKEN_OP" "$EXISTING_HERMES_TOKEN_OP" <<'NODE'
const fs=require('node:fs'),path=require('node:path'),[directory,...sources]=process.argv.slice(2),names=['owner.email','owner.password','old-session-cookie','old-api-token','existing-hermes-token'];if(path.dirname(directory)!=='/artifacts'||!/^recovery-smoke-[A-Za-z0-9._-]+-(?:stage|post-promote|rollback)-[0-9]+$/.test(path.basename(directory))||fs.existsSync(directory))throw new Error('RECOVERY_SMOKE_SHUTTLE_PATH');fs.mkdirSync(directory,{mode:0o700});fs.writeFileSync(path.join(directory,'.life-planner-recovery-smoke-shuttle'),'life-planner-recovery-smoke-shuttle-v1\n',{flag:'wx',mode:0o600});for(let index=0;index<sources.length;index+=1){const source=sources[index];if(source==='-')continue;const before=fs.lstatSync(source);if(!before.isFile()||before.isSymbolicLink()||(before.mode&0o077)!==0||before.size<1||before.size>1024*1024)throw new Error('RECOVERY_SMOKE_SHUTTLE_INPUT');const input=fs.openSync(source,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW),output=fs.openSync(path.join(directory,names[index]),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{const opened=fs.fstatSync(input),value=fs.readFileSync(input),after=fs.lstatSync(source);if(opened.dev!==before.dev||opened.ino!==before.ino||after.dev!==opened.dev||after.ino!==opened.ino||value.length!==opened.size)throw new Error('RECOVERY_SMOKE_SHUTTLE_CHANGED');fs.writeFileSync(output,value);fs.fsyncSync(output);}finally{fs.closeSync(output);fs.closeSync(input);}}const fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);fs.fsyncSync(fd);fs.closeSync(fd);
NODE
RUNTIME="$OPERATIONS_ROOT/$CHILD/runtime"; MARKER="$OPERATIONS_ROOT/$CHILD/.life-planner-instance.json"
MARKER_OP="$(ops_path "$MARKER")"
IMAGE_ID="$("${OPS[@]}" node -e 'const fs=require("node:fs"),v=JSON.parse(fs.readFileSync(process.argv[1]));if(!/^sha256:[0-9a-f]{64}$/.test(v.image_id))process.exit(1);process.stdout.write(v.image_id)' "$MARKER_OP")"
APP_COMMIT="$("${OPS[@]}" node -e 'const fs=require("node:fs"),v=JSON.parse(fs.readFileSync(process.argv[1]));if(!/^[0-9a-f]{40}$/.test(v.app_commit))process.exit(1);process.stdout.write(v.app_commit)' "$MARKER_OP")"
"${OPS[@]}" node scripts/life-planner/verify-live-generation.js --operations-root /operations --child "$CHILD" --expected-image-id "$IMAGE_ID"
LOAD_OUTPUT="$($DOCKER_BIN image load --input "$RUNTIME/life-planner.tar")"; test -n "$LOAD_OUTPUT"
test "$($DOCKER_BIN image inspect --format '{{.Id}}' "$IMAGE_ID")" = "$IMAGE_ID"
export LIFE_PLANNER_RUNNING_IMAGE_ID="$IMAGE_ID" LIFE_PLANNER_OPERATIONS_ROOT="$OPERATIONS_ROOT" LIFE_PLANNER_INSTANCE_CHILD="$CHILD" LIFE_PLANNER_RECOVERY_MODE="$RECOVERY_MODE" LIFE_PLANNER_RECOVERY_RESTORE_ID="$RESTORE_ID" LIFE_PLANNER_LOCAL_PORT="$PORT"
export LIFE_PLANNER_APP_UID="$(id -u)" LIFE_PLANNER_APP_GID="$(id -g)"
ACTIVE=1
"$DOCKER_BIN" compose --project-name "$PROJECT" --file "$COMPOSE" up --detach
CONTAINER_ID="$($DOCKER_BIN compose --project-name "$PROJECT" --file "$COMPOSE" ps --quiet life-planner)"; test -n "$CONTAINER_ID"
for attempt in $(seq 1 60); do STATUS="$($DOCKER_BIN inspect --format '{{.State.Health.Status}}' "$CONTAINER_ID")"; [ "$STATUS" = healthy ] && break; [ "$attempt" -lt 60 ] || exit 1; sleep 2; done
test "$($DOCKER_BIN inspect --format '{{.Image}}' "$CONTAINER_ID")" = "$IMAGE_ID"
ARGS=(--mode "$MODE" --base-url "http://127.0.0.1:$PORT/" --restore-id "$RESTORE_ID" --expected-app-commit "$APP_COMMIT" --expected-image-id "$IMAGE_ID" --owner-email-file "$SHUTTLE/owner.email" --owner-password-file "$SHUTTLE/owner.password" --output "$SHUTTLE/receipt.json" --push-reenrollment-required "$PUSH_REENROLLMENT_REQUIRED")
if [ "$MODE" = post-promote ]; then
  ARGS+=(--old-session-cookie-file "$SHUTTLE/old-session-cookie" --old-api-token-file "$SHUTTLE/old-api-token" --new-hermes-token-output "$SHUTTLE/restored-hermes.token")
  if [ "$EXISTING_HERMES_TOKEN_OP" != - ]; then ARGS+=(--existing-hermes-token-file "$SHUTTLE/existing-hermes-token"); fi
fi
LIFE_PLANNER_SMOKE_TOKEN=tt_0000000000000000000000000000000000000000000000000000000000000000 "$REPO_ROOT/scripts/run-node22.sh" loopback-exec node scripts/life-planner/recovery-smoke.js "${ARGS[@]}"
ops_script "$SHUTTLE/receipt.json" "$OUTPUT_OP" "$SHUTTLE/restored-hermes.token" "$TOKEN_OUTPUT_OP" <<'NODE'
const fs=require('node:fs'),path=require('node:path'),[receiptSource,receiptTarget,tokenSource,tokenTarget]=process.argv.slice(2);function read(source,token){const before=fs.lstatSync(source);if(!before.isFile()||before.isSymbolicLink()||(before.mode&0o077)!==0||before.size<1||before.size>1024*1024)throw new Error('RECOVERY_SMOKE_OUTPUT');const input=fs.openSync(source,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);try{const opened=fs.fstatSync(input),value=fs.readFileSync(input),after=fs.lstatSync(source);if(opened.dev!==before.dev||opened.ino!==before.ino||after.dev!==opened.dev||after.ino!==opened.ino||value.length!==opened.size||(token&&!/^tt_[0-9a-f]{64}\n?$/.test(value.toString('utf8'))))throw new Error('RECOVERY_SMOKE_OUTPUT_CHANGED');return value;}finally{fs.closeSync(input);}}function install(source,target,token=false){const value=read(source,token);if(fs.existsSync(target)){const adopted=read(target,token);if(!adopted.equals(value))throw new Error('RECOVERY_SMOKE_OUTPUT_ADOPTION');return;}const temporary=path.join(path.dirname(target),`.recovery-smoke-${process.pid}.tmp`),output=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(output,value);fs.fsyncSync(output);}finally{fs.closeSync(output);}fs.renameSync(temporary,target);const parent=fs.openSync(path.dirname(target),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);fs.fsyncSync(parent);fs.closeSync(parent);}if(tokenTarget!=='-'){install(tokenSource,tokenTarget,true);if(process.env.NODE_ENV==='test'&&process.env.LIFE_PLANNER_ACCEPT_FAIL_POINT==='after-token')throw new Error('TEST_ACCEPT_AFTER_TOKEN');}install(receiptSource,receiptTarget);
NODE
"$DOCKER_BIN" compose --project-name "$PROJECT" --file "$COMPOSE" down --volumes --remove-orphans; ACTIVE=0
remove_shuttle
if [ "$MODE" = stage ]; then test ! -e "$OPERATIONS_ROOT/$CHILD/finalize-restored-instance.json"; test "$("$REPO_ROOT/scripts/run-node22.sh" ops-exec "$OPERATIONS_ROOT" sqlite3 "/operations/$CHILD/database.sqlite3" 'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA integrity_check;' | tail -n 1)" = ok; test ! -s "$OPERATIONS_ROOT/$CHILD/database.sqlite3-wal"; fi
trap - EXIT INT TERM

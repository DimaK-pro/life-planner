#!/usr/bin/env bash
focused_start_session() {
  local session_var="${1:?}" waiter_var="${2:?}" working_dir="${3:?}" log_file="${4:?}" waiter='' leader='' actual='' attempt='' handshake='' deferred_signal=''
  shift 4
  # Register ownership before honoring a signal received during the handshake.
  trap 'deferred_signal=${deferred_signal:-130}' INT
  trap 'deferred_signal=${deferred_signal:-143}' TERM
  handshake="$(mktemp "$LOG_DIR/.focused-session.XXXXXX")"
  (cd "$working_dir" && exec setsid --wait bash -c 'handshake=$1;shift;printf "%s\n" "$$" > "$handshake";exec "$@"' focused-session "$handshake" "$@" >"$log_file" 2>&1) &
  waiter=$!
  for attempt in {1..80}; do
    if [ -s "$handshake" ]; then leader="$(tr -d '[:space:]' < "$handshake")"; actual="$(ps -o sid= -p "$leader" 2>/dev/null | tr -d '[:space:]')" || actual=''; [ "$actual" = "$leader" ] && break; fi
    if ! kill -0 "$waiter" 2>/dev/null; then break; fi
    sleep 0.025
  done
  rm -f -- "$handshake"
  if [ -n "$leader" ] && [ "$actual" = "$leader" ]; then
    printf -v "$session_var" '%s' "$leader"
    printf -v "$waiter_var" '%s' "$waiter"
    focused_install_traps
    [ -z "$deferred_signal" ] || focused_signal_handler "$deferred_signal"
    return 0
  fi
  [ -z "$leader" ] || { pkill -KILL -s "$leader" 2>/dev/null || true; }
  kill "$waiter" 2>/dev/null || true
  wait "$waiter" 2>/dev/null || true
  focused_install_traps
  [ -z "$deferred_signal" ] || focused_signal_handler "$deferred_signal"
  printf 'failed to establish an isolated process session: %s\n' "$*" >&2
  return 1
}
focused_stop_session() {
  local leader="${1:-}" waiter="${2:-}" attempt=''
  [ -n "$leader" ] || return 0
  pkill -TERM -s "$leader" 2>/dev/null || true
  kill -TERM -- "-$leader" 2>/dev/null || true
  for attempt in {1..40}; do
    if ! pgrep -s "$leader" >/dev/null 2>&1; then break; fi
    sleep 0.025
  done
  pkill -KILL -s "$leader" 2>/dev/null || true
  kill -KILL -- "-$leader" 2>/dev/null || true
  [ -z "$waiter" ] || wait "$waiter" 2>/dev/null || true
}
focused_session_alive() {
  local leader="${1:?}" waiter="${2:?}" actual=''
  kill -0 "$waiter" 2>/dev/null || return 1
  actual="$(ps -o sid= -p "$leader" 2>/dev/null | tr -d '[:space:]')"
  [ "$actual" = "$leader" ] && pgrep -s "$leader" >/dev/null 2>&1
}
focused_wait_ready() {
  local url="${1:?}" leader="${2:?}" waiter="${3:?}" timeout_seconds="${4:-30}" deadline=''
  [[ "$timeout_seconds" =~ ^[1-9][0-9]*$ ]] || return 64
  deadline=$((SECONDS + timeout_seconds))
  while [ "$SECONDS" -lt "$deadline" ]; do
    focused_session_alive "$leader" "$waiter" || return 1
    if curl --fail --silent --show-error --connect-timeout 1 --max-time 1 "$url" >/dev/null; then focused_session_alive "$leader" "$waiter";return;fi
    sleep 0.25
  done
  return 1
}
focused_cleanup() {
  local code="${1:?}" cleanup_file='' variable=''
  [ "${focused_cleanup_ran:-0}" -eq 0 ] || return 0
  focused_cleanup_ran=1
  set +e
  focused_stop_session "${test_session:-}" "${test_waiter:-}"
  focused_stop_session "${frontend_session:-}" "${frontend_waiter:-}"
  focused_stop_session "${backend_session:-}" "${backend_waiter:-}"
  if [ -n "${FOCUSED_CLEANUP_AUDIT_LOG:-}" ]; then printf 'cleanup:%s\n' "$code" >> "$FOCUSED_CLEANUP_AUDIT_LOG"; fi
  if [ "$code" -ne 0 ]; then
    tail -n 120 "$LOG_DIR/backend.log" "$LOG_DIR/frontend.log" "$LOG_DIR/playwright.log" 2>/dev/null || true
  fi
  if declare -p focused_cleanup_files >/dev/null 2>&1; then
    for cleanup_file in "${focused_cleanup_files[@]}"; do [ -z "$cleanup_file" ] || rm -f -- "$cleanup_file"; done
  else
    rm -f -- "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"
  fi
  if declare -p focused_cleanup_unset_names >/dev/null 2>&1; then
    for variable in "${focused_cleanup_unset_names[@]}"; do [[ "$variable" =~ ^[A-Z][A-Z0-9_]*$ ]] || continue; unset "$variable"; done
  fi
  if [ -n "${RUNTIME_DIR:-}" ]; then
    rm -rf -- "$RUNTIME_DIR/uploads"
    rmdir -- "$LOG_DIR" "$RUNTIME_DIR" 2>/dev/null || true
  fi
  return 0
}
focused_exit_handler() {
  local code="$1"
  trap - EXIT INT TERM
  focused_cleanup "$code"
  exit "$code"
}
focused_signal_handler() {
  local code="$1"
  trap - EXIT INT TERM
  focused_cleanup "$code"
  exit "$code"
}
focused_install_traps() {
  trap 'focused_exit_handler "$?"' EXIT
  trap 'focused_signal_handler 130' INT
  trap 'focused_signal_handler 143' TERM
}

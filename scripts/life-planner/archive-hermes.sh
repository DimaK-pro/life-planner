#!/usr/bin/env bash
set -euo pipefail
test "$#" -eq 2 || { printf '%s\n' 'usage: archive-hermes.sh SOURCE_DIR OUTPUT_TAR' >&2; exit 64; }
SOURCE_DIR="$(CDPATH= cd -- "$1" && pwd -P)"; OUTPUT_TAR="$2"
test -d "$SOURCE_DIR"; test ! -e "$OUTPUT_TAR"; mkdir -p "$(dirname -- "$OUTPUT_TAR")"
tar --sort=name --mtime='UTC 1970-01-01' --owner=0 --group=0 --numeric-owner --format=posix --pax-option=delete=atime,delete=ctime --transform='s,^\./,life-planner-hermes/,' -cf "$OUTPUT_TAR" -C "$SOURCE_DIR" .

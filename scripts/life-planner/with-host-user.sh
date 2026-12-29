#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -eq 0 ]; then
    printf '%s\n' 'usage: with-host-user.sh COMMAND [ARG...]' >&2
    exit 64
fi

uid="$(id -u)"
gid="$(id -g)"
[[ "$uid" =~ ^[0-9]+$ && "$gid" =~ ^[0-9]+$ ]]

passwd_present=0
group_present=0
getent passwd "$uid" >/dev/null && passwd_present=1
getent group "$gid" >/dev/null && group_present=1
if [ "$passwd_present" -eq 1 ] && [ "$group_present" -eq 1 ]; then
    exec "$@"
fi

private="$(mktemp -d)"
cleanup() {
    rm -f -- "$private/passwd" "$private/group"
    rmdir -- "$private"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

umask 077
cp /etc/passwd "$private/passwd"
cp /etc/group "$private/group"
if [ "$passwd_present" -eq 0 ]; then
    printf 'lifeplanner:x:%s:%s:Life Planner:/tmp:/usr/sbin/nologin\n' "$uid" "$gid" >>"$private/passwd"
fi
if [ "$group_present" -eq 0 ]; then
    printf 'lifeplanner:x:%s:\n' "$gid" >>"$private/group"
fi
test -x /sbin/ldconfig
nss_wrapper="$(/sbin/ldconfig -p | awk '/libnss_wrapper\.so/{print $NF; exit}')"
test -n "$nss_wrapper"
test -r "$nss_wrapper"

export LD_PRELOAD="$nss_wrapper"
export NSS_WRAPPER_PASSWD="$private/passwd"
export NSS_WRAPPER_GROUP="$private/group"
getent passwd "$uid" >/dev/null
getent group "$gid" >/dev/null
"$@"

#!/usr/bin/env bash
set -euo pipefail
for file in /fixture/authorized_keys /fixture/ssh_host_ed25519_key /fixture/ssh_host_ed25519_key.pub; do test -f "$file"; test ! -L "$file"; done
install -d -m 0700 -o recovery -g recovery /home/recovery/.ssh
install -m 0600 -o recovery -g recovery /fixture/authorized_keys /home/recovery/.ssh/authorized_keys
install -m 0600 /fixture/ssh_host_ed25519_key /etc/ssh/ssh_host_ed25519_key
install -m 0644 /fixture/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ed25519_key.pub
chown -R recovery:recovery /sets
CONFIG=/tmp/life-planner-sshd-config
printf '%s\n' 'Port 22' 'ListenAddress 0.0.0.0' 'HostKey /etc/ssh/ssh_host_ed25519_key' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PubkeyAuthentication yes' 'PermitRootLogin no' 'AllowUsers recovery' 'StrictModes yes' 'AllowTcpForwarding no' 'X11Forwarding no' 'PermitTunnel no' 'ForceCommand internal-sftp' 'Subsystem sftp internal-sftp' >"$CONFIG"
exec /usr/sbin/sshd -D -e -f "$CONFIG"

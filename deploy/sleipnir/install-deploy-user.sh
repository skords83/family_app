#!/bin/bash
# One-time setup on Sleipnir, run as root from a checkout of this repository:
#   deploy/sleipnir/install-deploy-user.sh '<ssh-ed25519 public key of the GitHub deploy key>'
#   deploy/sleipnir/install-deploy-user.sh --update      # only reinstall the scripts
# Creates the locked user family-deploy (no password, not in the docker group), installs
# deploy.sh as /usr/local/sbin/family-deploy and the forced command family-deploy-ssh (both
# root:root 0755), a sudoers rule for exactly that one program, and an authorized_keys entry
# with `restrict` and the forced command. Idempotent. Prints the host key fingerprints for
# the GitHub secret SSH_KNOWN_HOSTS.
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo 'Als root ausführen.' >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
user=family-deploy
install -o root -g root -m 0755 "$here/deploy.sh" /usr/local/sbin/family-deploy
install -o root -g root -m 0755 "$here/family-deploy-ssh" /usr/local/sbin/family-deploy-ssh
# Heating release tool for root only: deliberately not in sudoers and not in the forced command.
install -o root -g root -m 0700 "$here/family-heating" /usr/local/sbin/family-heating
echo "Installiert: family-deploy $(/usr/local/sbin/family-deploy version), family-heating (nur root)"
[[ ${1:-} == --update ]] && exit 0

key=${1:?Aufruf: install-deploy-user.sh '<ssh-ed25519 AAAA… kommentar>'}
[[ $key =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || { echo 'Nur ein ssh-ed25519-Public-Key.' >&2; exit 1; }
command -v flock python3 sudo visudo >/dev/null

id "$user" >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/$user --shell /bin/bash "$user"
passwd -l "$user" >/dev/null
if id -nG "$user" | tr ' ' '\n' | grep -qx docker; then gpasswd -d "$user" docker; fi

sudoers=$(mktemp)
cat > "$sudoers" <<EOF
# family-deploy may run exactly one root-owned program (deploy/sleipnir/install-deploy-user.sh).
Defaults:$user env_reset
$user ALL=(root) NOPASSWD: /usr/local/sbin/family-deploy
EOF
visudo -cf "$sudoers" >/dev/null
install -o root -g root -m 0440 "$sudoers" /etc/sudoers.d/family-deploy; rm -f "$sudoers"

home=$(getent passwd "$user" | cut -d: -f6)
install -d -o root -g "$user" -m 0750 "$home/.ssh"
printf 'restrict,command="/usr/local/sbin/family-deploy-ssh" %s\n' "$key" > "$home/.ssh/authorized_keys"
chown root:"$user" "$home/.ssh/authorized_keys"; chmod 0640 "$home/.ssh/authorized_keys"

echo "Benutzer $user eingerichtet (gesperrtes Passwort, kein docker-Gruppenrecht, nur Forced Command)."
echo 'Host-Keys (Fingerprints mit dem Wert von ssh-keyscan vergleichen):'
for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done

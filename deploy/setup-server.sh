#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 (arm64) box for HOMA Poker. Run as root with:
#   HOST=<domain> PUBLIC_IP=<ip> PRIVATE_IP=<ip> TURN_SECRET=<random> bash setup-server.sh
# Installs: Node 22 (official build, checksum verified), Caddy (HTTPS), coturn (video relay).
set -euo pipefail
: "${HOST:?}" "${PUBLIC_IP:?}" "${PRIVATE_IP:?}" "${TURN_SECRET:?}"
export DEBIAN_FRONTEND=noninteractive

apt-get update -y
apt-get install -y caddy coturn rsync xz-utils curl

# Node 22 from nodejs.org
if ! /usr/local/bin/node -v 2>/dev/null | grep -q '^v22'; then
  cd /tmp
  base=https://nodejs.org/dist/latest-v22.x
  file=$(curl -fsSL $base/SHASUMS256.txt | awk '/linux-arm64.tar.xz$/ {print $2}')
  curl -fsSLO "$base/$file"
  curl -fsSL $base/SHASUMS256.txt | grep " $file\$" | sha256sum -c -
  tar -xJf "$file" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md
  rm -f "$file"
fi
node -v

# 1 GB swap so npm installs never run the box out of memory
if [ ! -f /swapfile ]; then
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

id homa >/dev/null 2>&1 || useradd --system --home /var/lib/homa-poker --shell /usr/sbin/nologin homa
mkdir -p /opt/homa-poker /var/lib/homa-poker
chown homa:homa /var/lib/homa-poker
chmod 750 /var/lib/homa-poker

cat > /etc/homa-poker.env <<ENV
PORT=7890
BIND=127.0.0.1
NODE_ENV=production
DATA_DIR=/var/lib/homa-poker
TURN_HOST=$HOST
TURN_SECRET=$TURN_SECRET
ENV
chmod 640 /etc/homa-poker.env
chgrp homa /etc/homa-poker.env

cat > /etc/systemd/system/homa-poker.service <<'UNIT'
[Unit]
Description=HOMA Poker
After=network-online.target
Wants=network-online.target

[Service]
User=homa
Group=homa
WorkingDirectory=/opt/homa-poker
EnvironmentFile=/etc/homa-poker.env
ExecStart=/usr/local/bin/node server/index.js
Restart=always
RestartSec=2
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/homa-poker

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/caddy/Caddyfile <<CADDY
$HOST {
	encode gzip
	reverse_proxy 127.0.0.1:7890
}
CADDY

cat > /etc/turnserver.conf <<TURN
listening-port=3478
listening-ip=$PRIVATE_IP
relay-ip=$PRIVATE_IP
external-ip=$PUBLIC_IP/$PRIVATE_IP
min-port=49160
max-port=49999
fingerprint
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=$HOST
total-quota=200
stale-nonce=600
no-multicast-peers
no-cli
no-tls
no-dtls
no-software-attribute
allowed-peer-ip=$PRIVATE_IP
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
syslog
simple-log
TURN
chmod 640 /etc/turnserver.conf
chgrp turnserver /etc/turnserver.conf 2>/dev/null || true
[ -f /etc/default/coturn ] && sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn

systemctl daemon-reload
systemctl enable homa-poker caddy coturn
systemctl restart coturn caddy
echo "setup done"

#!/usr/bin/env bash
# Ship the current code to the live server and restart it.
#   deploy/deploy.sh            (uses deploy/target.env)
#   FORCE=1 deploy/deploy.sh    (deploy even while a hand is being played)
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/target.env
SSH="ssh -i $HOMA_KEY -o StrictHostKeyChecking=accept-new"

# SSH is open only to known IPs. Add this machine's current IP if it changed.
if [ -n "${HOMA_SG:-}" ] && command -v aws >/dev/null; then
  myip=$(curl -fsS https://checkip.amazonaws.com)
  AWS_PROFILE=$HOMA_AWS_PROFILE aws ec2 authorize-security-group-ingress --region "$HOMA_REGION" --group-id "$HOMA_SG" \
    --ip-permissions "IpProtocol=tcp,FromPort=22,ToPort=22,IpRanges=[{CidrIp=$myip/32,Description=deploy}]" >/dev/null 2>&1 || true
fi

if [ -z "$SKIP_TESTS" ]; then npm test >/dev/null && echo "tests pass"; fi

live=$(curl -fsS "https://$HOMA_HOST/healthz" | sed -n 's/.*"liveHands":\([0-9]*\).*/\1/p' || echo 0)
if [ "${live:-0}" != "0" ] && [ -z "${FORCE:-}" ]; then
  echo "A hand is being played on $live table(s). Deploying now refunds that hand. Run with FORCE=1 to go anyway."
  exit 1
fi

rsync -az --delete -e "$SSH" --exclude node_modules --exclude data --exclude .git --exclude test --exclude .env --exclude tools ./ "$HOMA_TARGET:/tmp/homa-poker-src/"
$SSH "$HOMA_TARGET" 'set -e
  sudo rsync -a --delete --exclude node_modules /tmp/homa-poker-src/ /opt/homa-poker/
  cd /opt/homa-poker && sudo npm ci --omit=dev --no-audit --no-fund --loglevel=error
  sudo systemctl restart homa-poker
  sleep 1.5 && systemctl is-active homa-poker'
curl -fsS "https://$HOMA_HOST/healthz" && echo && echo "live at https://$HOMA_HOST"

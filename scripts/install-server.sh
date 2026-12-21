#!/usr/bin/env bash
# Put QuantDesk online on your own Linux server (Ubuntu or Debian), with HTTPS.
#
#   git clone https://github.com/songyintechnology-coder/quantdesk.git && cd quantdesk
#   sudo ./scripts/install-server.sh                      # no domain: uses <your-ip>.sslip.io
#   sudo ./scripts/install-server.sh --domain example.com # your own domain (its A record points here)
#
# Options: --domain NAME   --owner you@gmail.com   --no-start (only write .env)
# To update later: git pull, then run it again. It keeps .env and the data volume, and rebuilds.
set -euo pipefail
cd "$(dirname "$0")/.."

DOMAIN="" OWNER="" START=1
while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain needs a name}"; shift 2 ;;
    --owner) OWNER="${2:?--owner needs an email}"; shift 2 ;;
    --no-start) START=0; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 1 ;;
  esac
done

if [ "$START" = 1 ] && [ "$(id -u)" != 0 ]; then echo "Run it with sudo: sudo $0 $*" >&2; exit 1; fi
[ -f docker-compose.yml ] && [ -f .env.example ] || { echo "Run this from the QuantDesk folder." >&2; exit 1; }

# .env helpers: read a value (without its comment) and set one, keeping every other line.
get_env() { grep -E "^$1=" .env 2>/dev/null | head -n1 | sed -E "s/^$1=//; s/[[:space:]]+#.*$//; s/[[:space:]]+$//" || true; }
set_env() {
  if grep -qE "^$1=" .env; then
    awk -v k="$1" -v v="$2" 'BEGIN{done=0} $0 ~ "^"k"=" && !done {print k"="v; done=1; next} {print}' .env > .env.tmp && mv .env.tmp .env
  else
    printf '%s=%s\n' "$1" "$2" >> .env
  fi
}
secret() { if command -v openssl >/dev/null; then openssl rand -hex 32; else head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi; }

if [ ! -f .env ]; then cp .env.example .env; chmod 600 .env; echo "Created .env"; fi

# Address: the given domain, the one already in .env, or this server's public IP as an sslip.io name.
[ -n "$DOMAIN" ] || DOMAIN="$(get_env DOMAIN)"
if [ -z "$DOMAIN" ]; then
  IP=""
  for u in https://api.ipify.org https://ifconfig.me https://icanhazip.com; do
    IP="$(curl -4fsS --max-time 8 "$u" 2>/dev/null | tr -d '[:space:]' || true)"
    [[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && break || IP=""
  done
  [ -n "$IP" ] || { echo "Could not find this server's public IP. Run again with --domain <name>." >&2; exit 1; }
  DOMAIN="${IP//./-}.sslip.io"
fi
DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%%/*}"
set_env DOMAIN "$DOMAIN"

# Secrets are made once and then kept: a new BROKER_KEY would make stored broker keys unreadable.
APP_SECRET_NOW="$(get_env APP_SECRET)"
if [ -z "$APP_SECRET_NOW" ] || echo "$APP_SECRET_NOW" | grep -qi change-me; then set_env APP_SECRET "$(secret)"; fi
[ -n "$(get_env BROKER_KEY)" ] || set_env BROKER_KEY "$(secret)"
# A public site never hands out paid plans for free; Stripe turns payments on (README "Payments with Stripe").
[ -n "$(get_env STRIPE_SECRET_KEY)" ] || set_env DEMO_BILLING off
[ -z "$OWNER" ] || set_env OWNER_EMAILS "$OWNER"
chmod 600 .env
echo "Address: https://$DOMAIN"

[ "$START" = 1 ] || { echo "Wrote .env (not started: --no-start)."; exit 0; }

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  echo "Installing Docker..."
  curl -fsSL https://get.docker.com | sh
fi

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw allow 443/udp >/dev/null
  echo "Opened ports 80 and 443 in the firewall (ufw)."
fi

docker compose up -d --build

echo -n "Starting"
for _ in $(seq 1 60); do
  if docker compose exec -T app node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo; echo
    echo "QuantDesk is running: https://$DOMAIN"
    echo "The HTTPS certificate can take a minute on the first start. Logs: docker compose logs -f"
    echo "Google sign-in redirect URI: https://$DOMAIN/api/auth/google/callback"
    exit 0
  fi
  echo -n "."; sleep 3
done
echo; echo "QuantDesk did not report healthy yet. Check: docker compose logs app" >&2; exit 1

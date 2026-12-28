#!/bin/sh
# Writes the settings file with new secret keys. Run once.
set -eu
cd "$(dirname "$0")"
[ -f .env ] && { echo ".env already exists, so nothing was changed."; exit 0; }
ask() { printf '%s [%s]: ' "$1" "$2" >&2; read -r a || a=; printf '%s' "${a:-$2}"; }
URL=$(ask "Address of the new app" "https://endorse.13-206-141-184.sslip.io")
ADMIN=$(ask "Email of the first admin" "")
case "$ADMIN" in *@*.*) ;; *) echo "Enter a full admin email address. Nothing was saved."; exit 1;; esac
HOST=$(ask "Mail server (same Host as in your n8n IMAP credential)" "mail.shareindia.co.in")
N8N=$(ask "Address of n8n" "https://13-206-141-184.sslip.io")
TOKEN=$(openssl rand -hex 32)
umask 077
sed -e "s|^APP_URL=.*|APP_URL=${URL%/}|" -e "s|^ADMIN_EMAIL=.*|ADMIN_EMAIL=$ADMIN|" -e "s|^MAIL_SERVERS=.*|MAIL_SERVERS=shareindia.co.in=$HOST:993|" \
  -e "s|^N8N_URL=.*|N8N_URL=${N8N%/}/webhook/endorsement-reader|" -e "s|^SECRET_KEY=.*|SECRET_KEY=$(openssl rand -hex 32)|" -e "s|^N8N_TOKEN=.*|N8N_TOKEN=$TOKEN|" .env.example > .env
echo; echo "Settings saved in .env."; echo "Token for the Header Auth credential in n8n (header name: x-endorsement-token):"; echo "$TOKEN"

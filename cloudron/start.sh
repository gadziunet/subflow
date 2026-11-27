#!/bin/bash
set -eu

DATA=/app/data
ENV_FILE="$DATA/env"

mkdir -p "$DATA"

# Pierwsze uruchomienie: utwórz plik ustawień z losowym sekretem i hasłem admina
if [[ ! -f "$ENV_FILE" ]]; then
    echo "==> Pierwsze uruchomienie, tworzę $ENV_FILE"
    secret=$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))")
    pass=$(node -e "process.stdout.write(require('crypto').randomBytes(15).toString('base64url'))")
    sed -e "s|__APP_SECRET__|$secret|" -e "s|__ADMIN_PASSWORD__|$pass|" /app/code/env.template > "$ENV_FILE"
    chmod 600 "$ENV_FILE"
fi

# Wczytaj ustawienia z pliku. Zmienne ustawione przez `cloudron env set` mają pierwszeństwo.
while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    val="${val%\"}"; val="${val#\"}"
    [[ -n "${!key+x}" ]] || export "$key=$val"
done < "$ENV_FILE"

# Cloudron zawsze serwuje aplikację przez HTTPS
export DATA_DIR="$DATA" PORT=8080 SECURE_COOKIE=true

chown -R node:node "$DATA"

echo "==> Start SubFlow"
exec setpriv --reuid=node --regid=node --init-groups node /app/code/server.mjs

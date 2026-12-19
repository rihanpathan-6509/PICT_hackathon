#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -e .env ]]; then echo "Staging .env already exists. Use the existing file."; exit 1; fi
read -rp 'Public domain (without https://): ' domain
[[ "$domain" =~ ^[a-zA-Z0-9.-]+\.[a-zA-Z]+$ ]] || { echo "Invalid domain"; exit 1; }
read -rsp 'MongoDB Atlas SRV URI (dedicated epiwatch_demo database): ' mongo_uri
echo
[[ "$mongo_uri" =~ ^mongodb\+srv://[^[:space:]]+/epiwatch_demo(\?|$) ]] || { echo "Use an Atlas SRV URI with /epiwatch_demo before any query string"; exit 1; }
[[ "$mongo_uri" != *"'"* ]] || { echo "URL-encode special characters in credentials"; exit 1; }
umask 077
set -C
{
  printf 'DOMAIN=%s\n' "$domain"
  printf "MONGODB_URI='%s'\n" "$mongo_uri"
  for key in JWT_SECRET ML_TOKEN DEMO_PASSWORD; do
    printf '%s=%s\n' "$key" "$(openssl rand -hex 32)"
  done
} > .env
echo "Wrote deployment/staging/.env with private permissions."

#!/usr/bin/env bash
# Abre o simulador num Chromium de verdade (container do Playwright), roda um cenário
# de conflito digitando nos terminais e salva screenshots em .smoke/.
# Requer o servidor de desenvolvimento no ar: docker compose up -d dev
set -euo pipefail
cd "$(dirname "$0")/.."
PW=1.52.0
mkdir -p .smoke
docker run --rm --network git-colab_default \
  -v "$(pwd -W 2>/dev/null || pwd)/scripts:/scripts:ro" \
  -v "$(pwd -W 2>/dev/null || pwd)/.smoke:/out" \
  -e SCHEME="${SCHEME:-light}" \
  -w /tmp/pw "mcr.microsoft.com/playwright:v${PW}-noble" \
  bash -c "npm init -y >/dev/null && npm i --silent playwright@${PW} && cp /scripts/smoke.mjs . && node smoke.mjs"

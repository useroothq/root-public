#!/usr/bin/env bash
set -euo pipefail
if [[ "${SKIP_FACTORY_GATE:-0}" == "1" ]]; then
  echo "[pre-push] SKIP_FACTORY_GATE=1 — skipping Root factory gate."
  exit 0
fi
echo "[pre-push] Running Root Software Factory gate (--fast)..."
node scripts/factory-gate.mjs --fast

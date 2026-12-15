#!/usr/bin/env bash
set -euo pipefail

echo "[rebuild-governance] Validating feature flags, changed paths, and lifecycle metadata"
node scripts/gates/check-rebuild-governance.mjs

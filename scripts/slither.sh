#!/usr/bin/env bash
# npm run slither: static analysis of the two contracts with Slither. Needs Python 3, and the internet the first time.
# Slither and the compiler for it are installed inside the folder .venv, nothing outside of this project.
set -euo pipefail
cd "$(dirname "$0")/.."
export VIRTUAL_ENV="$PWD/.venv" PATH="$PWD/.venv/bin:$PATH"

python3 -m venv .venv
pip install --quiet --disable-pip-version-check slither-analyzer==0.11.6
solc-select use 0.8.39 --always-install

# The exit code is an error if there is a finding of medium or high impact.
slither contracts/TippingSystem.sol --solc-remaps "@openzeppelin/=node_modules/@openzeppelin/" \
  --solc-disable-warnings --filter-paths node_modules --fail-medium

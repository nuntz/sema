#!/usr/bin/env bash
# After pushing master: fails unless the commit's CI run passed every job, deploy included (see
# scripts/watch-ci.sh, which this runs on master).
# Usage: scripts/watch-deploy.sh [sha]; without a sha it watches the tip of origin/master.
set -euo pipefail

BRANCH=master exec bash "$(dirname "$0")/watch-ci.sh" "$@"

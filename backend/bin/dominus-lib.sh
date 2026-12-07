# shellcheck shell=bash
# The shell the bin/ scripts share. Each sources this file from beside its
# own real path; it's sourced, not run. The helpers are in lib/:
#   contract.sh  the shared folders, files and sockets (core/contract.json)
#   log.sh       ah_log, the logger (docs/logging.md)
#   node.sh      which Node.js fits (also sourced by install.sh and test.sh)
#   core.sh      the tab server, Node and claude, words, install's copies

# The backend folder this file is in, through any link to the checkout.
DOMINUS_BACKEND=$(readlink -f "${BASH_SOURCE[0]}")
DOMINUS_BACKEND=${DOMINUS_BACKEND%/bin/*}

# The source= lines let shellcheck -x follow them (.pre-commit-config.yaml).
# shellcheck source=lib/contract.sh
source "$DOMINUS_BACKEND/bin/lib/contract.sh"
# shellcheck source=lib/log.sh
source "$DOMINUS_BACKEND/bin/lib/log.sh"
# shellcheck source=lib/node.sh
source "$DOMINUS_BACKEND/bin/lib/node.sh"
# shellcheck source=lib/core.sh
source "$DOMINUS_BACKEND/bin/lib/core.sh"

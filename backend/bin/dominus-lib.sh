# shellcheck shell=bash
DOMINUS_BACKEND=$(readlink -f "${BASH_SOURCE[0]}")
DOMINUS_BACKEND=${DOMINUS_BACKEND%/bin/*}

# shellcheck source=lib/contract.sh
source "$DOMINUS_BACKEND/bin/lib/contract.sh"
# shellcheck source=lib/log.sh
source "$DOMINUS_BACKEND/bin/lib/log.sh"
# shellcheck source=lib/node.sh
source "$DOMINUS_BACKEND/bin/lib/node.sh"
# shellcheck source=lib/core.sh
source "$DOMINUS_BACKEND/bin/lib/core.sh"

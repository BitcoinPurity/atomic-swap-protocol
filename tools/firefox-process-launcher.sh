#!/bin/bash
set -euo pipefail
node=
node_seen=no
forward=()
for arg in "$@"; do
  case "$arg" in
    --purity-node-executable=*)
      if [[ "$node_seen" == yes ]]; then echo 'Expected one Node interpreter' >&2; exit 1; fi
      node_seen=yes
      node=${arg#--purity-node-executable=}
      ;;
    *) forward+=("$arg") ;;
  esac
done
if [[ "$node" != /* || ! -x "$node" ]]; then echo 'Expected absolute Node interpreter' >&2; exit 1; fi
exec "$node" "$(dirname "$0")/firefox-application-launcher.mjs" "${forward[@]}"

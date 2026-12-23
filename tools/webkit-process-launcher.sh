#!/usr/bin/env bash
set -euo pipefail
target=
forward=()
for arg in "$@"; do
  case "$arg" in
    --purity-webkit-executable=*) target=${arg#--purity-webkit-executable=} ;;
    *) forward+=("$arg") ;;
  esac
done
exec "$target" "${forward[@]}" -NSAutomaticWindowAnimationsEnabled NO

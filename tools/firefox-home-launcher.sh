#!/usr/bin/env bash
set -euo pipefail
target=
profile=
profiles=0
previous=
forward=()
for arg in "$@"; do
  case "$arg" in
    --purity-firefox-executable=*) target=${arg#--purity-firefox-executable=} ;;
    *)
      if [[ "$previous" == -profile || "$previous" == --profile ]]; then profile=$arg; profiles=$((profiles+1)); fi
      forward+=("$arg")
      previous=$arg
      ;;
  esac
done
if [[ "$profiles" != 1 || "$profile" != /* || ! -d "$profile" ]]; then echo 'Expected one existing absolute Firefox profile directory' >&2; exit 1; fi
# Firefox reads the profile list under the user's Library before it honours the
# given profile and never finishes starting when macOS denies that read. The
# home must exist, or CoreFoundation falls back to the real one.
home=$profile/purity-home
mkdir -p -m 700 "$home"
CFFIXED_USER_HOME=$home exec "$target" "${forward[@]}"

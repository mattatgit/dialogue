#!/bin/bash
# Run from Finder for a hands-on fixture, or pass --check for automated evidence.
set -euo pipefail
cd "$(dirname "$0")/../.."
mode="${1:---manual}"
case "$mode" in
  --check|--manual) ;;
  *) echo 'Use --manual or --check.' >&2; exit 2 ;;
esac
gate_out=$(mktemp -d /private/tmp/dialogue-webkit.XXXXXXXX)
mkdir -m 700 "$gate_out"/{home,preview,oauth,lifecycle,design}
echo "Disposable WebKit evidence will be saved in $gate_out"
xcrun swiftc -module-cache-path "$gate_out/modules" scripts/webkit-gate/Gate.swift -o "$gate_out/Gate"
nix_bin=$(command -v nix || true)
[[ -x "$nix_bin" ]] || nix_bin=/nix/var/nix/profiles/default/bin/nix
"$nix_bin" --extra-experimental-features 'nix-command flakes' develop --command bash -c '
  set -euo pipefail
  out=$1
  mode=$2
  if [[ ! -d node_modules ]]; then npm ci --ignore-scripts --no-audit --no-fund; fi
  run_fixture() { env -i HOME="$out/home" PATH="$PATH" node "scripts/webkit-gate/$1.cjs" "$out/$2" "$out/Gate" "${3:-}"; }
  if [[ "$mode" == --manual ]]; then
    echo "Close the disposable WebKit window to quit."
    run_fixture check preview --manual
  else
    run_fixture check preview
    run_fixture oauth oauth
    run_fixture lifecycle lifecycle
    run_fixture design design
    echo "WebKit checks completed. Results are in $out"
  fi
' bash "$gate_out" "$mode"

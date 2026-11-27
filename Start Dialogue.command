#!/bin/zsh
cd "${0:A:h}" || exit 1
profile="${DIALOGUE_PROFILE_FILE:-$HOME/Library/Application Support/Dialogue Local Acceptance/review.env}"
if [[ ! -r "$profile" ]]; then
  print "Dialogue could not find its local profile at $profile"
  print "Select your existing profile with DIALOGUE_PROFILE_FILE."
  read "?Press Return to close."
  exit 1
fi
nix="$(command -v nix || true)"
[[ -x "$nix" ]] || nix=/nix/var/nix/profiles/default/bin/nix
if [[ ! -x "$nix" ]]; then
  print "Dialogue needs its Nix development environment on this Mac."
  read "?Press Return to close."
  exit 1
fi
print "Opening Dialogue…"
"$nix" --extra-experimental-features 'nix-command flakes' develop --command sh -c '
  if [ ! -d node_modules ]; then
    echo "Preparing Dialogue for first use…"
    npm ci --ignore-scripts --no-audit --no-fund || exit 1
  fi
  exec node scripts/local-launcher.js "$1"
' sh "$profile"
result=$?
if (( result != 0 )) && [[ -t 0 ]]; then read "?Press Return to close."; fi
exit $result

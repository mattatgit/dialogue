#!/bin/zsh
# Designer acceptance fixture. Reuse the existing launcher and its quit path.
set -eu
umask 077
checkout="${0:A:h:h}"
case "${1:-}" in
  "")
    review="$HOME/Library/Application Support/Dialogue V2 Review Fixture"
    port=4382
    model_line="DIALOGUE_OMP=\"$checkout/test/helpers/design-omp.cjs\""
    print 'Dialogue V2 review uses two local test identities and a scripted model.'
    print 'Try “Create a prototype” and “Use blue”. Your review projects survive quitting.'
    ;;
  --provider-review)
    review="$HOME/Library/Application Support/Dialogue V2 Provider Review"
    port=4383
    model_line=""
    print 'This separate local profile uses native OMP. Connect a test account in Settings when ready.'
    ;;
  *) print -u2 'Supported option: --provider-review'; exit 2 ;;
esac
mkdir -p "$review/home" "$review/data"
profile="$review/local.env"
cat > "$profile" <<EOF
DIALOGUE_MODE=development
DIALOGUE_LOCAL_V2=1
DIALOGUE_WORKER_MODE=macos-trusted
DIALOGUE_MAC_TRUSTED_REPOS=[]
DIALOGUE_ORIGIN=http://127.0.0.1:$port
PORT=$port
HOST=127.0.0.1
DIALOGUE_DATA="$review/data"
HOME="$review/home"
DIALOGUE_SEED=""
DIALOGUE_OWNER_EMAIL=designer@example.test
DIALOGUE_OWNER_NAME=Designer
DIALOGUE_INITIAL_MEMBERS=teammate@example.test
$model_line
EOF
export DIALOGUE_PROFILE_FILE="$profile"
exec "$checkout/Start Dialogue.command"

#!/bin/sh
# The relocatable Git distribution needs explicit helper and template locations.
git_root=$(CDPATH= cd -P -- "$(dirname -- "$0")/../git" && pwd) || exit 1
export GIT_EXEC_PATH="$git_root/libexec/git-core"
export GIT_TEMPLATE_DIR="$git_root/share/git-core/templates"
exec "$git_root/bin/git" "$@"

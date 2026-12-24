#!/usr/bin/env bash
# Cases of the step that adds the owner as coauthor (.github/workflows/dependabot-coauthor.yml): only the messages of
# the Dependabot commits change. The step lives in the workflow; the test extracts it and runs it in a clone of a
# scratch repository, with `gh` replaced by a stub that records the status it would publish.
# The scratch folder (a few small repositories) stays in the system temporary folder.
# Usage: bash .github/scripts/dependabot-coauthor.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
workflow="$here/../workflows/dependabot-coauthor.yml"
block="$(awk '/^        run: \|$/{f=1;next} f&&/^ {0,9}[^ ]/{exit} f{sub(/^          /,"");print}' "$workflow")"
trailer="$(sed -n 's/^      TRAILER: "\(.*\)"$/\1/p' "$workflow")"
if [ -z "$block" ] || [ -z "$trailer" ]; then
  echo "FAIL - the workflow has no coauthor step or no TRAILER"
  exit 1
fi
work="$(mktemp -d)"
export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global core.autocrlf false
git config --global init.defaultBranch develop
mkdir "$work/bin"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" >> "$GH_CALLS"\n' > "$work/bin/gh"
chmod +x "$work/bin/gh"
branch=dependabot/gradle/wrapper
failures=0
total=0

# check <description> <expected> <actual>
check() {
  total=$((total + 1))
  if [ "$2" = "$3" ]; then
    echo "ok   - $1"
  else
    echo "FAIL - $1: expected '$2', got '$3'"
    failures=$((failures + 1))
  fi
}

# commit <message>: commits the index of the seed as Dependabot, with an old date
commit() {
  GIT_AUTHOR_NAME='dependabot[bot]' GIT_AUTHOR_EMAIL='bot@example.com' GIT_AUTHOR_DATE='1700000000 +0200' \
    GIT_COMMITTER_NAME=GitHub GIT_COMMITTER_EMAIL='noreply@example.com' git -C "$seed" commit -q -m "$1"
}

# store_crlf <text>: stages wrapper.bat with CRLF in the blob, where .gitattributes expects LF
store_crlf() {
  local blob
  blob="$(printf '%s\r\n' "$1" | git -C "$seed" hash-object -w --no-filters --stdin)"
  git -C "$seed" update-index --add --cacheinfo "100755,$blob,wrapper.bat"
}

# prepare <name> [message]: an origin with two Dependabot commits on top of develop, and a clone with a dirty checkout
prepare() {
  seed="$work/$1-seed"
  origin="$work/$1-origin"
  clone="$work/$1-clone"
  calls="$work/$1-calls"
  : > "$calls"
  git init -q "$seed"
  printf '* text=auto eol=lf\n*.bat text eol=crlf\n' > "$seed/.gitattributes"
  git -C "$seed" add .gitattributes
  store_crlf 'version 1'
  commit 'chore: base'
  git -C "$seed" symbolic-ref HEAD "refs/heads/$branch"
  git -C "$seed" update-ref HEAD develop
  store_crlf 'version 2'
  commit $'chore(deps): bump wrapper\n\nBumps wrapper.\n\n---\nupdated-dependencies:\n- dependency-name: wrapper\n...\n\nSigned-off-by: dependabot[bot] <bot@example.com>'
  printf 'two\n' > "$seed/other.txt"
  git -C "$seed" add other.txt
  commit "${2:-chore(deps): bump other}"
  head="$(git -C "$seed" rev-parse HEAD)"
  git clone -q --bare "$seed" "$origin"
  git clone -q --branch "$branch" "$origin" "$clone"
  # A new timestamp makes git compare the content, as it does when the file and the index are written in the same second.
  touch -d '2001-01-01' "$clone/wrapper.bat"
}

# run_step: runs the step in the clone; sets `status` and `after`, the head of the branch in the origin
run_step() {
  status=0
  (cd "$clone" && env PATH="$work/bin:$PATH" GH_CALLS="$calls" BRANCH="$branch" HEAD_SHA="$head" TRAILER="$trailer" \
    RUN_URL=https://example.com/run GITHUB_REPOSITORY=owner/repo bash -e -c "$block") > "$work/log" 2>&1 || status=$?
  [ "$status" = 0 ] || sed 's/^/       /' "$work/log"
  after="$(git -C "$origin" rev-parse "$branch")"
}

# show <format> <commit>: one entry per commit of the pull request, oldest first
show() { git -C "$origin" log --reverse --date=raw --format="$1" "develop..$2"; }

coauthored() { show %B "$after" | grep -cxF "$trailer" || true; }

prepare dirty
check 'the checkout is dirty before the step' ' M wrapper.bat' "$(git -C "$clone" status --porcelain)"
run_step
check 'dirty checkout: the step succeeds' 0 "$status"
check 'dirty checkout: both commits have the coauthor' 2 "$(coauthored)"
check 'dirty checkout: every tree is unchanged' "$(show %T "$head")" "$(show %T "$after")"
check 'dirty checkout: the author is unchanged and dates the commit' "$(show '%an %ae %ad %ad' "$head")" \
  "$(show '%an %ae %ad %cd' "$after")"
check 'dirty checkout: the rest of the message is unchanged' "$(show %B "$head" | sed '/^$/d')" \
  "$(show %B "$after" | grep -vxF "$trailer" | sed '/^$/d')"
check 'dirty checkout: ci-ok is published on the new head' "repos/owner/repo/statuses/$after state=success context=ci-ok" \
  "$(grep -E '^(repos/|state=|context=)' "$calls" | paste -sd ' ' -)"

git -C "$clone" fetch -q origin
git -C "$clone" checkout -q -f -B "$branch" "$after"
head="$after"
: > "$calls"
run_step
check 'second run: nothing to rewrite' "0 $head" "$status $after"
check 'second run: no status is published' '' "$(cat "$calls")"

prepare partial $'chore(deps): bump other\n\n'"$trailer"
run_step
check 'a commit that has the coauthor does not get it twice' '0 2' "$status $(coauthored)"

prepare moved
tip="$head"
head="$(git -C "$seed" rev-parse HEAD^)"
run_step
check 'a branch that moved after CI is left alone' "0 $tip" "$status $after"
check 'a branch that moved after CI gets no status' '' "$(cat "$calls")"

echo "$((total - failures))/$total cases passed."
[ "$failures" -eq 0 ]

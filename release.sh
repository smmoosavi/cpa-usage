#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

fail() {
  echo "$*" >&2
  exit 1
}

if [[ ${1:-} == --help ]]; then
  echo "Usage: ./release.sh VERSION [--push]  (example: ./release.sh 0.1.0-beta.2)"
  exit 0
fi
[[ $# == 1 || ( $# == 2 && $2 == --push ) ]] || fail "Usage: ./release.sh VERSION [--push]"
version=${1#v}
tag=v$version
number='(0|[1-9][0-9]*)'
pattern="^$number\\.$number\\.$number(-(alpha|beta|rc)(\\.$number)?)?$"
[[ $version =~ $pattern ]] || fail "Expected X.Y.Z with an optional alpha, beta, or rc suffix (e.g. 0.1.0-beta.2)."

branch=$(git branch --show-current)
[[ -n $branch ]] || fail "Check out a branch before releasing."
branch_ref="refs/heads/$branch"
status=$(git status --porcelain)
[[ -z $status ]] || fail "Commit or stash local changes first."
if git show-ref --verify --quiet "refs/tags/$tag"; then
  fail "$tag already exists locally."
fi
RELEASE_VERSION=$version bun -e '
  const current = require("./package.json").version;
  if (Bun.semver.order(process.env.RELEASE_VERSION, current) !== 1)
    throw new Error("Version must be newer than " + current);
'

remote_branch=$(git ls-remote --heads origin "$branch_ref")
if [[ -n $remote_branch ]]; then
  git fetch --no-tags origin "$branch_ref"
  git merge-base --is-ancestor FETCH_HEAD HEAD || fail "Update $branch from origin before releasing."
fi
remote_tag=$(git ls-remote --tags origin "refs/tags/$tag")
[[ -z $remote_tag ]] || fail "$tag already exists on origin."

# Restore the original manifest if validation or the commit fails.
trap 'git restore --worktree -- package.json' EXIT
RELEASE_VERSION=$version bun -e '
  const pkg = require("./package.json");
  pkg.version = process.env.RELEASE_VERSION;
  await Bun.write("package.json", JSON.stringify(pkg, null, 2) + "\n");
'
bun test
bun run build
./cpa-usage --help >/dev/null
git --no-pager diff --check -- package.json
git commit -m "Set version to $version" -- package.json
trap - EXIT
git tag -a "$tag" -m "$tag"

push=(git push --atomic origin "$branch_ref" "refs/tags/$tag")
if [[ ${2:-} == --push ]]; then
  "${push[@]}"
else
  printf 'To publish, run:'
  printf ' %q' "${push[@]}"
  printf '\n'
fi

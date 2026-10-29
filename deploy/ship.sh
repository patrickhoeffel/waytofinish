#!/usr/bin/env bash
# Merge a pull request only when every check passed, then follow CI on main and the deploy.
#   ./deploy/ship.sh <pr-number>
set -uo pipefail
R=${REPO_SLUG:-patrickhoeffel/waytofinish}; PR=$1
# Checks can take a few seconds to register after a push
for i in $(seq 1 60); do n=$(gh pr view "$PR" -R "$R" --json statusCheckRollup --jq '.statusCheckRollup | length'); [ "${n:-0}" -gt 0 ] && break; sleep 10; done
[ "${n:-0}" -gt 0 ] || { echo "no checks appeared on #$PR; not merging"; exit 1; }
gh pr checks "$PR" -R "$R" --watch --interval 30 >/dev/null 2>&1
bad=$(gh pr view "$PR" -R "$R" --json statusCheckRollup --jq '[.statusCheckRollup[] | select((.conclusion // .state) != "SUCCESS")] | length')
[ "$bad" = 0 ] || { echo "checks not all green on #$PR; not merging"; gh pr checks "$PR" -R "$R"; exit 1; }
echo "checks green on #$PR"
gh pr merge "$PR" -R "$R" --merge --delete-branch >/dev/null || { echo "merge failed"; exit 1; }
sha=$(gh pr view "$PR" -R "$R" --json mergeCommit --jq .mergeCommit.oid); echo "merged ${sha:0:7}"
for i in $(seq 1 30); do ci=$(gh run list -R "$R" --workflow CI --branch main --limit 5 --json databaseId,headSha --jq ".[] | select(.headSha==\"$sha\") | .databaseId"); [ -n "$ci" ] && break; sleep 6; done
gh run watch "$ci" -R "$R" --exit-status --interval 30 >/dev/null 2>&1 && echo "main CI green" || { echo "main CI failed: deploy will not run"; exit 1; }
for i in $(seq 1 40); do d=$(gh run list -R "$R" --workflow Deploy --limit 5 --json databaseId,headSha --jq ".[] | select(.headSha==\"$sha\") | .databaseId"); [ -n "$d" ] && break; sleep 10; done
gh run watch "$d" -R "$R" --exit-status --interval 30 >/dev/null 2>&1 && echo "deployed ${sha:0:7}" || { echo "deploy failed"; exit 1; }

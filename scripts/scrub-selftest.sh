#!/usr/bin/env bash
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

# scrub-selftest.sh: prove scripts/scrub-check.sh fires on the planted fixture (the committed generic shapes),
# on a fixture denylist term, on the must-flag set for the account-id key shape, and on the private
# list's sample text; and that it reports nothing on negative.txt, on the excluded fixture directory, and on
# the must-not-flag set (docs/ and CODE_OF_CONDUCT.md as committed), and that the generic pass reads the whole tracked tree
# and finds every shape it plants (check 8, which keeps the generic pass a superset of this script's planted set).
# Exit 0 when all eight checks pass; 1 naming the failed check; 2 when the project-term source has no
# `# sample: <text>` line (a tooling error: the owner adds the line); 3 when no project-term source is readable:
# the seven generic checks still run and must pass, the project-term check is SKIPPED, and a skip is never a pass
# (never green: the skip is reported, not passed). Run by `yarn scrub-selftest` and, through
# test/scrub-selftest.test.ts, by the `test` CI job, so a check that stopped firing fails the pipeline.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
cd "$root"
check=scripts/scrub-check.sh
fixtures=test/fixtures/scrub
out=''
rc=0
fail() { echo "scrub-selftest: $*" >&2; exit 1; }
run() { set +e; out=$(bash "$check" "$@" 2>&1); rc=$?; set -e; }
# A throwaway repository with the check and the committed denylist beside the files to scan.
plant_repo() { local dir=$1; git -C "$dir" init -q -b main; mkdir -p "$dir/scripts"; cp "$check" scripts/scrub-denylist.txt "$dir/scripts/"; }
commit_repo() { git -C "$1" add -A; git -C "$1" -c user.name=scrub-selftest -c user.email=scrub-selftest@example.com commit -q -m plant; }
scan_repo() { set +e; out=$(cd "$1" && bash scripts/scrub-check.sh --project-terms "$terms" 2>&1); rc=$?; set -e; }

# The project-term source: the file named by CFQ_SCRUB_DENYLIST, else the untracked local file. Neither: the
# generic checks run against an empty, readable term file and the project-term check is skipped at the end
# (`--project-terms /dev/null` is a readable EMPTY list, so the check's project-term
# pass runs over zero terms and its exit is the generic pass's; only an absent source is "unavailable", exit 3).
have_terms=1
if [ -n "${CFQ_SCRUB_DENYLIST:-}" ]; then
  if [ -r "$CFQ_SCRUB_DENYLIST" ]; then terms=$(realpath "$CFQ_SCRUB_DENYLIST"); else have_terms=0; skip_reason="project-term source CFQ_SCRUB_DENYLIST=$CFQ_SCRUB_DENYLIST is not readable"; fi
elif [ -r scripts/scrub-denylist.local.txt ]; then
  terms=$(realpath scripts/scrub-denylist.local.txt)
else
  have_terms=0; skip_reason="no project-term source (CFQ_SCRUB_DENYLIST is unset and scripts/scrub-denylist.local.txt is absent)"
fi
if [ "$have_terms" -eq 1 ]; then
  set +e; sample=$(grep -m1 -E '^# sample: ' "$terms" | sed -E 's/^# sample: //'); set -e
  [ -n "$sample" ] || { echo "scrub-selftest: project-term source $terms has no '# sample: <text>' line; the owner adds one whose text one of the list's own terms matches" >&2; exit 2; }
  echo "scrub-selftest: project terms from $terms"
else
  terms=/dev/null
fi

# 1. The committed generic shapes flag positive.txt twice (the id inside the ARN, the host) and leave negative.txt alone.
run --project-terms "$terms" --include-fixtures "$fixtures"
[ "$rc" -eq 1 ] || fail "check 1: expected exit 1 on the fixture directory with the committed denylist, got $rc: $out"
[ "$(grep -c "$fixtures/positive.txt" <<<"$out")" -ge 2 ] || fail "check 1: positive.txt was not flagged for both the ARN id and the host: $out"
if grep -q "$fixtures/negative.txt" <<<"$out"; then fail "check 1: negative.txt was flagged: $out"; fi

# 2. A fixture denylist flags the planted literal term.
run --denylist "$fixtures/denylist.txt" --project-terms "$terms" --include-fixtures "$fixtures"
[ "$rc" -eq 1 ] || fail "check 2: expected exit 1 with the fixture denylist, got $rc: $out"
grep -q 'PLANTED-SCRUB-TERM-7f3a' <<<"$out" || fail "check 2: the planted term was not flagged: $out"

# 3. Without --include-fixtures the directory is excluded even when it is the only path given.
run --project-terms "$terms" "$fixtures"
[ "$rc" -eq 0 ] || fail "check 3: expected exit 0 with the fixture directory excluded, got $rc: $out"
grep -q 'scanned 0 tracked files' <<<"$out" || fail "check 3: expected 0 files scanned: $out"

# 4. An unreadable denylist is exit 2, never a quiet pass.
run --denylist "$fixtures/does-not-exist.txt" --project-terms "$terms" --include-fixtures "$fixtures"
[ "$rc" -eq 2 ] || fail "check 4: expected exit 2 for a missing denylist, got $rc: $out"

tmp=$(mktemp -d)
tmp2=$(mktemp -d)
tmp3=$(mktemp -d)
trap 'rm -rf "${tmp:?}" "${tmp2:?}" "${tmp3:?}"' EXIT

# 5. The must-flag set for the account-id shapes: the spellings below, each followed by the same
#    non-placeholder id, one per file, in a throwaway repository. The id is the placeholder 123456789012 reversed,
#    built here so that no tracked file holds a non-placeholder twelve-digit literal.
id=$(printf '%s' 123456789012 | rev)
plant_repo "$tmp2"
printf 'awsAccountId: "%s"\n' "$id" >"$tmp2/key-camel.txt"
printf 'accountId: %s\n' "$id" >"$tmp2/key-yaml.txt"
printf 'aws_account_id=%s\n' "$id" >"$tmp2/key-env.txt"
printf '.awsAccountId("%s")\n' "$id" >"$tmp2/key-java.txt"
#    key-go.txt is the dialect control: `String` holds an `n`, which a POSIX bracket read of `[^0-9\n]`
#    excludes, so it is flagged only when the shapes run as PCRE (`git grep -P`); a `-E` fallback misses it.
printf 'AwsAccountId: jsii.String("%s")\n' "$id" >"$tmp2/key-go.txt"
printf 'CDK_DEFAULT_ACCOUNT=%s\n' "$id" >"$tmp2/key-cdk.txt"
printf 'accounts: %s\n' "$id" >"$tmp2/key-plural.txt"
printf 'ACCOUNT_IDS=%s\n' "$id" >"$tmp2/key-plural-env.txt"
printf 'Account ID: %s-%s-%s\n' "${id:0:4}" "${id:4:4}" "${id:8:4}" >"$tmp2/key-console.txt"
printf 'https://%s.dkr.ecr.us-east-1.amazonaws.com/x\n' "$id" >"$tmp2/host-ecr.txt"
printf 'us-gov-west-1:%s\n' "$id" >"$tmp2/region-gov.txt"
#    arn-slot.txt: a placeholder in the region slot must not hide the non-placeholder id in the account slot.
printf 'arn:aws:iam:111122223333:%s:role/x\n' "$id" >"$tmp2/arn-slot.txt"
#    placeholder.txt is the control: a documentation placeholder in context is NOT flagged.
printf 'awsAccountId: "111122223333"\n' >"$tmp2/placeholder.txt"
commit_repo "$tmp2"
scan_repo "$tmp2"
[ "$rc" -eq 1 ] || fail "check 5: expected exit 1 on the account-id key set, got $rc: $out"
for f in arn-slot host-ecr key-camel key-cdk key-console key-env key-go key-java key-plural key-plural-env key-yaml region-gov; do
  grep -q "$f.txt" <<<"$out" || fail "check 5: $f.txt was not flagged (the account-id shape missed that spelling): $out"
done
if grep -q 'placeholder.txt' <<<"$out"; then fail "check 5: placeholder.txt was flagged: $out"; fi

# 6. The must-not-flag set: the documentation tree and the Code of Conduct as committed report nothing (the
#    pages and measurement records name only placeholder ids and public hosts, and the Code of Conduct address is
#    an EMAIL-token allow line), so a page that spells something the generic pass flags fails here. The allow
#    lines and the bare-apex spellings are proven by check 1, on test/fixtures/scrub/negative.txt. This script
#    runs in the `test` CI job through test/scrub-selftest.test.ts, and by hand as `yarn scrub-selftest`.
run --project-terms "$terms" docs CODE_OF_CONDUCT.md
[ "$rc" -eq 0 ] || fail "check 6: expected exit 0 over docs and CODE_OF_CONDUCT.md, got $rc: $out"
if grep -q 'scanned 0 tracked files' <<<"$out"; then fail "check 6: nothing was scanned: $out"; fi

# 8. The generic pass over the whole tracked tree, as committed, reads nothing: an empty project list keeps this run
#    independent of the owner's list, and a run that scanned no file is refused. Then the pass finds what it must on a
#    planted tree: an internal host, a hyphenated account id and a host-named file are flagged; a CloudFormation account
#    reference, a documentation placeholder and a clean file are not; and a tracked binary is listed with its sha256,
#    not scanned. The planted set of check 5 and of this check is the set the generic pass must stay a superset of.
run --project-terms /dev/null
[ "$rc" -eq 0 ] || fail "check 8: expected exit 0 over the whole tracked tree with the generic pass, got $rc: $out"
if grep -q 'scanned 0 tracked files' <<<"$out"; then fail "check 8: nothing was scanned: $out"; fi
plant_repo "$tmp3"
#    The host is assembled here: this script is a tracked file the whole-tree run above reads.
host="zq-mock-7k.$(printf '%s.%s' amazon com)"
printf 'see https://%s/x\n' "$host" >"$tmp3/host.txt"
printf 'Account ID: %s-%s-%s\n' "${id:0:4}" "${id:4:4}" "${id:8:4}" >"$tmp3/hyphen.txt"
printf 'clean text\n' >"$tmp3/name-$host.txt"
printf 'accountId: ${AWS::AccountId}\n' >"$tmp3/cfn.txt"
printf 'accountId: 111122223333\n' >"$tmp3/placeholder.txt"
printf 'nothing to see\n' >"$tmp3/clean.txt"
printf '\377\376a\000b\000' >"$tmp3/blob.bin"
commit_repo "$tmp3"
set +e; out=$(cd "$tmp3" && bash scripts/scrub-check.sh --project-terms /dev/null 2>&1); rc=$?; set -e
[ "$rc" -eq 1 ] || fail "check 8: expected exit 1 on the planted tree, got $rc: $out"
for f in host.txt hyphen.txt "name-$host.txt"; do
  grep -q "$f" <<<"$out" || fail "check 8: $f was not flagged: $out"
done
for f in cfn.txt placeholder.txt clean.txt; do
  if grep -q "^$f:" <<<"$out"; then fail "check 8: $f was flagged: $out"; fi
done
if command -v sha256sum >/dev/null 2>&1; then blob_sum=$(sha256sum <"$tmp3/blob.bin"); else blob_sum=$(shasum -a 256 <"$tmp3/blob.bin"); fi
grep -q "binary not scanned: blob.bin sha256 ${blob_sum%% *}" <<<"$out" ||
  fail "check 8: blob.bin was not listed with its sha256: $out"

if [ "$have_terms" -eq 0 ]; then
  echo "scrub-selftest: 7 generic checks passed"
  echo "scrub-selftest: skipped: the project-term check ($skip_reason); a skip is not a pass" >&2
  exit 3
fi

# 7. The project-term pass fires: plant the list's sample text in a throwaway repository outside the tree and
#    scan it. The text is never printed, not even on failure, so a CI log cannot carry it; the pass itself prints
#    path:line:term-index only.
plant_repo "$tmp"
printf 'planted: %s\n' "$sample" >"$tmp/planted.txt"
commit_repo "$tmp"
scan_repo "$tmp"
[ "$rc" -eq 1 ] || fail "check 7: expected exit 1 on the planted sample text, got $rc (output withheld: it may quote the text)"
grep -q 'planted.txt' <<<"$out" || fail "check 7: planted.txt was not flagged (output withheld: it may quote the text)"

echo "scrub-selftest: 8 checks passed"

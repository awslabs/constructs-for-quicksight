#!/usr/bin/env bash
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

# scrub-check.sh: fail when any tracked text file, or the path of any tracked file, matches a term on the denylist.
#
# The path of a tracked file is searched with the same terms and reported as path:0:text (line 0 is the file name; a project
# term in a name prints by position, `[project term N]` in the path). A tracked file git classes as binary (a UTF-16 text
# file included) is not scanned: the run names each one on stderr with its sha256 and leaves it out of the scanned count.
#
# Usage: scripts/scrub-check.sh [--denylist FILE] [--project-terms FILE] [--include-fixtures] [--] [PATHSPEC...]
#        No arguments: every tracked file (`yarn scrub-check` at the root, run by hand before a push; the scrub-generic CI job runs its generic pass).
#        PATHSPECs, relative to the repository root, narrow the scan to the tracked files they match.
#        --denylist FILE       another generic list (the self-test passes its fixture list); the real
#                              list, scripts/scrub-denylist.txt, is the default and is always excluded
#                              from the scan, as is FILE when it is given relative to the root.
#        --project-terms FILE  the project-term list to read instead of the two sources below; FILE must
#                              be a readable file, and /dev/null is one: an EMPTY list, over which the
#                              project-term pass runs and finds nothing, so the generic pass decides the
#                              exit (the must-not-flag selftest runs this way).
#        --generic-only        the generic pass alone (the scrub-generic CI job passes it): the run reads neither
#                              CFQ_SCRUB_DENYLIST nor the local list, so no text of either reaches the output,
#                              and it exits 3 after the generic pass. Not combined with --project-terms (exit 2).
#        --include-fixtures    also scan test/fixtures/scrub/, which the normal run excludes because it
#                              holds the planted positive scripts/scrub-selftest.sh points the check at.
# Exit:  0 no match; 1 at least one match, each printed on stdout as path:line:text for the generic
#        pass, where text is ONLY the part of the line the shape matched (never the rest of the line,
#        which can carry private text of its own). Two modes. With
#        a project list loaded (even an empty one), a match that a project term also matches, a
#        private host label inside a host or an alias inside an address for example, is printed as
#        [project term N] instead of its text, N the term's line in the private list. With NO project
#        list (exit 3: no CFQ_SCRUB_DENYLIST in the environment and no scripts/scrub-denylist.local.txt)
#        there is nothing to compare, so a host or address match is printed
#        MASKED: [masked].a2z.com for a host (its registered domain kept, every label before it
#        replaced), [masked]@[masked].com for an address; path:line still locates the hit locally.
#        The account-id pass prints its match through the same screen, and with no list a fixed
#        shape, [account id ending NNNN] (or [arn account id ending NNNN] for the ARN form): no
#        digits beyond the last four, never the key context before them. Output for the project-term
#        pass is path:line:term-index (term-index is the 1-based line number of the term in the
#        private list; neither the term nor the matched text is printed). A tracked path is printed with EVERY project
#        term in it replaced by [project term N], and as [path holds project term N] when no match can be extracted;
#        4 no match and no skip, but at least one tracked binary file was not scanned (listed on stderr with its sha256);
#        2 a usage error
#        or a check that could not run (missing list, git grep failure, a tracked local list, a grep
#        without PCRE or a sed without /I, a project term or an allow pattern that is not a valid
#        pattern, named by its list line only, a list that holds a NUL byte (UTF-16) or is not valid
#        UTF-8 on any line (named by line number, never by its bytes; the UTF-8 byte order mark on
#        line 1 is valid and is stripped; anywhere else, a later line or the middle of a line, it is
#        refused, a concatenated list carries one per file), a project term with a byte escape
#        (\x80-\xFF, \200-\777, or \x{...} or \o{...} above 7F, after an even number of backslashes) when the list runs under a UTF-8
#        locale (PCRE reads it as a code point there; write the character itself), a GENERIC denylist term line that is
#        non-ASCII (the generic pass runs under C; named by line), a project list with a non-ASCII TERM line (not a comment, the
#        `# sample:` directive or an allow line) on a host where none of C.UTF-8, C.utf8, the UTF-8 charmap LC_ALL, LC_CTYPE or
#        LANG names, and the entries of `locale -a` ending in .UTF-8 or .utf8 folds case, and
#        a grep step that fails
#        mid-scan, named by step, term index and path:line); 3 the
#        project-term pass was SKIPPED because no project-term source exists, CFQ_SCRUB_DENYLIST unset
#        and no local list (never a pass; a generic match still exits 1; an EMPTY source is not an
#        absent one and exits 0 or 1 like any other list). The first stderr line is always `scrub-check: scanned N tracked files`,
#        the denominator: a zero-finding run over zero files is not a clean run, and the self-test
#        reads it. The second is `scrub-check: project terms: <source>`, naming what the second pass
#        read: `--project-terms FILE`, `CFQ_SCRUB_DENYLIST (<path>)`, scripts/scrub-denylist.local.txt,
#        or `none; the project-term pass is skipped (exit 3)`.
#
# Two term lists, one format: one Perl-compatible regular expression (PCRE) per line, matched
# case-insensitively with `git grep -P` against the tracked files (docs/ included; PCRE, never POSIX
# ERE, because the account-id shapes below use (?i), \b, \d and [^0-9\n]);
# a line starting with ! is an allow pattern matched as an exact, whole match of one HOST or EMAIL
# token taken from a hit (the token grammar is below, at TOKEN_EXTRACT; never a bare suffix of a
# longer host, never a bare apex), and the matched token is removed from the hit before the term is
# tested again, so the public console host passes a term it would otherwise match while a leak on
# the same line is still reported. The committed
# scripts/scrub-denylist.txt holds generic shapes only. The project-specific terms come from the
# file named by the environment variable CFQ_SCRUB_DENYLIST (its value is a path) or, when that is
# unset, from the untracked, gitignored
# scripts/scrub-denylist.local.txt; a generic hit prints path:line: and its matched text on stdout (the
# match of the shape, not the whole line) and names its
# pattern on stderr, a project-term hit prints path:line:term-index on stdout and names only that
# position on stderr, so the private words reach no terminal scrollback or log (the private list is
# a local file that no CI job reads). Binary files are skipped. test/scrub-check.test.ts is the
# planted-positive self-test: it builds throwaway repositories holding each generic shape and
# stand-in project terms and proves the check fires on them, stays quiet on the placeholders and
# the public hosts, and exits 3 with no project-term source. A second pass finds an AWS account id
# in context only: a twelve-digit number inside an ARN
# (arn:<partition>:<service>:<region>:<id>:), within 24 non-digit, non-newline characters after an
# account-named key (awsAccountId, AccountId, ownerAccountId, sourceAccountId, accountNumber, account_number, account, aws_account_id, the JSON, YAML, `=`, Java
# builder and Go struct spellings) or right after CDK_DEFAULT_ACCOUNT= or CDK_DEPLOY_ACCOUNT=, and not one of the AWS
# documentation placeholders; a bare twelve-digit number is not a match, because a derived 12-hex
# id (a visual id, a formula file name) is all-decimal with probability about 0.36% and would flag
# committed goldens by chance.
#
# yarn.lock files are not read raw by the term passes. A lockfile's integrity and digest fields are long base64 and hex strings that
# match a short term by chance, so the main free-text pass skips them. A separate lockfile pass tests each term against every line
# with the checksum tokens (integrity and checksum values, `#` digest fragments, long hex runs), the leading field word and the URL
# schemes removed (LOCK_REDUCE_SED): what is left is names, hosts and paths, so an internal registry host, a private-scope package
# name and a Berry-format entry are all read, and the constant words of the format (resolved, https, version) are not. The two public
# npm registry hosts are allow lines of the generic list, so an internal host beside a public one on a single line still fires. The
# path passes and the account-id passes read the lockfile whole. release-check.sh carries the same LOCK_REDUCE_SED, pinned by test.
set -euo pipefail

# Preflight: every pass below runs `grep -P` and the allow filter runs `sed .../I`; a
# grep or sed that cannot (a build without PCRE, a BSD sed) exits 2 and would read as "no match", so a
# check that cannot run would pass. Probe both first and refuse to start.
if ! printf 'a\n' | grep -qP 'a' 2>/dev/null || ! printf 'a\n' | sed -E 's/A/b/I' >/dev/null 2>&1; then
  echo "scrub-check: PCRE grep or sed /I unavailable" >&2
  exit 2
fi

# A grep, sed or git step failed with a status that is not "no match": the check cannot say anything.
# The message names the step and, when the caller has one, where the scan was: the pass, the term's
# index in its list and path:line (paths are on stdout anyway; an index is not private). Never a
# pattern or the text of a line (a private term must reach no log).
where=''
tool_error() {
  echo "scrub-check: $1 failed${2:+ on $2} (the check could not run)" >&2
  exit 2
}

# The token grammar the allow lines are matched against.
# A HOST token is a dotted name with at least one label before the registrable domain; an EMAIL token
# is the whole address, a quoted local part ("name"@host, no space or at sign inside the quotes) included; a bare apex (two labels) is neither, so it is never admitted and never flagged.
# TOKEN_EXTRACT reads tokens maximal and bounded: not preceded by a token character or by a dot that
# itself follows a token character (a dot after a non-token character, such as the `}` closing a
# `{{region}}` placeholder, starts no host label, so the host behind it is read whole), not followed by a
# host character or by a dot and a host character, so a sentence period after a host is outside the
# token and a host that ends in an allowed host is read whole, never as the allowed tail.
HOST_TOKEN='[a-z0-9-]+(\.[a-z0-9-]+){2,}'
EMAIL_TOKEN='[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'
QUOTED_EMAIL='"[^"[:space:]@]{1,64}"@[a-z0-9.-]+\.[a-z]{2,}'
TOKEN_EXTRACT="(?<![a-z0-9_%+-])(?<![a-z0-9-]\\.)(?:$QUOTED_EMAIL|$EMAIL_TOKEN|$HOST_TOKEN)(?![a-z0-9-])(?!\\.[a-z0-9-])"

# The AWS documentation placeholder account ids; a match that is one of these is not a finding. tools/gitleaks.toml allows the
# same six ids (test/ci-supply-chain.test.ts pins the two lists equal).
PLACEHOLDERS='000000000000|111111111111|111122223333|123456789012|444455556666|777788889999'

# The sed script that reduces one yarn.lock line to the text the lockfile term pass reads (lock_reduce). Six steps, in order: the value
# of an `integrity` or `checksum` field (classic and Berry); an SRI token (sha512-...) after a space or quote; a `#` digest fragment of
# 32 or more hex digits; a `commit=` or `hash=` hex value; the leading lockfile field word (resolved, registry, version, resolution,
# checksum, dependencies and the other format keywords), with its colon; and every URL scheme. release-check.sh carries this exact
# text (test/release-check.test.ts pins the two copies equal).
LOCK_REDUCE_SED='s/(integrity|checksum):?[[:space:]]+[^[:space:]]+//g;s/(^|[[:space:]"])sha[0-9]+-[A-Za-z0-9+\/=]+/\1/g;s/#[0-9a-fA-F]{32,}//g;s/(commit|hash)=[0-9a-fA-F]{32,}//g;s/^[-+ ]{0,2}[[:space:]]*(resolved|registry|version|resolution|languageName|linkType|dependencies|optionalDependencies|peerDependencies|dependenciesMeta|bin|conditions|checksum|integrity)(:[[:space:]]*|[[:space:]]+)//;s/[A-Za-z][A-Za-z0-9+.-]*:\/\///g'

# One line of valid UTF-8, byte by byte (RFC 3629: no overlong forms, no surrogates, nothing above U+10FFFF); the
# line test below prints the numbers of lines that are NOT entirely this, under the C locale so bytes are bytes.
# It is the only UTF-8 validity oracle (grep -P is already a preflight requirement).
#
# The locale of the project-term commands: everything runs under LC_ALL=C,
# except that a project list with a non-ASCII term line runs the PROJECT-TERM commands under a UTF-8 locale, so that a term such as
# an accented capital also matches its lower-case form in the tree (byte mode folds ASCII case only). The locale is the first that
# folds case of C.UTF-8, C.utf8, the UTF-8 charmap LC_ALL, LC_CTYPE or LANG names, then each `locale -a` entry ending in .UTF-8 or
# .utf8 (macOS lists en_US.UTF-8 and no C.UTF-8); the list is refused when there is none, and a term with a byte escape is refused
# under it.
UTF8_LINE='(?:[\x00-\x7F]|[\xC2-\xDF][\x80-\xBF]|\xE0[\xA0-\xBF][\x80-\xBF]|[\xE1-\xEC\xEE\xEF][\x80-\xBF]{2}|\xED[\x80-\x9F][\x80-\xBF]|\xF0[\x90-\xBF][\x80-\xBF]{2}|[\xF1-\xF3][\x80-\xBF]{3}|\xF4[\x80-\x8F][\x80-\xBF]{2})*'

usage() {
  echo "usage: scripts/scrub-check.sh [--denylist FILE] [--project-terms FILE] [--include-fixtures] [--] [PATHSPEC...]" >&2
  exit 2
}

root=$(git rev-parse --show-toplevel)
cd "$root"

denylist=scripts/scrub-denylist.txt
local_list=scripts/scrub-denylist.local.txt
project_terms=''
project_source=''
include_fixtures=0
generic_only=0
paths=()
while [ $# -gt 0 ]; do
  case $1 in
    --denylist)
      [ $# -ge 2 ] || { echo "scrub-check: --denylist needs a file" >&2; usage; }
      denylist=$2
      shift 2
      ;;
    --project-terms)
      [ $# -ge 2 ] || { echo "scrub-check: --project-terms needs a file" >&2; usage; }
      project_terms=$2
      project_source="--project-terms $2"
      shift 2
      ;;
    --include-fixtures)
      include_fixtures=1
      shift
      ;;
    --generic-only)
      generic_only=1
      shift
      ;;
    -h | --help)
      # The comment block above, without the shebang.
      awk 'NR > 1 && !/^#/ { exit } NR > 1 { print }' "$0"
      exit 0
      ;;
    --)
      shift
      paths+=("$@")
      break
      ;;
    -*)
      echo "scrub-check: unknown option $1" >&2
      usage
      ;;
    *)
      paths+=("$1")
      shift
      ;;
  esac
done

if [ ! -f "$denylist" ]; then
  echo "scrub-check: $denylist is missing" >&2
  exit 2
fi
# The local list spells the project terms plainly; tracked, it would be both scanned and published.
if git ls-files --error-unmatch "$local_list" >/dev/null 2>&1; then
  echo "scrub-check: $local_list is tracked; it must stay untracked (it is gitignored for that reason)" >&2
  exit 2
fi

# The project-term source: the option, else the file CFQ_SCRUB_DENYLIST names, else the local list, else a skip.
# A variable that names a missing file is a misconfiguration (exit 2), not a skip.
if [ "$generic_only" -eq 1 ]; then
  # --generic-only: the generic pass alone, whatever the environment holds. Neither CFQ_SCRUB_DENYLIST nor the local list is
  # read, so nothing of either (a path, a value, a term) can reach the output; the run skips the project-term pass (exit 3).
  if [ -n "$project_terms" ]; then
    echo "scrub-check: --generic-only and --project-terms cannot be combined" >&2
    exit 2
  fi
elif [ -n "$project_terms" ]; then
  # -r, not -f: /dev/null is a readable EMPTY list, and a device file
  # fails -f. A directory is readable too and is refused.
  if [ ! -r "$project_terms" ] || [ -d "$project_terms" ]; then
    echo "scrub-check: $project_terms is missing" >&2
    exit 2
  fi
elif [ -n "${CFQ_SCRUB_DENYLIST:-}" ]; then
  project_terms=$CFQ_SCRUB_DENYLIST
  project_source="CFQ_SCRUB_DENYLIST ($CFQ_SCRUB_DENYLIST)"
  if [ ! -f "$project_terms" ]; then
    echo "scrub-check: CFQ_SCRUB_DENYLIST names $project_terms, which is missing" >&2
    exit 2
  fi
elif [ -f "$local_list" ]; then
  project_terms=$local_list
  project_source=$local_list
fi
skipped=0
[ -n "$project_terms" ] || skipped=1

[ "${#paths[@]}" -gt 0 ] || paths=(.)

# Two API.md files are generated by jsii-docgen from sources this scan already covers, plus the documentation text of
# aws-cdk-lib's own declarations, which carries an example account id: packages/core/API.md and packages/cdk/API.md.
# They are named here one by one. Any other API.md is hand-written and is scanned until it is added to this list
# deliberately.
excludes=(-- "${paths[@]}" ':(exclude)scripts/scrub-denylist.txt' ':(exclude)packages/core/API.md' ':(exclude)packages/cdk/API.md')
case $denylist in
  scripts/scrub-denylist.txt | /*) ;;   # the default is excluded above; an absolute path is not a pathspec
  *) excludes+=(":(exclude)$denylist") ;;
esac
case $project_terms in
  '' | /*) ;;                           # none, or an absolute path (the list's shape) is not a pathspec
  *) excludes+=(":(exclude)$project_terms") ;;
esac
if [ "$include_fixtures" -eq 0 ]; then
  excludes+=(':(exclude)test/fixtures/scrub')
fi
# The term passes (the generic list and the project list) read every tracked file in scope EXCEPT the yarn.lock files, which they
# read through the lockfile pass instead (run_terms with scope "lock": every line, with the checksum tokens, the field word and the
# URL schemes removed by LOCK_REDUCE_SED). A lockfile is generated, and its checksum fields (`integrity`, hex digests after a `#`)
# are long base64 or hex strings that match a short project term by chance, so a raw free-text pass over them reports lines that hold no real term. The path passes, the binary census,
# the scanned count and the account-id passes keep reading the lockfile whole (`excludes`, not `term_excludes`).
term_excludes=("${excludes[@]}" ':(exclude,glob)**/yarn.lock')

# Scratch files: the hits of one git grep (NUL-delimited, read back without a command substitution, which would drop the
# NULs), the account-id pass's matches, the NUL-delimited list of tracked paths, and the two lists of the binary census.
hits_file=$(mktemp)
tmp=$(mktemp)
paths_file=$(mktemp)
census_all=$(mktemp)
census_text=$(mktemp)
trap 'rm -f "${hits_file:?}" "${tmp:?}" "${paths_file:?}" "${census_all:?}" "${census_text:?}"' EXIT

# The binary census, part one. Every pass below reads text only (`git grep -I`). The files git classes as binary are the
# ones the first listing holds and the second (text only) does not; both come in index order, so one walk finds them. An
# empty file has no line and is in neither list: nothing to scan, and not a binary.
set +e
git grep -z -l -e '' "${excludes[@]}" >"$census_all"
rc=$?
set -e
case $rc in 0 | 1) ;; *) tool_error "the binary-file census" ;; esac
set +e
git grep -I -z -l -e '' "${excludes[@]}" >"$census_text"
rc=$?
set -e
case $rc in 0 | 1) ;; *) tool_error "the binary-file census" ;; esac
binary_paths=()
binary_count=0
next_text=''
have_text=1
exec 3<"$census_text"
IFS= read -r -d '' next_text <&3 || have_text=0
while IFS= read -r -d '' path; do
  if [ "$have_text" -eq 1 ] && [ "$path" = "$next_text" ]; then
    IFS= read -r -d '' next_text <&3 || have_text=0
  else
    binary_paths+=("$path")
    binary_count=$((binary_count + 1))
  fi
done <"$census_all"
exec 3<&-

# The denominator, printed before the scan so it is on record even when a later pattern fails, then
# the project-term source, so a log always says which half of the check ran. It counts the files the passes read:
# the tracked files in scope less the binary ones, which the census names at the end.
total_tracked=$(git ls-files "${excludes[@]}" | wc -l | tr -d ' ')
echo "scrub-check: scanned $((total_tracked - binary_count)) tracked files" >&2
if [ "$skipped" -eq 1 ]; then
  echo "scrub-check: project terms: none; the project-term pass is skipped (exit 3)" >&2
else
  echo "scrub-check: project terms: $project_source" >&2
fi

# Read a list: ! lines are collected as allow patterns (shared by both passes), the rest are appended
# to `terms` with their 1-based line number in `term_lines`, which the caller snapshots. An allow
# pattern is tested against each extracted token anchored whole (^pattern$), so it is an exact match
# of one token and never a bare suffix of a longer host.
terms=()
term_lines=()
allow_patterns=()
allow_lines=()
allow_labels=()
nonascii_line=''
nonascii_label=''
read_list() {
  local line n=0 label=$2 rc bad boms bom_line
  # A UTF-16 list (PowerShell `>` and Out-File write one) holds a NUL after every character, which `read`
  # drops without a word and which leaves `\xFF\xFE` on line 1: the terms would compile as garbage bytes and
  # match nothing, in a way that depends on the locale (fail-open). Refuse it up front, under the C locale so
  # the answer does not.
  set +e
  LC_ALL=C grep -q -a -P '\x00' -- "$1" 2>/dev/null
  rc=$?
  set -e
  case $rc in
    0)
      echo "scrub-check: the $label list holds a NUL byte (a UTF-16 file?); save it as UTF-8 or ASCII" >&2
      exit 2
      ;;
    1) ;;
    *) tool_error "the NUL-byte test of the $label list" ;;
  esac
  # The whole list must be valid UTF-8, any line, not only the first: a byte sequence that is not
  # (a Latin-1 or Windows-1252 save) compiles as raw bytes under the C locale and matches nothing (fail-open), and a
  # first-byte probe both refused a valid list that starts with a non-ASCII letter and missed a bad byte on a later
  # line. One oracle decides, the grep -P line pattern, and it names the first invalid line (never
  # its bytes). The UTF-8 byte order mark is valid UTF-8 and is stripped below.
  set +e
  bad=$(LC_ALL=C grep -a -n -m1 -v -x -P "$UTF8_LINE" -- "$1" 2>/dev/null)
  rc=$?
  set -e
  case $rc in
    0)
      echo "scrub-check: line ${bad%%:*} of the $label list is not valid UTF-8 (a Latin-1, Windows-1252 or other encoding?); save it as UTF-8 or ASCII" >&2
      exit 2
      ;;
    1) ;;
    *) tool_error "the UTF-8 test of the $label list" ;;
  esac
  # A byte order mark is accepted as the first three bytes of the file and nowhere else. One at the start of a later line (a list
  # made by concatenating files carries one per file) sits in front of its term or comment, and one in the MIDDLE of a line (the
  # first file lacked a final newline, so the second file's mark joins its last line: `termA<mark>termB`) makes two terms one;
  # either matches nothing or reads as a term (fail-open). -n -b -o prints line:byte-offset:mark
  # for every occurrence, never the line.
  set +e
  boms=$(LC_ALL=C grep -a -n -b -o -P '\xEF\xBB\xBF' -- "$1" 2>/dev/null)
  rc=$?
  set -e
  case $rc in
    0 | 1) ;;
    *) tool_error "the byte-order-mark test of the $label list" ;;
  esac
  while IFS=: read -r bom_line bom_off _; do
    if [ -n "$bom_line" ] && ! { [ "$bom_line" -eq 1 ] && [ "$bom_off" -eq 0 ]; }; then
      echo "scrub-check: line $bom_line of the $label list holds a UTF-8 byte order mark that is not the first three bytes of the file (a list made by concatenating files carries one per file); remove it" >&2
      exit 2
    fi
  done <<<"$boms"
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    line=${line%$'\r'}   # a list saved with CRLF endings: a kept \r would never match (fail-open)
    # A UTF-8 byte order mark on line 1 (PowerShell's Set-Content -Encoding utf8, older Notepad) would
    # sit in front of a comment, an allow marker or a term and make it read as a term that matches
    # nothing (fail-open).
    if [ "$n" -eq 1 ]; then line=${line#$'\xEF\xBB\xBF'}; fi
    case $line in
      '' | '#'*) ;;
      '!'*)
        allow_patterns+=("${line#!}")
        allow_lines+=("$n")
        allow_labels+=("$label")
        ;;
      *)
        # Is this TERM line non-ASCII? Only a term line counts: a comment, the `# sample:` directive and an
        # allow line, all handled above, may hold UTF-8 on a host with no UTF-8 locale. The test runs on the line AFTER the line-1
        # mark was stripped above and under LC_ALL=C (set before the first read_list), where a bracket range is a byte range; so a
        # mark on any later line is itself a non-ASCII byte, and the test stays sound if the late-mark refusal above ever moves or
        # goes. A `case`, not a grep: bash 3.2 safe and with no exit-2 branch of its own.
        # What a hit means depends on the list. A PROJECT term picks the term locale (the caller reads
        # nonascii_line). The generic pass always runs under C, so a non-ASCII GENERIC term would pick a locale it never
        # uses and match nothing caselessly: it is refused here, by line, and the committed generic list is all ASCII.
        case $line in
          *[$'\x80'-$'\xff']*)
            if [ "$label" = generic ]; then
              echo "scrub-check: generic denylist line $n: non-ASCII term; the generic list holds ASCII shapes" >&2
              exit 2
            fi
            if [ -z "$nonascii_line" ]; then
              nonascii_line=$n
              nonascii_label=$label
            fi
            ;;
        esac
        terms+=("$line")
        term_lines+=("$n")
        ;;
    esac
  done <"$1"
}
# The reads run under LC_ALL=C so that a byte is a character; the ambient charmap is kept for the UTF-8 locale choice below, as its
# third candidate, after C.UTF-8 and C.utf8 and before the `locale -a` entries. The term passes set
# LC_ALL again after the reads.
ambient_charmap=${LC_ALL:-${LC_CTYPE:-${LANG:-}}}
export LC_ALL=C
read_list "$denylist" generic
generic_terms=(${terms[@]+"${terms[@]}"})
generic_lines=(${term_lines[@]+"${term_lines[@]}"})
terms=()
term_lines=()
if [ "$skipped" -eq 0 ]; then
  read_list "$project_terms" project
fi
project_list=(${terms[@]+"${terms[@]}"})
project_lines=(${term_lines[@]+"${term_lines[@]}"})

# The locale of the PROJECT-TERM passes: C for a list whose project term lines are
# all ASCII; for a list with a non-ASCII project term line, a UTF-8 locale, or a refusal when there is none (a non-ASCII term would
# then run in byte mode, where an accented capital never matches its lower-case form: fail-open). One candidate order for every
# host, whether or not a `locale` command exists: C.UTF-8, C.utf8 (glibc spells it C.utf8, others C.UTF-8; both are tried whatever
# `locale -a` lists, so a slim image with GNU grep and no `locale` binary is usable), then the ambient charmap LC_ALL, LC_CTYPE or
# LANG names (the first non-empty of the three, as the C library reads them) when it ends in .UTF-8 or .utf8, then every `locale -a`
# entry ending in .UTF-8 or .utf8 (macOS lists en_US.UTF-8 and no C.UTF-8) when the command exists and exits 0 (a non-zero exit
# contributes nothing). A name is tried once; the FIRST that passes the probe wins; none is the refusal.
# Each candidate is PROBED before it is accepted: `locale -a` can list a name the C library cannot
# load, and a locale that does not fold case is the byte mode the choice exists to avoid. The probe is the property itself:
# a lower-case e-acute must match an upper-case E-acute caselessly under that locale.
folds_case() {
  local rc
  set +e
  printf '%s\n' $'\xC3\xA9' | LC_ALL=$1 grep -q -i -P $'\xC3\x89' 2>/dev/null
  rc=$?
  set -e
  [ "$rc" -eq 0 ]
}
# The locale is for the PROJECT-TERM commands only: the generic pass, the allow filter and the account-id
# pass stay under LC_ALL=C, where `[^0-9\n]{0,24}` counts bytes and a caseless class folds ASCII only. LC_ALL is C from the reads
# above; the project-term commands below set it for themselves.
term_locale=C
if [ -n "$nonascii_line" ]; then
  utf8_locale=''
  candidates=''
  add_candidate() {
    case $'\n'$candidates in
      *$'\n'"$1"$'\n'*) ;;
      *) candidates="$candidates$1"$'\n' ;;
    esac
  }
  add_candidate C.UTF-8
  add_candidate C.utf8
  case $ambient_charmap in
    *.UTF-8 | *.utf8) add_candidate "$ambient_charmap" ;;
  esac
  no_locale_why='no UTF-8 locale on this host folds case (each candidate failed a case-folding probe)'
  if command -v locale >/dev/null 2>&1; then
    if installed=$(locale -a 2>/dev/null); then
      while IFS= read -r name; do
        case $name in
          *.UTF-8 | *.utf8) add_candidate "$name" ;;
        esac
      done <<<"$installed"
    else
      no_locale_why="$no_locale_why; locale -a exited non-zero, so the installed locales were not listed"
    fi
  else
    no_locale_why="$no_locale_why; the locale command is not installed, so the installed locales cannot be listed"
  fi
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    if folds_case "$name"; then
      utf8_locale=$name
      break
    fi
  done <<<"$candidates"
  if [ -z "$utf8_locale" ]; then
    echo "scrub-check: non-ASCII terms need a UTF-8 locale on this host (line $nonascii_line of the $nonascii_label list holds a non-ASCII byte in a term, and $no_locale_why)" >&2
    exit 2
  fi
  term_locale=$utf8_locale
fi

# Under a UTF-8 locale PCRE reads \xHH as a CODE POINT, not a byte, so a project term spelled with a byte escape (\xC3\xA9 for an
# accented letter) stops matching the moment the list runs under UTF-8. Refuse it by line; an ASCII list keeps
# its byte escapes. The octal forms are code points there too. Matches \x80-\xFF in the two-digit form and
# \x{...} above 7F (leading zeros allowed), in either hex case; \200-\777 (three octal digits, a leading 2 to 7: \400-\777 is never a
# byte, PCRE reads it as U+0100 and up in UTF mode, like \x{100} and \o{400}); and \o{...} whose octal value is
# 200 or more (four digits after leading zeros, or three starting 2 to 7). \101-\177 and \o{41} are ASCII and pass. The escape counts
# only after an EVEN number of backslashes (`(^|[^\\])(\\\\)*\\`): `\\xC3` is a literal backslash then xC3.
BYTE_ESCAPE='(^|[^\\])(\\\\)*\\(x([89A-Fa-f][0-9A-Fa-f]|\{0*([1-9A-Fa-f][0-9A-Fa-f]{2,}|[89A-Fa-f][0-9A-Fa-f])\})|[2-7][0-7][0-7]|o\{0*([1-7][0-7]{3,}|[2-7][0-7]{2})\})'
if [ "$term_locale" != C ]; then
  for i in "${!project_list[@]}"; do
    if [[ ${project_list[$i]} =~ $BYTE_ESCAPE ]]; then
      echo "scrub-check: line ${project_lines[$i]} of the project list carries a byte escape (\\x80-\\xFF, \\200-\\777, or \\x{...} or \\o{...} above 7F); under a UTF-8 locale write the character itself, not its bytes" >&2
      exit 2
    fi
  done
fi

allow_alternation=''
if [ "${#allow_patterns[@]}" -gt 0 ]; then
  allow_alternation=$(IFS='|'; printf '%s' "${allow_patterns[*]}")
fi

# Validate every project term and every allow pattern silently before any pass runs:
# git and grep print a pattern in a compile error, and the project list is private. An empty
# input compiles the pattern without reading anything; exit 2 is a pattern that does not compile, and
# is reported by list line only. The allow patterns are compiled the way the allow test uses them,
# anchored whole inside a group, one by one and then joined, so a bad line of the PRIVATE list is
# refused up front and never reaches the allow test, which would fail only on the first token hit.
validate_patterns() {
  local i rc
  for i in "${!project_list[@]}"; do
    set +e
    printf '' | LC_ALL=$term_locale grep -P -e "${project_list[$i]}" >/dev/null 2>&1
    rc=$?
    set -e
    if [ "$rc" -gt 1 ]; then
      echo "scrub-check: project term ${project_lines[$i]} is not a valid pattern" >&2
      exit 2
    fi
  done
  for i in "${!allow_patterns[@]}"; do
    set +e
    printf '' | grep -P -e "^(?:${allow_patterns[$i]})$" >/dev/null 2>&1
    rc=$?
    set -e
    if [ "$rc" -gt 1 ]; then
      echo "scrub-check: allow pattern on line ${allow_lines[$i]} of the ${allow_labels[$i]} list is not a valid pattern" >&2
      exit 2
    fi
  done
  if [ -n "$allow_alternation" ]; then
    set +e
    printf '' | grep -P -e "^(?:${allow_alternation})$" >/dev/null 2>&1
    rc=$?
    set -e
    if [ "$rc" -gt 1 ]; then
      echo "scrub-check: the allow patterns joined are not a valid pattern" >&2
      exit 2
    fi
  fi
}
validate_patterns

# A hit survives when its line still matches the term once every allowed token is removed. The
# tokens are taken from the line by TOKEN_EXTRACT (maximal, bounded); each one that an allow
# pattern matches whole is removed at its own bounded occurrences only, through sed with the token's
# dots and pluses escaped (the token is literal text, so `sed -E` here is not a pattern dialect;
# the shapes themselves run as PCRE), and the optional sentence period after a host stays.
#
# Every grep and sed below distinguishes "no match" (1) from "could not run" (2 and up); the second is
# a tooling error (exit 2), never a quiet "does not survive". The grep that tests the PATTERN runs with
# stderr to /dev/null: a project term is private and a compile error would print it. After a true
# return, `survived_text` holds the line with the allowed tokens removed, which the caller prints the
# matches of (only the matches, never the line).
survived_text=''
survives() {
  local pattern=$1 text=$2 loc=$3 token esc rc tokens   # loc: the locale of the term test itself (C for a generic term)
  if [ -n "$allow_alternation" ]; then
    set +e
    tokens=$(grep -o -i -P -e "$TOKEN_EXTRACT" <<<"$text")
    rc=$?
    set -e
    [ "$rc" -le 1 ] || tool_error "token extraction" "$where"
    while IFS= read -r token; do
      [ -n "$token" ] || continue
      set +e
      grep -q -i -P -e "^(?:${allow_alternation})$" <<<"$token" 2>/dev/null
      rc=$?
      set -e
      case $rc in
        0) ;;
        1) continue ;;
        *) tool_error "the allow-pattern test" "$where" ;;
      esac
      esc=${token//./\\.}
      esc=${esc//+/\\+}
      text=$(sed -E "s/(^|[^a-z0-9._%+-]|[^a-z0-9-]\\.)${esc}(\\.?([^a-z0-9.-]|$))/\\1 \\2/Ig" <<<"$text") ||
        tool_error "the allowed-token removal" "$where"
    done <<<"$tokens"
  fi
  survived_text=$text
  set +e
  LC_ALL=$loc grep -q -i -P -e "$pattern" <<<"$text" 2>/dev/null
  rc=$?
  set -e
  case $rc in
    0) return 0 ;;
    1) return 1 ;;
    *) tool_error "the term test" "$where" ;;
  esac
}

# A generic match is printed as its text, except that a text a PROJECT term also matches is printed
# as [project term N]: the host and email shapes match a whole token, and an
# internal host label or a mail alias is where a project term sits, so the token would carry the term
# into a CI log. The terms are tested silently, stderr dropped, because a private pattern is never
# printed. Sets `shown`; a command substitution here would lose the exit of tool_error.
#
# With NO project list at all (skipped, the exit 3 path) the comparison has nothing to compare against,
# and that is the state of any run on a machine that has no private list, which is where a leak
# shows up first. The text then prints MASKED by mask_match instead. An EMPTY list (--project-terms /dev/null) is a loaded list: it
# screens nothing and the text prints as it is.
shown=''
mask_match() {
  local text=$1 rest
  shown=$text
  case $text in
    *[!A-Za-z0-9._%+@-]*) ;;   # not a host token or an address (it holds a space, a colon, a quote): printed as is
    *@*.*) shown="[masked]@[masked].${text##*.}" ;;
    *.*.*)
      rest=${text%.*}
      shown="[masked].${rest##*.}.${text##*.}"
      ;;
  esac
}
screen_match() {
  local text=$1 j prc
  shown=$text
  if [ "$skipped" -eq 1 ]; then
    mask_match "$text"
    return 0
  fi
  for j in "${!project_list[@]}"; do
    set +e
    LC_ALL=$term_locale grep -q -i -P -e "${project_list[$j]}" <<<"$text" 2>/dev/null
    prc=$?
    set -e
    case $prc in
      0)
        shown="[project term ${project_lines[$j]}]"
        return 0
        ;;
      1) ;;
      *) tool_error "the project-term screen" "$where" ;;
    esac
  done
}

status=0
# lock_reduce TEXT: sets `lock_reduced` to the line with LOCK_REDUCE_SED applied: the checksum tokens, the leading lockfile field word
# and every URL scheme removed, so what is left is free text that holds names, hosts and paths only. The constant words of the
# format (resolved, https, version) are gone, so a term that happens to match one of them reads nothing, and a package name, a
# private-scope name or a registry path is still seen.
lock_reduced=''
lock_reduce() {
  local rc
  set +e
  lock_reduced=$(printf '%s\n' "$1" | LC_ALL=C sed -E -e "$LOCK_REDUCE_SED")
  rc=$?
  set -e
  [ "$rc" -eq 0 ] || tool_error "the lockfile text reduction" "$where"
}
# run_terms LABEL REVEAL: runs the patterns in `pass_terms` (line numbers in `pass_lines`). REVEAL 1
# prints path:line: and each match of the pattern on stdout, not the line (the whole line can hold
# private text of its own), and names the matched pattern on stderr (the committed list is
# public anyway); REVEAL 0 prints path:line:term-index on stdout and names only that index on stderr,
# so a private project term, and the line it matched, never reach a log, and runs git grep with
# stderr to /dev/null, because git prints the pattern in a compile error. The `git grep -o` form would
# drop the rest of the line before the allow filter could read it, so the hit is found with the whole
# line (survives() needs it for the token check) and the match is re-read from the line after the
# allowed tokens are removed, which is the same text `git grep -n -o -P` prints for a surviving match.
#
# SCOPE (the fourth argument, "tree" by default): "tree" reads every tracked file in scope except the lockfiles (`term_excludes`).
# "lock" reads only the tracked yarn.lock files (`lock_specs`, found once from the path listing) and tests the term against every
# line of them after lock_reduce: the checksum tokens (integrity values, Berry checksum values, `#` digest fragments, long hex runs),
# the leading field word and the URL schemes are removed, and the rest (entry headers, dependency names, resolution strings, the
# host and path of a tarball URL) is scanned as free text, so a private-scope package name or a Berry-format lockfile is covered.
run_terms() {
  local label=$1 reveal=$2 loc=$3 scope=${4:-tree} i pattern index rc matched path line text found found_one   # loc: C or the project-term locale
  local -a specs=("${term_excludes[@]}")
  if [ "$scope" = lock ]; then
    [ "${#lock_specs[@]}" -gt 0 ] || return 0   # no lockfile in scope: an empty pathspec would search the whole tree
    specs=(-- "${lock_specs[@]}")
  fi
  for i in "${!pass_terms[@]}"; do
    pattern=${pass_terms[$i]}
    index=${pass_lines[$i]}
    # -z: git ends the path and the line number with a NUL each (path NUL line NUL text), so a path
    # that holds a colon is read whole and not split at it. The hits go to a file
    # and are read back by field, because a command substitution cannot carry the NULs.
    set +e
    if [ "$reveal" -eq 1 ]; then
      LC_ALL=$loc git grep -I -z -n -i -P -e "$pattern" "${specs[@]}" >"$hits_file"
    else
      LC_ALL=$loc git grep -I -z -n -i -P -e "$pattern" "${specs[@]}" >"$hits_file" 2>/dev/null
    fi
    rc=$?
    set -e
    case $rc in
      0)
        matched=0
        while IFS= read -r -d '' path && IFS= read -r -d '' line && IFS= read -r text; do
          where="$label term $index at $path:$line"
          if [ "$scope" = lock ]; then
            # Reduce the hit line (checksums, field word, schemes out); a term that only the removed text held is a chance hit.
            lock_reduce "$text"
            text=$lock_reduced
            set +e
            LC_ALL=$loc grep -q -i -P -e "$pattern" <<<"$text" 2>/dev/null
            rc=$?
            set -e
            case $rc in
              0) ;;
              1) continue ;;
              *) tool_error "the lockfile term test" "$where" ;;
            esac
          fi
          if survives "$pattern" "$text" "$loc"; then
            if [ "$reveal" -eq 1 ]; then
              set +e
              found=$(grep -o -i -P -e "$pattern" <<<"$survived_text" 2>/dev/null)
              rc=$?
              set -e
              [ "$rc" -le 1 ] || tool_error "the match print" "$where"
              if [ -z "$found" ]; then
                printf '%s:%s:\n' "$path" "$line"
              else
                while IFS= read -r found_one; do
                  screen_match "$found_one"
                  printf '%s:%s:%s\n' "$path" "$line" "$shown"
                done <<<"$found"
              fi
            else
              printf '%s:%s:%s\n' "$path" "$line" "$index"
            fi
            matched=1
          fi
        done <"$hits_file"
        where=''
        if [ "$matched" -eq 1 ]; then
          if [ "$reveal" -eq 1 ]; then
            echo "scrub-check: $label term matched: $pattern" >&2
          else
            echo "scrub-check: $label term matched: term $index of the list" >&2
          fi
          status=1
        fi
        ;;
      1) ;;
      *)
        echo "scrub-check: git grep failed (exit $rc) on $label term $index" >&2
        exit 2
        ;;
    esac
  done
}
# run_path_terms LABEL REVEAL LOC: the same terms, run over the PATH of every tracked file in scope (a file name can hold
# an internal host or a project term while its contents are clean). The paths are listed once, NUL-delimited, and searched
# per term with `grep -z`, so a name that holds a colon or a line break is read whole. A hit is reported as
# <path>:0:<text>: line 0 is the file name, and the sentinel keeps the path:line:text grammar of the content hits. The
# allow lines apply as they do to content (survives() reads the path as the text). In the printed path every matched
# segment is replaced by what the content pass would print for the match (REVEAL 1: the text, masked or screened) or
# by `[project term N]` (REVEAL 0, with the third field the term's index), so a private term reaches no log in a name.
# hide_project_terms TEXT: sets hidden_path to TEXT with every match of every project term replaced by [project term N]
# and hidden_count to the number of matches replaced. With no project list there is nothing to hide.
hidden_path=''
hidden_count=0
hidden_leak=0
hide_project_terms() {
  local text=$1 j m prc matches replaced_texts=$'\n'
  hidden_path=$text
  hidden_count=0
  hidden_leak=0
  if [ "$skipped" -eq 1 ]; then return 0; fi
  for j in "${!project_list[@]}"; do
    set +e
    matches=$(LC_ALL=$term_locale grep -o -i -P -e "${project_list[$j]}" <<<"$text" 2>/dev/null)
    prc=$?
    set -e
    case $prc in
      0) ;;
      1) continue ;;
      *) tool_error "the path term screen" "$where" ;;
    esac
    while IFS= read -r m; do
      [ -n "$m" ] || continue
      # A match that an earlier replacement already cut into is an overlap: the remainder of the longer match would be
      # printed as a suffix. A match that was itself replaced earlier (the same text twice) is not an overlap.
      case "$replaced_texts" in
        *$'\n'"$m"$'\n'*) continue ;;
      esac
      case "$hidden_path" in
        *"$m"*) ;;
        *) hidden_leak=1; continue ;;
      esac
      replaced_texts+="$m"$'\n'
      hidden_path=${hidden_path//"$m"/"[project term ${project_lines[$j]}]"}
      hidden_count=$((hidden_count + 1))
    done <<<"$matches"
  done
  # Overlapping terms: replacing one match can leave the rest of a longer match behind (a suffix), so the hidden path is
  # scanned again against every term. A term that still matches sets hidden_leak and the caller prints the placeholder.
  if [ "$hidden_count" -gt 0 ] && [ "$hidden_leak" -eq 0 ]; then
    for j in "${!project_list[@]}"; do
      set +e
      LC_ALL=$term_locale grep -q -i -P -e "${project_list[$j]}" <<<"$hidden_path" 2>/dev/null
      prc=$?
      set -e
      case $prc in
        0) hidden_leak=1 ;;
        1) ;;
        *) tool_error "the path term screen" "$where" ;;
      esac
    done
  fi
}
run_path_terms() {
  local label=$1 reveal=$2 loc=$3 i pattern index rc matched path found found_one shown_path
  for i in "${!pass_terms[@]}"; do
    pattern=${pass_terms[$i]}
    index=${pass_lines[$i]}
    set +e
    LC_ALL=$loc grep -z -i -P -e "$pattern" "$paths_file" >"$hits_file" 2>/dev/null
    rc=$?
    set -e
    case $rc in
      0)
        matched=0
        while IFS= read -r -d '' path; do
          # The path can hold a project term, so no message carries it: the where text names the term only.
          where="$label term $index at a tracked path"
          if survives "$pattern" "$path" "$loc"; then
            hide_project_terms "$path"
            if [ "$hidden_leak" -eq 1 ]; then
              hidden_path="[path holds project term $index]"
              hidden_count=1
            fi
            set +e
            found=$(LC_ALL=$loc grep -o -i -P -e "$pattern" <<<"$survived_text" 2>/dev/null)
            rc=$?
            set -e
            [ "$rc" -le 1 ] || tool_error "the path match print" "$where"
            if [ "$reveal" -eq 0 ]; then
              # Every project term in the path is hidden, not only this one. When the match is not an extractable
              # text (a zero-width match, a fold the extraction cannot see) nothing of the path is printed.
              if [ "$hidden_count" -eq 0 ]; then hidden_path="[path holds project term $index]"; fi
              printf '%s:0:%s\n' "$hidden_path" "$index"
            elif [ -z "$found" ]; then
              printf '%s:0:\n' "$hidden_path"
            else
              while IFS= read -r found_one; do
                screen_match "$found_one"
                shown_path=${hidden_path//"$found_one"/$shown}
                printf '%s:0:%s\n' "$shown_path" "$shown"
              done <<<"$found"
            fi
            matched=1
          fi
        done <"$hits_file"
        where=''
        if [ "$matched" -eq 1 ]; then
          if [ "$reveal" -eq 1 ]; then
            echo "scrub-check: $label term matched a tracked path: $pattern" >&2
          else
            echo "scrub-check: $label term matched a tracked path: term $index of the list" >&2
          fi
          status=1
        fi
        ;;
      1) ;;
      *) tool_error "the path term search" "$label term $index" ;;
    esac
  done
}
set +e
git ls-files -z "${excludes[@]}" >"$paths_file"
rc=$?
set -e
[ "$rc" -eq 0 ] || tool_error "the path listing"

# The tracked yarn.lock files in scope, each as a literal pathspec, for the structural lockfile scope of run_terms.
lock_specs=()
while IFS= read -r -d '' path; do
  case $path in
    yarn.lock | */yarn.lock) lock_specs+=(":(literal)$path") ;;
  esac
done <"$paths_file"

pass_terms=(${generic_terms[@]+"${generic_terms[@]}"})
pass_lines=(${generic_lines[@]+"${generic_lines[@]}"})
run_terms denylist 1 C
run_terms denylist 1 C lock
run_path_terms denylist 1 C
pass_terms=(${project_list[@]+"${project_list[@]}"})
pass_lines=(${project_lines[@]+"${project_lines[@]}"})
run_terms project 0 "$term_locale"
run_terms project 0 "$term_locale" lock
run_path_terms project 0 "$term_locale"

# Second pass: an AWS account id in context (an ARN, an account-named key within 24 non-digit
# characters, CDK_DEFAULT_ACCOUNT= or CDK_DEPLOY_ACCOUNT=), not one of the documentation placeholders. The shapes are
# written in PCRE: \d, \b, (?i) and [^0-9\n], whose \n is the newline, so the
# class admits every character but a digit and a line break, the n of `String` included; under a
# POSIX bracket the same text would exclude the letter n and `AwsAccountId: jsii.String("...")` could
# never match, which is the selftest's dialect control. -i covers every spelling of the key (the
# shape's own (?i) stays as written); -o prints the matched text so the placeholder
# filter below reads the id and not the rest of the line.
# Eight arms, in this order: the ARN; an account-named key (singular or plural, with any letter, digit and underscore prefix and an id or
# number suffix: ownerAccountId, sourceAccountId, ec2AccountId, s3_account_id, cross_account_id, accountNumber, account_number; this
# also reads CDK_DEFAULT_ACCOUNT= and CDK_DEPLOY_ACCOUNT=) and a twelve-digit id; the same key and the
# hyphenated 4-4-4 console spelling, not followed by a digit or hyphen (a longer hyphenated run is not an id);
# a region and an id, `<region>:<id>`, for the standard, gov and cn partitions (us-east-1, us-gov-west-1, cn-north-1); and
# an id as the first label of an amazonaws.com host; and a bare policy principal, "AWS": "<id>", the array form "AWS": ["<id>", ...]
# (the first id of the list), and the unquoted YAML forms AWS: <id> and AWS: "<id>", with optional spaces around the colon (a full
# ARN principal is the first arm); and an SQS queue URL, sqs.<region>.amazonaws.com/<id>, where the id is a path segment and
# the host arm above, which reads only a leading host label, never sees it; and a URL-encoded ARN, arn%3Aaws%3Aiam%3A%3A<id>%3A, as it
# appears in a query string or a console link. A twelve-digit label on any other host is not a match.
account_shape='arn:[^:]*:[^:]*:[^:]*:\d{12}:|(?i)\b[a-z0-9_]*accounts?(_?(ids?|numbers?))?\b[^0-9\n]{0,24}\d{12}\b|(?i)\b[a-z0-9_]*accounts?(_?(ids?|numbers?))?\b[^0-9\n]{0,24}\d{4}-\d{4}-\d{4}(?![\d-])|\b[a-z]{2}(?:-[a-z]+)+-\d:\d{12}\b|\b\d{12}\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.amazonaws\.com\b|(?<![a-z0-9_])"?AWS"?\s*:\s*\[?\s*"?\d{12}\b|\bsqs\.[a-z0-9-]+\.amazonaws\.com/\d{12}\b|arn%3[Aa](?:[^%\s]|%[0-9A-Fa-f]{2}){0,80}?%3[Aa]\d{12}%3[Aa]'
#
# The match carries up to 24 characters of context between the key and the id, so a project term can sit
# inside it: each match goes through screen_match before it prints, as the generic pass does.
# -z ends the path and the line number with a NUL each, as in run_terms; the placeholder test reads the
# match alone, so a placeholder-looking digit run in a path no longer hides a hit.
set +e
git grep -I -z -n -o -i -P -e "$account_shape" "${excludes[@]}" >"$tmp"
rc=$?
set -e
if [ "$rc" -gt 1 ]; then
  echo "scrub-check: git grep failed (exit $rc) on the account-id pass" >&2
  exit 2
fi
account_found=0
while IFS= read -r -d '' path && IFS= read -r -d '' line && IFS= read -r text; do
  where="the account-id pass at $path:$line"
  # The id is the twelve digits at the END of the match (every arm but the host arm ends in them, the ARN's colon and the
  # encoded ARN's %3A aside), or
  # at its START for the host arm; hyphens are stripped first so the hyphenated console spelling reads as twelve digits. The
  # first run of twelve digits is not the id: the ARN's region slot can hold a placeholder. The placeholder test reads
  # those twelve digits alone, so it compares the id itself and never the key context or a slot beside it.
  compact=${text//-/}
  digits=''
  if [[ $compact =~ ([0-9]{12})(%3[Aa]|:)?$ ]]; then
    digits=${BASH_REMATCH[1]}
  elif [[ $compact =~ ^([0-9]{12})\. ]]; then
    digits=${BASH_REMATCH[1]}
  fi
  if [ -n "$digits" ]; then
    set +e
    grep -q -P -e "$PLACEHOLDERS" <<<"$digits" 2>/dev/null
    rc=$?
    set -e
  else
    rc=1
  fi
  case $rc in
    0) continue ;;
    1) ;;
    *) tool_error "the account-id filter" "$where" ;;
  esac
  if [ "$skipped" -eq 1 ]; then
    # No project list: there is nothing to screen the key context against, and the id is itself one of the owner's
    # private terms, so a fixed shape prints with the last four digits only.
    if [ -n "$digits" ]; then
      if [[ $text == [Aa][Rr][Nn][:%]* ]]; then   # bash 3.2 has no case-conversion expansion
        shown="[arn account id ending ${digits: -4}]"
      else
        shown="[account id ending ${digits: -4}]"
      fi
    else
      shown='[account id]'
    fi
  else
    screen_match "$text"
  fi
  printf '%s:%s:%s\n' "$path" "$line" "$shown"
  account_found=1
done <"$tmp"

# The two-line window. git grep is line-based, so a key on one line and its id on the next (a YAML value folded under its key, a
# JSON value wrapped after the colon, a "Account ID:" label above a number) matches no arm above. A second, separate grep finds
# the key lines alone: an account-named key with no digit after it on the line, up to the line end. -A1 returns each hit's next
# line, and the post-filter below reads the pairs: a following line that holds a twelve-digit id and no account key of its own
# is a finding AT THAT LINE's number, screened by the same PLACEHOLDERS test and printed in the same masked shape. A line that
# holds its own key is left to the single-line arms. The window covers the twelve-digit spelling only, not 4-4-4: a derived
# 12-hex id is all decimal 0.36% of the time, and requiring the key on the line above keeps that bound. A group separator
# ("--") that -A1 prints between non-adjacent hits is dropped from the path it precedes.
window_key='(?i)(?:\b[a-z0-9_]*accounts?(_?(ids?|numbers?))?\b[^0-9\n]{0,24}|(?<![a-z0-9_])"?AWS"?\s*:\s*\[?\s*)$'
set +e
git grep -I -z -n -P -A1 -e "$window_key" "${excludes[@]}" >"$tmp"
rc=$?
set -e
if [ "$rc" -gt 1 ]; then
  echo "scrub-check: git grep failed (exit $rc) on the account-id window pass" >&2
  exit 2
fi
key_ere='(^|[^[:alnum:]_])([[:alnum:]_]*accounts?(_?(ids?|numbers?))?([^[:alnum:]_]|$)|"?aws"?[[:space:]]*:[[:space:]]*\[?[[:space:]]*$)'
id_ere='(^|[^0-9])([0-9]{12})([^0-9]|$)'
prev_path=''
prev_line=0
prev_key=0
shopt -s nocasematch
while IFS= read -r -d '' path && IFS= read -r -d '' line && IFS= read -r text; do
  path=${path#--$'\n'}
  where="the account-id window pass at $path:$line"
  is_key=0
  if [[ $text =~ $key_ere ]]; then is_key=1; fi
  if [ "$prev_key" -eq 1 ] && [ "$is_key" -eq 0 ] && [ "$path" = "$prev_path" ] && [ "$line" -eq $((prev_line + 1)) ]; then
    # A line one of the single-line arms matches (an ARN, a region:id, an SQS URL, an encoded ARN) is that pass's finding or its
    # placeholder: reading it here again would print the same line twice.
    set +e
    grep -q -i -P -e "$account_shape" <<<"$text" 2>/dev/null
    src=$?
    set -e
    case $src in
      0) rest='' ;;
      1) rest=$text ;;
      *) tool_error "the account-id window filter" "$where" ;;
    esac
    while [[ $rest =~ $id_ere ]]; do
      digits=${BASH_REMATCH[2]}
      rest=${rest#*"$digits"}
      set +e
      grep -q -P -e "$PLACEHOLDERS" <<<"$digits" 2>/dev/null
      rc=$?
      set -e
      case $rc in
        0) continue ;;
        1) ;;
        *) tool_error "the account-id window filter" "$where" ;;
      esac
      printf '%s:%s:%s\n' "$path" "$line" "[account id ending ${digits: -4}]"
      account_found=1
      break
    done
  fi
  # Only a key line with no digit on it can open a window (the grep above selects those; a context line is re-read here).
  prev_key=0
  # The key's own name may hold a digit (ec2AccountId, s3_account_id); a digit anywhere else on the line (a list number, a count)
  # keeps it from opening a window.
  key_rest=$text
  if [[ $text =~ ([[:alnum:]_]*accounts?(_?(ids?|numbers?))?) ]]; then key_rest=${text/"${BASH_REMATCH[1]}"/}; fi
  if [ "$is_key" -eq 1 ] && [[ $key_rest != *[0-9]* ]]; then prev_key=1; fi
  prev_path=$path
  prev_line=$line
done <"$tmp"
shopt -u nocasematch
where=''
if [ "$account_found" -eq 1 ]; then
  echo "scrub-check: account id in context that is not a documentation placeholder ($PLACEHOLDERS)" >&2
  status=1
fi

# The binary census: the passes above read text only (`git grep -I`), so a tracked file git classes as binary, a UTF-16 text
# file included, is neither scanned nor otherwise reported. Name each one with its sha256, so a reader can see what was not
# read and tell a rewritten file from an unchanged one. A census, not a scan: nothing in these files is matched.
if [ "$binary_count" -gt 0 ]; then
  echo "scrub-check: skipped $binary_count tracked binary file(s), not scanned (git grep -I reads no file git classes as binary, which a UTF-16 text file is; recode such a file to UTF-8 or review it by hand; a run that finds nothing else exits 4, never 0)" >&2
  if command -v sha256sum >/dev/null 2>&1; then
    hasher=(sha256sum)
  elif command -v shasum >/dev/null 2>&1; then
    hasher=(shasum -a 256)
  else
    tool_error "the binary-file digest (neither sha256sum nor shasum is installed)"
  fi
  for path in "${binary_paths[@]}"; do
    set +e
    digest=$("${hasher[@]}" <"$path" 2>/dev/null)
    rc=$?
    set -e
    if [ "$rc" -eq 0 ]; then digest=${digest%% *}; else digest=unreadable; fi
    shown=$path
    if [ "$skipped" -eq 0 ]; then screen_match "$path"; fi   # a name that holds a project term prints by position
    echo "scrub-check: binary not scanned: $shown sha256 $digest" >&2
  done
fi

# A match (1) outranks a skip (3): both are red, and the match is the more useful report.
if [ "$status" -eq 0 ] && [ "$skipped" -eq 1 ]; then
  exit 3
fi
# Files that were not read cannot be called clean: exit 4, after a match (1) and a skipped project pass (3).
if [ "$status" -eq 0 ] && [ "$binary_count" -gt 0 ]; then
  echo "scrub-check: $binary_count tracked binary file(s) were not scanned (exit 4)" >&2
  exit 4
fi
exit "$status"

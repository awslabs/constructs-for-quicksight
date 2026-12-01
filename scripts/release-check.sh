#!/usr/bin/env bash
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

# release-check.sh: the open-sourcing gate, in two modes chosen by the arguments.
#   history scan   no package directory: the full-history scan of one branch and every ref of the repository
#                  (git log --all): the project terms, then the committed generic shapes (the host, address and account-id
#                  shapes of scripts/scrub-check.sh) over the history minus the generated
#                  packages/core/API.md and packages/cdk/API.md and test/fixtures/scrub, with each yarn.lock read with its checksum tokens removed (for the generic
#                  terms; the whole diff for the account-id shape; the rest of this file below the
#                  artifact block);
#   artifact check one package directory: `yarn pacmak` produced every artifact jsii-pacmak is configured to
#                  produce, and dist/SHA256SUMS is written over them (the artifact block just below the option loop).
# The option loop collects every positional argument into the `positional` array (its non-dash `*)` branch);
# one positional selects the artifact check, none selects the history scan, and more than one is refused.
#
# Why a history scan: no CI job reads the private project-term list (CFQ_SCRUB_DENYLIST or
# scripts/scrub-denylist.local.txt), and scrub-check.sh reads the tracked tree only. A project term that
# reached the default branch and was removed again is in every clone's history, and `git log -p` is
# where it shows. The development repository keeps its full history and that history is not what gets published:
# the public delivery is one squashed commit, so run on the branch you will push (RELEASE.md, "Publishing the
# history"); the scan also reads every other ref of the repository (branches, tags, remote-tracking refs, notes, stash),
# so an unpushed ref with a term fails it too, and `git push --mirror` publishes nothing the scan did not read.
# Residual: reflogs sit outside refs/, no push mode (--mirror included) sends them, and the scan does not read them.
#
# Usage: scripts/release-check.sh [--project-terms FILE] [--branch NAME]     (history scan)
#        FILE defaults to CFQ_SCRUB_DENYLIST, then scripts/scrub-denylist.local.txt; NAME to main.
#        scripts/release-check.sh <package-dir>                              (artifact check)
#        <package-dir> is a jsii package (packages/core), resolved against the directory the command runs in. The
#        artifact check uses neither option and refuses them (exit 2); the history scan takes no directory.
# Exit, artifact check: 0 every expected artifact is present and dist/SHA256SUMS is written; 1 the first missing
#        artifact, in the order js, python wheel, python sdist, jar, pom, nupkg, go.mod (named), or a Python
#        artifact that is not exactly one file; 2 not a package directory, not a jsii package with the target fields
#        the check reads (the message names the field), more than one directory, an option the check does not use,
#        or neither sha256sum nor shasum installed.
# Exit, history scan: 0 no term occurs in the history; 1 at least one does (stderr names the term's
#        1-based line in its list and the number of history lines, never the term or the text; a generic shape
#        is named by its line in scripts/scrub-denylist.txt, an account id by a count);
#        2 no project-term source, a missing file or branch, a missing or unreadable scripts/scrub-denylist.txt,
#        a shallow clone (the scan would read part of the
#        history), a history that cannot be read, a list
#        with no term in it, a list that holds a NUL byte (UTF-16) or is not valid UTF-8 on any line
#        (named by line number, never by its bytes; the UTF-8 byte order mark on line 1 is valid and
#        stripped, and anywhere else, a later line or the middle of a line, it is refused), a term with
#        a byte escape (\x80-\xFF, \200-\777, or \x{...} or \o{...} above 7F, after an even number of
#        backslashes) when the list runs under a UTF-8 locale (PCRE
#        reads it as a code point there; write the character itself), a list with a non-ASCII TERM line (not a
#        comment, the `# sample:` directive or an allow line) on a host with no UTF-8 locale (the
#        term greps run under the first of C.UTF-8, C.utf8, the UTF-8 charmap LC_ALL, LC_CTYPE or LANG
#        names, and the entries of `locale -a` ending in .UTF-8 or .utf8 that folds case, so an accented
#        capital matches its lower-case form; a list whose term
#        lines are all ASCII runs under LC_ALL=C), or a grep failure or a grep without PCRE. This gate runs once,
#        by hand, before open-sourcing, so it never skips: a missing source is exit 2, not 3.
#        4 nothing matched, but the history holds binary diff hunks that no pass can read (each is listed on stderr with its path and
#        sha256; a reviewed "<sha256>  <path>" line in scripts/release-binary-allowlist.txt or CFQ_RELEASE_BINARY_ALLOWLIST clears it);
#        a match (1) outranks it. The history text is `git log -p --cc --format=fuller --no-mailmap` over the branch,
#        every other ref of the repository, so the author AND the committer identity of every commit is scanned. The object ids
#        of its commit, Merge and index lines are blanked before the project-term pass reads it (ID_BLANK_SED): an id is hex and
#        no text, and a short term would match one by chance.
set -euo pipefail

branch=main
terms=''
branch_given=0
terms_given=0
positional=()
while [ $# -gt 0 ]; do
  case $1 in
    --project-terms)
      [ $# -ge 2 ] || { echo "release-check: --project-terms needs a file" >&2; exit 2; }
      terms=$2
      terms_given=1
      shift 2
      ;;
    --branch)
      [ $# -ge 2 ] || { echo "release-check: --branch needs a name" >&2; exit 2; }
      branch=$2
      branch_given=1
      shift 2
      ;;
    -*)
      echo "release-check: unknown option $1" >&2
      echo "usage: scripts/release-check.sh [--project-terms FILE] [--branch NAME] | scripts/release-check.sh <package-dir>" >&2
      exit 2
      ;;
    *)
      # A positional is collected, never refused here: the artifact arm reads `positional` after
      # this loop, so the loop is the same with or without that arm.
      positional+=("$1")
      shift
      ;;
  esac
done
# Artifact check, `release-check.sh <package-dir>`, run after `yarn pacmak`. It runs before everything the history scan
# needs (the PCRE grep probe, the repository root), because it needs none of it. It asserts that these files exist
# under <package-dir>/dist, in this order, and writes dist/SHA256SUMS over exactly them:
#   js/<name>@<version>.jsii.tgz; python/<normalized distName>-*-py3-none-any.whl and python/<normalized distName>-*.tar.gz
#   (exactly one match each: the version in the file name is PEP 440 normalized by jsii-pacmak, so the name is matched, not
#   rebuilt, and a stale file of another version makes two matches and fails); java/<group path>/<artifact>/<version>/
#   <artifact>-<version>.jar and .pom; dotnet/<packageId>.<version>.nupkg; go/<packageName>/go.mod. For every
#   bundledDependencies entry of package.json it also reads the js tarball's file list and requires
#   package/node_modules/<entry>/package.json in it, the entry point that package.json's `main` names, and, for a
#   bundled package that declares a `vendor` script or ships assets/vendor-manifest.json, that manifest and every file it
#   (read from the tarball itself) lists under assets/vendor, each with the sha256 the manifest gives. The first missing
#   or differing member is named.
# It does NOT check the Java -sources.jar and -javadoc.jar, the .NET .snupkg, or any Go source file besides go.mod.
# Names derive from package.json ("name", "version" and "jsii.targets"), so a target added or renamed in .projenrc.ts
# changes the expectation. A stale dist/SHA256SUMS is removed first, so a failing run leaves no sums beside an
# incomplete dist, and the new file is written to a temporary name and moved into place only when the hash command
# succeeded. Exit codes are in the header.
if [ "${#positional[@]}" -gt 1 ]; then
  echo "release-check: one package directory at a time (got ${positional[*]})" >&2
  exit 2
fi
if [ "${#positional[@]}" -eq 1 ]; then
  if [ "$branch_given" -eq 1 ] || [ "$terms_given" -eq 1 ]; then
    echo "release-check: --branch and --project-terms belong to the history scan; a package directory selects the artifact check, which uses neither" >&2
    exit 2
  fi
  pkg=${positional[0]}
  if [ ! -d "$pkg" ] || [ ! -f "$pkg/package.json" ]; then
    echo "release-check: $pkg is not a package directory (no package.json)" >&2
    exit 2
  fi
  pkg=$(cd "$pkg" && pwd -P)   # resolved against the directory the command runs in, before any cd
  cd "$pkg"
  # One value per field, joined by the unit separator (a name may hold a space; an empty field is refused below).
  if ! fields=$(node -e '
    let p;
    try { p = require("./package.json"); } catch (e) { console.error("package.json cannot be read: " + e.message.split("\n")[0]); process.exit(3); }
    const need = (v, what) => {
      if (typeof v !== "string" || v === "") { console.error("no " + what); process.exit(3); }
      return v;
    };
    const t = (p.jsii && p.jsii.targets) || {};
    const at = (o, path) => path.split(".").reduce((x, k) => (x === undefined || x === null ? undefined : x[k]), o);
    process.stdout.write([
      need(p.name, "name").replace(/^@[^/]+\//, ""),
      need(p.version, "version"),
      need(at(t, "python.distName"), "jsii.targets.python.distName"),
      need(at(t, "java.maven.groupId"), "jsii.targets.java.maven.groupId"),
      need(at(t, "java.maven.artifactId"), "jsii.targets.java.maven.artifactId"),
      need(at(t, "dotnet.packageId"), "jsii.targets.dotnet.packageId"),
      need(at(t, "go.packageName"), "jsii.targets.go.packageName"),
      (p.bundledDependencies || p.bundleDependencies || []).join(","),
    ].join("\x1f"));' 2>&1); then
    echo "release-check: $pkg/package.json is not a jsii package this check can read ($fields)" >&2
    exit 2
  fi
  IFS=$'\x1f' read -r name version py_dist mvn_group mvn_artifact nuget_id go_pkg bundled <<<"$fields"
  if command -v sha256sum >/dev/null 2>&1; then
    hasher=(sha256sum)
  elif command -v shasum >/dev/null 2>&1; then
    hasher=(shasum -a 256)
  else
    echo "release-check: neither sha256sum nor shasum is installed" >&2
    exit 2
  fi
  # PEP 503 / PEP 625 normalization of the distribution name: lower case, runs of - _ . become one _.
  py_name=$(printf '%s' "$py_dist" | tr 'A-Z.-' 'a-z__' | tr -s '_')
  mkdir -p dist
  rm -f "dist/SHA256SUMS"
  expected=()
  missing() { echo "release-check: missing $1" >&2; exit 1; }
  add() { [ -f "dist/$1" ] || missing "dist/$1"; expected+=("$1"); }
  add_one() {   # $1 directory under dist/, $2 glob: exactly one file must match
    local f
    local -a hits=()
    for f in "dist/$1"/$2; do [ -f "$f" ] && hits+=("${f#dist/}"); done
    [ "${#hits[@]}" -ge 1 ] || missing "dist/$1/$2"
    [ "${#hits[@]}" -eq 1 ] || { echo "release-check: expected exactly one dist/$1/$2, found ${#hits[@]}: ${hits[*]}" >&2; exit 1; }
    expected+=("${hits[0]}")
  }
  add "js/${name}@${version}.jsii.tgz"
  # Every bundled dependency of package.json must sit inside the tarball under package/node_modules/<name>/. `npm pack`
  # (which jsii-pacmak runs) bundles only what is in the package's own node_modules, and under yarn 1 a workspace package
  # is hoisted to the root as a symlink unless the root package.json lists it in `nohoist`; without the file in the
  # tarball, every language target fails when the bundled code is first required.
  # A package.json alone proves nothing about the bundled code: the entry point its `main` names must be in the tarball, and
  # a bundled package that declares a `vendor` script must carry assets/vendor-manifest.json and every file that manifest
  # lists (the vendor step writes them into a directory git ignores, so a pack made before the step ships a package that
  # throws when it first stages its assets). The first missing member is named.
  if [ -n "$bundled" ]; then
    tgz="dist/js/${name}@${version}.jsii.tgz"
    listing=$(tar -tzf "$tgz" 2>/dev/null) || {
      echo "release-check: $tgz cannot be listed (not a gzip tar archive)" >&2
      exit 1
    }
    listed() { case $'\n'"$listing"$'\n' in *$'\n'"$1"$'\n'*) return 0 ;; *) return 1 ;; esac; }
    for dep in ${bundled//,/ }; do
      base="package/node_modules/${dep}"
      if ! listed "${base}/package.json"; then
        echo "release-check: $tgz does not bundle ${dep} (no ${base}/package.json); list it in the root package.json workspaces nohoist as <package>/${dep}" >&2
        exit 1
      fi
      # Line 1: whether a vendor script is declared (1 or 0). Line 2: the entry point, `main` as npm reads it (index.js when absent).
      if ! entry=$(tar -xzOf "$tgz" "${base}/package.json" 2>/dev/null | node -e '
        let p;
        try { p = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch (e) { process.exit(3); }
        const main = (typeof p.main === "string" && p.main !== "" ? p.main : "index.js").replace(/^\.\//, "");
        const vendor = p.scripts && typeof p.scripts.vendor === "string" ? 1 : 0;
        process.stdout.write(vendor + "\n" + main + "\n");'); then
        echo "release-check: ${base}/package.json in $tgz cannot be read as JSON" >&2
        exit 1
      fi
      { read -r has_vendor; read -r main; } <<<"$entry"
      # The files node loads for a `main` written without its extension, then the file itself.
      found=0
      for candidate in "$main" "${main}.js" "${main}.json" "${main%/}/index.js"; do
        if listed "${base}/${candidate}"; then found=1; break; fi
      done
      if [ "$found" -ne 1 ]; then
        echo "release-check: $tgz does not contain ${base}/${main} (the entry point of ${dep}); run its vendor and build steps before yarn pacmak" >&2
        exit 1
      fi
      # The committed manifest in the tarball is a trigger of its own: a package whose vendor script was renamed still ships
      # the manifest, and keying the check on the script alone would let a tarball without the vendored files pass.
      if [ "$has_vendor" = 1 ] || listed "${base}/assets/vendor-manifest.json"; then
        if ! listed "${base}/assets/vendor-manifest.json"; then
          echo "release-check: $tgz does not contain ${base}/assets/vendor-manifest.json (the vendor manifest of ${dep}); run its vendor script before yarn pacmak" >&2
          exit 1
        fi
        if ! vendored=$(tar -xzOf "$tgz" "${base}/assets/vendor-manifest.json" 2>/dev/null | node -e '
          let m;
          try { m = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch (e) { process.exit(3); }
          const files = m && typeof m === "object" && m.files && typeof m.files === "object" ? Object.entries(m.files) : [];
          if (files.length === 0 || files.some(([, sum]) => typeof sum !== "string" || !/^[0-9a-f]{64}$/.test(sum))) process.exit(3);
          process.stdout.write(files.map(([rel, sum]) => sum + " " + rel).join("\n") + "\n");'); then
          echo "release-check: ${base}/assets/vendor-manifest.json in $tgz is not JSON, lists no files, or lists a file without a sha256" >&2
          exit 1
        fi
        while IFS=' ' read -r want rel; do
          if ! listed "${base}/assets/vendor/${rel}"; then
            echo "release-check: $tgz does not contain ${base}/assets/vendor/${rel} (listed in the vendor manifest of ${dep}); run its vendor script before yarn pacmak" >&2
            exit 1
          fi
          got=$(tar -xzOf "$tgz" "${base}/assets/vendor/${rel}" 2>/dev/null | "${hasher[@]}")
          got=${got%% *}
          if [ "$got" != "$want" ]; then
            echo "release-check: ${base}/assets/vendor/${rel} in $tgz has sha256 ${got}, not the ${want} its vendor manifest lists (${dep}); run its vendor script before yarn pacmak" >&2
            exit 1
          fi
        done <<<"$vendored"
        # A package that ships third-party files ships the notice that credits them: THIRD-PARTY-LICENSES at the package
        # root, naming every vendored file (the path the manifest lists, under assets/vendor).
        if ! listed "${base}/THIRD-PARTY-LICENSES"; then
          echo "release-check: $tgz does not contain ${base}/THIRD-PARTY-LICENSES (the notice for the vendored files of ${dep}); add it to the package files" >&2
          exit 1
        fi
        notice=$(tar -xzOf "$tgz" "${base}/THIRD-PARTY-LICENSES" 2>/dev/null) || {
          echo "release-check: ${base}/THIRD-PARTY-LICENSES in $tgz cannot be read" >&2
          exit 1
        }
        # The notice names a file as a whole trimmed line: the path itself or a path that ends in /<path> (d3.min.js is
        # not named by d3.min.js.map, old-d3.min.js or a sentence that mentions it). packages/widgets/tests/vendor.test.ts
        # applies the same rule.
        notice_lines=$(printf '%s\n' "$notice" | tr -d '\r')
        while IFS=' ' read -r _ rel; do
          named=0
          while read -r line; do
            case $line in
              "$rel" | */"$rel") named=1; break ;;
            esac
          done <<<"$notice_lines"
          if [ "$named" -ne 1 ]; then
            echo "release-check: ${base}/THIRD-PARTY-LICENSES in $tgz does not name the vendored file ${rel} of ${dep}" >&2
            exit 1
          fi
        done <<<"$vendored"
      fi
    done
  fi
  add_one python "${py_name}-*-py3-none-any.whl"
  add_one python "${py_name}-*.tar.gz"
  add "java/${mvn_group//.//}/${mvn_artifact}/${version}/${mvn_artifact}-${version}.jar"
  add "java/${mvn_group//.//}/${mvn_artifact}/${version}/${mvn_artifact}-${version}.pom"
  add "dotnet/${nuget_id}.${version}.nupkg"
  add "go/${go_pkg}/go.mod"
  sums="dist/.SHA256SUMS.$$"
  if ! (cd dist && "${hasher[@]}" "${expected[@]}") > "$sums"; then
    rm -f "${sums:?}"
    echo "release-check: the hash command failed; no SHA256SUMS written" >&2
    exit 2
  fi
  mv "$sums" "dist/SHA256SUMS"
  echo "release-check: ${#expected[@]} artifacts present under $pkg/dist; SHA256SUMS written"
  exit 0
fi

# Preflight: the terms are PCRE and a grep that cannot run them exits 2, which
# must not read as "no match". Both are probed: the generic pass removes an allowed token from a hit line with
# `sed -E .../I` (the copied survives() below), and a BSD sed that cannot run /I exits 2 at the first history line that
# pairs a generic-term hit with an allowed host, which would otherwise stop the scan with no word about sed. The
# project-term pass never calls sed. The artifact check above needs neither and runs before this.
if ! printf 'a\n' | grep -qP 'a' 2>/dev/null; then
  echo "release-check: PCRE grep unavailable" >&2
  exit 2
fi
if ! printf 'a\n' | sed -E 's/A/b/I' >/dev/null 2>&1; then
  echo "release-check: sed /I unavailable (the allowed-token removal needs GNU sed or a sed with the I flag)" >&2
  exit 2
fi

root=$(git rev-parse --show-toplevel)
cd "$root"

if [ -z "$terms" ]; then
  if [ -n "${CFQ_SCRUB_DENYLIST:-}" ]; then
    terms=$CFQ_SCRUB_DENYLIST
  elif [ -f scripts/scrub-denylist.local.txt ]; then
    terms=scripts/scrub-denylist.local.txt
  else
    echo "release-check: no project-term source (CFQ_SCRUB_DENYLIST is unset and scripts/scrub-denylist.local.txt is absent); the history scan cannot run" >&2
    exit 2
  fi
fi
if [ ! -f "$terms" ]; then
  echo "release-check: $terms is missing" >&2
  exit 2
fi
# A UTF-16 list (PowerShell `>` and Out-File write one) holds a NUL after every character, which `read` drops
# without a word and which leaves `\xFF\xFE` on line 1: a comment on line 1 would count as a scanned term and
# the others compile as garbage bytes, in a way that depends on the locale (fail-open). Refuse it up front,
# under the C locale so the answer does not.
set +e
LC_ALL=C grep -q -a -P '\x00' -- "$terms" 2>/dev/null
nul_rc=$?
set -e
case $nul_rc in
  0)
    echo "release-check: the list holds a NUL byte (a UTF-16 file?); save it as UTF-8 or ASCII" >&2
    exit 2
    ;;
  1) ;;
  *) echo "release-check: the NUL-byte test of the list failed (the check could not run)" >&2; exit 2 ;;
esac
# The whole list must be valid UTF-8, any line, not only the first: a byte sequence that is not (a
# Latin-1 or Windows-1252 save) compiles as raw bytes under the C locale and matches nothing (fail-open), and a
# first-byte probe both refused a valid list that starts with a non-ASCII letter and missed a bad byte on a later line.
# One oracle decides, the grep -P line pattern (grep -P is already a preflight requirement), and it names
# the first invalid line (never its bytes). The UTF-8 byte order mark is valid UTF-8 and is stripped in the read loop below.
utf8_line='(?:[\x00-\x7F]|[\xC2-\xDF][\x80-\xBF]|\xE0[\xA0-\xBF][\x80-\xBF]|[\xE1-\xEC\xEE\xEF][\x80-\xBF]{2}|\xED[\x80-\x9F][\x80-\xBF]|\xF0[\x90-\xBF][\x80-\xBF]{2}|[\xF1-\xF3][\x80-\xBF]{3}|\xF4[\x80-\x8F][\x80-\xBF]{2})*'
set +e
bad=$(LC_ALL=C grep -a -n -m1 -v -x -P "$utf8_line" -- "$terms" 2>/dev/null)
utf8_rc=$?
set -e
case $utf8_rc in
  0)
    echo "release-check: line ${bad%%:*} of the list is not valid UTF-8 (a Latin-1, Windows-1252 or other encoding?); save it as UTF-8 or ASCII" >&2
    exit 2
    ;;
  1) ;;
  *) echo "release-check: the UTF-8 test of the list failed (the check could not run)" >&2; exit 2 ;;
esac
# A byte order mark is accepted as the first three bytes of the file and nowhere else. One at the start of a later line (a list
# made by concatenating files carries one per file) turns a comment into a counted term or a term into one that matches nothing,
# and one in the MIDDLE of a line (the first file lacked a final newline, so the second file's mark joins its last line:
# `termA<mark>termB`) makes two terms one (fail-open). -n -b -o prints line:byte-offset:mark for
# every occurrence, never the line.
set +e
boms=$(LC_ALL=C grep -a -n -b -o -P '\xEF\xBB\xBF' -- "$terms" 2>/dev/null)
bom_rc=$?
set -e
case $bom_rc in
  0 | 1) ;;
  *) echo "release-check: the byte-order-mark test of the list failed (the check could not run)" >&2; exit 2 ;;
esac
while IFS=: read -r bom_line bom_off _; do
  if [ -n "$bom_line" ] && ! { [ "$bom_line" -eq 1 ] && [ "$bom_off" -eq 0 ]; }; then
    echo "release-check: line $bom_line of the list holds a UTF-8 byte order mark that is not the first three bytes of the file (a list made by concatenating files carries one per file); remove it" >&2
    exit 2
  fi
done <<<"$boms"
# Read the terms. The reads run under LC_ALL=C so that a byte is a character; the ambient charmap is kept for the
# UTF-8 locale choice below, as its third candidate, after C.UTF-8 and C.utf8 and before the `locale -a` entries.
# The term greps set their own LC_ALL.
ambient_charmap=${LC_ALL:-${LC_CTYPE:-${LANG:-}}}
export LC_ALL=C
term_texts=()
term_nums=()
nonascii_line=''
n=0
while IFS= read -r line || [ -n "$line" ]; do
  n=$((n + 1))
  line=${line%$'\r'}   # a list saved with CRLF endings: a kept \r would never match (fail-open)
  # A UTF-8 byte order mark on line 1 would turn a comment into a term that matches nothing and counts
  # as scanned, or make a first-line term fail open.
  if [ "$n" -eq 1 ]; then line=${line#$'\xEF\xBB\xBF'}; fi
  case $line in
    '' | '#'* | '!'*) continue ;;
  esac
  # Is this TERM line non-ASCII? Only a term line counts: a comment, the `# sample:` directive and an allow line, skipped above,
  # may hold UTF-8 on a host with no UTF-8 locale. The test runs AFTER the line-1 mark was stripped and under LC_ALL=C, where a
  # bracket range is a byte range; so a mark on any later line is itself a non-ASCII byte, and the test stays sound if the
  # late-mark refusal above ever moves or goes. A `case`, not a grep: bash 3.2 safe, no exit-2 branch.
  case $line in
    *[$'\x80'-$'\xff']*)
      if [ -z "$nonascii_line" ]; then nonascii_line=$n; fi
      ;;
  esac
  term_texts+=("$line")
  term_nums+=("$n")
done <"$terms"
# The locale of the term greps: C for a list whose term lines are all ASCII; for a list
# with a non-ASCII term line, a UTF-8 locale, or a refusal when there is none (a non-ASCII term would then run in byte mode, where
# an accented capital never matches its lower-case form: fail-open). One candidate order for every host, whether or not a `locale`
# command exists: C.UTF-8, C.utf8 (glibc spells it C.utf8, others C.UTF-8; both are tried whatever `locale -a` lists, so a slim
# image with GNU grep and no `locale` binary is usable), then the ambient charmap LC_ALL, LC_CTYPE or LANG names (the first
# non-empty of the three, as the C library reads them) when it ends in .UTF-8 or .utf8, then every `locale -a` entry ending in
# .UTF-8 or .utf8 (macOS lists en_US.UTF-8 and no C.UTF-8) when the command exists and exits 0 (a non-zero exit contributes
# nothing). A name is tried once; the FIRST that passes the probe wins; none is the refusal.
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
    echo "release-check: non-ASCII terms need a UTF-8 locale on this host (line $nonascii_line of the list holds a non-ASCII byte in a term, and $no_locale_why)" >&2
    exit 2
  fi
  term_locale=$utf8_locale
fi

# Under a UTF-8 locale PCRE reads \xHH as a CODE POINT, not a byte, so a term spelled with a byte escape (\xC3\xA9 for an accented
# letter) stops matching the moment the list runs under UTF-8 and the count silently drops to 0. Refuse it by
# line; an ASCII list keeps its byte escapes. The octal forms are code points there too. Matches \x80-\xFF
# in the two-digit form and \x{...} above 7F (leading zeros allowed), in either hex case; \200-\777 (three octal digits, a leading 2
# to 7: \400-\777 is never a byte, PCRE reads it as U+0100 and up in UTF mode, like \x{100} and \o{400}); and
# \o{...} whose octal value is 200 or more (four digits after leading zeros, or three starting 2 to 7). \101-\177 and \o{41} are
# ASCII and pass. The escape counts only after an EVEN number of backslashes (`(^|[^\\])(\\\\)*\\`): `\\xC3` is a literal
# backslash then xC3.
BYTE_ESCAPE='(^|[^\\])(\\\\)*\\(x([89A-Fa-f][0-9A-Fa-f]|\{0*([1-9A-Fa-f][0-9A-Fa-f]{2,}|[89A-Fa-f][0-9A-Fa-f])\})|[2-7][0-7][0-7]|o\{0*([1-7][0-7]{3,}|[2-7][0-7]{2})\})'
if [ "$term_locale" != C ]; then
  i=0
  while [ "$i" -lt "${#term_texts[@]}" ]; do
    if [[ ${term_texts[$i]} =~ $BYTE_ESCAPE ]]; then
      echo "release-check: line ${term_nums[$i]} of the list carries a byte escape (\\x80-\\xFF, \\200-\\777, or \\x{...} or \\o{...} above 7F); under a UTF-8 locale write the character itself, not its bytes" >&2
      exit 2
    fi
    i=$((i + 1))
  done
fi
# The generic half of the scan: the committed shapes of scripts/scrub-denylist.txt, its allow lines and the account-id shape
# of scripts/scrub-check.sh, run over the history. scrub-check.sh reads the tracked tree only, so a host or an account id that
# reached an older commit and was removed again is in every clone's history and nowhere else this gate looks. The five constants
# below are copies of scrub-check.sh's (test/release-check.test.ts compares them byte for byte). The committed list is ASCII, is
# required (a gate that cannot read it cannot run: exit 2, never a skip) and is read under the C locale.
HOST_TOKEN='[a-z0-9-]+(\.[a-z0-9-]+){2,}'
EMAIL_TOKEN='[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'
QUOTED_EMAIL='"[^"[:space:]@]{1,64}"@[a-z0-9.-]+\.[a-z]{2,}'
TOKEN_EXTRACT="(?<![a-z0-9_%+-])(?<![a-z0-9-]\\.)(?:$QUOTED_EMAIL|$EMAIL_TOKEN|$HOST_TOKEN)(?![a-z0-9-])(?!\\.[a-z0-9-])"
PLACEHOLDERS='000000000000|111111111111|111122223333|123456789012|444455556666|777788889999'
account_shape='arn:[^:]*:[^:]*:[^:]*:\d{12}:|(?i)\b[a-z0-9_]*accounts?(_?(ids?|numbers?))?\b[^0-9\n]{0,24}\d{12}\b|(?i)\b[a-z0-9_]*accounts?(_?(ids?|numbers?))?\b[^0-9\n]{0,24}\d{4}-\d{4}-\d{4}(?![\d-])|\b[a-z]{2}(?:-[a-z]+)+-\d:\d{12}\b|\b\d{12}\.[a-z0-9-]+(?:\.[a-z0-9-]+)*\.amazonaws\.com\b|(?<![a-z0-9_])"?AWS"?\s*:\s*\[?\s*"?\d{12}\b|\bsqs\.[a-z0-9-]+\.amazonaws\.com/\d{12}\b|arn%3[Aa](?:[^%\s]|%[0-9A-Fa-f]{2}){0,80}?%3[Aa]\d{12}%3[Aa]'
# Copies of scrub-check.sh's lockfile reduction and two-line window constants (pinned equal by the same test): LOCK_REDUCE_SED
# strips the checksum tokens, the leading field word and the URL schemes from a lockfile line; window_key finds a key line with no
# id after it, key_ere and id_ere are the bash-side re-reads of a window pair.
LOCK_REDUCE_SED='s/(integrity|checksum):?[[:space:]]+[^[:space:]]+//g;s/(^|[[:space:]"])sha[0-9]+-[A-Za-z0-9+\/=]+/\1/g;s/#[0-9a-fA-F]{32,}//g;s/(commit|hash)=[0-9a-fA-F]{32,}//g;s/^[-+ ]{0,2}[[:space:]]*(resolved|registry|version|resolution|languageName|linkType|dependencies|optionalDependencies|peerDependencies|dependenciesMeta|bin|conditions|checksum|integrity)(:[[:space:]]*|[[:space:]]+)//;s/[A-Za-z][A-Za-z0-9+.-]*:\/\///g'
# The object ids of the commit lines, the Merge lines and the index lines of `git log -p`, taken out of the text that the project-term
# pass reads. An id is hex and no text, and a term of four hex letters with no word boundary (a plain word spelled with the letters a
# to f) is found in one by chance: a 40-digit id has 37 places for four letters, each one in 65,536, so about one id in 1,771 holds
# the term, and the result of a run would depend on the second that a commit was made. The rest of the line stays (the refs that
# decorate a commit line, the mode of an index line). The generic shapes (a host with its dots, an address with its at sign) and the
# account-id shapes (a key word beside twelve digits) cannot match an id, so the text of those passes stays whole, and the
# binary-hunk list reads the index lines of the whole text.
ID_BLANK_SED='s/^(commit )[0-9a-f]{40,64}/\1/;s/^(Merge:)( [0-9a-f]+)+/\1/;s/^(index )[0-9a-f]+(,[0-9a-f]+)*\.\.[0-9a-f]+/\1/'
window_key='(?i)(?:\b[a-z0-9_]*accounts?(_?(ids?|numbers?))?\b[^0-9\n]{0,24}|(?<![a-z0-9_])"?AWS"?\s*:\s*\[?\s*)$'
key_ere='(^|[^[:alnum:]_])([[:alnum:]_]*accounts?(_?(ids?|numbers?))?([^[:alnum:]_]|$)|"?aws"?[[:space:]]*:[[:space:]]*\[?[[:space:]]*$)'
id_ere='(^|[^0-9])([0-9]{12})([^0-9]|$)'
generic_list=scripts/scrub-denylist.txt
if [ ! -f "$generic_list" ]; then
  echo "release-check: $generic_list is missing (the committed generic shapes); the history scan cannot run" >&2
  exit 2
fi
set +e
LC_ALL=C grep -q -a -P '[^\x01-\x7F]' -- "$generic_list" 2>/dev/null
generic_rc=$?
set -e
case $generic_rc in
  0)
    echo "release-check: $generic_list holds a NUL or non-ASCII byte; the committed generic list is ASCII" >&2
    exit 2
    ;;
  1) ;;
  *) echo "release-check: the byte test of $generic_list failed (the check could not run)" >&2; exit 2 ;;
esac
generic_terms=()
generic_nums=()
allow_patterns=()
gn=0
while IFS= read -r gline || [ -n "$gline" ]; do
  gn=$((gn + 1))
  gline=${gline%$'\r'}
  case $gline in
    '' | '#'*) continue ;;
    '!'*)
      allow_patterns+=("${gline#!}")
      continue
      ;;
  esac
  generic_terms+=("$gline")
  generic_nums+=("$gn")
done <"$generic_list"
if [ "${#generic_terms[@]}" -eq 0 ]; then
  echo "release-check: $generic_list holds no generic term (only comments and allow lines); scanning nothing is not a pass" >&2
  exit 2
fi
# Every term and allow pattern is compiled once, silently, so a bad line is named by its number and never reaches the scan.
gi=0
while [ "$gi" -lt "${#generic_terms[@]}" ]; do
  set +e
  printf '' | grep -P -e "${generic_terms[$gi]}" >/dev/null 2>&1
  generic_rc=$?
  set -e
  if [ "$generic_rc" -gt 1 ]; then
    echo "release-check: generic term ${generic_nums[$gi]} of $generic_list is not a valid pattern" >&2
    exit 2
  fi
  gi=$((gi + 1))
done
allow_alternation=''
if [ "${#allow_patterns[@]}" -gt 0 ]; then
  gi=0
  while [ "$gi" -lt "${#allow_patterns[@]}" ]; do
    set +e
    printf '' | grep -P -e "^(?:${allow_patterns[$gi]})$" >/dev/null 2>&1
    generic_rc=$?
    set -e
    if [ "$generic_rc" -gt 1 ]; then
      echo "release-check: an allow pattern of $generic_list is not a valid pattern" >&2
      exit 2
    fi
    gi=$((gi + 1))
  done
  allow_alternation=$(IFS='|'; printf '%s' "${allow_patterns[*]}")
fi
# A hit survives when its line still matches the term once every allowed token is removed (scrub-check.sh's survives(),
# for a generic term under the C locale). The allowed-token removal calls sed; the project-term pass never does.
survived_text=''
survives() {
  local pattern=$1 text=$2 token esc rc tokens
  if [ -n "$allow_alternation" ]; then
    set +e
    tokens=$(LC_ALL=C grep -a -o -i -P -e "$TOKEN_EXTRACT" <<<"$text")
    rc=$?
    set -e
    [ "$rc" -le 1 ] || { echo "release-check: the token extraction failed (the check could not run)" >&2; exit 2; }
    while IFS= read -r token; do
      [ -n "$token" ] || continue
      set +e
      LC_ALL=C grep -a -q -i -P -e "^(?:${allow_alternation})$" <<<"$token" 2>/dev/null
      rc=$?
      set -e
      case $rc in
        0) ;;
        1) continue ;;
        *) echo "release-check: the allow-pattern test failed (the check could not run)" >&2; exit 2 ;;
      esac
      esc=${token//./\\.}
      esc=${esc//+/\\+}
      text=$(sed -E "s/(^|[^a-z0-9._%+-]|[^a-z0-9-]\\.)${esc}(\\.?([^a-z0-9.-]|$))/\\1 \\2/Ig" <<<"$text") ||
        { echo "release-check: the allowed-token removal failed (the check could not run)" >&2; exit 2; }
    done <<<"$tokens"
  fi
  survived_text=$text
  set +e
  LC_ALL=C grep -a -q -i -P -e "$pattern" <<<"$text" 2>/dev/null
  rc=$?
  set -e
  case $rc in
    0) return 0 ;;
    1) return 1 ;;
    *) echo "release-check: the term test failed (the check could not run)" >&2; exit 2 ;;
  esac
}
# A shallow clone holds the last N commits only, so a term that reached an older commit is not in the history this scan reads
# (fail-open). A CI checkout is shallow by default; fetch the whole history first (git fetch --unshallow, or GIT_DEPTH 0).
shallow=$(git rev-parse --is-shallow-repository) || { echo "release-check: git could not tell whether this repository is shallow" >&2; exit 2; }
if [ "$shallow" != false ]; then
  echo "release-check: this repository is a shallow clone, so the history scan would read only part of the history; run git fetch --unshallow (or set GIT_DEPTH to 0 in CI) and run it again" >&2
  exit 2
fi
if ! git rev-parse --verify --quiet "$branch^{commit}" >/dev/null; then
  echo "release-check: branch $branch not found" >&2
  exit 2
fi

if ! commits=$(git rev-list --count "$branch" --all --); then
  echo "release-check: git rev-list failed on $branch" >&2
  exit 2
fi
echo "release-check: history scan over $commits commits reachable from $branch and every other ref of the repository (run it on the branch you will push)" >&2

# Every commit on the branch, patches and messages (the default log format keeps the messages, so a
# term in a commit message is found too; `--cc` adds the combined diff of each merge commit), read
# ONCE into a temporary file and searched once per term. Reading it in a pipeline per term let a failed
# `git log` (exit 128) pass as "no match" whenever grep found nothing, so the status is checked here.
# The count is of matching lines. The terms are PCRE, the one format of both lists, so grep -P here too.
history=$(mktemp)
logerr=$(mktemp)
ghistory=$(mktemp)
lock_history=$(mktemp)
lock_text=$(mktemp)
generic_scan=$(mktemp)
account_scan=$(mktemp)
project_scan=$(mktemp)
trap 'rm -f "${history:?}" "${logerr:?}" "${ghistory:?}" "${lock_history:?}" "${lock_text:?}" "${generic_scan:?}" "${account_scan:?}" "${project_scan:?}"' EXIT
# git log never receives a term, so its stderr and status are safe to keep and say why the history
# could not be read. The history is the branch and every other ref of the repository (branches, tags, remote-tracking
# refs, notes, stash, replace refs): a term that sits only on a ref a push would publish is in history a clone receives.
log_rc=0
git log -p --no-textconv --no-ext-diff --cc --format=fuller --no-mailmap "$branch" --all -- >"$history" 2>"$logerr" || log_rc=$?
if [ "$log_rc" -ne 0 ]; then
  echo "release-check: git log failed on $branch (exit $log_rc); the history was not read" >&2
  cat "$logerr" >&2
  exit 2
fi
# `git log -p` never prints an annotated tag's own message, so the tag objects are appended to the text both passes read.
# A lightweight tag has no message of its own and adds a ref line only.
tag_rc=0
git for-each-ref --format='%(refname) %(objecttype)%0aTagger: %(taggername) <%(taggeremail)>%0a%(contents)' refs/tags >>"$history" 2>>"$logerr" || tag_rc=$?
if [ "$tag_rc" -ne 0 ]; then
  echo "release-check: git for-each-ref failed on refs/tags (exit $tag_rc); the tag objects were not read" >&2
  cat "$logerr" >&2
  exit 2
fi
tags=0
while IFS= read -r tag_ref; do
  [ -z "$tag_ref" ] || tags=$((tags + 1))
done < <(git for-each-ref --format='%(refname)' refs/tags)
echo "release-check: $tags tag(s) under refs/tags scanned too (the commits they reach and every annotated tag's own message)" >&2
# --no-textconv and --no-ext-diff make both reads show the stored bytes: a diff driver set in a clone's config or attributes
# cannot rewrite the text that is scanned or turn a binary change into text.
# --format=fuller prints the author AND the committer identity of every commit and --no-mailmap shows the identities as
# recorded, so a .mailmap cannot hide an internal address. The generic pass carries a pathspec, and git then follows only
# one parent of a merge unless told otherwise, so a host added and removed on a merged side branch would never be walked;
# the full-history option walks every parent.
# The generic passes read the same history minus what scrub-check.sh never scans as free text: the yarn.lock files, the generated
# API pages, the planted fixtures and the committed list itself. The exclusions are spelled through an array. A lockfile's checksum
# fields are long base64 strings that match a term by chance, so a raw lockfile is not free text here; it is read below with the checksum tokens removed.
generic_args=(-p --no-textconv --no-ext-diff --cc --full-history --format=fuller --no-mailmap "$branch" --all -- . ':(exclude,glob)**/yarn.lock' ':(exclude)packages/core/API.md' ':(exclude)packages/cdk/API.md' ':(exclude)test/fixtures/scrub' ':(exclude)scripts/scrub-denylist.txt')
log_rc=0
git log "${generic_args[@]}" >"$ghistory" 2>"$logerr" || log_rc=$?
if [ "$log_rc" -ne 0 ]; then
  echo "release-check: git log failed on $branch (exit $log_rc); the history was not read" >&2
  cat "$logerr" >&2
  exit 2
fi
git for-each-ref --format='%(refname) %(objecttype)%0aTagger: %(taggername) <%(taggeremail)>%0a%(contents)' refs/tags >>"$ghistory" 2>>"$logerr" || tag_rc=$?
if [ "$tag_rc" -ne 0 ]; then
  echo "release-check: git for-each-ref failed on refs/tags (exit $tag_rc); the tag objects were not read" >&2
  cat "$logerr" >&2
  exit 2
fi
# The lockfile read. `lock_history` is the diff of every yarn.lock over the same history (no commit headers: they are in the passes
# above already). `lock_text` is that diff with LOCK_REDUCE_SED applied line by line: the checksum tokens (integrity and checksum
# values, `#` digest fragments, long hex runs), the leading field word and the URL schemes are removed, and the rest (names, hosts,
# paths, Berry resolutions) is free text for the generic term pass, which reads it beside the history. `lock_history` itself goes
# to the account-id pass.
lock_args=(--full-history -p --no-textconv --no-ext-diff --cc --format= --no-mailmap "$branch" --all -- ':(glob)**/yarn.lock' ':(exclude)test/fixtures/scrub')
log_rc=0
git log "${lock_args[@]}" >"$lock_history" 2>"$logerr" || log_rc=$?
if [ "$log_rc" -ne 0 ]; then
  echo "release-check: git log failed on the yarn.lock files of $branch (exit $log_rc); the lockfile history was not read" >&2
  cat "$logerr" >&2
  exit 2
fi
set +e
LC_ALL=C sed -E -e "$LOCK_REDUCE_SED" "$lock_history" >"$lock_text"
lock_rc=$?
set -e
if [ "$lock_rc" -ne 0 ]; then
  echo "release-check: the lockfile text could not be reduced (sed exit $lock_rc); the check could not run" >&2
  exit 2
fi
# The project-term pass reads the whole history except the lockfiles (API pages and fixtures included, unlike the generic pass),
# plus the same reduced lockfile text, so a short term cannot fail the release on a chance hit inside a checksum.
project_args=(--full-history -p --no-textconv --no-ext-diff --cc --format=fuller --no-mailmap "$branch" --all -- . ':(exclude,glob)**/yarn.lock')
log_rc=0
git log "${project_args[@]}" >"$project_scan" 2>"$logerr" || log_rc=$?
if [ "$log_rc" -ne 0 ]; then
  echo "release-check: git log failed on $branch (exit $log_rc); the history was not read" >&2
  cat "$logerr" >&2
  exit 2
fi
git for-each-ref --format='%(refname) %(objecttype)%0aTagger: %(taggername) <%(taggeremail)>%0a%(contents)' refs/tags >>"$project_scan" 2>>"$logerr" || tag_rc=$?
if [ "$tag_rc" -ne 0 ]; then
  echo "release-check: git for-each-ref failed on refs/tags (exit $tag_rc); the tag objects were not read" >&2
  cat "$logerr" >&2
  exit 2
fi
cat "$lock_text" >>"$project_scan" || { echo "release-check: the project scan text could not be assembled" >&2; exit 2; }
cat "$ghistory" "$lock_text" >"$generic_scan" || { echo "release-check: the generic scan text could not be assembled" >&2; exit 2; }
cat "$ghistory" "$lock_history" >"$account_scan" || { echo "release-check: the account-id scan text could not be assembled" >&2; exit 2; }
# The project-term pass reads its text with the object ids blanked (ID_BLANK_SED). The generic and the account-id passes and the
# binary-hunk list below read the text whole.
blank_ids() {
  local reduced rc
  reduced=$(mktemp) || { echo "release-check: a temporary file could not be made (the check could not run)" >&2; exit 2; }
  set +e
  LC_ALL=C sed -E -e "$ID_BLANK_SED" "$1" >"$reduced"
  rc=$?
  set -e
  if [ "$rc" -eq 0 ]; then
    cat "$reduced" >"$1"
    rc=$?
  fi
  rm -f "${reduced:?}"
  if [ "$rc" -ne 0 ]; then
    echo "release-check: the object ids could not be blanked in the history text (exit $rc); the check could not run" >&2
    exit 2
  fi
}
blank_ids "$project_scan"
# `git log -p` prints "Binary files a/x and b/x differ" (or "Binary files differ" in a combined merge diff) for a binary
# change, so those hunks are not scanned. They are read from the same filtered history the generic pass reads (a diff line
# of a text file starts with a space, + or -, never with this text). Each one is listed with its path and the sha256 of the
# blob it names, and a reviewed (sha256, path) pair in the allow list clears it. The allow list is
# $CFQ_RELEASE_BINARY_ALLOWLIST, else scripts/release-binary-allowlist.txt when that file exists: one "<sha256>  <path>" per
# line, blank lines and lines starting with # ignored.
binary_allow=()
allow_file=${CFQ_RELEASE_BINARY_ALLOWLIST:-}
if [ -z "$allow_file" ] && [ -f scripts/release-binary-allowlist.txt ]; then
  allow_file=scripts/release-binary-allowlist.txt
fi
if [ -n "$allow_file" ]; then
  if [ ! -f "$allow_file" ] || [ ! -r "$allow_file" ]; then
    echo "release-check: the binary allow list $allow_file cannot be read" >&2
    exit 2
  fi
  while IFS= read -r aline || [ -n "$aline" ]; do
    aline=${aline%"${aline##*[![:space:]]}"}
    case $aline in '' | '#'*) continue ;; esac
    binary_allow+=("$aline")
  done <"$allow_file"
fi
if command -v sha256sum >/dev/null 2>&1; then
  blob_hasher=(sha256sum)
elif command -v shasum >/dev/null 2>&1; then
  blob_hasher=(shasum -a 256)
else
  echo "release-check: neither sha256sum nor shasum is installed (the binary hunks cannot be hashed)" >&2
  exit 2
fi
bin_list=$(mktemp)
trap 'rm -f "${history:?}" "${logerr:?}" "${ghistory:?}" "${lock_history:?}" "${lock_text:?}" "${generic_scan:?}" "${account_scan:?}" "${project_scan:?}" "${bin_list:?}"' EXIT
set +e
LC_ALL=C awk '
  /^diff --git / { p = $0; sub(/^diff --git a\/.* b\//, "", p); path = p; oldid = ""; newid = ""; next }
  /^diff --cc / { p = $0; sub(/^diff --cc /, "", p); path = p; oldid = ""; newid = ""; next }
  /^index / { s = $2; n = index(s, ".."); if (n > 0) { oldid = substr(s, 1, n - 1); newid = substr(s, n + 2); sub(/,.*/, "", oldid) } next }
  /^Binary files (.* )?differ$/ {
    id = newid
    if (id == "" || id ~ /^0+$/) { id = oldid }
    printf "%s\t%s\n", id, path
  }
' "$ghistory" >"$bin_list"
rc=$?
set -e
case $rc in 0) ;; *) echo "release-check: awk failed (exit $rc) on the binary-hunk list" >&2; exit 2 ;; esac
binary_hunks=0
while IFS=$'\t' read -r bid bpath; do
  [ -n "$bpath" ] || continue
  if [ -z "$bid" ] || [[ ! "$bid" =~ ^[0-9a-f]+$ ]] || [[ "$bid" =~ ^0+$ ]]; then
    echo "release-check: binary change at ${bpath} names no blob id; it cannot be hashed" >&2
    binary_hunks=$((binary_hunks + 1))
    continue
  fi
  bsha=$(git cat-file blob "$bid" 2>/dev/null | "${blob_hasher[@]}" | cut -d' ' -f1) || bsha=''
  if [[ ! "$bsha" =~ ^[0-9a-f]{64}$ ]]; then
    echo "release-check: binary change at ${bpath} (blob ${bid}) could not be hashed" >&2
    binary_hunks=$((binary_hunks + 1))
    continue
  fi
  cleared=0
  bi=0
  while [ "$bi" -lt "${#binary_allow[@]}" ]; do
    if [ "${binary_allow[$bi]}" = "$bsha  $bpath" ]; then cleared=1; break; fi
    bi=$((bi + 1))
  done
  if [ "$cleared" -eq 1 ]; then
    echo "release-check: binary change ${bpath} sha256 ${bsha} cleared by the allow list" >&2
  else
    echo "release-check: binary change not scanned: ${bpath} sha256 ${bsha}" >&2
    binary_hunks=$((binary_hunks + 1))
  fi
done < <(sort -u "$bin_list")
scanned=0
status=0
i=0
while [ "$i" -lt "${#term_texts[@]}" ]; do
  line=${term_texts[$i]}
  n=${term_nums[$i]}
  i=$((i + 1))
  scanned=$((scanned + 1))
  # -a: the history is text whatever its bytes, so a line holding an invalid UTF-8 byte is searched like any
  # other and never reported as "binary file matches".
  set +e
  count=$(LC_ALL=$term_locale grep -a -c -i -P -e "$line" "$project_scan" 2>/dev/null)
  rc=$?
  set -e
  case $rc in
    0)
      echo "release-check: project term $n of the list occurs in $count history line(s) of $branch" >&2
      status=1
      ;;
    1) ;;
    *) echo "release-check: grep failed (exit $rc) on term $n" >&2; exit 2 ;;
  esac
done
echo "release-check: $scanned project terms scanned against the history of $branch" >&2
if [ "$scanned" -eq 0 ]; then
  echo "release-check: no project term scanned (the list holds only comments and allow lines); scanning nothing is not a pass" >&2
  exit 2
fi

# The generic passes. A generic term is named by its line in the committed list and a count of history lines, an account id
# by a count of matches, and neither prints the matched text: a host or an id in the history can carry a private name.
generic_scanned=0
gi=0
while [ "$gi" -lt "${#generic_terms[@]}" ]; do
  gterm=${generic_terms[$gi]}
  gnum=${generic_nums[$gi]}
  gi=$((gi + 1))
  generic_scanned=$((generic_scanned + 1))
  set +e
  ghits=$(LC_ALL=C grep -a -i -P -e "$gterm" "$generic_scan" 2>/dev/null)
  rc=$?
  set -e
  case $rc in
    0)
      gcount=0
      while IFS= read -r gtext; do
        if survives "$gterm" "$gtext"; then gcount=$((gcount + 1)); fi
      done <<<"$ghits"
      if [ "$gcount" -gt 0 ]; then
        echo "release-check: generic term $gnum of $generic_list occurs in $gcount history line(s) of $branch" >&2
        status=1
      fi
      ;;
    1) ;;
    *) echo "release-check: grep failed (exit $rc) on generic term $gnum" >&2; exit 2 ;;
  esac
done
# When a generic term matches an Author or Commit line, the fix is not an edit of the tree: every commit must carry the
# public noreply identity, which the squashed delivery does.
#
# The identity lines are read from the unfiltered history: the generic pass drops commits that touch only an excluded path, and
# the identity of those commits must still be scanned. A hit here fails the gate on its own.
set +e
identity_lines=$(LC_ALL=C grep -a -E '^(Author|Commit|Tagger): ' "$history" 2>/dev/null)
rc=$?
set -e
case $rc in
  0 | 1) ;;
  *) echo "release-check: grep failed (exit $rc) on the identity lines" >&2; exit 2 ;;
esac
identity_hit=0
if [ -n "$identity_lines" ]; then
  gi=0
  while [ "$gi" -lt "${#generic_terms[@]}" ] && [ "$identity_hit" -eq 0 ]; do
    gterm=${generic_terms[$gi]}
    gi=$((gi + 1))
    set +e
    id_hits=$(LC_ALL=C grep -a -i -P -e "$gterm" <<<"$identity_lines" 2>/dev/null)
    rc=$?
    set -e
    case $rc in
      0)
        while IFS= read -r id_text; do
          if survives "$gterm" "$id_text"; then identity_hit=1; break; fi
        done <<<"$id_hits"
        ;;
      1) ;;
      *) echo "release-check: grep failed (exit $rc) on the identity lines" >&2; exit 2 ;;
    esac
  done
fi
if [ "$identity_hit" -eq 1 ]; then
  status=1
  echo "release-check: an author or committer identity in the history matches a generic term; the publish is a squashed single commit with the public noreply identity (see RELEASE.md, Publishing the history)" >&2
fi
set +e
amatches=$(LC_ALL=C grep -a -o -i -P -e "$account_shape" "$account_scan" 2>/dev/null)
rc=$?
set -e
case $rc in
  0)
    acount=0
    while IFS= read -r atext; do
      # The id is the twelve digits at the end of the match (at the start for the host arm), hyphens stripped; a
      # documentation placeholder is compared on those digits alone (scrub-check.sh's account-id loop).
      acompact=${atext//-/}
      adigits=''
      if [[ $acompact =~ ([0-9]{12})(%3[Aa]|:)?$ ]]; then
        adigits=${BASH_REMATCH[1]}
      elif [[ $acompact =~ ^([0-9]{12})\. ]]; then
        adigits=${BASH_REMATCH[1]}
      fi
      if [ -n "$adigits" ]; then
        set +e
        grep -q -P -e "$PLACEHOLDERS" <<<"$adigits" 2>/dev/null
        arc=$?
        set -e
        case $arc in
          0) continue ;;
          1) ;;
          *) echo "release-check: the account-id filter failed (the check could not run)" >&2; exit 2 ;;
        esac
      fi
      acount=$((acount + 1))
    done <<<"$amatches"
    if [ "$acount" -gt 0 ]; then
      echo "release-check: an account id in context that is not a documentation placeholder occurs in $acount history match(es) of $branch" >&2
      status=1
    fi
    ;;
  1) ;;
  *) echo "release-check: grep failed (exit $rc) on the account-id shape" >&2; exit 2 ;;
esac
# The two-line window, as scripts/scrub-check.sh reads the tree: an account-named key (or an "AWS" principal key) with no digit after
# it on its line, and a twelve-digit id that is not a placeholder on the NEXT line of the history text. Only a diff content line (it
# starts with a space, + or -; never a ---/+++ file header) or a commit-message line can be the id line, so a hash in a header
# line below a hunk is not read. The grep -n output marks a hit with `N:` and a context line with `N-`; a `--` group separator
# breaks adjacency, as the line numbers do.
set +e
window_hits=$(LC_ALL=C grep -a -n -P -A1 -e "$window_key" "$account_scan" 2>/dev/null)
rc=$?
set -e
case $rc in
  0 | 1) ;;
  *) echo "release-check: grep failed (exit $rc) on the account-id window" >&2; exit 2 ;;
esac
wcount=0
if [ "$rc" -eq 0 ]; then
  prev_key=0
  prev_no=0
  shopt -s nocasematch
  while IFS= read -r wline; do
    [[ $wline =~ ^([0-9]+)[:-](.*)$ ]] || { prev_key=0; continue; }
    wno=${BASH_REMATCH[1]}
    wtext=${BASH_REMATCH[2]}
    is_key=0
    if [[ $wtext =~ $key_ere ]]; then is_key=1; fi
    if [ "$prev_key" -eq 1 ] && [ "$is_key" -eq 0 ] && [ "$wno" -eq $((prev_no + 1)) ] && [[ $wtext =~ ^[-+\ ] ]] && [[ $wtext != ---\ * && $wtext != +++\ * ]]; then
      # A line one of the single-line arms matches is the account-id pass's finding (or its placeholder), not a second one here.
      set +e
      grep -q -i -P -e "$account_shape" <<<"$wtext" 2>/dev/null
      wsrc=$?
      set -e
      case $wsrc in
        0) wrest='' ;;
        1) wrest=$wtext ;;
        *) echo "release-check: the account-id window filter failed (the check could not run)" >&2; exit 2 ;;
      esac
      while [[ $wrest =~ $id_ere ]]; do
        wdigits=${BASH_REMATCH[2]}
        wrest=${wrest#*"$wdigits"}
        set +e
        grep -q -P -e "$PLACEHOLDERS" <<<"$wdigits" 2>/dev/null
        wrc=$?
        set -e
        case $wrc in
          0) continue ;;
          1) ;;
          *) echo "release-check: the account-id window filter failed (the check could not run)" >&2; exit 2 ;;
        esac
        wcount=$((wcount + 1))
        break
      done
    fi
    prev_key=0
    # The key's own name may hold a digit (ec2AccountId); a digit anywhere else on the line keeps it from opening a window.
    key_rest=$wtext
    if [[ $wtext =~ ([[:alnum:]_]*accounts?(_?(ids?|numbers?))?) ]]; then key_rest=${wtext/"${BASH_REMATCH[1]}"/}; fi
    if [ "$is_key" -eq 1 ] && [[ $key_rest != *[0-9]* ]]; then prev_key=1; fi
    prev_no=$wno
  done <<<"$window_hits"
  shopt -u nocasematch
fi
if [ "$wcount" -gt 0 ]; then
  echo "release-check: an account id on the line after an account key, not a documentation placeholder, occurs in $wcount history window(s) of $branch" >&2
  status=1
fi
echo "release-check: $generic_scanned generic terms and the account-id shape scanned against the history of $branch (packages/core/API.md, packages/cdk/API.md and test/fixtures/scrub excluded; yarn.lock read with its checksum tokens removed and, for the account-id shape, whole)" >&2
# A binary change is not text, so nothing in it was scanned: say so, and do not call the history clean (exit 4).
if [ "$binary_hunks" -gt 0 ]; then
  echo "release-check: $binary_hunks binary diff hunk(s) in the history were not scanned; review those files by hand or squash them out (exit 4)" >&2
  if [ "$status" -eq 0 ]; then status=4; fi
fi
exit "$status"

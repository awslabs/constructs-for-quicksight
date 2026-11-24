# Scrub check fixtures

`scripts/scrub-check.sh` excludes this directory by default, so the normal run (`yarn
scrub-check`) never reads it. `scripts/scrub-selftest.sh` points the check at it on purpose and
proves the check fires: on `positive.txt` with the committed generic shapes (an account id inside an
ARN whose twelve digits are not a documentation placeholder, and a host under a flagged domain that
is not an allow line) and with `denylist.txt` (a made-up literal term), and not on `negative.txt`
(a placeholder id inside an ARN, every allowed public host, the bare apexes of the flagged domains, which are
no host token, the copyright line and the Code of Conduct address, all allowed). The id in
`positive.txt` is the digits of the placeholder `123456789012` in reverse order, chosen because it
is in no documented placeholder set and is built from one; the host's first label is made up. The
two literals live in this directory only: no document, script or other tracked file spells them,
because the generic pass scans every tracked file and would flag the spelling. The private
project-term list (the file named by `CFQ_SCRUB_DENYLIST`, or the untracked
`scripts/scrub-denylist.local.txt`) is proven in a throwaway repository outside this tree, never here, by planting the text of
its `# sample: <text>` directive. Check 8 of the self-test adds a second planted tree, built in a throwaway repository (an internal host, a hyphenated
account id, a file named for a host, a CloudFormation account reference, a placeholder, a clean file and a binary), and
runs the generic pass over this whole repository. The generic pass stays a superset of the planted set.
A self-test run in which a plant is not flagged fails `test/scrub-selftest.test.ts`
in the `test` CI job; a run with no project-term source runs the generic checks and then skips
with exit 3, which is reported as a skip and never as a pass.

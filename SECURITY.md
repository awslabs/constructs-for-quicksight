# Reporting a vulnerability

Do not open a public issue for a security problem. Report it through one of two routes:

- The AWS vulnerability reporting page, https://aws.amazon.com/security/vulnerability-reporting/,
  which reaches the AWS security team directly.
- GitHub private vulnerability reporting on this repository (once enabled in the repository settings).

Include the package, the version or commit, and steps to reproduce.

This library produces configuration that your own tooling applies to your own AWS account; it
holds no credentials and opens no network connection of its own. The `cfq apply` command and the
MCP server's `apply` tool act with the credentials you give them and can be made no safer than
those credentials. The `*.plan.json` files that `cfq plan` writes, the input files that
`cfq plan --emit-inputs <dir>` writes (each resolved `--cli-input-json` input inlines the same
DataSource credentials) and any leftover `.cfq-*.tmp` carry DataSource credentials in plain text;
handle them as secrets.

Two CI jobs watch the supply chain. `dep-audit` runs osv-scanner over the lockfiles named in the job (the two `yarn.lock` files and the cfn-lint requirements) and fails on a known advisory or on a
dependency whose license is outside the allowlist in `tools/osv-scanner.toml`. `secret-scan` runs gitleaks over the whole git
history with `tools/gitleaks.toml`. Both run on every pipeline and are meant to run on a weekly pipeline schedule as well, so a
new advisory shows up without a commit; the schedule is a project setting that the repository does not create (RELEASE.md), and
on a schedule pipeline only these two jobs run. On GitHub the same two scanners run on the Actions workflow's weekly schedule;
GitHub disables a schedule in a public repository after 60 days without repository activity, so that scan can stop without a
sign, and the weekly schedule of the GitLab mirror is the backstop. A finding is fixed in the change that introduced it; a leaked secret is rotated first and
removed second, because history keeps it. An advisory that does not apply is recorded in the config with a reason and an expiry date.

A finding that sits in the git history cannot be fixed by a later change. Once a leaked value has been rotated first, or shown to be
a test value, the finding is accepted in a `.gitleaksignore` file at the repository root, which gitleaks reads on its own. Each entry
is the fingerprint the job prints for the finding (`Fingerprint:` in its output, in the form commit:file:rule:line), and each entry
is preceded by a comment line with the reason, as the advisory ignores in `tools/osv-scanner.toml` carry one. An entry without a
reason is not accepted in review.

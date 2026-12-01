Fixture projects for the docs-example runner (docs-site/tests/docs_runner.py).

Each directory is a project a docs page can start in. A page starts in `project` unless a block's marker says
fixture=<name>. The runner copies the directory into a fresh session directory, links the checkout's node_modules into it
and puts a `cfq` on the session's PATH that runs the CLI built in the checkout, so every page starts from the same files.
`project` is empty on purpose: the quickstart writes its own app.ts from the page. A `.keep` file holds an empty directory
in git; the runner makes the directory and does not copy the file.

Not Markdown on purpose: every *.md file under docs/ is a docs page to the docs checks, and these are data.

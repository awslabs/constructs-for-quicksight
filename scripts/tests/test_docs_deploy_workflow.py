# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Tests of the two workflow files that publish the docs, and of how they agree.

A release's docs are published by a run of .github/workflows/docs-deploy.yml that the
dispatch-docs job of .github/workflows/release.yml dispatches once the GitHub Release is
published and immutable. A tag push starts nothing in docs-deploy.yml. A release whose
commit predates the docs site stands down: verify-tag says publish=false, and every step
of the deploy job that runs a command ends at once, since the workflow tests allow no `if`
on a job that writes. These tests read both files as data, and they run the shell of the
steps that carry the decisions (the step of docs-deploy.yml that resolves what to publish,
the steps of its deploy job, and the step of release.yml that dispatches) on a throwaway
repository, with stand-ins for `gh` and for the programs a deploy step would start first
placed ahead of everything else on PATH, so what is held is what the steps do and not only
the words they contain. The stand-ins answer from their environment and log their
arguments; no call reaches GitHub, and no program of a deploy step is run.

They need git, bash and PyYAML (it comes with the docs tools of
tools/docs-requirements.txt). From the repository root:

    .venv-docs/bin/python -B -m unittest discover -s scripts/tests
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

import yaml

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))

import docs_versions  # noqa: E402

WORKFLOWS = SCRIPTS.parent / ".github" / "workflows"

#: The steps these tests read by name.
RESOLVE = "Resolve the ref"
INSTALL = "Install the docs tools"
BUILD = "Build the site and check the URL history"
PUBLISH = "Publish the version"
RELEASE_STEP = "Create the release as a draft, attach the assets, check them and publish it"
DISPATCH = "Publish the docs for the release"

#: The job of release.yml whose one step is DISPATCH.
DOCS_JOB = "dispatch-docs"

#: The shell the tests run a step in. Its path is read here, because the steps of the deploy
#: job run with a PATH that holds the stand-ins alone.
BASH = shutil.which("bash") or "/bin/bash"

IDENTITY = {
    "GIT_AUTHOR_NAME": "Docs workflow tests",
    "GIT_AUTHOR_EMAIL": "docs-workflow-tests@example.com",
    "GIT_COMMITTER_NAME": "Docs workflow tests",
    "GIT_COMMITTER_EMAIL": "docs-workflow-tests@example.com",
}

#: A `gh` that logs its arguments to FAKE_GH_LOG and answers what FAKE_GH_MODE says: the
#: draft flag of a Release that is published or is a draft, no Release at all, or, with
#: no mode, success and no output. Escapes are doubled because this is the text of the
#: script, not code run here.
GH_STUB = """\
#!/bin/sh
printf '%s\\n' "$*" >> "${FAKE_GH_LOG}"
case "${FAKE_GH_MODE:-}" in
  published) echo false ;;
  draft) echo true ;;
  missing) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  "") exit 0 ;;
  *) echo "FAKE_GH_MODE is not one of the planned modes" >&2; exit 99 ;;
esac
"""

#: A stand-in for each program a step of the deploy job starts first. It logs its name and
#: its arguments to FAKE_CMD_LOG and fails, so a step that gets past its check stops at
#: once, and no real program runs.
CMD_STUB = """\
#!/bin/sh
printf '%s %s\\n' "${0##*/}" "$*" >> "${FAKE_CMD_LOG}"
exit 1
"""


def load(name: str) -> dict[Any, Any]:
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


DEPLOY = load("docs-deploy.yml")
RELEASE = load("release.yml")


def triggers(workflow: dict[Any, Any]) -> dict[str, Any]:
    """The on: block. PyYAML reads YAML 1.1, in which the key `on` is the boolean True."""
    if True not in workflow:
        raise AssertionError("the workflow has no on: block (PyYAML loads its key as True)")
    return workflow[True]


def step_named(job: dict[str, Any], name: str) -> dict[str, Any]:
    found = [step for step in job["steps"] if step.get("name") == name]
    if len(found) != 1:
        raise AssertionError(f"{len(found)} steps are named {name!r}, expected 1")
    return found[0]


class Triggers(unittest.TestCase):
    # docs-deploy.yml publishes main on a push to main and a release on a manual run, which
    # release.yml starts. A tag push is not one of its triggers.
    def test_a_tag_push_starts_nothing(self) -> None:
        push = triggers(DEPLOY)["push"]
        self.assertNotIn("tags", push)
        self.assertEqual(push.get("branches"), ["main"])

    def test_only_a_push_to_main_and_a_manual_run_start_it(self) -> None:
        self.assertEqual(set(triggers(DEPLOY)), {"push", "workflow_dispatch"})

    def test_the_manual_run_takes_the_release_tag_as_its_input(self) -> None:
        tag = triggers(DEPLOY)["workflow_dispatch"]["inputs"]["tag"]
        self.assertEqual((tag["type"], tag["required"], tag["default"]), ("string", False, ""))

    def test_each_run_is_titled_with_the_tag_it_publishes(self) -> None:
        # The title carries the tag of a dispatch, so the run that release.yml starts is
        # found in the list of runs. A push to main and a dispatch with no tag have none,
        # and the title then reads the branch. This is the one place that holds the words
        # of the template; test/github-actions.test.ts evaluates it and holds what it shows.
        self.assertEqual(DEPLOY["run-name"], "Docs deploy ${{ inputs.tag || github.ref_name }}")


class Agreement(unittest.TestCase):
    # The branch whose pushes publish main is named in three places, and none reads a
    # setting of the repository: the trigger, the step that resolves the ref, and plan().
    def test_main_is_one_literal_in_the_trigger_the_resolve_step_and_plan(self) -> None:
        run = step_named(DEPLOY["jobs"]["verify-tag"], RESOLVE)["run"]
        text = (WORKFLOWS / "docs-deploy.yml").read_text(encoding="utf-8")
        self.assertEqual(triggers(DEPLOY)["push"]["branches"], ["main"])
        self.assertIn(f'"{docs_versions.MAIN_REF}"', run)
        self.assertNotIn("DEFAULT_BRANCH", run)
        self.assertNotIn("default_branch", text)
        target = docs_versions.plan(docs_versions.MAIN_REF)
        self.assertIsNotNone(target)
        self.assertEqual((target.version, target.release), ("main", False))

    def test_the_tag_form_is_the_one_plan_publishes(self) -> None:
        run = step_named(DEPLOY["jobs"]["verify-tag"], RESOLVE)["run"]
        found = re.search(r'\[\[ "\$\{tag\}" =~ (\S+) \]\]', run)
        self.assertIsNotNone(found, "the tag pattern is not in the resolve step")
        form = re.compile(found[1])
        tags = (
            "v1.2.3",
            "v10.20.30",
            "v0.0.1",
            "v1.2",
            "v1.2.3.4",
            "v1.2.3-rc.1",
            "v1.2.3+build",
            "1.2.3",
            "vv1.2.3",
            "v1.2.x",
        )
        for tag in tags:
            with self.subTest(tag=tag):
                accepted = form.search(tag) is not None
                published = docs_versions.plan(f"refs/tags/{tag}") is not None
                self.assertEqual(accepted, published)


class DeployJob(unittest.TestCase):
    def test_the_publish_step_is_told_the_commit_it_is_for(self) -> None:
        step = step_named(DEPLOY["jobs"]["deploy"], PUBLISH)
        self.assertEqual(step["env"]["DEPLOY_REF"], "${{ needs.verify-tag.outputs.ref }}")
        self.assertEqual(step["env"]["DEPLOY_SHA"], "${{ needs.verify-tag.outputs.sha }}")
        self.assertEqual(
            step["run"].splitlines()[-1],
            'python3 -B scripts/docs_versions.py deploy --ref "${DEPLOY_REF}"'
            ' --sha "${DEPLOY_SHA}" --push',
        )

    def test_the_token_is_in_the_environment_of_two_steps_and_no_more(self) -> None:
        # verify-tag reads the Release with GH_TOKEN, under contents: read. The publish
        # step alone holds the token that writes. Neither the workflow nor a job carries one.
        names = set(docs_versions.TOKEN_VARIABLES)
        self.assertFalse(names & set(DEPLOY.get("env", {})), "the workflow env")
        holders = []
        for job_id, job in DEPLOY["jobs"].items():
            self.assertFalse(names & set(job.get("env", {})), f"the env of {job_id}")
            for step in job["steps"]:
                for name in docs_versions.TOKEN_VARIABLES:
                    if name in step.get("env", {}):
                        holders.append((job_id, step["name"], name))
        self.assertEqual(
            holders,
            [("verify-tag", RESOLVE, "GH_TOKEN"), ("deploy", PUBLISH, "GITHUB_TOKEN")],
        )

    def test_the_permissions_are_what_they_were(self) -> None:
        self.assertEqual(DEPLOY["permissions"], {"contents": "read"})
        self.assertEqual(DEPLOY["jobs"]["verify-tag"]["permissions"], {"contents": "read"})
        self.assertEqual(DEPLOY["jobs"]["deploy"]["permissions"], {"contents": "write"})


class StandDown(unittest.TestCase):
    # A release whose commit predates the docs site publishes nothing and fails nothing.
    # verify-tag says so in its output publish. The deploy job reads it, and it has no `if`:
    # the workflow tests (permissionProblems in test/github-actions.test.ts) allow no `if`
    # or continue-on-error on a job that writes, nor on the jobs it needs, nor on their
    # steps. So each step that runs a command starts with the check, and the one step that
    # is no shell, the checkout, still runs and changes nothing.
    def test_verify_tag_hands_publish_on(self) -> None:
        outputs = DEPLOY["jobs"]["verify-tag"]["outputs"]
        self.assertEqual(outputs["publish"], "${{ steps.resolve.outputs.publish }}")

    def test_the_deploy_job_reads_publish_from_verify_tag(self) -> None:
        env = DEPLOY["jobs"]["deploy"]["env"]
        self.assertEqual(env, {"PUBLISH": "${{ needs.verify-tag.outputs.publish }}"})

    def test_every_step_that_runs_a_command_starts_with_the_check(self) -> None:
        steps = DEPLOY["jobs"]["deploy"]["steps"]
        self.assertEqual(
            [step["name"] for step in steps if "run" in step], [INSTALL, BUILD, PUBLISH]
        )
        for step in steps:
            if "run" not in step:
                self.assertTrue(step["uses"].startswith("actions/checkout@"), step["name"])
                continue
            with self.subTest(step=step["name"]):
                lines = step["run"].splitlines()
                self.assertEqual(lines[0], 'if [ "${PUBLISH}" != "true" ]; then')
                self.assertEqual(lines[2], "  exit 0")
                self.assertEqual(lines[3], "fi")

    def test_no_job_or_step_has_an_if_or_a_continue_on_error(self) -> None:
        for job_id, job in DEPLOY["jobs"].items():
            for key in ("if", "continue-on-error"):
                self.assertNotIn(key, job, job_id)
                for step in job["steps"]:
                    self.assertNotIn(key, step, f"{job_id}: {step['name']}")


class ShellStep(unittest.TestCase):
    """Runs the `run` text of a step as GitHub does (bash -eo pipefail) with a stand-in gh."""

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name).resolve()
        (self.dir / "home").mkdir()
        self.stub_dir = self.dir / "bin"
        self.stub_dir.mkdir()
        stub = self.stub_dir / "gh"
        stub.write_text(GH_STUB, encoding="utf-8")
        stub.chmod(0o755)
        self.gh_log = self.dir / "gh-calls.txt"
        self.output = self.dir / "github-output.txt"
        self.output.write_text("", encoding="utf-8")

    def env(self, **extra: str) -> dict[str, str]:
        """What a step sees: this PATH behind the stand-in gh, and nothing else of ours."""
        return {
            "PATH": os.pathsep.join([str(self.stub_dir), os.environ["PATH"]]),
            "HOME": str(self.dir / "home"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "GH_TOKEN": "a-stand-in",
            "FAKE_GH_LOG": str(self.gh_log),
            "GITHUB_OUTPUT": str(self.output),
            **extra,
        }

    def run_step(
        self, step: dict[str, Any], cwd: Path, env: dict[str, str]
    ) -> subprocess.CompletedProcess[str]:
        script = self.dir / "step.sh"
        script.write_text(step["run"], encoding="utf-8")
        return subprocess.run(
            ["bash", "--noprofile", "--norc", "-eo", "pipefail", str(script)],
            cwd=cwd,
            env=env,
            capture_output=True,
            text=True,
        )

    def gh_calls(self) -> list[str]:
        if not self.gh_log.exists():
            return []
        return self.gh_log.read_text(encoding="utf-8").splitlines()


class VerifyTag(ShellStep):
    # The step that resolves what the run publishes, run as written in a throwaway clone.
    # Its first commit has no mkdocs.yml and carries v1.0.0, a release that predates the
    # docs site. The commit after it adds mkdocs.yml, is main, and carries v1.2.3. A side
    # branch of that commit carries v1.2.4, which is not in the history of main.
    def setUp(self) -> None:
        super().setUp()
        self.repo = self.dir / "clone"
        self.repo.mkdir()
        self.git("init", "-q", "-b", "main")
        (self.repo / "page.md").write_text("# Page\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "A commit before the docs site")
        self.git("tag", "v1.0.0")
        self.old_sha = self.git("rev-parse", "HEAD").strip()
        (self.repo / "mkdocs.yml").write_text("site_name: Docs\n", encoding="utf-8")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "The docs site")
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("tag", "v1.2.3")
        self.sha = self.git("rev-parse", "HEAD").strip()
        self.git("checkout", "-q", "-b", "side")
        self.git("commit", "-q", "--allow-empty", "-m", "A commit off main")
        self.git("tag", "v1.2.4")
        self.git("checkout", "-q", "main")

    def git(self, *args: str) -> str:
        return subprocess.run(
            ["git", *args],
            cwd=self.repo,
            env={**self.env(), **IDENTITY},
            check=True,
            capture_output=True,
            text=True,
        ).stdout

    def resolve(
        self, *, event: str, ref: str, tag: str = "", mode: str = ""
    ) -> subprocess.CompletedProcess[str]:
        step = step_named(DEPLOY["jobs"]["verify-tag"], RESOLVE)
        env = self.env(
            EVENT_NAME=event,
            REF=ref,
            INPUT_TAG=tag,
            GITHUB_REPOSITORY="owner/repo",
            FAKE_GH_MODE=mode,
            # The step used to read the repository's default branch from this variable. It
            # names main itself now, so a variable that says otherwise changes nothing.
            DEFAULT_BRANCH="not-main",
        )
        return self.run_step(step, self.repo, env)

    def test_the_step_reads_four_inputs_and_no_setting_of_the_repository(self) -> None:
        step = step_named(DEPLOY["jobs"]["verify-tag"], RESOLVE)
        self.assertEqual(
            step["env"],
            {
                "GH_TOKEN": "${{ github.token }}",
                "EVENT_NAME": "${{ github.event_name }}",
                "INPUT_TAG": "${{ inputs.tag }}",
                "REF": "${{ github.ref }}",
            },
        )

    def test_a_tag_with_a_published_release_is_resolved(self) -> None:
        done = self.resolve(
            event="workflow_dispatch", ref="refs/heads/main", tag="v1.2.3", mode="published"
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        written = self.output.read_text(encoding="utf-8").splitlines()
        self.assertEqual(written, ["ref=refs/tags/v1.2.3", f"sha={self.sha}", "publish=true"])
        self.assertEqual(
            self.gh_calls(), ["api repos/owner/repo/releases/tags/v1.2.3 --jq .draft"]
        )

    def test_a_release_that_predates_the_docs_site_stands_down(self) -> None:
        done = self.resolve(
            event="workflow_dispatch", ref="refs/heads/main", tag="v1.0.0", mode="published"
        )
        # A stand-down is no error: the step ends green, says why on stdout and nothing on
        # stderr, and still writes the ref and the commit it looked at.
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stderr, "")
        self.assertIn("predates the docs site", done.stdout)
        written = self.output.read_text(encoding="utf-8").splitlines()
        self.assertEqual(written, ["ref=refs/tags/v1.0.0", f"sha={self.old_sha}", "publish=false"])
        self.assertEqual(
            self.gh_calls(), ["api repos/owner/repo/releases/tags/v1.0.0 --jq .draft"]
        )

    def test_a_stand_down_comes_after_every_refusal(self) -> None:
        # The same release, with a Release that is a draft or is not there at all, is
        # refused: exit 1, a reason on stderr, and no output written.
        for mode, reason in (("draft", "is not published"), ("missing", "could not be read")):
            with self.subTest(mode=mode):
                done = self.resolve(
                    event="workflow_dispatch", ref="refs/heads/main", tag="v1.0.0", mode=mode
                )
                self.assertEqual(done.returncode, 1, done.stdout)
                self.assertIn(reason, done.stderr)
                self.assertNotIn("predates the docs site", done.stdout)
                self.assertEqual(self.output.read_text(encoding="utf-8"), "")

    def test_a_manual_run_with_no_tag_publishes_main(self) -> None:
        done = self.resolve(event="workflow_dispatch", ref="refs/heads/main")
        self.assertEqual(done.returncode, 0, done.stderr)
        written = self.output.read_text(encoding="utf-8").splitlines()
        self.assertEqual(written, ["ref=refs/heads/main", f"sha={self.sha}", "publish=true"])
        self.assertEqual(self.gh_calls(), [])

    def test_a_tag_whose_release_is_a_draft_is_refused(self) -> None:
        done = self.resolve(
            event="workflow_dispatch", ref="refs/heads/main", tag="v1.2.3", mode="draft"
        )
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("is not published", done.stderr)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "")

    def test_a_tag_that_never_became_a_release_is_refused(self) -> None:
        done = self.resolve(
            event="workflow_dispatch", ref="refs/heads/main", tag="v1.2.3", mode="missing"
        )
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("could not be read", done.stderr)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "")

    def test_a_tag_off_main_is_refused_before_the_release_is_read(self) -> None:
        done = self.resolve(
            event="workflow_dispatch", ref="refs/heads/main", tag="v1.2.4", mode="published"
        )
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("not in the history of main", done.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_a_prerelease_tag_is_refused_before_the_release_is_read(self) -> None:
        done = self.resolve(
            event="workflow_dispatch",
            ref="refs/heads/main",
            tag="v1.2.3-rc.1",
            mode="published",
        )
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("not a release tag", done.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_a_manual_run_off_main_is_refused(self) -> None:
        done = self.resolve(
            event="workflow_dispatch",
            ref="refs/heads/feature",
            tag="v1.2.3",
            mode="published",
        )
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("run on main", done.stderr)
        self.assertEqual(self.gh_calls(), [])

    def test_a_push_to_main_publishes_main_and_reads_no_release(self) -> None:
        done = self.resolve(event="push", ref="refs/heads/main")
        self.assertEqual(done.returncode, 0, done.stderr)
        written = self.output.read_text(encoding="utf-8").splitlines()
        self.assertEqual(written, ["ref=refs/heads/main", f"sha={self.sha}", "publish=true"])
        self.assertEqual(self.gh_calls(), [])

    def test_a_tag_push_is_refused_whatever_the_trigger_says(self) -> None:
        # The trigger no longer lists tags. Were it put back, this step would still not
        # publish for a tag push: a release's docs come from the run release.yml starts.
        done = self.resolve(event="push", ref="refs/tags/v1.2.3", mode="published")
        self.assertEqual(done.returncode, 1, done.stdout)
        self.assertIn("Nothing is published", done.stderr)
        self.assertEqual(self.gh_calls(), [])
        self.assertEqual(self.output.read_text(encoding="utf-8"), "")


class DeployGuards(ShellStep):
    # The steps of the deploy job that run a command, run as written with PUBLISH set as the
    # job sets it. PATH holds the stand-ins alone: a command that the check lets through is a
    # stand-in, which logs itself and fails, and a command that the check does not stop is
    # not found and fails the step, so no program of a deploy step is ever run.
    FIRST_COMMAND = {INSTALL: "curl", BUILD: "mkdocs", PUBLISH: "python3"}

    def setUp(self) -> None:
        super().setUp()
        self.cmd_log = self.dir / "commands.txt"
        for name in self.FIRST_COMMAND.values():
            stub = self.stub_dir / name
            stub.write_text(CMD_STUB, encoding="utf-8")
            stub.chmod(0o755)

    def steps(self) -> list[dict[str, Any]]:
        return [step for step in DEPLOY["jobs"]["deploy"]["steps"] if "run" in step]

    def run_deploy_step(
        self, step: dict[str, Any], publish: str
    ) -> subprocess.CompletedProcess[str]:
        script = self.dir / "step.sh"
        script.write_text(step["run"], encoding="utf-8")
        env = {
            **DEPLOY["env"],
            "PATH": str(self.stub_dir),
            "HOME": str(self.dir / "home"),
            "FAKE_CMD_LOG": str(self.cmd_log),
            "PUBLISH": publish,
            "DEPLOY_REF": "refs/tags/v1.2.3",
            "DEPLOY_SHA": "0" * 40,
        }
        return subprocess.run(
            [BASH, "--noprofile", "--norc", "-eo", "pipefail", str(script)],
            cwd=self.dir,
            env=env,
            capture_output=True,
            text=True,
        )

    def commands(self) -> list[str]:
        if not self.cmd_log.exists():
            return []
        return self.cmd_log.read_text(encoding="utf-8").splitlines()

    def test_a_step_does_nothing_unless_verify_tag_said_true(self) -> None:
        # False, a missing output (empty) and any other word all stand down.
        for publish in ("false", "", "yes"):
            for step in self.steps():
                with self.subTest(publish=publish, step=step["name"]):
                    self.cmd_log.unlink(missing_ok=True)
                    done = self.run_deploy_step(step, publish)
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertEqual(self.commands(), [])
                    self.assertIn("does nothing", done.stdout)

    def test_with_true_each_step_goes_on_to_its_first_command(self) -> None:
        for step in self.steps():
            with self.subTest(step=step["name"]):
                self.cmd_log.unlink(missing_ok=True)
                done = self.run_deploy_step(step, "true")
                # The stand-in fails, and the step ends with its status.
                self.assertEqual(done.returncode, 1, done.stdout)
                started = [line.split()[0] for line in self.commands()]
                self.assertEqual(started, [self.FIRST_COMMAND[step["name"]]])
                self.assertNotIn("does nothing", done.stdout)


class ReleaseDispatch(ShellStep):
    # release.yml starts the docs run: the one step of the dispatch-docs job, which runs
    # after github-release, the job that publishes the Release and reads it back as
    # immutable. A dispatch that GitHub refuses fails the step, and so dispatch-docs and no
    # other job, since the Release is final by then: the red run is how the owner sees that
    # the docs run is owed, and the step puts the command that starts it by hand on the log
    # and on the summary of the run before it stops.
    def setUp(self) -> None:
        super().setUp()
        self.summary = self.dir / "step-summary.md"

    def test_only_the_docs_job_may_start_a_workflow_and_it_writes_nothing_else(self) -> None:
        # github-release writes the Release and starts nothing. It keeps the read of the
        # rules of the release environment, which a write on actions would have covered.
        jobs = RELEASE["jobs"]
        self.assertEqual(
            jobs["github-release"]["permissions"], {"contents": "write", "actions": "read"}
        )
        self.assertEqual(jobs[DOCS_JOB]["permissions"], {"actions": "write"})

    def test_no_other_job_gains_a_permission(self) -> None:
        jobs = RELEASE["jobs"]
        self.assertEqual(RELEASE["permissions"], {})
        self.assertEqual(
            jobs["verify-tag"]["permissions"],
            {"contents": "read", "checks": "read", "actions": "read"},
        )
        self.assertEqual(jobs["build-release"]["permissions"], {"contents": "read"})
        self.assertEqual(jobs["build-adapter"]["permissions"], {"contents": "read"})
        self.assertEqual(jobs["stage-release"]["permissions"], {})

    def test_the_gates_of_the_release_job_are_what_they_were(self) -> None:
        job = RELEASE["jobs"]["github-release"]
        self.assertEqual(job["environment"], "release")
        self.assertEqual(job["needs"], ["verify-tag", "stage-release"])
        self.assertEqual(job["env"]["TAG"], "${{ needs.verify-tag.outputs.tag }}")

    def test_the_docs_job_waits_for_the_release_and_reads_the_tag_as_the_release_job_does(
        self,
    ) -> None:
        job = RELEASE["jobs"][DOCS_JOB]
        # It starts only once github-release has passed, which fails unless GitHub reports
        # the Release as published and immutable, and it takes the tag from verify-tag
        # through env, as that job does, and does not derive it again.
        self.assertEqual(sorted(job["needs"]), ["github-release", "verify-tag"])
        self.assertEqual(job["env"], {"TAG": "${{ needs.verify-tag.outputs.tag }}"})
        self.assertEqual(job["env"]["TAG"], RELEASE["jobs"]["github-release"]["env"]["TAG"])
        # The reviewer approved the release environment once, for the job before it. An
        # environment of its own would ask for that approval a second time.
        for key in ("environment", "if", "continue-on-error"):
            self.assertNotIn(key, job)

    def test_one_step_starts_the_docs_run_and_it_is_the_one_step_of_the_docs_job(self) -> None:
        starters = [
            (job_id, step["name"])
            for job_id, job in RELEASE["jobs"].items()
            for step in job["steps"]
            if "gh workflow run docs-deploy.yml" in step.get("run", "")
        ]
        self.assertEqual(starters, [(DOCS_JOB, DISPATCH)])
        steps = RELEASE["jobs"][DOCS_JOB]["steps"]
        self.assertEqual([step["name"] for step in steps], [DISPATCH])
        # github-release ends in the step that publishes the Release and starts nothing.
        self.assertEqual(RELEASE["jobs"]["github-release"]["steps"][-1]["name"], RELEASE_STEP)
        step = steps[0]
        self.assertEqual(step["env"], {"GH_TOKEN": "${{ github.token }}"})
        self.assertIn('gh workflow run docs-deploy.yml --ref main -f tag="${TAG}"', step["run"])
        # A step that is skipped, or whose failure the workflow drops, would let a release
        # go with no docs run and no word. The refusal of a dispatch is handled in the
        # shell of the step, and the tests below run that shell.
        for key in ("if", "continue-on-error"):
            self.assertNotIn(key, step)

    def dispatch(
        self, tag: str, mode: str = "", **extra: str
    ) -> subprocess.CompletedProcess[str]:
        step = step_named(RELEASE["jobs"][DOCS_JOB], DISPATCH)
        # GitHub sets GITHUB_SERVER_URL on every run, and the step reads it with no
        # fallback, so the run of the step sets it as well, to github.com unless told.
        values = {
            "TAG": tag,
            "GH_REPO": "owner/repo",
            "GITHUB_SERVER_URL": "https://github.com",
            "FAKE_GH_MODE": mode,
            "GITHUB_STEP_SUMMARY": str(self.summary),
            **extra,
        }
        return self.run_step(step, self.dir, self.env(**values))

    def test_a_stable_release_starts_the_docs_run_on_main_with_its_tag(self) -> None:
        done = self.dispatch("v1.2.3")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(
            self.gh_calls(), ["workflow run docs-deploy.yml --ref main -f tag=v1.2.3"]
        )
        # An accepted dispatch writes nothing to stderr, no workflow command and nothing on
        # the summary of the run. The log says where the runs of the workflow are listed,
        # since gh returns no run id.
        self.assertIn("Started docs-deploy.yml on main for v1.2.3.", done.stdout)
        self.assertIn(
            "https://github.com/owner/repo/actions/workflows/docs-deploy.yml", done.stdout
        )
        self.assertEqual(done.stderr, "")
        self.assertNotIn("::", done.stdout)
        self.assertFalse(self.summary.exists())

    def test_the_address_of_the_runs_is_on_the_server_that_the_run_names(self) -> None:
        done = self.dispatch("v1.2.3", GITHUB_SERVER_URL="https://git.example.test")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn(
            "https://git.example.test/owner/repo/actions/workflows/docs-deploy.yml", done.stdout
        )
        self.assertNotIn("https://github.com/", done.stdout)

    def test_a_prerelease_starts_nothing_and_the_step_passes(self) -> None:
        for tag in ("v1.2.3-rc.1", "v1.2.3-beta.2", "v1.2.3-alpha.1"):
            with self.subTest(tag=tag):
                self.gh_log.unlink(missing_ok=True)
                done = self.dispatch(tag)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(self.gh_calls(), [])
                self.assertIn("prerelease", done.stdout)

    def test_a_dispatch_that_gh_refuses_fails_the_step(self) -> None:
        # The Release is published and locked by then, and github-release has passed. The
        # step ends red, so that the run shows that the docs run is owed. It says nothing
        # on stdout: not that it started a run, not where the runs are listed, and no
        # workflow command.
        done = self.dispatch("v1.2.3", mode="missing")
        self.assertEqual(done.returncode, 1, done.stderr)
        self.assertEqual(
            self.gh_calls(), ["workflow run docs-deploy.yml --ref main -f tag=v1.2.3"]
        )
        self.assertEqual(done.stdout, "")

    def test_a_refused_dispatch_leaves_the_command_that_starts_the_run_by_hand(
        self,
    ) -> None:
        done = self.dispatch("v1.2.3", mode="missing")
        self.assertEqual(done.returncode, 1, done.stderr)
        by_hand = "gh workflow run docs-deploy.yml --ref main -f tag=v1.2.3"
        # The log and the summary of the run both name the command as a person types it,
        # the step writes the summary before it stops, and the command is the call that gh
        # refused. The stand-in gh says nothing of the kind, so the log line is the step's.
        self.assertIn(f"Start it by hand: {by_hand}", done.stderr)
        summary = self.summary.read_text(encoding="utf-8")
        self.assertIn("The docs of v1.2.3 are not published yet", summary)
        self.assertIn(f"`{by_hand}`", summary)
        self.assertEqual(self.gh_calls(), [by_hand.removeprefix("gh ")])


if __name__ == "__main__":
    unittest.main()

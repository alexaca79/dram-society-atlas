import os
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path


WORKFLOW = (Path(__file__).resolve().parents[1] / ".github" / "workflows" / "ledger.yml").read_text()
GIT = shutil.which("git")
BASH = shutil.which("bash")
if os.name == "nt" and GIT:
    git_bash = Path(GIT).resolve().parents[1] / "bin" / "bash.exe"
    if git_bash.exists():
        BASH = str(git_bash)


def step_script(name):
    match = re.search(
        rf"      - name: {re.escape(name)}\n.*?        run: \|\n((?:          [^\n]*\n|\n)+)",
        WORKFLOW,
        re.DOTALL,
    )
    if not match:
        raise AssertionError(f"Missing workflow script: {name}")
    return textwrap.dedent(match[1])


@unittest.skipUnless(GIT and BASH, "Git and Bash are required for deployment tests")
class PagesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.remote = self.root / "remote.git"
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.run_git(self.root, "init", "--bare", str(self.remote))
        self.run_git(self.repo, "init", "-b", "main")
        self.run_git(self.repo, "config", "user.name", "Deployment test")
        self.run_git(self.repo, "config", "user.email", "test@example.invalid")
        self.run_git(self.repo, "remote", "add", "origin", str(self.remote))
        self.site = self.repo / "site"
        self.site.mkdir()
        (self.site / "index.html").write_text("first release")
        (self.site / "obsolete.css").write_text("old style")
        (self.repo / "source.txt").write_text("not published")
        self.run_git(self.repo, "add", "--all")
        self.run_git(self.repo, "commit", "-m", "Initial source")
        self.env = {
            **os.environ,
            "RUNNER_TEMP": str(self.root),
            "GITHUB_STEP_SUMMARY": str(self.root / "summary.txt"),
        }

    def run_git(self, cwd, *args):
        repository = ["--git-dir", str(self.remote)] if cwd == self.remote else []
        return subprocess.run(
            [GIT, *repository, *args], cwd=cwd, check=True, capture_output=True, text=True
        ).stdout.strip()

    def run_script(self, name, prefix=""):
        return subprocess.run(
            [BASH, "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", prefix + step_script(name)],
            cwd=self.repo, env=self.env, check=True, capture_output=True, text=True,
        )

    def test_generated_branch_contains_only_site_and_preserves_release_history(self):
        source_head = self.run_git(self.repo, "rev-parse", "HEAD")
        self.run_script("Save the generated website to gh-pages")
        first = self.run_git(self.remote, "rev-parse", "gh-pages")
        self.assertEqual(
            self.run_git(self.remote, "ls-tree", "--name-only", "gh-pages").splitlines(),
            [".nojekyll", "index.html", "obsolete.css"],
        )
        self.assertEqual(self.run_git(self.repo, "rev-parse", "HEAD"), source_head)
        self.assertEqual(self.run_git(self.repo, "diff", "--cached"), "")

        (self.site / "obsolete.css").unlink()
        (self.site / "index.html").write_text("second release")
        self.run_script("Save the generated website to gh-pages")
        second = self.run_git(self.remote, "rev-parse", "gh-pages")
        self.assertNotEqual(first, second)
        self.assertEqual(self.run_git(self.remote, "rev-parse", "gh-pages^"), first)
        self.assertEqual(
            self.run_git(self.remote, "ls-tree", "--name-only", "gh-pages").splitlines(),
            [".nojekyll", "index.html"],
        )
        self.assertEqual(self.run_git(self.remote, "show", "gh-pages:index.html"), "second release")
        self.run_script("Save the generated website to gh-pages")
        self.assertEqual(self.run_git(self.remote, "rev-parse", "gh-pages"), second)

    def aggregate_repo(self):
        """Tracked read models, normalised to LF like the real repository."""
        self.run_git(self.repo, "config", "core.autocrlf", "false")
        (self.repo / ".gitattributes").write_text("* text=auto eol=lf\n")
        for name in ("site/data/ledger.json", "site/data/members.json", "site/data/history.csv",
                     "sources/archive.json", "sources/catalogue.json"):
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"line one\nline two\n")
        self.run_git(self.repo, "add", "--all")
        self.run_git(self.repo, "commit", "-m", "Tracked aggregates")
        self.run_git(self.repo, "push", "origin", "HEAD:main")
        return self.run_git(self.repo, "rev-parse", "HEAD")

    def test_aggregates_that_differ_only_by_line_endings_are_not_a_failed_commit(self):
        head = self.aggregate_repo()
        # The CSV writer emits CRLF; git reports the file as modified but normalises it back to the commit.
        (self.repo / "site/data/history.csv").write_bytes(b"line one\r\nline two\r\n")
        self.run_script("Save only changed public aggregates")
        self.assertEqual(self.run_git(self.repo, "rev-parse", "HEAD"), head)
        self.assertEqual(self.run_git(self.remote, "rev-parse", "main"), head)

    def test_changed_aggregates_are_committed_and_pushed(self):
        head = self.aggregate_repo()
        (self.repo / "site/data/ledger.json").write_bytes(b"line one\nchanged\n")
        self.run_script("Save only changed public aggregates")
        pushed = self.run_git(self.remote, "rev-parse", "main")
        self.assertNotEqual(pushed, head)
        self.assertEqual(self.run_git(self.repo, "rev-parse", "HEAD"), pushed)
        self.assertEqual(self.run_git(self.remote, "show", "main:site/data/ledger.json"), "line one\nchanged")

    def test_push_and_manual_always_publish_but_unchanged_schedule_skips(self):
        prefix = 'curl() { cp site/data/ledger.json "$RUNNER_TEMP/live.json"; }\n'
        (self.site / "data").mkdir()
        (self.site / "data" / "ledger.json").write_text("{}")
        for event, expected in [
            ("push", "true"),
            ("workflow_dispatch", "true"),
            ("schedule", "false"),
        ]:
            with self.subTest(event=event):
                output = self.root / f"{event}.txt"
                self.env.update(GITHUB_EVENT_NAME=event, GITHUB_OUTPUT=str(output))
                self.run_script("Decide whether a deployment is needed", prefix)
                self.assertEqual(output.read_text().strip(), f"publish={expected}")

    def test_changed_or_unavailable_live_snapshot_publishes_on_schedule(self):
        (self.site / "data").mkdir()
        (self.site / "data" / "ledger.json").write_text("{}")
        for prefix in [
            'curl() { echo changed > "$RUNNER_TEMP/live.json"; }\n',
            "curl() { return 22; }\n",
        ]:
            with self.subTest(prefix=prefix):
                output = self.root / "schedule.txt"
                output.write_text("")
                self.env.update(GITHUB_EVENT_NAME="schedule", GITHUB_OUTPUT=str(output))
                self.run_script("Decide whether a deployment is needed", prefix)
                self.assertEqual(output.read_text().strip(), "publish=true")

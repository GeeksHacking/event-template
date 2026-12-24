"""Exercise the dormant workflow with local Git repositories and a fake gh."""
import json
import os
from pathlib import Path
import subprocess as sp
import tempfile
import unittest

import yaml


ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = yaml.safe_load(Path(__file__).with_name("backport-template.yml").read_text())
STEPS = WORKFLOW["jobs"]["backport"]["steps"]
GATE = next(step["run"] for step in STEPS if step.get("id") == "gate")
SERVICE = "apps/event-service/src/event/station-messages.ts"
WEB = "apps/event-web/src/lib/csv.ts"
CUSTOM = ["apps/event-web/src/starter/profile.ts", "apps/event-service/src/starter.ts",
          "apps/event-web/src/lib/theme.ts", "apps/event-service/src/event/map.ts"]
TEST = "apps/event-service/src/lib/validate.test.ts"


def git(*args):
    return sp.check_output(["git", *args])


class Backport(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(temp.name)
        self.env = dict(os.environ, RUNNER_TEMP=temp.name, GITHUB_REPOSITORY="GeeksHacking/trial",
                        PR="42", PATH=temp.name + os.pathsep + os.environ["PATH"])
        git("init", "-q", "-b", "main", "template")
        os.chdir("template")
        for name in [SERVICE, WEB, *CUSTOM]:
            Path(name).parent.mkdir(parents=True, exist_ok=True)
            Path(name).write_bytes((ROOT / name).read_bytes())
        git("add", ".")
        git("-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base")

    def stage(self, changes, *, count=None, conflict=False, status=None):
        # Each case starts from the temporary template, even after a conflict.
        git("reset", "--hard", "HEAD")
        manifest = []
        for name, data in changes.items():
            path = Path(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            exists = path.exists()
            if data == "link":
                path.unlink()
                path.symlink_to("other")
            elif data == "executable":
                path.chmod(0o755)
            elif data is None:
                path.unlink()
            else:
                with path.open("ab") as output:
                    output.write(data)
            manifest.append(dict(filename=name, status=status or ("modified" if exists else "added"),
                                 additions=1, deletions=0))
        git("add", "-A")
        Path("../change.diff").write_bytes(git("diff", "--cached", "--binary"))
        git("reset", "--hard", "HEAD")
        if conflict:
            Path(SERVICE).write_text("diverged\n")
            git("add", SERVICE)
        Path("../files.json").write_text(json.dumps(manifest))
        Path("../count").write_text(str(len(manifest) if count is None else count))
        return sp.run(["bash", "-eo", "pipefail", "-c", GATE], env=self.env, capture_output=True)

    def test_workflow_guards(self):
        job = WORKFLOW["jobs"]["backport"]
        self.assertEqual(job["environment"], "template-backport")
        self.assertEqual(WORKFLOW["permissions"], {"pull-requests": "read"})
        for guard in ["vars.ENABLE_TEMPLATE_BACKPORT == 'true'", "repository_owner == 'GeeksHacking'",
                      "repository != 'GeeksHacking/event-template'", "repository.visibility == 'public'",
                      "pull_request.merged", "head.repo.full_name == github.repository",
                      "contains(github.event.pull_request.labels.*.name, 'backport-template')"]:
            self.assertIn(guard, job["if"])
        self.assertLess(STEPS.index(next(s for s in STEPS if s.get("id") == "gate")),
                        STEPS.index(next(s for s in STEPS if s.get("id") == "app")))

    def test_mixed(self):
        for name in ["sponsor.png", ".github/workflows/ci.yml", *CUSTOM,
                     "apps/event-web/src/lib/sponsors.test.ts",
                     "apps/event-service/src/event/questions.test.ts", "apps/event-web/src/lib/new.ts",
                     "apps/event-web/src/lib/.hidden.test.ts", "apps/event-service/src/lib/a b.test.ts"]:
            with self.subTest(name=name):
                self.assertNotEqual(self.stage({WEB: b"fix\n", name: b"event\n"}).returncode, 0)

    def test_unsafe(self):
        for data in ["link", "executable", b"\0binary", None, b"two\nlines\n"]:
            with self.subTest(data=data):
                self.assertNotEqual(self.stage({SERVICE: data}).returncode, 0)
        for options in [dict(count=2), dict(conflict=True), dict(status="renamed"), dict(status="removed")]:
            with self.subTest(options=options):
                self.assertNotEqual(self.stage({SERVICE: b"fix\n"}, **options).returncode, 0)
        self.assertNotEqual(self.stage({}).returncode, 0)

    def test_draft_and_rerun(self):
        changes = {SERVICE: b"// fix\n", WEB: b"// fix\n", TEST: b"// regression\n"}
        result = self.stage(changes)
        self.assertEqual(result.returncode, 0, result.stderr)
        git("init", "--bare", "-q", "../origin")
        git("remote", "add", "origin", "../origin")
        gh = Path("../gh")
        gh.write_text("""#!/bin/bash
set -eu
case "$1 $2" in
  "pr list") if test -f ../draft; then echo 1; else echo 0; fi ;;
  "pr create") echo "$*" >> ../draft ;;
  *) exit 1 ;;
esac
""")
        gh.chmod(0o755)
        for _ in range(2):
            sp.run(["bash", "-eo", "pipefail", "-c", STEPS[-1]["run"]], env=self.env, check=True)
        draft = Path("../draft").read_text()
        self.assertEqual(draft.count("pr create"), 1)
        self.assertIn("-R GeeksHacking/event-template --draft --base main --head backport/trial-42", draft)
        self.assertIn("https://github.com/GeeksHacking/trial/pull/42", draft)
        self.assertEqual(set(git("diff", "--name-only", "HEAD^", "HEAD").decode().splitlines()), set(changes))
        self.assertEqual(git("--git-dir=../origin", "rev-parse", "refs/heads/backport/trial-42"),
                         git("rev-parse", "HEAD"))


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Cases of uv-lock-cooldown.py, with a throwaway repository and an index served from local files."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uv-lock-cooldown.py")
PYPI = "https://pypi.org/simple"


def ago(days):
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def package(name, version, *uploads, source=f'{{ registry = "{PYPI}" }}'):
    wheels = ", ".join(
        f'{{ url = "https://example.invalid/{i}.whl"' + (f', upload-time = "{up}"' if up else "") + " }"
        for i, up in enumerate(uploads))
    return f'[[package]]\nname = "{name}"\nversion = "{version}"\nsource = {source}\nwheels = [{wheels}]\n'


class Cooldown(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name)
        self.allow = self.repo / "allow.toml"
        self.index = self.repo / "index"
        self.git("init", "-q")
        self.old = package("kept", "1.0", ago(1))
        self.lock(self.old)
        self.git("add", "uv.lock")
        self.git("commit", "-q", "-m", "chore: base")

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args], cwd=self.repo,
                       check=True, capture_output=True)

    def lock(self, *entries):
        local = package("app", "0.1", source='{ editable = "." }')
        (self.repo / "uv.lock").write_text("version = 1\n" + local + "".join(entries), encoding="utf-8")

    def run_check(self, *args, base="HEAD"):
        result = subprocess.run(
            [sys.executable, SCRIPT, base, "--lock", "uv.lock", "--allow", str(self.allow),
             "--index-url", self.index.as_uri(), *args],
            cwd=self.repo, capture_output=True, encoding="utf-8")
        return result.returncode, result.stdout

    def test_unchanged_lock_passes(self):
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("0 new package version(s)", out)

    def test_old_version_passes(self):
        self.lock(self.old, package("fresh", "2.0", ago(8)))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("1 new package version(s)", out)

    def test_new_version_fails(self):
        self.lock(package("kept", "1.1", ago(2)))
        code, out = self.run_check()
        self.assertEqual(1, code, out)
        self.assertIn("kept 1.1 was published", out)

    def test_newest_file_of_the_version_counts(self):
        self.lock(self.old, package("fresh", "2.0", ago(30), ago(1)))
        self.assertEqual(1, self.run_check()[0])

    def test_days_is_a_parameter(self):
        self.lock(self.old, package("fresh", "2.0", ago(2)))
        self.assertEqual(0, self.run_check("--days", "1")[0])

    def test_allow_list_lets_one_version_pass(self):
        self.lock(self.old, package("Fresh_Lib", "2.0", ago(1)))
        self.allow.write_text('[[allow]]\nname = "fresh-lib"\nversion = "2.0"\nreason = "security fix"\n',
                              encoding="utf-8")
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("allowed: fresh-lib 2.0 (security fix)", out)
        self.lock(self.old, package("fresh-lib", "2.1", ago(1)))
        self.assertEqual(1, self.run_check()[0])

    def test_allow_entry_without_reason_is_refused(self):
        self.allow.write_text('[[allow]]\nname = "kept"\nversion = "1.0"\n', encoding="utf-8")
        self.assertEqual(2, self.run_check()[0])

    def test_index_dates_a_version_without_upload_time(self):
        answer = self.index / "fresh" / "2.0" / "json"
        answer.parent.mkdir(parents=True)
        answer.write_text(json.dumps({"urls": [{"upload_time_iso_8601": ago(1)}]}), encoding="utf-8")
        self.lock(self.old, package("fresh", "2.0", None))
        code, out = self.run_check()
        self.assertEqual(1, code, out)

    def test_index_failure_is_a_warning(self):
        self.lock(self.old, package("fresh", "2.0", None))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("::warning file=uv.lock::age of fresh 2.0 not checked", out)
        self.assertIn("1 not checked", out)

    def test_git_source_is_a_warning(self):
        self.lock(self.old, package("fresh", "2.0", source='{ git = "https://example.invalid/r.git" }'))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("::warning", out)

    def test_missing_base_commit_fails(self):
        self.assertEqual(2, self.run_check(base="0" * 40)[0])


if __name__ == "__main__":
    unittest.main()

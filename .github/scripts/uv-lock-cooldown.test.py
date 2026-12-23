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


def package(name, version, *uploads, source=f'{{ registry = "{PYPI}" }}', hashes=()):
    wheels = ", ".join(
        f'{{ url = "https://example.invalid/{i}.whl"' + (f', upload-time = "{up}"' if up else "")
        + (f', hash = "sha256:{hashes[i]}"' if i < len(hashes) else "") + " }"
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

    def serve(self, *files, name="fresh", version="2.0"):
        """Each file is (upload time, sha256 or None)."""
        urls = [{"upload_time_iso_8601": up, **({"digests": {"sha256": sha}} if sha else {})} for up, sha in files]
        answer = self.index / name / version / "json"
        answer.parent.mkdir(parents=True)
        answer.write_text(json.dumps({"urls": urls}), encoding="utf-8")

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
        self.serve((ago(1), None))
        self.lock(self.old, package("fresh", "2.0", None))
        code, out = self.run_check()
        self.assertEqual(1, code, out)

    def test_index_failure_is_a_warning(self):
        self.lock(self.old, package("fresh", "2.0", None))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("::warning file=uv.lock::age of fresh 2.0 not checked", out)
        self.assertIn("1 not checked", out)

    def test_index_date_wins_over_the_lock(self):
        self.serve((ago(1), None))
        self.lock(self.old, package("fresh", "2.0", ago(30)))
        code, out = self.run_check()
        self.assertEqual(1, code, out)
        self.assertIn("fresh 2.0 was published", out)
        self.assertIn("::warning file=uv.lock::upload time of fresh 2.0 in the lock is older than", out)

    def test_close_dates_do_not_warn(self):
        self.serve((ago(29.5), None))
        self.lock(self.old, package("fresh", "2.0", ago(30)))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertNotIn("::warning", out)

    def test_unreachable_index_falls_back_to_the_lock(self):
        self.lock(self.old, package("fresh", "2.0", ago(30)))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("::warning file=uv.lock::index not reached for fresh 2.0", out)
        self.assertIn("0 not checked", out)

    def test_strict_refuses_an_unreachable_index(self):
        for upload in (ago(30), None):
            self.lock(self.old, package("fresh", "2.0", upload))
            code, out = self.run_check("--strict")
            self.assertEqual(1, code, out)
            self.assertIn("::error file=uv.lock::index not reached for fresh 2.0", out)
            self.assertIn("1 not checked", out)

    def test_newest_file_with_a_hash_in_the_lock_decides(self):
        self.serve((ago(30), "aa"), (ago(1), "bb"))
        self.lock(self.old, package("fresh", "2.0", ago(30), hashes=("aa",)))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.lock(self.old, package("fresh", "2.0", ago(30), ago(30), hashes=("aa", "bb")))
        self.assertEqual(1, self.run_check()[0])

    def test_no_matching_hash_is_not_checked(self):
        self.serve((ago(30), "aa"))
        self.lock(self.old, package("fresh", "2.0", ago(30), hashes=("cc",)))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("::warning file=uv.lock::age of fresh 2.0 not checked", out)
        self.assertIn("1 not checked", out)

    def test_other_registry_uses_the_lock_time(self):
        self.serve((ago(1), None))
        self.lock(self.old, package("fresh", "2.0", ago(30), source='{ registry = "https://example.invalid/simple" }'))
        code, out = self.run_check("--strict")
        self.assertEqual(0, code, out)
        self.assertNotIn("::warning", out)

    def test_git_source_is_a_warning(self):
        self.lock(self.old, package("fresh", "2.0", source='{ git = "https://example.invalid/r.git" }'))
        code, out = self.run_check()
        self.assertEqual(0, code, out)
        self.assertIn("::warning", out)

    def test_missing_base_commit_fails(self):
        self.assertEqual(2, self.run_check(base="0" * 40)[0])


if __name__ == "__main__":
    unittest.main()

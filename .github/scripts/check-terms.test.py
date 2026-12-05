#!/usr/bin/env python3
"""Casos da conferência de termos (check-terms.py) com uma lista e um repositório de mentira, numa pasta temporária."""
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "check-terms.py")


def git(cwd, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", *args], cwd=cwd, check=True,
                   capture_output=True)


class CheckTerms(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = self.tmp.name
        git(self.repo, "init", "-q")
        self.write("README.md", "hello world\n")
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "chore: start")
        self.base = self.head()

    def tearDown(self):
        self.tmp.cleanup()

    def head(self):
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.repo, capture_output=True, check=True,
                              text=True).stdout.strip()

    def write(self, path, content, mode="w"):
        full = os.path.join(self.repo, path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, mode) as fh:
            fh.write(content)

    def commit(self, message="chore: change"):
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", message)

    def run_check(self, terms, *args):
        env = dict(os.environ, FORBIDDEN_TERMS=terms, PYTHONIOENCODING="utf-8")
        p = subprocess.run([sys.executable, SCRIPT, *args], cwd=self.repo, env=env, capture_output=True,
                           encoding="utf-8")
        return p.returncode, p.stdout + p.stderr

    def test_empty_list_fails_closed(self):
        code, out = self.run_check("")
        self.assertEqual(code, 1)
        self.assertIn("ausente ou vazia", out)

    def test_clean_tree_passes(self):
        code, out = self.run_check("# comment\nzorblat\n")
        self.assertEqual(code, 0, out)

    def test_literal_match_fails_and_never_prints_the_term(self):
        self.write("src/a.txt", "the Zorblat module\n")
        self.commit()
        code, out = self.run_check("zorblat\n")
        self.assertEqual(code, 1)
        self.assertNotIn("orblat", out.lower())
        self.assertNotIn("src/a.txt", out)

    def test_whole_word_only(self):
        self.write("src/a.txt", "zorblatting\n")
        self.commit()
        code, out = self.run_check("zorblat\n")
        self.assertEqual(code, 0, out)

    def test_slash_and_backslash_are_the_same_separator(self):
        self.write("src/a.txt", "C:\\qux\\zorb\n")
        self.commit()
        code, _ = self.run_check("qux/zorb\n")
        self.assertEqual(code, 1)

    def test_regex_rule(self):
        self.write("src/a.txt", "id ZB-1234\n")
        self.commit()
        code, _ = self.run_check("re:zb-\\d{4}\n")
        self.assertEqual(code, 1)

    def test_invalid_regex_fails_closed(self):
        code, out = self.run_check("re:(\n")
        self.assertEqual(code, 1)
        self.assertIn("regra inválida", out)

    def test_exception_covers_only_its_rule_and_glob(self):
        self.write("shop/a.txt", "zorblat\n")
        self.write("LICENSE", "quxbar\n")
        self.commit()
        code, out = self.run_check("zorblat\nquxbar\nallow:1 shop/*\nallow:2 LICENSE\n")
        self.assertEqual(code, 0, out)
        self.write("other/b.txt", "zorblat\n")
        self.commit()
        code, _ = self.run_check("zorblat\nquxbar\nallow:1 shop/*\nallow:2 LICENSE\n")
        self.assertEqual(code, 1)
        code, _ = self.run_check("zorblat\nquxbar\nallow:2 shop/*\nallow:2 LICENSE\nallow:2 other/*\n")
        self.assertEqual(code, 1)

    def test_exception_pointing_to_no_rule_fails_closed(self):
        code, out = self.run_check("zorblat\nallow:5 shop/*\n")
        self.assertEqual(code, 1)
        self.assertIn("não aponta para uma regra", out)

    def test_malformed_exception_fails_closed(self):
        code, out = self.run_check("zorblat\nallow:x\n")
        self.assertEqual(code, 1)
        self.assertIn("mal formada", out)

    def test_binary_files_are_skipped(self):
        self.write("img/a.png", b"\x89PNG\x00\x00zorblat\x00", mode="wb")
        self.commit()
        code, out = self.run_check("zorblat\n")
        self.assertEqual(code, 0, out)
        self.assertIn("binários pulados: 1", out)

    def test_commit_messages_are_scanned_without_exceptions(self):
        self.write("shop/a.txt", "x\n")
        self.commit("feat: add zorblat support")
        code, _ = self.run_check("zorblat\nallow:1 shop/*\nallow:1 *\n", self.base, self.head())
        self.assertEqual(code, 1)
        code, out = self.run_check("zorblat\n")
        self.assertEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main(verbosity=2)

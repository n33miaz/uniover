#!/usr/bin/env python3
"""Fail when a uv.lock brings a package version published less than N days ago.

Dependabot's cooldown only holds back direct dependencies; a transitive release can enter through the lock file on the
day it is published. The check compares the lock in the working tree with the one in a base commit and dates each new
version by its newest file: the upload times in the lock or, without them, the answer of the package index. A version
that cannot be dated is a warning. A release that has to pass early (a security fix) goes in the allow list.

Usage: uv-lock-cooldown.py BASE_SHA [--days 7] [--lock apps/agent/uv.lock] [--allow <file>]
Exit: 0 passed, 1 a version is too recent, 2 the check could not run.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tomllib
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

DEFAULT_DAYS = 7
DEFAULT_LOCK = "apps/agent/uv.lock"
DEFAULT_ALLOW = os.path.join(os.path.dirname(os.path.abspath(__file__)), "uv-lock-cooldown-allow.toml")
PYPI = "https://pypi.org/simple"


class Broken(Exception):
    pass


def normalize(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def packages(text):
    """{(name, version, source): package} for everything that comes from outside the repository."""
    found = {}
    for package in tomllib.loads(text).get("package", []):
        source = package.get("source", {})
        if {"editable", "virtual", "directory"} & source.keys():
            continue
        key = (normalize(package["name"]), package.get("version", ""), json.dumps(source, sort_keys=True))
        found[key] = package
    return found


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, encoding="utf-8")


def base_lock(base, path):
    if git("cat-file", "-e", f"{base}^{{commit}}").returncode != 0:
        raise Broken(f"base commit {base!r} is not available")
    if git("cat-file", "-e", f"{base}:{path}").returncode != 0:
        return ""
    shown = git("show", f"{base}:{path}")
    if shown.returncode != 0:
        raise Broken(f"cannot read {path} at {base}: {shown.stderr.strip()}")
    return shown.stdout


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def index_times(index_url, name, version):
    url = f"{index_url.rstrip('/')}/{urllib.parse.quote(name)}/{urllib.parse.quote(version)}/json"
    with urllib.request.urlopen(url, timeout=20) as response:
        return [file["upload_time_iso_8601"] for file in json.load(response)["urls"]]


def published(package, index_url):
    """When the newest file of the version was uploaded; raises when nothing can tell."""
    files = [package.get("sdist", {}), *package.get("wheels", [])]
    times = [file["upload-time"] for file in files if "upload-time" in file]
    if not times:
        if package.get("source", {}).get("registry") != PYPI:
            raise ValueError("no upload time in the lock and the source is not PyPI")
        times = index_times(index_url, package["name"], package["version"])
    if not times:
        raise ValueError("the index lists no file for this version")
    return max(parse_time(time) for time in times)


def allowed(path):
    """{(name, version): reason}."""
    if not os.path.exists(path):
        return {}
    with open(path, "rb") as handle:
        entries = tomllib.load(handle).get("allow", [])
    result = {}
    for entry in entries:
        values = [str(entry.get(field, "")).strip() for field in ("name", "version", "reason")]
        if not all(values):
            raise Broken(f"every entry of {path} needs name, version and reason")
        result[(normalize(values[0]), values[1])] = values[2]
    return result


def check(args):
    try:
        with open(args.lock, encoding="utf-8") as handle:
            head = packages(handle.read())
        base = packages(base_lock(args.base, args.lock))
        exceptions = allowed(args.allow)
    except (OSError, tomllib.TOMLDecodeError) as error:
        raise Broken(str(error)) from error

    new = sorted(key for key in head if key not in base)
    now = datetime.now(timezone.utc)
    recent = unknown = 0
    for key in new:
        name, version, _ = key
        label = f"{name} {version}"
        if (name, version) in exceptions:
            print(f"allowed: {label} ({exceptions[(name, version)]})")
            continue
        try:
            when = published(head[key], args.index_url)
            age = now - when
        except (OSError, ValueError, KeyError, TypeError) as error:
            unknown += 1
            print(f"::warning file={args.lock}::age of {label} not checked: {error}")
            continue
        if age < timedelta(days=args.days):
            recent += 1
            print(f"::error file={args.lock}::{label} was published {when:%Y-%m-%d %H:%M} UTC, "
                  f"less than {args.days} days ago")

    print(f"{len(new)} new package version(s) in {args.lock}: {recent} too recent, {unknown} not checked")
    if recent:
        print("Wait for the cooldown to pass or, for a security fix, add name, version and reason to "
              ".github/scripts/uv-lock-cooldown-allow.toml")
    return 1 if recent else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("base", help="commit to compare the lock with")
    parser.add_argument("--days", type=int, default=DEFAULT_DAYS)
    parser.add_argument("--lock", default=DEFAULT_LOCK, help="path relative to the repository root")
    parser.add_argument("--allow", default=DEFAULT_ALLOW)
    parser.add_argument("--index-url", default="https://pypi.org/pypi", help="base of the index JSON API")
    try:
        return check(parser.parse_args())
    except Broken as error:
        print(f"::error::uv.lock cooldown check could not run: {error}")
        return 2


if __name__ == "__main__":
    sys.exit(main())

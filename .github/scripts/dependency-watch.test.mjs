// Tests that dependabot.yml covers every folder with dependencies: each npm and uv lock file, C# project and Gradle
// settings file tracked by git has an entry of its ecosystem, or an exception below with its reason.
// Usage: node --test .github/scripts/dependency-watch.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cooldownDays = 7;

/** Folders that need no entry, as '<ecosystem> <folder>': '<reason>'. Example: 'npm /tools/demo': 'never installed'. */
const exceptions = {};

/** The files that mark a folder with dependencies. Dependabot searches the subfolders of an entry only for NuGet. */
const manifests = [
  { ecosystem: 'npm', file: /^package-lock\.json$/ },
  { ecosystem: 'nuget', file: /\.csproj$/, subfolders: true },
  { ecosystem: 'uv', file: /^uv\.lock$/ },
  { ecosystem: 'gradle', file: /^settings\.gradle(\.kts)?$/ },
];

/** The entries of dependabot.yml, which writes one `directory` per entry and no quotes around it. */
function readEntries(text) {
  const blocks = text.replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '').split(/^ {2}- (?=package-ecosystem: )/m).slice(1);
  return blocks.map((block) => ({
    ecosystem: block.match(/^package-ecosystem: (\S+)$/m)?.[1],
    directory: block.match(/^ {4}directory: (\/\S*)$/m)?.[1],
    branch: block.match(/^ {4}target-branch: (\S+)$/m)?.[1],
    cooldown: Number(block.match(/^ {4}cooldown:\n {6}default-days: (\d+)$/m)?.[1]),
  }));
}

/** The folders with dependencies, as '<ecosystem> <folder>', that no entry covers. */
function uncovered(files, entries) {
  const missing = files.flatMap((path) => {
    const slash = path.lastIndexOf('/');
    const folder = `/${path.slice(0, Math.max(slash, 0))}`;
    return manifests
      .filter(({ file }) => file.test(path.slice(slash + 1)))
      .filter(({ ecosystem, subfolders }) => !entries.some((entry) => entry.ecosystem === ecosystem
        && (entry.directory === folder || (subfolders && `${folder}/`.startsWith(`${entry.directory.replace(/\/$/, '')}/`)))))
      .map(({ ecosystem }) => `${ecosystem} ${folder}`);
  });
  return [...new Set(missing)].sort();
}

const entries = readEntries(readFileSync(join(root, '.github/dependabot.yml'), 'utf8'));
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);

describe('dependabot.yml', () => {
  test('covers every tracked folder with dependencies', () => {
    assert.deepEqual(uncovered(tracked, entries).filter((folder) => !(folder in exceptions)), []);
  });

  test('every exception has a reason and is still needed', () => {
    const missing = uncovered(tracked, entries);
    for (const [folder, reason] of Object.entries(exceptions)) {
      assert.ok(reason.trim(), `${folder} has a reason`);
      assert.ok(missing.includes(folder), `${folder} is tracked and has no entry`);
    }
  });

  test(`every entry targets develop and waits ${cooldownDays} days before proposing a version`, () => {
    assert.ok(entries.length > 0);
    for (const { ecosystem, directory, branch, cooldown } of entries) {
      assert.ok(directory, `${ecosystem} has a directory`);
      assert.equal(branch, 'develop', `${ecosystem} ${directory}: target-branch`);
      assert.equal(cooldown, cooldownDays, `${ecosystem} ${directory}: cooldown`);
    }
  });
});

describe('folder coverage', () => {
  const entry = (ecosystem, directory) => ({ ecosystem, directory });

  test('each kind of manifest asks for an entry of its ecosystem', () => {
    const files = ['a/package-lock.json', 'b/B.csproj', 'c/uv.lock', 'd/settings.gradle', 'e/settings.gradle.kts', 'package-lock.json'];
    assert.deepEqual(uncovered(files, []), ['gradle /d', 'gradle /e', 'npm /', 'npm /a', 'nuget /b', 'uv /c']);
    assert.deepEqual(uncovered(files, [entry('npm', '/'), entry('npm', '/a'), entry('nuget', '/b'), entry('uv', '/c'), entry('gradle', '/d'), entry('gradle', '/e')]), []);
  });

  test('an entry covers the subfolders only for NuGet', () => {
    assert.deepEqual(uncovered(['api/src/A/A.csproj'], [entry('nuget', '/api')]), []);
    assert.deepEqual(uncovered(['api/src/A/A.csproj'], [entry('nuget', '/')]), []);
    assert.deepEqual(uncovered(['api-tools/T.csproj'], [entry('nuget', '/api')]), ['nuget /api-tools']);
    assert.deepEqual(uncovered(['app/parity/package-lock.json'], [entry('npm', '/app')]), ['npm /app/parity']);
  });

  test('an entry of another ecosystem and other Gradle files do not count', () => {
    assert.deepEqual(uncovered(['a/package-lock.json'], [entry('gradle', '/a')]), ['npm /a']);
    assert.deepEqual(uncovered(['a/build.gradle', 'a/capacitor.settings.gradle'], []), []);
  });
});

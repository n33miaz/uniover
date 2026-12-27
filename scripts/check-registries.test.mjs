// `node --test scripts/check-registries.test.mjs`: each case copies the real source files into a temp folder (outside
// git), removes one entry from one list and expects the check to name it.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PATHS, agentCompositionFiles, checkRegistries, format } from './check-registries.mjs';
import './check-registries-python.test.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts', 'check-registries.mjs');
const TEMP = process.env.CHECK_REGISTRIES_TMP ?? tmpdir();
const created = [];

function filesToCopy() {
  const files = [
    ...agentCompositionFiles(ROOT),
    ...PATHS.agentBackgroundTests,
    PATHS.tvCommandNames,
    PATHS.tvAuditSource,
    PATHS.webAuditLabels,
    PATHS.webAuditLabelsSpec,
    PATHS.tvPermissionMap,
    PATHS.openapi,
    PATHS.telemetryRoutes,
  ];
  const walk = (dir) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory() && entry.name !== 'bin' && entry.name !== 'obj') walk(path);
      else if (entry.name.endsWith('.cs') && readFileSync(join(ROOT, path), 'utf8').includes('.Map')) files.push(path);
    }
  };
  walk(PATHS.tvModuleDir);
  return [...new Set(files)];
}

const FILES = filesToCopy();
const TV_SEARCH = `${PATHS.agentCompositionDir}/tv_search.py`;

/** A fresh copy of the real files the check reads. */
function fixture() {
  const root = mkdtempSync(join(TEMP, 'check-registries-'));
  created.push({ root, files: [] });
  for (const file of FILES) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(root, file));
    created.at(-1).files.push(file);
  }
  return root;
}

/** Replaces exactly one occurrence of `from` in a fixture file. */
function edit(root, file, from, to = '') {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(text.split(from).length - 1, 1, `expected exactly one "${from.trim()}" in ${file}`);
  writeFileSync(path, text.replace(from, to));
}

/** Removes the line of exactly one permission map entry, found by method and path only. */
function removeRoute(root, method, route) {
  const path = join(root, PATHS.tvPermissionMap);
  const lines = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const isEntry = (line) => line.trimStart().startsWith(`new("${method}", "${route}",`);
  assert.equal(lines.filter(isEntry).length, 1, `expected exactly one "${method} ${route}" entry in ${PATHS.tvPermissionMap}`);
  writeFileSync(path, lines.filter((line) => !isEntry(line)).join('\n'));
}

/** Writes a new file into a fixture and registers it for cleanup. */
function addFile(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
  created.find((c) => c.root === root).files.push(file);
}

const FAKE_ENDPOINT = `${PATHS.tvModuleDir}/Features/Fake/FakeEndpoint.cs`;

function missingNames(root) {
  return checkRegistries(root).missing.map((p) => `${p.list}:${p.name}`);
}

after(() => {
  // Remove only the files this run wrote, then the now-empty folders, deepest first (no recursive delete).
  for (const { root, files } of created) {
    const dirs = new Set();
    for (const file of files) {
      unlinkSync(join(root, file));
      for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) dirs.add(dir);
    }
    for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
      try {
        rmdirSync(join(root, dir));
      } catch {
        // Not empty (someone else's file): leave it.
      }
    }
    try {
      rmdirSync(root);
    } catch {
      // Same.
    }
  }
});

describe('check-registries', () => {
  it('passes on the real tree', () => {
    const result = checkRegistries(ROOT);
    assert.deepEqual(format(result).filter((l) => !l.startsWith('known gap')), []);
  });

  it('passes on a complete copy, and the CLI exits 0', () => {
    const root = fixture();
    assert.deepEqual(missingNames(root), []);
    const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /check-registries: ok/);
  });

  it('agent: a background command missing from the assertion without the ADB', () => {
    const root = fixture();
    edit(root, PATHS.agentCleanupTest, '{"tv.discover.v1", "tv.pair.v1", "tv.select.v1"}', '{"tv.discover.v1", "tv.pair.v1"}');
    assert.deepEqual(missingNames(root), ['agent-background:tv.select.v1']);
  });

  it('agent: an ADB-only background command missing from the assertion with the ADB', () => {
    const root = fixture();
    edit(root, PATHS.agentCleanupTest, '        "tv.livre.v1",\n');
    assert.deepEqual(missingNames(root), ['agent-background:tv.livre.v1']);
  });

  it('agent: a new background command added in code and in no test', () => {
    const root = fixture();
    edit(root, TV_SEARCH, '    setup.background_commands.add("tv.select.v1")\n',
      '    setup.background_commands.add("tv.select.v1")\n    setup.background_commands.add("tv.novo.v1")\n');
    assert.deepEqual(missingNames(root), ['agent-background:tv.novo.v1', 'agent-background:tv.novo.v1']);
  });

  it('agent: a background command added in a new composition module is checked and named with its file', () => {
    const root = fixture();
    const file = `${PATHS.agentCompositionDir}/tv_fake.py`;
    addFile(root, file, 'def attach_fake(setup: TvSetup) -> None:\n    setup.background_commands.add("tv.fake.v1")\n');
    const { missing } = checkRegistries(root);
    assert.deepEqual(missing.map((p) => [p.name, p.source]), [['tv.fake.v1', file], ['tv.fake.v1', file]]);
  });

  it('agent: a sibling module function called by the ADB composition is ADB-only', () => {
    const root = fixture();
    const adbRoot = `${PATHS.agentCompositionDir}/tv.py`;
    addFile(root, `${PATHS.agentCompositionDir}/tv_fake.py`,
      'def attach_fake(setup: TvSetup) -> None:\n    setup.background_commands.add("tv.fake.v1")\n');
    edit(root, adbRoot, 'from uniover_agent.composition.tv_search import ',
      'from uniover_agent.composition.tv_fake import (\n    attach_fake as fake,\n)\nfrom uniover_agent.composition.tv_search import ');
    edit(root, adbRoot, '    setup.background_commands.add("tv.cleanup.v1")\n',
      '    setup.background_commands.add("tv.cleanup.v1")\n    fake(setup)\n');
    // One report, from the assertion with the ADB only.
    assert.deepEqual(missingNames(root), ['agent-background:tv.fake.v1']);
  });

  it('agent: a Samsung background command no test asserts', () => {
    const root = fixture();
    edit(root, 'apps/agent/tests/test_tv_samsung_permission.py',
      '    assert "tv.permission.request.v1" in setup.background_commands\n');
    assert.deepEqual(missingNames(root), ['agent-background:tv.permission.request.v1']);
  });

  it('api: an audit action missing from TvAuditNormalizer.Actions', () => {
    const root = fixture();
    edit(root, PATHS.tvAuditSource, '        TvCommandNames.Select,\n');
    assert.deepEqual(missingNames(root), ['api-audit-actions:tv.select (TvCommandNames.Select)']);
  });

  it('web: an audit action without a label', () => {
    const root = fixture();
    edit(root, PATHS.webAuditLabels, "    case 'tv.select':\n");
    assert.deepEqual(missingNames(root), ['web-audit-labels:tv.select']);
  });

  it('web: an audit action missing from the label spec', () => {
    const root = fixture();
    edit(root, PATHS.webAuditLabelsSpec, "  'tv.select',\n");
    assert.deepEqual(missingNames(root), ['web-audit-labels-spec:tv.select']);
  });

  it('api: a TV route missing from the permission map', () => {
    const root = fixture();
    removeRoute(root, 'POST', '/api/v1/tv/tvs/nearby/select');
    assert.deepEqual(missingNames(root), ['api-permission-map:POST /api/v1/tv/tvs/nearby/select']);
  });

  it('web: a published API route missing from the telemetry routes, and the CLI exits 1 naming it', () => {
    const root = fixture();
    edit(root, PATHS.telemetryRoutes, "  'tv/tvs/nearby/select',\n");
    assert.deepEqual(missingNames(root), ['web-telemetry-routes:/api/v1/tv/tvs/nearby/select']);
    const run = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /MISSING \/api\/v1\/tv\/tvs\/nearby\/select in API_ROUTES: add it to apps\/web\/src\/app\/core\/telemetry\/telemetry-routes\.ts/);
  });

  it('a known gap that gets fixed is reported as stale', () => {
    const root = fixture();
    edit(root, PATHS.webAuditLabels, "    case 'tv.select':\n", "    case 'tv.select':\n    case 'tv.pair':\n");
    const result = checkRegistries(root);
    assert.deepEqual(result.missing, []);
    assert.deepEqual(result.stale, ['web-audit-labels:tv.pair']);
  });

  it('a known gap does not hide the same name in another list', () => {
    const root = fixture();
    edit(root, PATHS.tvAuditSource, '        TvCommandNames.Pair,\n');
    assert.deepEqual(missingNames(root), ['api-audit-actions:tv.pair (TvCommandNames.Pair)']);
  });

  it('a new audit action is reported in every list while known gaps exist', () => {
    const root = fixture();
    edit(root, PATHS.tvCommandNames, '    public const string Pair = "tv.pair";\n',
      '    public const string Pair = "tv.pair";\n    public const string Novo = "tv.novo";\n');
    assert.deepEqual(missingNames(root), [
      'api-audit-actions:tv.novo (TvCommandNames.Novo)',
      'web-audit-labels:tv.novo',
      'web-audit-labels-spec:tv.novo',
    ]);
  });

  it('api: a TV route registered through a string constant is checked', () => {
    const root = fixture();
    addFile(root, FAKE_ENDPOINT, [
      'static class FakeEndpoint',
      '{',
      '    public const string Path = "/api/v1/tv/fake";',
      '    public static void MapFake(this IEndpointRouteBuilder endpoints) =>',
      '        endpoints.MapGet(Path, HandleAsync).RequireAuthorization();',
      '}',
      '',
    ].join('\n'));
    assert.deepEqual(missingNames(root), ['api-permission-map:GET /api/v1/tv/fake']);
  });

  it('api: a TV route whose path cannot be read stops the check', () => {
    const root = fixture();
    addFile(root, FAKE_ENDPOINT, 'static class FakeEndpoint\n{\n    static void M(RouteGroupBuilder g) => g.MapGet(Routes.Fake, H);\n}\n');
    assert.throws(() => checkRegistries(root), /route path is not a string literal or a constant of the same file: Routes\.Fake/);
  });

  it('agent: a background command added through a name stops the check', () => {
    const root = fixture();
    edit(root, TV_SEARCH, '    setup.background_commands.add("tv.select.v1")\n',
      '    setup.background_commands.add("tv.select.v1")\n    setup.background_commands.add(NEW_COMMAND)\n');
    assert.throws(() => checkRegistries(root), /background_commands\.add\(\) argument is not a string literal: NEW_COMMAND/);
  });

  it('api: a TvCommandNames constant the parser cannot read stops the check', () => {
    const root = fixture();
    edit(root, PATHS.tvCommandNames, '    public const string Pair = "tv.pair";\n',
      '    public const string Pair = "tv.pair";\n    public const string Novo = Prefix + ".novo";\n');
    assert.throws(() => checkRegistries(root), /TvCommandNames constant not read as a string literal: Novo/);
  });

  it('stops with an error when an anchor it parses is gone', () => {
    const root = fixture();
    edit(root, PATHS.webAuditLabelsSpec, 'const TV_ACTIONS = [', 'const OTHER = [');
    assert.throws(() => checkRegistries(root), /anchor not found: const TV_ACTIONS/);
  });
});

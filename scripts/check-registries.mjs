#!/usr/bin/env node
// Fails when a command, audit action or route exists in code but is missing from one of the hand-kept lists that
// must mirror it. Plain text parsing, no dependencies: `node scripts/check-registries.mjs [repo-root]`.
//
// Each check names its source of truth (code) and the list that must contain every name from it. A missing name
// prints the name, the list and the file to edit, and the exit code is 1.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PATHS = {
  agentCompositionDir: 'apps/agent/src/uniover_agent/composition',
  agentCleanupTest: 'apps/agent/tests/test_tv_cleanup_composition.py',
  agentBackgroundTests: [
    'apps/agent/tests/test_tv_cleanup_composition.py',
    'apps/agent/tests/test_tv_composition.py',
    'apps/agent/tests/test_tv_samsung_permission.py',
  ],
  tvCommandNames: 'apps/api/src/Modules/Tv/UniOver.Modules.Tv/Domain/CommandAuditEntry.cs',
  tvAuditSource: 'apps/api/src/Modules/Tv/UniOver.Modules.Tv/Audit/TvAuditSource.cs',
  webAuditLabels: 'apps/web/src/app/modules/settings/audit-labels.ts',
  webAuditLabelsSpec: 'apps/web/src/app/modules/settings/audit-labels.spec.ts',
  tvModuleDir: 'apps/api/src/Modules/Tv/UniOver.Modules.Tv',
  tvPermissionMap: 'apps/api/tests/UniOver.IntegrationTests/Tv/TvPermissionMap.cs',
  openapi: 'contracts/http/openapi.json',
  telemetryRoutes: 'apps/web/src/app/core/telemetry/telemetry-routes.ts',
};

// Prefix of the route group in TvModule.cs (`endpoints.MapGroup($"/api/v1/{Name}")`).
export const TV_ROUTE_PREFIX = '/api/v1/tv';

// The agent function that composes the ADB-only part; it and everything it calls are ADB-only.
export const ADB_ROOT_FUNCTION = 'compose_adb';

// Gaps that already exist on develop. Each one is printed on every run, and an entry that is no longer missing
// fails the check so the list only shrinks. Key: `<list id>:<name>`.
export const KNOWN_GAPS = new Set([
  'web-audit-labels:tv.pair',
  'web-audit-labels:tv.power-schedule',
  'web-audit-labels:tv.audit.limit',
  'web-audit-labels-spec:tv.pair',
  'web-audit-labels-spec:tv.power-schedule',
  'web-audit-labels-spec:tv.audit.limit',
]);

const HTTP_VERBS = { Get: 'GET', Post: 'POST', Put: 'PUT', Patch: 'PATCH', Delete: 'DELETE' };

function read(root, path) {
  return readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
}

/** Text between `start` (inclusive search) and the first `end` after it; throws when the anchor is gone. */
function slice(text, start, end, where) {
  const from = text.indexOf(start);
  if (from < 0) throw new Error(`${where}: anchor not found: ${start}`);
  const to = text.indexOf(end, from + start.length);
  if (to < 0) throw new Error(`${where}: end not found after: ${start}`);
  return text.slice(from + start.length, to);
}

function strings(text, quote = '"') {
  const re = quote === '"' ? /"([^"\n]+)"/g : /'([^'\n]+)'/g;
  return [...text.matchAll(re)].map((m) => m[1]);
}

// --- agent: background commands ------------------------------------------------------------------------------------

/** Top-level Python functions of a module: name -> body text. */
export function pythonFunctions(source) {
  const functions = new Map();
  const lines = source.split('\n');
  let name = null;
  let body = [];
  const flush = () => {
    if (name) functions.set(name, body.join('\n'));
  };
  for (const line of lines) {
    const def = /^(?:async\s+)?def\s+(\w+)\s*\(/.exec(line);
    if (def) {
      flush();
      name = def[1];
      body = [line];
    } else if (name && line.length > 0 && !/^\s/.test(line) && !line.startsWith(')')) {
      flush();
      name = null;
      body = [];
    } else if (name) {
      body.push(line);
    }
  }
  flush();
  return functions;
}

/** Paths of the agent composition modules. */
export function agentCompositionFiles(root) {
  return readdirSync(join(root, PATHS.agentCompositionDir))
    .filter((name) => name.endsWith('.py'))
    .sort()
    .map((name) => `${PATHS.agentCompositionDir}/${name}`);
}

/** Names a module imports from its sibling modules: local name -> `<file>:<function>`. */
function siblingImports(source) {
  const names = new Map();
  for (const m of source.matchAll(/^from uniover_agent\.composition\.(\w+) import (?:\(([^)]*)\)|([^(\n]+))/gm)) {
    for (const item of (m[2] ?? m[3]).replace(/#.*/g, '').split(',')) {
      const name = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item);
      if (name) names.set(name[2] ?? name[1], `${PATHS.agentCompositionDir}/${m[1]}.py:${name[1]}`);
    }
  }
  return names;
}

/** Keys of `rootKey` and everything it calls, in its own module or through an import from a sibling module. */
function reachable(functions, rootKey) {
  const seen = new Set();
  const stack = [rootKey];
  while (stack.length > 0) {
    const current = stack.pop();
    if (seen.has(current) || !functions.has(current)) continue;
    seen.add(current);
    const { file, body, imports } = functions.get(current);
    for (const m of body.matchAll(/\b(\w+)\(/g)) {
      const own = `${file}:${m[1]}`;
      stack.push(functions.has(own) ? own : imports.get(m[1]));
    }
  }
  return seen;
}

/** Background commands the composition modules (file -> source) register: each result maps a name to its file. */
export function agentBackgroundSource(sources) {
  const functions = new Map();
  for (const [file, source] of sources) {
    const imports = siblingImports(source);
    for (const [name, body] of pythonFunctions(source)) functions.set(`${file}:${name}`, { file, body, imports });
  }
  const adbRoot = [...functions.keys()].find((key) => key.endsWith(`:${ADB_ROOT_FUNCTION}`));
  if (!adbRoot) throw new Error(`${PATHS.agentCompositionDir}: function ${ADB_ROOT_FUNCTION} not found`);
  const adbOnly = reachable(functions, adbRoot);
  const always = new Map();
  const adb = new Map();
  const literal = new Map();
  for (const [key, { file, body }] of functions) {
    for (const m of body.matchAll(/background_commands\.add\(\s*([^)]*?)\s*\)/g)) {
      const name = /^"([^"]+)"$/.exec(m[1]);
      // A name that is not a literal would be skipped silently and hide a missing entry: stop instead.
      if (!name) throw new Error(`${file}: background_commands.add() argument is not a string literal: ${m[1]}`);
      (adbOnly.has(key) ? adb : always).set(name[1], file);
    }
    for (const m of body.matchAll(/background_commands\s*=\s*\{([^}]*)\}/g)) {
      for (const s of strings(m[1])) literal.set(s, file);
    }
  }
  return { always, adb, literal };
}

function checkAgentBackground(root, problems) {
  const source = agentBackgroundSource(new Map(agentCompositionFiles(root).map((file) => [file, read(root, file)])));
  const test = read(root, PATHS.agentCleanupTest);
  const sets = [...test.matchAll(/\w+\.background_commands\s*==\s*\{([^}]*)\}/g)].map((m) => new Set(strings(m[1])));
  if (sets.length === 0) throw new Error(`${PATHS.agentCleanupTest}: no "background_commands == {...}" assertion found`);
  const largest = sets.reduce((a, b) => (b.size > a.size ? b : a));
  for (const [name, file] of source.always) {
    sets.forEach((set, i) => {
      if (!set.has(name)) {
        report(problems, 'agent-background', name, PATHS.agentCleanupTest, file,
          `background_commands assertion #${i + 1}`);
      }
    });
  }
  for (const [name, file] of source.adb) {
    if (!largest.has(name)) {
      report(problems, 'agent-background', name, PATHS.agentCleanupTest, file,
        'background_commands assertion with the ADB');
    }
  }
  const mentioned = new Set();
  for (const path of PATHS.agentBackgroundTests) {
    for (const line of read(root, path).split('\n')) {
      if (line.includes('background_commands')) for (const s of strings(line)) mentioned.add(s);
    }
  }
  for (const set of sets) for (const s of set) mentioned.add(s);
  for (const [name, file] of source.literal) {
    if (!mentioned.has(name)) {
      report(problems, 'agent-background', name, PATHS.agentBackgroundTests.join(' or '), file,
        'a background_commands assertion');
    }
  }
}

// --- audit actions -------------------------------------------------------------------------------------------------

/** `TvCommandNames` constants: identifier -> value. */
export function tvCommandNames(source) {
  const start = source.indexOf('class TvCommandNames');
  if (start < 0) throw new Error(`${PATHS.tvCommandNames}: class TvCommandNames not found`);
  const open = source.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++;
    else if (source[end] === '}' && --depth === 0) break;
  }
  const body = source.slice(open, end);
  const names = new Map([...body.matchAll(/public\s+const\s+string\s+(\w+)\s*=\s*"([^"]+)"\s*;/g)].map((m) => [m[1], m[2]]));
  for (const m of body.matchAll(/\bconst\s+string\s+(\w+)/g)) {
    if (!names.has(m[1])) throw new Error(`${PATHS.tvCommandNames}: TvCommandNames constant not read as a string literal: ${m[1]}`);
  }
  return names;
}

function checkAudit(root, problems) {
  const names = tvCommandNames(read(root, PATHS.tvCommandNames));
  if (names.size === 0) throw new Error(`${PATHS.tvCommandNames}: no TvCommandNames constants found`);

  const actionsBlock = slice(read(root, PATHS.tvAuditSource), 'Actions { get; } =', '];', PATHS.tvAuditSource);
  const actions = new Set([...actionsBlock.matchAll(/TvCommandNames\.(\w+)/g)].map((m) => m[1]));
  for (const [id, value] of names) {
    if (!actions.has(id)) {
      report(problems, 'api-audit-actions', `${value} (TvCommandNames.${id})`, PATHS.tvAuditSource, PATHS.tvCommandNames,
        'TvAuditNormalizer.Actions', value);
    }
  }

  const labels = read(root, PATHS.webAuditLabels);
  const labelBody = slice(labels, 'export function knownActionLabel', '\n}\n', PATHS.webAuditLabels);
  const labelled = new Set([...labelBody.matchAll(/case\s+'([^']+)'\s*:/g)].map((m) => m[1]));
  const specBlock = slice(read(root, PATHS.webAuditLabelsSpec), 'const TV_ACTIONS = [', '];', PATHS.webAuditLabelsSpec);
  const specced = new Set(strings(specBlock, "'"));
  for (const value of names.values()) {
    if (!labelled.has(value)) {
      report(problems, 'web-audit-labels', value, PATHS.webAuditLabels, PATHS.tvCommandNames, 'knownActionLabel');
    }
    if (!specced.has(value)) {
      report(problems, 'web-audit-labels-spec', value, PATHS.webAuditLabelsSpec, PATHS.tvCommandNames, 'TV_ACTIONS');
    }
  }
}

// --- routes --------------------------------------------------------------------------------------------------------

function csFiles(root, dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== 'bin' && entry.name !== 'obj') out.push(...csFiles(root, path));
    } else if (entry.name.endsWith('.cs')) {
      out.push(path);
    }
  }
  return out;
}

/** Authenticated TV routes registered in code: `METHOD /api/v1/tv/...` -> file. `AllowAnonymous()` routes are public. */
export function tvRoutesFromCode(root) {
  const routes = new Map();
  for (const path of csFiles(root, PATHS.tvModuleDir)) {
    const source = read(root, path);
    const constants = new Map([...source.matchAll(/\bconst\s+string\s+(\w+)\s*=\s*"([^"]+)"\s*;/g)].map((m) => [m[1], m[2]]));
    for (const m of source.matchAll(/\b\w+\.Map(Get|Post|Put|Patch|Delete)\(\s*("([^"]+)"|[^,)]+)/g)) {
      const statementEnd = source.indexOf(';', m.index);
      const statement = source.slice(m.index, statementEnd < 0 ? undefined : statementEnd);
      if (/\.AllowAnonymous\(\)/.test(statement)) continue;
      // A path that is not a literal nor a constant of the same file would be skipped silently: stop instead.
      const routePath = m[3] ?? constants.get(m[2].trim());
      if (routePath === undefined) {
        throw new Error(`${path}: route path is not a string literal or a constant of the same file: ${m[2].trim()}`);
      }
      const pattern = routePath.startsWith('/api/') ? routePath : `${TV_ROUTE_PREFIX}${routePath}`;
      routes.set(`${HTTP_VERBS[m[1]]} ${pattern}`, path);
    }
  }
  return routes;
}

function checkPermissionMap(root, problems) {
  const code = tvRoutesFromCode(root);
  if (code.size === 0) throw new Error(`${PATHS.tvModuleDir}: no route registration found`);
  const map = read(root, PATHS.tvPermissionMap);
  const rows = new Set([...map.matchAll(/new\(\s*"(GET|POST|PUT|PATCH|DELETE)"\s*,\s*"([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`));
  for (const [route, file] of code) {
    if (!rows.has(route)) {
      report(problems, 'api-permission-map', route, PATHS.tvPermissionMap, file, 'TvPermissionMap.Routes or AdminRoutes');
    }
  }
}

function checkTelemetry(root, problems) {
  const contract = JSON.parse(read(root, PATHS.openapi));
  const published = Object.keys(contract.paths ?? {})
    .filter((path) => path.startsWith('/api/'))
    .map((path) => path.replace(/\{[^}]+\}/g, ':id'));
  const source = read(root, PATHS.telemetryRoutes);
  const block = slice(source, 'export const API_ROUTES', '].map(', PATHS.telemetryRoutes);
  const prefix = /`([^`$]*)\$\{route\}`/.exec(source.slice(source.indexOf('export const API_ROUTES')))?.[1] ?? '';
  const listed = new Set(strings(block.slice(block.indexOf('[') + 1), "'").map((r) => `${prefix}${r}`));
  for (const path of new Set(published)) {
    if (!listed.has(path)) {
      report(problems, 'web-telemetry-routes', path, PATHS.telemetryRoutes, PATHS.openapi, 'API_ROUTES',
        prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path);
    }
  }
}

// --- runner --------------------------------------------------------------------------------------------------------

function report(problems, list, name, file, source, where, key = name) {
  problems.push({ list, name, file, source, where, key: `${list}:${key}` });
}

export const CHECKS = [checkAgentBackground, checkAudit, checkPermissionMap, checkTelemetry];

/** Runs every check. `missing`: gaps that fail; `known`: allowed gaps; `stale`: allowed gaps that are fixed now. */
export function checkRegistries(root, knownGaps = KNOWN_GAPS) {
  const problems = [];
  for (const check of CHECKS) check(root, problems);
  const keys = new Set(problems.map((p) => p.key));
  return {
    missing: problems.filter((p) => !knownGaps.has(p.key)),
    known: problems.filter((p) => knownGaps.has(p.key)),
    stale: [...knownGaps].filter((key) => !keys.has(key)),
  };
}

export function format(result) {
  const lines = [];
  for (const p of result.missing) {
    lines.push(`MISSING ${p.name} in ${p.where}: add it to ${p.file} (source: ${p.source})`);
  }
  for (const key of result.stale) {
    lines.push(`STALE known gap ${key} is no longer missing: remove it from KNOWN_GAPS in scripts/check-registries.mjs`);
  }
  for (const p of result.known) {
    lines.push(`known gap ${p.name} in ${p.where} (${p.file}), allowed by KNOWN_GAPS`);
  }
  return lines;
}

function main() {
  const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  let result;
  try {
    result = checkRegistries(root);
  } catch (error) {
    console.error(`check-registries: ${error.message}`);
    return 2;
  }
  for (const line of format(result)) console.log(line);
  const failed = result.missing.length + result.stale.length;
  console.log(failed === 0
    ? `check-registries: ok (${result.known.length} known gaps)`
    : `check-registries: ${failed} problem(s) in ${relative(process.cwd(), root) || '.'}`);
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}

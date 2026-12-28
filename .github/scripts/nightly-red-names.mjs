// The text that the nightly alert adds: the tests that failed, by suite, with how many of the earlier alerts already named
// each one, and apart the tests that passed only in the second attempt. Only names and numbers go in the text, as code spans.
//
// Usage: node .github/scripts/nightly-red-names.mjs <folder with one subfolder for each nightly-report-* artifact>
// Environment:
//   GH_TOKEN, GITHUB_REPOSITORY  where the earlier alerts are read (issues: read is enough)
//   GITHUB_RUN_ID                the run of this alert, left out of the comparison
//   GITHUB_REF_NAME              the branch that ran; only the alerts of develop are compared
//   NEEDS                        toJSON(needs) of the notify job: its plan has the parts that owe a report
//   NIGHTS                       earlier alerts to compare with (default 7)
//   MAX_LINES                    lines of the text (default 40, at least 10)
// With no report it writes nothing. A report or an alert that cannot be read takes one line of the text.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = 'develop';
const titles = ['Nightly run failed', 'Rodada noturna falhou'];
const bot = 'github-actions[bot]';
const prefix = 'nightly-report-';
const maxName = 200;

/** A name as a code span, where a mention, a link or a mark of the page is only text. */
export function plain(name) {
  const text = [...String(name).replace(/[\p{C}\p{Z}\s]+/gu, ' ').replaceAll('`', "'").trim()].slice(0, maxName).join('').trim();
  return `\`${text || '(no name)'}\``;
}

/** The artifact of each part that owes a report, with the name of its job. Without a plan, a job stands for its parts. */
export function expectedParts(needs) {
  const parts = new Map();
  const add = (job, artifact, label) => {
    let include = [];
    try { include = JSON.parse(needs.plan.outputs[`${job}_matrix`]).include; } catch { /* the plan did not finish */ }
    if (!include.length) parts.set(prefix + job, job);
    for (const part of include) parts.set(`${prefix}${job}-${artifact(part)}`, `${job} (${label(part)})`);
  };
  add('api', ({ name }) => name, ({ name }) => name);
  add('e2e', ({ project, shard }) => `${project}-${shard}`, ({ project, shard, total }) => `${project} ${shard}/${total}`);
  for (const job of ['agent-full', 'tv-launcher']) parts.set(prefix + job, job);
  return parts;
}

/** The tests of a Playwright JSON report, by id, and whether something failed outside them. */
function playwright(file) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const tests = new Map();
  const walk = (suite, path) => {
    for (const spec of suite.specs ?? []) {
      for (const { projectName, status } of spec.tests) {
        tests.set(`${spec.id} ${projectName}`, { suite: `e2e ${projectName}`, name: [...path, spec.title].join(' › '), status });
      }
    }
    for (const inner of suite.suites ?? []) walk(inner, [...path, inner.title]);
  };
  for (const suite of report.suites) walk(suite, [suite.title]);
  return { tests, errors: Boolean(report.errors?.length) };
}

/** The failed tests of a JUnit report. The arguments of a test, which are values, are left out of its name. */
function junit(file, suite) {
  const xml = readFileSync(file, 'utf8').replace(/<!\[CDATA\[[^]*?\]\]>/g, '');
  if (!/<testsuites?[\s>/]/.test(xml) || !/(<\/testsuites?>|\/>)\s*$/.test(xml)) throw new Error('not a whole JUnit report');
  const entities = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  const failed = [];
  for (const [, attributes, end, body] of xml.matchAll(/<testcase\b((?:[^>"]|"[^"]*")*?)(?:(\/)>|>([^]*?)<\/testcase>)/g)) {
    if (end || !/<(failure|error)\b/.test(body)) continue;
    const read = (key) => (attributes.match(new RegExp(`\\s${key}="([^"]*)"`))?.[1] ?? '')
      .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, ten, hex, word) => (word ? entities[word] ?? all : String.fromCodePoint(ten ?? `0x${hex}`)));
    const name = read('name').split(suite === 'api' ? '(' : '[')[0];
    const owner = read('classname');
    failed.push({ suite, name: name.startsWith(`${owner}.`) ? name : `${owner}.${name}` });
  }
  return failed;
}

/** What the reports in `dir` say: the red tests and the ones that passed in the second attempt, by `suite` and name. */
function readReports(dir, expected) {
  const found = { files: 0, lone: false, red: new Map(), second: new Map(), broken: new Set(), errors: new Set(), missing: new Map(expected) };
  const add = (list, { suite, name }) => list.set(`${plain(suite)} ${plain(name)}`, { suite: plain(suite), name: plain(name) });
  const part = (folder, names, label) => {
    const attempt = (read) => {
      try { return read(); } catch { found.broken.add(label); return undefined; }
    };
    const pass = (name) => names.includes(name) ? attempt(() => playwright(join(folder, name))) : undefined;
    const [first, rerun] = ['e2e-first.json', 'e2e-rerun.json'].map(pass);
    if (first?.errors || rerun?.errors) found.errors.add(label);
    for (const [id, one] of first?.tests ?? []) {
      const again = rerun?.tests.get(id)?.status;
      if (one.status === 'flaky' || (one.status === 'unexpected' && ['expected', 'flaky'].includes(again))) add(found.second, one);
      else if (one.status === 'unexpected' || again === 'unexpected') add(found.red, one);
    }
    for (const name of names.filter((file) => file.endsWith('.xml'))) {
      const suite = name === 'agent-full.xml' ? 'agent-full' : name.endsWith('.junit.xml') ? 'api' : 'tv-launcher';
      for (const one of attempt(() => junit(join(folder, name), suite)) ?? []) add(found.red, one);
    }
    found.files += names.length;
  };
  const entries = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [];
  for (const { name } of entries.filter((entry) => entry.isDirectory())) {
    const files = readdirSync(join(dir, name));
    if (!files.length) continue;
    part(join(dir, name), files, expected.get(name) ?? name);
    found.missing.delete(name);
  }
  // actions/download-artifact gives no folder to an artifact that is the only one.
  const loose = entries.filter((entry) => entry.isFile()).map(({ name }) => name);
  if (loose.length) {
    found.lone = true;
    part(dir, loose, 'the only part');
  }
  for (const key of found.red.keys()) found.second.delete(key);
  return found;
}

/** The red tests that an earlier alert names, or null when it has no list. */
function readAlert(text) {
  const start = text.indexOf('**Red tests on ');
  if (start < 0) return null;
  const names = new Set();
  let suite = '';
  let cut = false;
  for (const line of text.slice(start).split(/\r?\n/)) {
    if (line.startsWith('- ')) suite = line.match(/^- Failed in (`[^`]+`):$/)?.[1] ?? '';
    const name = line.match(/^ {2}- (`[^`]+`)/)?.[1];
    if (suite && name) names.add(`${suite} ${name}`);
    if (/^- and \d+ more \(\d+ failed\)$/.test(line)) cut = true;
  }
  return { names, cut };
}

/** The text of the alert. `alerts` are the earlier ones, or null when they could not be read. */
export function render({ dir, needs, alerts, ref, maxLines = 40 }) {
  const found = readReports(dir, expectedParts(needs));
  if (!found.files) return '';
  const records = (alerts ?? []).map(({ text }) => readAlert(text));
  const known = records.filter(Boolean);
  const red = [...found.red].map(([key, one]) => ({ ...one, nights: known.filter(({ names }) => names.has(key)).length }));
  const history = ({ nights }) => {
    if (!known.length) return 'no earlier night to compare';
    return nights ? `red in ${nights} of the last ${known.length} nightly alerts` : 'new';
  };

  const rows = [];
  const list = (title, tests, line) => {
    const order = (a, b) => a.suite.localeCompare(b.suite) || (a.nights ?? 0) - (b.nights ?? 0) || a.name.localeCompare(b.name);
    let suite;
    for (const one of tests.sort(order)) {
      if (one.suite !== suite) rows.push({ line: `- ${title} in ${one.suite}:` });
      suite = one.suite;
      rows.push({ line: `  - ${line(one)}`, test: true, failed: tests === red });
    }
  };
  list('Failed', red, (one) => `${one.name}: ${history(one)}`);
  list('Passed only in the second attempt', [...found.second.values()], ({ name }) => name);

  const notes = [];
  const parts = (what, labels) => {
    const names = [...labels];
    const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
    if (names.length) notes.push(`- ${what} ${names.length} part(s): ${names.slice(0, 5).map(plain).join(', ')}${more}`);
  };
  parts('Errors outside the tests in', found.errors);
  parts('Unreadable report in', found.broken);
  if (found.lone) notes.push('- Only one part left a report');
  else parts('No report from', found.missing.values());
  const nights = (count, what) => {
    if (count) notes.push(`- ${count} of the last ${records.length} nightly alert(s) ${what}`);
  };
  if (!alerts) notes.push('- The earlier alerts could not be read');
  nights(records.length - known.length, 'names no test and is not compared');
  nights(known.filter(({ cut }) => cut).length, 'names only part of its red tests');

  const room = maxLines - 1 - notes.length;
  if (rows.length > room) {
    let end = Math.max(room - 1, 0);
    // A suite is not left without a test.
    if (end && !rows[end - 1].test) end--;
    const left = rows.splice(end).filter(({ test }) => test);
    const failed = left.filter((row) => row.failed).length;
    rows.push({ line: `- and ${left.length} more${failed ? ` (${failed} failed)` : ''}` });
  }

  const fresh = known.length ? ` (${red.filter((one) => !one.nights).length} new)` : '';
  const counts = [
    red.length ? `${red.length} failed${fresh}` : 'no red test in the reports',
    ...(found.second.size ? [`${found.second.size} passed only in the second attempt`] : []),
  ];
  return [`**Red tests on ${plain(ref)}**: ${counts.join(', ')}.`, ...rows.map(({ line }) => line), ...notes].join('\n');
}

/** The last `nights` alerts of develop, newest first, one for each run other than `run`. `get` reads a list of the API. */
export function collectAlerts(get, { repo, run, nights }) {
  const alerts = new Map();
  const issues = get(`repos/${repo}/issues?creator=${encodeURIComponent(bot)}&state=all&per_page=100`);
  for (const issue of issues.filter(({ title, user }) => titles.includes(title) && user?.login === bot)) {
    const comments = issue.comments ? get(`repos/${repo}/issues/${issue.number}/comments?per_page=100`) : [];
    for (const { user, body } of [issue, ...comments].reverse()) {
      const id = body?.match(/ failed in job\(s\): .*\/actions\/runs\/(\d+)/)?.[1];
      const branch = body?.match(/^\*\*Red tests on `([^`]+)`/m)?.[1] ?? base;
      // The newest record of a run is the first one found.
      if (user?.login === bot && id && id !== run && branch === base && !alerts.has(id)) alerts.set(id, { run: id, text: body });
    }
    if (alerts.size >= nights) break;
  }
  return [...alerts.values()].slice(0, nights);
}

function main() {
  const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_REF_NAME: ref, NEEDS, NIGHTS, MAX_LINES } = process.env;
  const number = (value, least, standard) => (/^\d{1,3}$/.test(value ?? '') && Number(value) >= least ? Number(value) : standard);
  const get = (path) => JSON.parse(execFileSync('gh', ['api', '--paginate', '--slurp', path], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 20_000,
  })).flat();
  let alerts = null;
  try {
    alerts = collectAlerts(get, { repo, run, nights: number(NIGHTS, 1, 7) });
  } catch {
    console.error('::warning::The earlier alerts could not be read');
  }
  process.stdout.write(render({
    dir: process.argv[2], needs: JSON.parse(NEEDS || '{}'), alerts, ref, maxLines: number(MAX_LINES, 10, 40),
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

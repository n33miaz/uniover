// Tests for where the workflows read the signing secrets: only in runs that are not pull requests. A job that names one
// belongs to a workflow without a pull request trigger, has an `if:` that leaves pull requests out, or reads the secret
// in expressions that never yield it on a pull request (the `sign` job of app-android.yml).
// Also: a job that reads an Android signing key runs no build tool, so build dependencies never share a job with it.
// Also: every job of nightly.yml checks out the commit of its own run.
// Usage: node --test .github/scripts/signing-scope.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const folder = join(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'), '.github/workflows');
const signingSecret = /\bsecrets\b[^}]*(KEYSTORE|KEY_ALIAS|KEY_PASSWORD|SIGNING_KEY)/i;
const androidKey = /\bsecrets\b[^}]*(KEYSTORE|KEY_ALIAS|KEY_PASSWORD)/i;
const buildTool = /\b(npm|npx|node|gradle|gradlew|cache)\b/;
const plainActions = ['actions/checkout', 'actions/download-artifact', 'actions/upload-artifact'];
const secretValue = '<secret>';

/** The workflow without comment lines, so that a comment is never read as configuration. */
const clean = (text) => text.replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '');

/** The entries of a YAML block whose keys sit at the given indentation, as [key, text after the colon]. */
function entries(block, indent) {
  const key = new RegExp(`^ {${indent}}([\\w-]+):`, 'gm');
  const found = [...block.matchAll(key)];
  return found.map((match, i) => [match[1], block.slice(match.index + match[0].length, found[i + 1]?.index)]);
}

const entry = (block, indent, name) => entries(block, indent).find(([key]) => key === name)?.[1] ?? '';

/** A scalar on one line, whether it was written inline or folded (`>-`), without the expression marks around it. */
const scalar = (text) => text.replace(/^\s*[>|][+-]?\s*\n/, '').replace(/\s+/g, ' ').trim().replace(/^\$\{\{(.*)\}\}$/, '$1');

/** Evaluates strings, ==, !=, !, ||, && and parentheses; undefined when the expression needs anything else. */
function evaluate(expression, context) {
  const paths = /'[^']*'|\b[A-Za-z_][\w-]*(\.[\w-]+)+/g;
  const js = expression.replace(paths, (token) => {
    if (token.startsWith("'")) return JSON.stringify(token.slice(1, -1));
    if (/^secrets\./i.test(token)) return JSON.stringify(secretValue);
    return token in context ? JSON.stringify(context[token]) : token;
  }).replace(/([!=])=/g, '$1==');
  if (!/^(\s|"[^"]*"|===|!==|!|\|\||&&|\(|\))+$/.test(js)) return undefined;
  return new Function(`return (${js});`)();
}

/** True when the `if:` is false for the event, whatever the values that are only known at run time. */
function leavesOut(condition, event) {
  if (!condition) return false;
  const clauses = condition.includes('||') ? [condition] : condition.split('&&');
  return clauses.some((clause) => {
    const value = evaluate(clause, { 'github.event_name': event });
    return value !== undefined && !value;
  });
}

/** True when no expression of the text that names a signing secret yields it for the event. */
function neverYields(text, env, event) {
  const context = { 'github.event_name': event };
  for (const [name, value] of env) {
    const result = evaluate(scalar(value), context);
    if (result !== undefined) context[`env.${name}`] = result;
  }
  return [...text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((match) => match[1]).filter((expression) => signingSecret.test(expression))
    .every((expression) => {
      const result = evaluate(expression, context);
      return result !== undefined && result !== secretValue;
    });
}

/** Names of the jobs that read a signing secret, and of those that may read it on a pull request. */
function signingJobs(source) {
  const text = clean(source);
  const triggers = entry(text, 0, 'on');
  const events = ['pull_request', 'pull_request_target'].filter((name) => new RegExp(`\\b${name}\\b`).test(triggers));
  const shared = entry(text, 0, 'env');
  const reading = [];
  const refused = [];
  for (const [name, body] of entries(entry(text, 0, 'jobs'), 2)) {
    // The environment of the workflow reaches every job.
    const scope = `${shared}\n${body}`;
    if (!signingSecret.test(scope)) continue;
    reading.push(name);
    const env = [...entries(shared, 2), ...entries(entry(body, 4, 'env'), 6)];
    const allowed = (event) => leavesOut(scalar(entry(body, 4, 'if')), event) || neverYields(scope, env, event);
    if (!events.every(allowed)) refused.push(name);
  }
  return { reading, refused };
}

/** Names of the jobs that read an Android signing key and also run a build tool or any other action. */
function buildingSigners(source) {
  const text = clean(source);
  const shared = entry(text, 0, 'env');
  const actions = (body) => [...body.matchAll(/\buses:\s*['"]?([^\s@'"]+)/g)].map((match) => match[1]);
  return entries(entry(text, 0, 'jobs'), 2)
    .filter(([, body]) => androidKey.test(`${shared}\n${body}`))
    .filter(([, body]) => buildTool.test(body) || actions(body).some((name) => !plainActions.includes(name)))
    .map(([name]) => name);
}

describe('signing secrets stay out of pull request runs', () => {
  const files = readdirSync(folder).filter((name) => /\.ya?ml$/.test(name));
  const results = new Map(files.map((name) => [name, signingJobs(readFileSync(join(folder, name), 'utf8'))]));

  for (const [name, { refused }] of results) {
    test(name, () => assert.deepEqual(refused, [], `${name}: jobs that read a signing secret on a pull request`));
  }

  test('the signing jobs are found', () => {
    assert.deepEqual(results.get('app-android.yml').reading, ['sign']);
    assert.deepEqual(results.get('deploy.yml').reading, ['sign_agent_manifest', 'launcher']);
  });
});

describe('the Android signing keys stay out of the jobs that build', () => {
  for (const name of readdirSync(folder).filter((file) => /\.ya?ml$/.test(file))) {
    test(name, () => assert.deepEqual(buildingSigners(readFileSync(join(folder, name), 'utf8')), []));
  }

  const job = (step, value = 'secrets.TV_KEY_ALIAS') => `jobs:
  sample:
    steps:
      - ${step}
        env:
          KEY: \${{ ${value} }}
`;
  for (const step of ['run: ./gradlew help', 'run: npm ci', 'uses: gradle/actions/setup-gradle@0', 'uses: other/action@0']) {
    test(`refuses '${step}' next to a key`, () => assert.deepEqual(buildingSigners(job(step)), ['sample']));
  }
  test('accepts a signing script', () => assert.deepEqual(buildingSigners(job('run: bash sign-apk.sh')), []));
  test('accepts a build without a key', () => assert.deepEqual(buildingSigners(job('run: ./gradlew help', "''")), []));
});

test('nightly.yml: every checkout uses the commit of the run', () => {
  const jobs = entries(entry(clean(readFileSync(join(folder, 'nightly.yml'), 'utf8')), 0, 'jobs'), 2);
  const checkouts = jobs.flatMap(([name, body]) => body.split(/^ {6}- /m).slice(1)
    .filter((step) => /\buses:\s*['"]?actions\/checkout@/.test(step)).map((step) => [name, step]));
  assert.ok(checkouts.length > 0, 'no checkout found');
  assert.deepEqual(checkouts.filter(([, step]) => /\bref['"]?\s*:/.test(step)).map(([name]) => name), [], 'jobs whose checkout sets a ref');
});

describe('the rule itself', () => {
  const workflow = ({ on = 'pull_request', when = '', value = 'secrets.APP_KEYSTORE_BASE64', shared = '' }) => `name: Sample
on:
  push:
  ${on}:
${shared}
jobs:
  build:
    runs-on: ubuntu-latest
${when && `    if: ${when}\n`}    steps:
      - run: ./sign.sh
        env:
          KEY: \${{ ${value} }}
`;
  const refused = (options) => signingJobs(workflow(options)).refused;

  for (const [title, options] of [
    ['a secret read with no condition', {}],
    ['the target variant of the trigger', { on: 'pull_request_target', when: "github.event_name != 'pull_request'" }],
    ['an if that also accepts pull requests', { when: "github.event_name == 'push' || github.event_name == 'pull_request'" }],
    ['an if about something else', { when: "github.event.action != 'closed'" }],
    ['an expression that yields the secret', { value: "github.event_name == 'pull_request' && secrets.APP_KEY_ALIAS || ''" }],
    ['the bracket form', { value: "secrets['APP_SIGNING_KEY']" }],
    ['the environment of the workflow', { value: "''", shared: 'env:\n  KEY: ${{ secrets.APP_KEY_PASSWORD }}\n' }],
  ]) {
    test(`refuses ${title}`, () => assert.deepEqual(refused(options), ['build']));
  }

  for (const [title, options] of [
    ['a workflow without a pull request trigger', { on: 'workflow_dispatch' }],
    ['an if that leaves pull requests out', { when: "needs.plan.outputs.ok == 'true' && github.event_name != 'pull_request'" }],
    ['an expression that is empty on pull requests', { value: "github.event_name != 'pull_request' && secrets.APP_KEY_ALIAS || ''" }],
    ['a secret that signs nothing', { value: 'secrets.OTHER_TOKEN' }],
  ]) {
    test(`accepts ${title}`, () => assert.deepEqual(refused(options), []));
  }
});

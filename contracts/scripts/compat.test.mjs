// One small made-up pair for each rule of compat.mjs.
// Usage: node --test contracts/scripts/compat.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { breaksOf, judge, lastRelease, readRelease } from "./compat.mjs";

const OPENAPI = "contracts/http/openapi.json";
const MESSAGE = "contracts/agent/messages/tv.thing.v1.schema.json";
const ENVELOPE = "contracts/agent/envelope.schema.json";

const object = (properties, more = {}) => ({ type: "object", properties, ...more });
const json = (schema) => ({ content: { "application/json": { schema } } });
const api = (paths, schemas = {}) => new Map([[OPENAPI, { paths, components: { schemas } }]]);
const answer = (schema) => api({ "/tv": { get: { responses: { 200: json(schema) } } } });
const request = (schema, more = {}) => api({ "/tv": { post: { requestBody: json(schema), responses: { 204: {} }, ...more } } });
const message = (schema, envelope = {}) => new Map([[MESSAGE, schema], [ENVELOPE, envelope]]);
const found = (before, after) => [...breaksOf(before, after).keys()];

const text = { type: "string" };
const list = (...values) => ({ enum: values });

describe("routes", () => {
  const route = { responses: { 204: {} } };

  test("a removed route is refused", () => {
    assert.deepEqual(found(api({ "/tv": { get: route, post: route } }), api({ "/tv": { get: route } })), ["route POST /tv: removed"]);
  });

  test("a renamed route is refused, and a renamed path parameter is not", () => {
    assert.deepEqual(found(api({ "/tv/{id}": { get: route } }), api({ "/screen/{id}": { get: route } })), ["route GET /tv/{}: removed"]);
    assert.deepEqual(found(api({ "/tv/{id}": { get: route } }), api({ "/tv/{tvId}": { get: route } })), []);
  });

  test("a removed good answer is refused, and a removed refusal is not", () => {
    const before = api({ "/tv": { get: { responses: { 200: json(text), 404: json(text) } } } });
    const after = api({ "/tv": { get: { responses: { 204: {} } } } });
    assert.deepEqual(found(before, after), ["answer GET /tv 200: removed"]);
  });
});

describe("answers", () => {
  test("a removed or renamed field is refused", () => {
    assert.deepEqual(found(answer(object({ name: text })), answer(object({ title: text }))), ["answer GET /tv 200.name: field removed"]);
  });

  test("a field is found behind a reference, null, a list, a map and a type that contains itself", () => {
    const ref = { $ref: "#/components/schemas/Node" };
    const of = (node) => api(
      { "/tv": { get: { responses: { 200: json({ type: "array", items: { type: "object", additionalProperties: ref } }) } } } },
      { Node: object({ next: { oneOf: [{ type: "null" }, ref] }, ...node }) },
    );
    assert.deepEqual(found(of({ name: text }), of({})), ["answer Node.name: field removed"]);
  });

  test("a changed type is refused, also when it only gains null", () => {
    const of = (schema) => answer(object({ level: schema }));
    assert.deepEqual(found(of(text), of({ type: "integer" })), ["answer GET /tv 200.level: type changed from string to integer"]);
    assert.deepEqual(found(of(text), of({ type: ["null", "string"] })), ["answer GET /tv 200.level: type changed from string to null, string"]);
    assert.deepEqual(found(of({ type: ["null", "string"] }), of(text)), []);
  });
});

describe("requests", () => {
  test("a field that becomes required is refused, old or new", () => {
    const before = request(object({ name: text }));
    const after = request(object({ name: text, code: text }, { required: ["name", "code"] }));
    assert.deepEqual(found(before, after), ["request POST /tv.name: became required", "request POST /tv.code: became required"]);
  });

  test("a parameter or a body that becomes required is refused", () => {
    const parameters = (required) => ({ parameters: [{ in: "query", name: "tvId", required, schema: text }] });
    assert.deepEqual(found(request({}, parameters(false)), request({}, parameters(true))), ["request POST /tv query tvId: became required"]);
    const bare = api({ "/tv": { post: { responses: { 204: {} } } } });
    assert.deepEqual(found(bare, request(object({ name: text }, { required: ["name"] }))), ["request POST /tv: body became required"]);
    assert.deepEqual(found(bare, request(object({ name: text }))), []);
  });

  test("a type is refused when it takes less than before", () => {
    const of = (schema) => request(object({ level: schema }));
    assert.deepEqual(found(of({ type: "number" }), of({ type: "integer" })), ["request POST /tv.level: type changed from number to integer"]);
    assert.deepEqual(found(of({ type: "integer" }), of({ type: ["null", "number"] })), []);
    assert.deepEqual(found(of(text), of({ type: "string", format: "uuid" })), ["request POST /tv.level: type changed from string to string (uuid)"]);
  });

  test("a removed field is refused only when the new request is closed", () => {
    const before = request(object({ name: text }));
    assert.deepEqual(found(before, request(object({}, { additionalProperties: false }))), ["request POST /tv.name: field removed"]);
    assert.deepEqual(found(before, request(object({}))), []);
  });
});

test("a value removed from a list is refused on both sides", () => {
  assert.deepEqual(found(answer(list("on", "off")), answer(list("on"))), ['answer GET /tv 200: value "off" removed']);
  assert.deepEqual(found(request(list("on", "off")), request(list("on"))), ['request POST /tv: value "off" removed']);
  assert.deepEqual(found(request(text), request({ type: "string", ...list("on") })), ["request POST /tv: limited to a list"]);
});

describe("messages", () => {
  test("a removed message is refused", () => {
    assert.deepEqual(found(message({}), new Map([[ENVELOPE, {}]])), ["message agent/messages/tv.thing.v1: removed"]);
  });

  test("the rules of both sides apply, because either side may be the old one", () => {
    const before = message(object({ a: text, b: text, c: { const: 1 } }));
    const after = message(object({ b: { type: ["null", "string"] }, c: { const: 2 }, d: text }, { required: ["d"] }));
    assert.deepEqual(found(before, after), [
      "message tv.thing.v1.a: field removed",
      "message tv.thing.v1.b: type changed from string to null, string",
      "message tv.thing.v1.c: value 1 removed",
      "message tv.thing.v1.d: became required",
    ]);
  });

  test("a reference to the envelope is followed", () => {
    const schema = object({ source: { $ref: "../envelope.schema.json#/$defs/endpoint" } });
    const of = (...values) => message(schema, { $defs: { endpoint: list(...values) } });
    assert.deepEqual(found(of("api", "agent"), of("api")), ['message envelope.endpoint: value "agent" removed']);
  });

  test("the alternatives of a value count together", () => {
    const of = (...anyOf) => message({ anyOf });
    assert.deepEqual(found(of({ type: "boolean" }, text), of({ type: "boolean" })), [
      "message tv.thing.v1: type changed from boolean, string to boolean",
    ]);
  });
});

test("additions are accepted", () => {
  const ok = { 200: json(object({ state: list("on") })) };
  const before = api({ "/tv": { post: { requestBody: json(object({ key: list("UP") })), responses: ok } } });
  const after = api({
    "/tv": {
      post: {
        parameters: [{ in: "query", name: "tvId", schema: text }],
        requestBody: json(object({ key: list("UP", "DOWN"), times: { type: "integer" } })),
        responses: { 200: json(object({ state: list("on", "off"), at: text }, { required: ["at"] })), 409: json(text) },
      },
      get: { responses: ok },
    },
  });
  assert.deepEqual(found(before, after), []);
  assert.deepEqual(found(new Map(), message({})), []);
});

describe("the list of intentional breaks", () => {
  const breaks = new Map([["route GET /tv: removed", "GET /tv"]]);
  const entry = { break: "route GET /tv: removed", reason: "the page left it", since: "0.90.0" };

  test("a listed break is accepted and another one is not", () => {
    assert.deepEqual(judge(breaks, [entry]), []);
    assert.deepEqual(judge(breaks, []), ["route GET /tv: removed"]);
  });

  test("an entry that is no longer needed is refused", () => {
    assert.match(judge(new Map(), [entry]).join(), /no longer needed.*route GET \/tv: removed/);
  });

  test("an entry without a reason or a version is refused", () => {
    assert.match(judge(breaks, [{ ...entry, reason: " " }]).join(), /needs a reason/);
    assert.match(judge(breaks, [{ ...entry, since: "soon" }]).join(), /needs .*since/);
  });
});

describe("the last release", () => {
  test("is the highest one up to the version of the checkout", () => {
    const tags = ["v0.9.0", "v0.92.0", "v0.100.0", "v0.91.3", "v0.92.1-rc.1", "app-android-1ca4d56d4"];
    assert.equal(lastRelease(tags, "0.92.0"), "v0.92.0");
    assert.equal(lastRelease(tags, "0.93.0"), "v0.92.0", "the version of a release that has no tag yet");
    assert.equal(lastRelease(tags, "0.100.0"), "v0.100.0");
    assert.equal(lastRelease(["app-android-1ca4d56d4"], "0.92.0"), undefined);
  });

  test("is the highest one of all when no version limits it", () => {
    assert.equal(lastRelease(["v0.9.0", "v0.100.0", "v0.91.3", "v0.101.0-rc.1", "app-android-1ca4d56d4"]), "v0.100.0");
  });

  const folder = () => mkdtempSync(join(tmpdir(), "uniover-compat-"));
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
    "-c", "tag.gpgsign=false", ...args], { cwd, stdio: "pipe" });
  function origin() {
    const dir = folder();
    mkdirSync(join(dir, "contracts/http"), { recursive: true });
    writeFileSync(join(dir, "VERSION"), "1.0.0\n");
    writeFileSync(join(dir, OPENAPI), '{"paths":{"/old":{}}}');
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "one");
    return dir;
  }
  const clone = (from) => {
    const dir = folder();
    git(dir, "clone", "-q", "--depth=1", "--no-tags", pathToFileURL(from).href, ".");
    return dir;
  };

  test("is read from a shallow clone without tags, as in the CI", () => {
    const from = origin();
    git(from, "tag", "v1.0.0");
    writeFileSync(join(from, OPENAPI), '{"paths":{}}');
    git(from, "commit", "-qam", "two");
    const release = readRelease(clone(from), "push");
    assert.equal(release.tag, "v1.0.0");
    assert.deepEqual([...release.files], [[OPENAPI, { paths: { "/old": {} } }]]);
  });

  test("says what failed when the tag cannot be read", () => {
    const without = clone(origin());
    assert.throws(() => readRelease(without, "push"), /no release tag .*up to 1\.0\.0/);
    git(without, "remote", "set-url", "origin", join(without, "missing"));
    assert.throws(() => readRelease(without, "push"), /cannot read the tag of the last release.*git ls-remote/s);
  });

  /** An origin with v1.0.0 and v2.0.0, and a clone of it whose VERSION is still 1.0.0. */
  function behind() {
    const from = origin();
    git(from, "tag", "v1.0.0");
    writeFileSync(join(from, OPENAPI), '{"paths":{"/new":{"get":{}}}}');
    git(from, "commit", "-qam", "two");
    git(from, "tag", "v2.0.0");
    return clone(from);
  }

  test("is the newest one in a pull request, whatever VERSION says", () => {
    const repo = behind();
    assert.equal(readRelease(repo, "pull_request").tag, "v2.0.0");
    assert.equal(readRelease(repo, "push").tag, "v1.0.0", "a push is never compared with a later release");
    assert.equal(readRelease(repo, "").tag, "v1.0.0", "nor is a run outside the CI");
  });

  test("without the HTTP contract is an error", () => {
    const from = origin();
    rmSync(join(from, OPENAPI));
    mkdirSync(join(from, "contracts/agent"));
    writeFileSync(join(from, ENVELOPE), "{}");
    git(from, "add", ".");
    git(from, "commit", "-qm", "two");
    git(from, "tag", "v1.0.0");
    assert.throws(() => readRelease(clone(from), "push"), /v1\.0\.0 has no contracts\/http\/openapi\.json/);
  });

  test("is chosen by the script from the event of the workflow", () => {
    const repo = behind();
    mkdirSync(join(repo, "contracts/scripts"));
    cpSync(fileURLToPath(new URL("compat.mjs", import.meta.url)), join(repo, "contracts/scripts/compat.mjs"));
    writeFileSync(join(repo, "contracts/scripts/compat-breaks.json"), "[]");
    writeFileSync(join(repo, OPENAPI), '{"paths":{}}');
    const run = (event) => spawnSync(process.execPath, ["contracts/scripts/compat.mjs"],
      { cwd: repo, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_NAME: event } });
    const pull = run("pull_request");
    assert.equal(pull.status, 1);
    assert.match(pull.stderr, /no longer serves v2\.0\.0.*route GET \/new: removed/s);
    const push = run("push");
    assert.equal(push.status, 0, push.stderr);
    assert.match(push.stdout, /^ok: 1 contract files still serve v1\.0\.0/);
  });
});

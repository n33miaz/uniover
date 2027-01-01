// Refuses a contract that no longer serves the last release: old pages and old PC programs talk to the new server for
// minutes or days. Compares contracts/http/openapi.json and every *.schema.json of contracts/ with those of the release tag.
// Refused: a route, an answer, a message or a field removed or renamed; a type changed; a field, parameter or body that
// becomes required; a value removed from a list. Additions are accepted.
// Not compared: lengths, patterns, limits, if/then/else, `not`, an answer field that is no longer in `required`, and a
// field removed from an open request (the server ignores what it does not know).
// An intentional break goes in compat-breaks.json, and leaves it after the next release:
//   { "break": "<the line this script prints>", "reason": "<why>", "since": "<x.y.z since which nobody needs it>" }
// In a pull request the release is the newest one. Anywhere else it is the newest one up to VERSION.
// Usage: node contracts/scripts/compat.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const OPENAPI = "contracts/http/openapi.json";
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch"];
const NUMBER_FORMAT = /^(u?int\d*|float|double|decimal)$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const isContract = (file) => file === OPENAPI || (file.startsWith("contracts/") && file.endsWith(".schema.json"));
const messageName = (file) => posix.basename(file, ".schema.json");

/** Follows `$ref`. A node is a schema and the file it is in; `name` is that of the last reference. */
function follow(files, { file, schema, name }) {
  while (schema?.$ref) {
    const [path, pointer = ""] = schema.$ref.split("#");
    if (path) file = posix.join(posix.dirname(file), path);
    const keys = pointer.split("/").slice(1).map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
    const target = keys.reduce((value, key) => value?.[key], files.get(file));
    if (target === undefined) throw new Error(`${file}: reference not found: ${schema.$ref}`);
    name = file === OPENAPI ? keys.at(-1) : [messageName(file), keys.at(-1)].filter(Boolean).join(".");
    schema = target;
  }
  return { file, schema, name };
}

const kindOf = (value) => (value === null ? "null" : Number.isInteger(value) ? "integer" : Array.isArray(value) ? "array" : typeof value);

/** What the rules look at, with the alternatives (oneOf, anyOf) and the parts (allOf) of the schema put together. */
function view(files, node) {
  const { file, schema, name } = follow(files, node);
  const child = (value) => ({ file, schema: value });
  if (typeof schema === "boolean") return { name, kinds: new Set(schema ? ["any"] : []), fields: new Map(), required: [], tuple: [] };

  const format = NUMBER_FORMAT.test(schema.format ?? "") ? undefined : schema.format;
  const values = "const" in schema ? [schema.const] : schema.enum;
  const types = schema.type ? [schema.type].flat() : values ? values.map(kindOf) : format ? ["string"] : [];
  const fields = Object.entries(schema.properties ?? {});
  if (typeof schema.additionalProperties === "object") fields.push(["*", schema.additionalProperties]);
  const own = {
    name,
    kinds: new Set(types.map((type) => (type === "string" && format ? `string (${format})` : type))),
    values: values?.map((value) => JSON.stringify(value)),
    fields: new Map(fields.map(([key, value]) => [key, child(value)])),
    required: schema.required ?? [],
    closed: schema.additionalProperties === false,
    items: schema.items === undefined ? undefined : child(schema.items),
    tuple: (schema.prefixItems ?? []).map(child),
  };

  const add = (other) => {
    for (const [key, value] of other.fields) if (!own.fields.has(key)) own.fields.set(key, value);
    own.items ??= other.items;
    if (!own.tuple.length) own.tuple = other.tuple;
    own.closed ||= other.closed;
  };
  for (const part of (schema.allOf ?? []).map((value) => view(files, child(value)))) {
    add(part);
    if (!own.kinds.size && !part.kinds.has("any")) own.kinds = part.kinds;
    own.values ??= part.values;
    own.required = [...own.required, ...part.required];
  }
  const branches = (schema.oneOf ?? schema.anyOf ?? []).map((value) => view(files, child(value)));
  if (branches.length) {
    const real = branches.filter(({ kinds }) => !(kinds.size === 1 && kinds.has("null")));
    real.forEach(add);
    if (!own.kinds.size) own.kinds = new Set(branches.flatMap(({ kinds }) => [...kinds]));
    if (!own.values && real.length && real.every((branch) => branch.values)) own.values = real.flatMap((branch) => branch.values);
    own.required = [...own.required, ...(real[0]?.required ?? []).filter((key) => real.every(({ required }) => required.includes(key)))];
    if (real.length === 1) own.name ??= real[0].name;
  }
  if (!own.kinds.size) own.kinds.add("any");
  return own;
}

/** Whether everything in `few` is also valid for `many`. */
const covers = (many, few) => [...few].every((kind) => many.has("any") || many.has(kind)
  || (kind === "integer" && many.has("number")) || (kind.startsWith("string (") && many.has("string")));
const show = (kinds) => [...kinds].sort().join(", ") || "nothing";

/** The breaks between two sets of files (path to JSON): the line of each one, and where it was first seen. */
export function breaksOf(before, after) {
  const breaks = new Map();
  const compared = { answer: new Map(), request: new Map(), message: new Map() };
  let where = "";
  const report = (line) => { if (!breaks.has(line)) breaks.set(line, where); };

  // An answer is read by the old side and a request is written by it. A message is both: the two sides are updated apart.
  function compare(side, place, oldNode, newNode) {
    const oldSchema = follow(before, oldNode).schema;
    const newSchema = follow(after, newNode).schema;
    const seen = compared[side].get(oldSchema) ?? new Set();
    if (seen.has(newSchema)) return;
    compared[side].set(oldSchema, seen.add(newSchema));

    const was = view(before, oldNode);
    const is = view(after, newNode);
    const reads = side !== "request";
    const writes = side !== "answer";
    const at = was.name && is.name ? was.name : place;
    const line = (path, problem) => report(`${side} ${at}${path}: ${problem}`);

    if ((reads && !covers(was.kinds, is.kinds)) || (writes && !covers(is.kinds, was.kinds))) {
      line("", `type changed from ${show(was.kinds)} to ${show(is.kinds)}`);
      return;
    }
    if (was.values && is.values) {
      for (const value of was.values) if (!is.values.includes(value)) line("", `value ${value} removed`);
    } else if (writes && is.values) line("", "limited to a list");

    for (const [key, field] of was.fields) {
      if (is.fields.has(key)) compare(side, `${at}.${key}`, field, is.fields.get(key));
      else if (reads || is.closed) line(`.${key}`, "field removed");
    }
    if (writes) for (const key of new Set(is.required)) if (!was.required.includes(key)) line(`.${key}`, "became required");

    const anything = { schema: true };
    if (was.items || is.items) compare(side, `${at}[]`, was.items ?? anything, is.items ?? anything);
    was.tuple.forEach((item, index) => compare(side, `${at}[${index}]`, item, is.tuple[index] ?? is.items ?? anything));
  }

  const inApi = (schema = {}) => ({ file: OPENAPI, schema });
  const operations = (files) => new Map(Object.entries(files.get(OPENAPI)?.paths ?? {}).flatMap(([path, item]) =>
    METHODS.filter((method) => item[method]).map((method) => {
      // The name of a path parameter is not in the address: only its position counts.
      const names = [...path.matchAll(/\{([^}]*)\}/g)].map((match) => match[1]);
      const parameters = new Map([...(item.parameters ?? []), ...(item[method].parameters ?? [])].map((parameter) =>
        [`${parameter.in} ${parameter.in === "path" ? names.indexOf(parameter.name) + 1 : parameter.name}`, parameter]));
      return [`${method.toUpperCase()} ${path.replace(/\{[^}]*\}/g, "{}")}`, { ...item[method], parameters }];
    })));

  function compareBodies(side, place, was, is) {
    for (const [type, { schema }] of Object.entries(was?.content ?? {})) {
      const now = is?.content?.[type];
      if (now) compare(side, place, inApi(schema), inApi(now.schema));
      else if (is || side === "answer") report(`${side} ${place}: ${type} removed`);
    }
  }

  const routes = operations(after);
  for (const [route, was] of operations(before)) {
    where = route;
    const is = routes.get(route);
    if (!is) { report(`route ${route}: removed`); continue; }

    for (const [key, parameter] of is.parameters) {
      const old = was.parameters.get(key);
      if (parameter.required && !old?.required) report(`request ${route} ${key}: became required`);
      if (old) compare("request", `${route} ${key}`, inApi(old.schema), inApi(parameter.schema));
    }
    const body = is.requestBody;
    const asks = body && (body.required || Object.values(body.content).some(({ schema }) => view(after, inApi(schema)).required.length));
    if (was.requestBody ? body?.required && !was.requestBody.required : asks) report(`request ${route}: body became required`);
    compareBodies("request", route, was.requestBody, body);

    for (const [status, answer] of Object.entries(was.responses ?? {})) {
      if (is.responses?.[status]) compareBodies("answer", `${route} ${status}`, answer, is.responses[status]);
      else if (status.startsWith("2")) report(`answer ${route} ${status}: removed`);
    }
  }

  for (const [file, schema] of before) {
    if (file === OPENAPI) continue;
    where = file;
    if (after.has(file)) compare("message", messageName(file), { file, schema }, { file, schema: after.get(file) });
    else report(`message ${file.slice("contracts/".length, -".schema.json".length)}: removed`);
  }
  return breaks;
}

/** What is refused: the breaks that are not in the list, and the entries of the list that are wrong or not needed. */
export function judge(breaks, accepted) {
  const listed = new Set(accepted.map((entry) => entry.break));
  const problems = [...breaks.keys()].filter((line) => !listed.has(line));
  for (const entry of accepted) {
    if (!breaks.has(entry.break)) problems.push(`compat-breaks.json: no longer needed, remove the entry: ${entry.break}`);
    if (!entry.reason?.trim()) problems.push(`compat-breaks.json: the entry needs a reason: ${entry.break}`);
    if (!VERSION.test(entry.since ?? "")) problems.push(`compat-breaks.json: the entry needs \`since\`, a version x.y.z: ${entry.break}`);
  }
  return problems;
}

const order = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** The highest release tag, up to `version` when there is one. */
export function lastRelease(tags, version) {
  const versions = tags.map((tag) => tag.replace(/^v/, "")).filter((tag) => VERSION.test(tag) && (!version || order(tag, version) <= 0));
  return versions.length ? `v${versions.sort(order).at(-1)}` : undefined;
}

/**
 * The contract files of the last release. Brings the tag when the clone does not have it.
 * A pull request goes into what comes after the newest release, whatever its VERSION says. Any other run may be of an older
 * commit, which is never compared with a later release. `event` is the one GitHub Actions gives to every step.
 */
export function readRelease(repo, event = process.env.GITHUB_EVENT_NAME) {
  const git = (...args) => {
    try {
      return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 28 });
    } catch (error) {
      throw new Error(`cannot read the tag of the last release: \`git ${args.join(" ")}\` failed.\n${error.stderr || error.message}`);
    }
  };
  const version = event === "pull_request" ? undefined : readFileSync(join(repo, "VERSION"), "utf8").trim();
  const remote = git("ls-remote", "--tags", "--refs", "origin", "v*").split("\n").map((line) => line.split("refs/tags/")[1] ?? "");
  const tag = lastRelease(remote, version);
  if (!tag) throw new Error(`no release tag (vX.Y.Z)${version ? ` up to ${version}` : ""} in origin.`);

  const ref = `refs/tags/${tag}`;
  if (!git("tag", "--list", tag).trim()) {
    // `--depth` would cut the history of a whole clone.
    const depth = git("rev-parse", "--is-shallow-repository").trim() === "true" ? ["--depth=1"] : [];
    git("fetch", "--quiet", "--no-tags", ...depth, "origin", `${ref}:${ref}`);
  }
  const names = git("ls-tree", "-r", "-z", "--name-only", ref, "contracts/").split("\0").filter(isContract);
  if (!names.includes(OPENAPI)) throw new Error(`the release ${tag} has no ${OPENAPI}, so there is nothing to compare with.`);
  return { tag, files: new Map(names.map((name) => [name, JSON.parse(git("show", `${ref}:${name}`))])) };
}

function readCheckout(repo) {
  const names = readdirSync(join(repo, "contracts"), { recursive: true }).map((name) => `contracts/${name.replaceAll("\\", "/")}`);
  return new Map(names.filter((name) => isContract(name) && !name.includes("/node_modules/"))
    .map((name) => [name, JSON.parse(readFileSync(join(repo, name), "utf8"))]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const repo = join(here, "..", "..");
  try {
    const { tag, files } = readRelease(repo);
    const breaks = breaksOf(files, readCheckout(repo));
    const problems = judge(breaks, JSON.parse(readFileSync(join(here, "compat-breaks.json"), "utf8")));
    if (problems.length) {
      console.error(`The contract no longer serves ${tag}, which pages and PC programs still use:`);
      for (const line of problems) console.error(`  - ${line}${breaks.has(line) ? ` (seen in ${breaks.get(line)})` : ""}`);
      console.error("\nKeep what the last release uses, or add the line to contracts/scripts/compat-breaks.json (format at the top of compat.mjs).");
      process.exitCode = 1;
    } else console.log(`ok: ${files.size} contract files still serve ${tag}, ${breaks.size} intentional breaks`);
  } catch (error) {
    console.error(`Contract check: ${error.message}`);
    process.exitCode = 1;
  }
}

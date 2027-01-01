// Compila os esquemas (JSON Schema 2020-12), exige que todo exemplo válido passe
// e todo inválido falhe, e que o AsyncAPI cite todos os tipos. Vale para as mensagens com envelope
// (messages/), para os objetos do canal de dados `screen` (screen/) e para os quadros do broker do desktop
// seguro (secure-desktop/), os dois últimos sem envelope.
import { createCipheriv, createECDH, createHash, hkdfSync } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { Parser } from "@asyncapi/parser";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "agent");
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const list = (d) => readdirSync(join(root, d)).filter((f) => f.endsWith(".json")).sort();

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);

const envelope = read(join(root, "envelope.schema.json"));
ajv.addSchema(envelope);
const byType = new Map();
for (const f of list("messages")) {
  const schema = read(join(root, "messages", f));
  ajv.addSchema(schema);
  byType.set(f.replace(/\.schema\.json$/, ""), schema.$id);
}
const envelopeValidate = ajv.getSchema(envelope.$id);

let failures = 0;
const fail = (msg) => { failures++; console.error("FALHA: " + msg); };

// As regras que recusaram, sem repetir e em ordem: o campo, a palavra do esquema e, se houver, o nome que falta ou sobra.
const rulesOf = (errors) => [...new Set(errors.map((e) =>
  [e.instancePath || "/", e.keyword, e.params.missingProperty ?? e.params.additionalProperty].filter(Boolean).join(" ")))].sort();

// resultado: null = aceito; objeto = motivo da rejeição (`text`) e as regras que recusaram (`rules`)
function check(doc) {
  if (!envelopeValidate(doc)) {
    const rules = rulesOf(envelopeValidate.errors).map((rule) => `envelope ${rule}`);
    return { text: "envelope: " + ajv.errorsText(envelopeValidate.errors), rules };
  }
  const id = byType.get(doc.type);
  if (!id) return { text: `type desconhecido: ${doc.type}`, rules: ["type"] };
  const v = ajv.getSchema(id);
  return v(doc) ? null : { text: `${doc.type}: ${ajv.errorsText(v.errors)}`, rules: rulesOf(v.errors) };
}

for (const f of list("examples/valid")) {
  const doc = read(join(root, "examples/valid", f));
  const err = check(doc);
  if (err) fail(`exemplo válido rejeitado (${f}): ${err.text}`);
  if (f.replace(/(--[a-z0-9-]+)?\.json$/, "") !== doc.type) fail(`nome do exemplo deve ser <type>.json ou <type>--<caso>.json (${f})`);
}
for (const t of byType.keys()) {
  if (!list("examples/valid").includes(`${t}.json`)) fail(`falta exemplo válido para ${t}`);
}
const invalid = list("examples/invalid");
if (invalid.length < 4) fail("são necessários ao menos 4 exemplos inválidos");
// invalid-rules.json diz por qual regra cada exemplo é recusado. Obrigatório nos tipos `tv.access.*`; nos outros, só se citado.
const invalidRules = read(join(root, "examples/invalid-rules.json"));
for (const f of Object.keys(invalidRules)) {
  if (!invalid.includes(f)) fail(`invalid-rules.json cita um exemplo que não existe (${f})`);
}
for (const f of invalid) {
  const doc = read(join(root, "examples/invalid", f));
  const err = check(doc);
  if (err === null) { fail(`exemplo inválido aceito (${f})`); continue; }
  const expected = invalidRules[f];
  if (!expected) {
    if (String(doc.type).startsWith("tv.access.")) fail(`falta a regra do exemplo em invalid-rules.json (${f})`);
  } else if (err.rules.join("; ") !== expected.join("; ")) {
    fail(`exemplo inválido recusado por outra regra (${f}): ${err.rules.join("; ")}; esperado ${expected.join("; ")}`);
  }
}

const asyncapi = readFileSync(join(root, "asyncapi.yaml"), "utf8");
for (const t of byType.keys()) {
  if (!asyncapi.includes(`${t}.schema.json`)) fail(`asyncapi.yaml não cita ${t}`);
}

// Análise do documento AsyncAPI: qualquer diagnóstico de severidade erro reprova.
const parsed = await new Parser().parse(asyncapi, { source: join(root, "asyncapi.yaml") });
if (!parsed.document) fail("asyncapi.yaml não pôde ser analisado");
for (const d of parsed.diagnostics.filter((x) => x.severity === 0)) {
  fail(`asyncapi.yaml: ${d.code} ${d.message} (${d.path.join("/")})`);
}

// Canal de dados WebRTC `screen` (screen/): o esquema vale sobre o objeto inteiro, identificado pelo campo `k`.
const byKind = new Map();
for (const f of list("screen/messages")) {
  const schema = read(join(root, "screen/messages", f));
  const kind = schema.properties?.k?.const;
  if (!kind || byKind.has(kind)) fail(`screen: \`k\` ausente ou repetido (${f})`);
  byKind.set(kind, { type: f.replace(/\.schema\.json$/, ""), validate: ajv.compile(schema) });
}
for (const f of list("screen/examples/valid")) {
  const doc = read(join(root, "screen/examples/valid", f));
  const entry = byKind.get(doc.k);
  if (!entry) { fail(`screen: exemplo válido com \`k\` desconhecido (${f})`); continue; }
  if (!entry.validate(doc)) fail(`screen: exemplo válido rejeitado (${f}): ${ajv.errorsText(entry.validate.errors)}`);
  if (f !== `${entry.type}.json`) fail(`screen: nome do exemplo deve ser <esquema>.json (${f})`);
}
for (const { type } of byKind.values()) {
  if (!list("screen/examples/valid").includes(`${type}.json`)) fail(`screen: falta exemplo válido para ${type}`);
  if (!asyncapi.includes(`./screen/messages/${type}.schema.json`)) fail(`asyncapi.yaml não cita ${type}`);
}
const screenInvalid = list("screen/examples/invalid");
if (screenInvalid.length < 4) fail("screen: são necessários ao menos 4 exemplos inválidos");
for (const f of screenInvalid) {
  const doc = read(join(root, "screen/examples/invalid", f));
  const entry = byKind.get(doc.k);
  // Sem um `k` conhecido o exemplo seria recusado pelo motivo errado.
  if (!entry) fail(`screen: exemplo inválido com \`k\` desconhecido (${f})`);
  else if (entry.validate(doc)) fail(`screen: exemplo inválido aceito (${f})`);
}

// Broker do desktop seguro (secure-desktop/): o esquema vale sobre o objeto inteiro, identificado pelo campo `op`.
const byOp = new Map();
for (const f of list("secure-desktop/messages")) {
  const schema = read(join(root, "secure-desktop/messages", f));
  const op = schema.properties?.op?.const;
  if (!op || byOp.has(op)) fail(`secure-desktop: \`op\` ausente ou repetido (${f})`);
  byOp.set(op, { type: f.replace(/\.schema\.json$/, ""), validate: ajv.compile(schema) });
}
for (const f of list("secure-desktop/examples/valid")) {
  const doc = read(join(root, "secure-desktop/examples/valid", f));
  const entry = byOp.get(doc.op);
  if (!entry) { fail(`secure-desktop: exemplo válido com \`op\` desconhecido (${f})`); continue; }
  if (!entry.validate(doc)) fail(`secure-desktop: exemplo válido rejeitado (${f}): ${ajv.errorsText(entry.validate.errors)}`);
  if (f !== `${entry.type}.json`) fail(`secure-desktop: nome do exemplo deve ser <esquema>.json (${f})`);
}
for (const { type } of byOp.values()) {
  if (!list("secure-desktop/examples/valid").includes(`${type}.json`)) fail(`secure-desktop: falta exemplo válido para ${type}`);
}
const secureDesktopInvalid = list("secure-desktop/examples/invalid");
if (secureDesktopInvalid.length < 4) fail("secure-desktop: são necessários ao menos 4 exemplos inválidos");
for (const f of secureDesktopInvalid) {
  const doc = read(join(root, "secure-desktop/examples/invalid", f));
  const entry = byOp.get(doc.op);
  if (!entry) fail(`secure-desktop: exemplo inválido com \`op\` desconhecido (${f})`);
  else if (entry.validate(doc)) fail(`secure-desktop: exemplo inválido aceito (${f})`);
}

// Configuração do launcher da TV (tv-launcher/): um esquema só, fora do envelope do agente. Todo exemplo válido
// passa e todo inválido falha; o APK lê os mesmos arquivos nos seus testes (apps/tv-launcher).
const launcherRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "tv-launcher");
const launcherSchema = read(join(launcherRoot, "config.v1.schema.json"));
const launcherValidate = ajv.compile(launcherSchema);
const launcherList = (d) => readdirSync(join(launcherRoot, "examples", d)).filter((f) => f.endsWith(".json")).sort();
for (const f of launcherList("valid")) {
  const doc = read(join(launcherRoot, "examples/valid", f));
  if (!launcherValidate(doc)) fail(`tv-launcher: exemplo válido rejeitado (${f}): ${ajv.errorsText(launcherValidate.errors)}`);
}
const launcherInvalid = launcherList("invalid");
if (launcherInvalid.length < 4) fail("tv-launcher: são necessários ao menos 4 exemplos inválidos");
for (const f of launcherInvalid) {
  if (launcherValidate(read(join(launcherRoot, "examples/invalid", f)))) fail(`tv-launcher: exemplo inválido aceito (${f})`);
}

// Verificação da limpeza do PC (pc-cleanup/): o relatório que o agente monta, fora do envelope e sem tipos gerados.
const cleanupRoot = join(root, "..", "pc-cleanup");
const cleanupValidate = ajv.compile(read(join(cleanupRoot, "scan.v1.schema.json")));
const cleanupList = (d) => readdirSync(join(cleanupRoot, "examples", d)).filter((f) => f.endsWith(".json")).sort();
for (const f of cleanupList("valid")) {
  if (!cleanupValidate(read(join(cleanupRoot, "examples/valid", f)))) fail(`pc-cleanup: exemplo válido rejeitado (${f}): ${ajv.errorsText(cleanupValidate.errors)}`);
}
if (cleanupList("invalid").length < 4) fail("pc-cleanup: são necessários ao menos 4 exemplos inválidos");
for (const f of cleanupList("invalid")) {
  if (cleanupValidate(read(join(cleanupRoot, "examples/invalid", f)))) fail(`pc-cleanup: exemplo inválido aceito (${f})`);
}

// Entregas seladas do app ao PC (vacuum/ e tv/): cada vetor é refeito só com os próprios valores, com os parâmetros do
// README. A primeira linha do texto separa um uso do outro. O app e o agente leem os mesmos arquivos nos seus testes.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function checkSeal(folder, purpose, fields) {
  const vectors = read(join(root, "..", folder, "seal.v1.json")).vectors;
  if (vectors.length < 2) fail(`${folder}: são necessários ao menos 2 vetores`);
  vectors.forEach((vector, i) => {
    const same = (name, actual) => { if (actual !== vector[name]) fail(`${folder}: vetor ${i + 1}, ${name} não confere`); };
    const agent = createECDH("prime256v1");
    const ephemeral = createECDH("prime256v1");
    agent.setPrivateKey(vector.agentPrivateKey, "base64");
    ephemeral.setPrivateKey(vector.ephemeralPrivateKey, "base64");
    same("agentPublicKey", agent.getPublicKey("base64"));
    same("ephemeralPublicKey", ephemeral.getPublicKey("base64"));
    if (vector.values.length !== 5 || vector.values[0] !== purpose || vector.values[4] !== vector.agentPublicKey) {
      fail(`${folder}: vetor ${i + 1}, values fora do formato`);
    }
    const content = JSON.parse(vector.content);
    if (Object.keys(content).sort().join() !== [...fields].sort().join() || Object.values(content).some((v) => typeof v !== "string")) {
      fail(`${folder}: vetor ${i + 1}, content fora do formato`);
    }

    const text = Buffer.from(vector.values.join("\n"), "utf8");
    const nonce = Buffer.from(vector.nonce, "base64");
    const key = Buffer.from(hkdfSync("sha256", ephemeral.computeSecret(agent.getPublicKey()), "", text, 32));
    const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(text);
    const parts = [ephemeral.getPublicKey(), nonce, cipher.update(vector.content, "utf8"), cipher.final(), cipher.getAuthTag()];
    same("sealed", Buffer.concat(parts).toString("base64"));

    const bits = BigInt("0x" + createHash("sha256").update(text).digest("hex").slice(0, 20)).toString(2).padStart(80, "0");
    const code = bits.match(/.{5}/g).map((five) => CROCKFORD[parseInt(five, 2)]).join("");
    same("code", code.match(/.{4}/g).join("-"));
  });
  return vectors.length;
}
const vacuumVectors = checkSeal("vacuum", "uniover-vacuum-key-v1", ["key", "device", "product", "version", "address"]);
// O conteúdo da permissão da TV tem esquema próprio: os vetores passam, e cada caso de `contents` é aceito ou recusado pela sua regra.
const tvContent = ajv.compile(read(join(root, "..", "tv", "content.v1.schema.json")));
const tvSeal = read(join(root, "..", "tv", "seal.v1.json"));
tvSeal.vectors.forEach((vector, i) => {
  if (!tvContent(JSON.parse(vector.content))) fail(`tv: vetor ${i + 1}, content recusado: ${ajv.errorsText(tvContent.errors)}`);
});
for (const { case: name, rule, content } of tvSeal.contents) {
  const found = tvContent(JSON.parse(content)) ? null : rulesOf(tvContent.errors).join("; ");
  if (found !== rule) fail(`tv: conteúdo "${name}": ${found ?? "aceito"}; esperado ${rule ?? "aceito"}`);
}
const tvVectors = checkSeal("tv", "uniover-tv-access-v1", ["name", "token", "device", "certificate"]);

if (failures) { console.error(`${failures} problema(s)`); process.exit(1); }
console.log(`ok: ${byType.size} esquemas, ${list("examples/valid").length} válidos, ${invalid.length} inválidos`);
console.log(`ok: screen, ${byKind.size} esquemas, ${list("screen/examples/valid").length} válidos, ${screenInvalid.length} inválidos`);
console.log(`ok: secure-desktop, ${byOp.size} esquemas, ${list("secure-desktop/examples/valid").length} válidos, ${secureDesktopInvalid.length} inválidos`);
console.log(`ok: tv-launcher config.v1, ${launcherList("valid").length} válidos, ${launcherInvalid.length} inválidos`);
console.log(`ok: pc-cleanup scan.v1, ${cleanupList("valid").length} válidos, ${cleanupList("invalid").length} inválidos`);
console.log(`ok: vacuum, ${vacuumVectors} vetores da chave selada`);
console.log(`ok: tv, ${tvVectors} vetores da permissão selada, ${tvSeal.contents.length} casos de conteúdo`);

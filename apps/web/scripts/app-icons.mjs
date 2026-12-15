// Versão dos ícones dos apps instaláveis: cada URL de ícone dos manifests leva `?v=<hash do conteúdo>`, e
// public/app-identity.json guarda, por app, o endereço versionado do apple-touch-icon e uma impressão da identidade
// (nome, nome curto e ícones). Motivo: desde o Chrome 144 o app instalado só relê os ícones quando o campo `icons`
// do manifest muda (URL nova); trocar só o PNG não chega ao celular. O servidor (PwaIndexRenderer), o servidor do e2e
// e o app leem o JSON; a auditoria (audit-manifests.mjs) falha se um ícone mudou e a URL dele não.
// Uso: node scripts/app-icons.mjs  (grava)   |   checkAppIcons(publicDir)  (só confere)
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const IDENTITY_FILE = 'app-identity.json';
const MANIFEST = 'manifest.webmanifest';
const TOUCH_ICON = 'apple-touch-icon.png';
/** Caracteres do hash usados na URL e na impressão da identidade. */
export const VERSION_LENGTH = 10;

/** Hash curto do conteúdo de um arquivo (o mesmo conteúdo dá sempre a mesma versão). */
export function iconVersion(buffer) {
  return createHash('sha256').update(buffer).digest('hex').slice(0, VERSION_LENGTH);
}

function listManifests(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listManifests(path));
    else if (entry.name === MANIFEST) found.push(path);
  }
  return found.sort();
}

function stripQuery(src) {
  return src.split(/[?#]/, 1)[0];
}

function versioned(publicDir, path) {
  const file = resolve(publicDir, '.' + path);
  return existsSync(file) ? `${path}?v=${iconVersion(readFileSync(file))}` : null;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * O que os arquivos deveriam conter: o texto de cada manifest (só os `src` dos ícones trocados, o resto do texto fica
 * igual) e o app-identity.json. Ícone que não existe fica como está (a auditoria dos manifests já aponta).
 */
export function planAppIcons(publicDir) {
  const files = new Map();
  const stale = [];
  const identity = {};
  for (const file of listManifests(publicDir)) {
    const folder = relative(publicDir, file).split(sep).slice(0, -1).join('/');
    const key = '/' + (folder ? `${folder}/` : '') + MANIFEST;
    let text = readFileSync(file, 'utf8');
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      continue;
    }
    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    const srcs = [];
    for (const icon of icons) {
      if (typeof icon?.src !== 'string' || !icon.src.startsWith('/')) continue;
      const wanted = versioned(publicDir, stripQuery(icon.src)) ?? icon.src;
      srcs.push(wanted);
      if (wanted === icon.src) continue;
      stale.push(`${key}: ícone ${stripQuery(icon.src)} mudou e a URL não (esperado ${wanted})`);
      const pattern = new RegExp(`("src"\\s*:\\s*)"${escapeRegExp(icon.src)}"`, 'g');
      text = text.replace(pattern, `$1"${wanted}"`);
    }
    files.set(file, text);

    const prefix = folder ? `/${folder}` : '';
    const appleTouchIcon =
      versioned(publicDir, `${prefix}/${TOUCH_ICON}`) ?? `${prefix}/${TOUCH_ICON}`;
    const fingerprint = iconVersion(
      JSON.stringify({
        name: manifest.name ?? null,
        short_name: manifest.short_name ?? null,
        icons: srcs,
        appleTouchIcon,
      }),
    );
    identity[folder || 'root'] = {
      manifest: key,
      appleTouchIcon,
      identity: fingerprint,
    };
  }
  files.set(join(publicDir, IDENTITY_FILE), JSON.stringify(identity, null, 2) + '\n');
  return { files, stale };
}

function differs(path, content) {
  return !existsSync(path) || readFileSync(path, 'utf8') !== content;
}

/** Grava as URLs versionadas e o app-identity.json. Devolve os arquivos alterados (caminho relativo a public/). */
export function stampAppIcons(publicDir) {
  const written = [];
  for (const [path, content] of planAppIcons(publicDir).files) {
    if (!differs(path, content)) continue;
    writeFileSync(path, content);
    written.push(relative(publicDir, path).split(sep).join('/'));
  }
  return written;
}

/** Só confere: uma linha por ícone cuja URL não acompanha o conteúdo e uma se o app-identity.json estiver velho. */
export function checkAppIcons(publicDir) {
  const { files, stale } = planAppIcons(publicDir);
  const violations = [...stale];
  const identityPath = join(publicDir, IDENTITY_FILE);
  if (differs(identityPath, files.get(identityPath))) {
    violations.push(`/${IDENTITY_FILE} desatualizado (rode: node scripts/app-icons.mjs)`);
  }
  return violations;
}

// Execução direta: node scripts/app-icons.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const publicDir = fileURLToPath(new URL('../public', import.meta.url));
  const written = stampAppIcons(publicDir);
  for (const file of written) console.log(`[app-icons] ${file}`);
  if (written.length === 0) console.log('[app-icons] nada mudou');
}

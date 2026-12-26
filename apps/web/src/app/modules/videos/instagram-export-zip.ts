import {
  type ExportedLink,
  InstagramImportError,
  MAX_AUTHOR_LENGTH,
  MAX_IMPORT_LINKS,
  readInstagramLinksFile,
} from './instagram-export-import';
import { clampShareParam, MAX_SHARE_PARAM_LENGTH } from './share-input-limits';
import { listZipEntries, readZipEntry, type ZipEntry } from './zip-reader';

/** Maior `message_N.json` (ou ficha pessoal) descompactado aceito, em bytes. */
export const MAX_EXPORT_ENTRY_BYTES = 64 * 1024 * 1024;

const MESSAGE_FILE = /(?:^|\/)messages\/([^/]+)\/([^/]+)\/message_(\d+)\.json$/;
const OWNER_FILE =
  /(?:^|\/)personal_information\/(?:personal_information\/)?personal_information\.json$/;
const IGNORED_BOXES = new Set(['message_requests', 'filtered_threads']);
// Aspas tipográficas e colchetes angulares encerram o link, mesmo com texto colado depois deles.
const URL_IN_TEXT = /https?:\/\/[^\s<>"'«»‹›「」『』《》〈〉]+/gi;
const TRAILING_CHARS = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '>', '"', "'"]);

/** Desfaz o UTF-8 gravado como Latin-1 pela Meta ("Ã©" vira "é"). Texto já certo fica como está. */
export function fixMojibake(value: string): string {
  let ascii = true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0xff) return value;
    if (code > 0x7f) ascii = false;
  }
  if (ascii) return value;
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return value;
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? fixMojibake(v).trim() : '');

async function readJson(file: Blob, entry: ZipEntry): Promise<unknown> {
  const bytes = await readZipEntry(file, entry, MAX_EXPORT_ENTRY_BYTES);
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** Nome e usuário do dono, de `personal_information.json`. */
async function ownerNames(file: Blob, entries: readonly ZipEntry[]): Promise<Set<string>> {
  const names = new Set<string>();
  for (const entry of entries) {
    const { name } = entry;
    if (name !== 'personal_information.json' && !OWNER_FILE.test(name)) continue;
    if (
      name.includes('\\') ||
      name.split('/').some((part) => !part || part === '.' || part === '..')
    )
      continue;
    const doc = await readJson(file, entry);
    const users = isRecord(doc) && Array.isArray(doc['profile_user']) ? doc['profile_user'] : [];
    for (const user of users) {
      const fields =
        isRecord(user) && isRecord(user['string_map_data']) ? user['string_map_data'] : {};
      for (const key of ['Name', 'Username', 'Nome', 'Nome de usuário']) {
        const value = isRecord(fields[key]) ? text(fields[key]['value']) : '';
        if (value) names.add(value.toLocaleLowerCase());
      }
    }
  }
  return names;
}

/** Participantes como listados, sem juntar nomes iguais: dois perfis com o mesmo nome são duas pessoas. */
function participants(doc: unknown): string[] {
  const list = isRecord(doc) && Array.isArray(doc['participants']) ? doc['participants'] : [];
  return list.map((p) => text(isRecord(p) ? p['name'] : p).toLocaleLowerCase());
}

/** A conversa consigo mesmo tem um único participante. */
function isSelfConversation(people: string[], owners: Set<string>): boolean {
  if (people.length !== 1 || !people[0]) return false;
  return owners.size === 0 || owners.has(people[0]);
}

/** Tira a pontuação do fim sem regex, para não travar em sequências longas. */
function trimTrailing(url: string): string {
  let end = url.length;
  while (end > 0 && TRAILING_CHARS.has(url[end - 1])) end--;
  return url.slice(0, end);
}

function linksOf(message: Json, limit: number): ExportedLink[] {
  const rawTimestamp = message['timestamp_ms'] ?? message['timestamp'];
  if (
    typeof rawTimestamp !== 'number' &&
    (typeof rawTimestamp !== 'string' || !rawTimestamp.trim())
  ) {
    return [];
  }
  const timestamp = Number(rawTimestamp);
  const date = new Date(timestamp);
  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) return [];
  const captured_at = date.toISOString();
  const links: ExportedLink[] = [];
  const seen = new Set<string>();
  const share = isRecord(message['share']) ? message['share'] : null;
  const link = share ? text(share['link']) : '';
  if (share && link && link.length <= MAX_SHARE_PARAM_LENGTH) {
    const author = text(share['original_content_owner']).slice(0, MAX_AUTHOR_LENGTH);
    const caption = clampShareParam(text(share['share_text']));
    links.push({ url: link, captured_at, title: caption || null, author: author || null });
    seen.add(trimTrailing(link));
  }
  const content = text(message['content'] ?? message['text']);
  for (const match of content.matchAll(URL_IN_TEXT)) {
    if (links.length >= limit) break;
    if (match[0].length > MAX_SHARE_PARAM_LENGTH) continue;
    const url = trimTrailing(match[0]);
    if (seen.has(url)) continue;
    seen.add(url);
    links.push({ url, captured_at, title: clampShareParam(content), author: null });
  }
  return links;
}

/**
 * Lê o .zip da exportação do Instagram (formato JSON) e devolve os links da conversa do dono
 * consigo mesmo. As demais conversas só têm os participantes lidos, para achar essa conversa.
 */
export async function readInstagramExportZip(file: Blob): Promise<ExportedLink[]> {
  const entries = await listZipEntries(file);
  const threads = new Map<string, ZipEntry[]>();
  for (const entry of entries) {
    const match = MESSAGE_FILE.exec(entry.name);
    if (!match || IGNORED_BOXES.has(match[1])) continue;
    const key = `${match[1]}/${match[2]}`;
    const list = threads.get(key);
    if (list) list.push(entry);
    else threads.set(key, [entry]);
  }
  if (threads.size === 0) throw new InstagramImportError('no_messages');

  const owners = await ownerNames(file, entries);
  const links: ExportedLink[] = [];
  let selfThreads = 0;
  for (const parts of threads.values()) {
    parts.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const first = await readJson(file, parts[0]);
    if (!isSelfConversation(participants(first), owners)) continue;
    selfThreads++;
    for (const [i, part] of parts.entries()) {
      const doc = i === 0 ? first : await readJson(file, part);
      if (doc === null) throw new InstagramImportError('unknown_schema');
      const messages = isRecord(doc) && Array.isArray(doc['messages']) ? doc['messages'] : [];
      for (const message of messages) {
        if (!isRecord(message)) continue;
        if (links.length >= MAX_IMPORT_LINKS) return links;
        for (const link of linksOf(message, MAX_IMPORT_LINKS - links.length)) links.push(link);
      }
    }
  }
  if (selfThreads === 0) throw new InstagramImportError('no_self_conversation');
  return links;
}

/** Lê o arquivo escolhido: o .zip da exportação (assinatura `PK`) ou a lista `links.json`. */
export async function readInstagramExportFile(file: Blob): Promise<ExportedLink[]> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) return readInstagramExportZip(file);
  return (await readInstagramLinksFile(file)).links;
}

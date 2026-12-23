import { clampShareParam, cutAtLength } from './share-input-limits';

/** Esquema do arquivo de links gerado a partir da exportação oficial do Instagram. */
export const INSTAGRAM_LINKS_SCHEMA = 'uniover.instagram-links/v1';
/** Maior arquivo de links aceito (bytes). O arquivo é lido inteiro na memória do aparelho. */
export const MAX_LINKS_FILE_BYTES = 20 * 1024 * 1024;
/** Tipos aceitos pelo seletor de arquivo da importação: a lista de links ou o .zip da exportação. */
export const IMPORT_ACCEPT = '.json,.zip,application/json,application/zip';
/** Maior número de links lidos de um arquivo; o excedente é ignorado. */
export const MAX_IMPORT_LINKS = 10_000;
/** Maior @ de autor guardado. */
export const MAX_AUTHOR_LENGTH = 256;

export type InstagramImportFailure =
  'too_large' | 'not_json' | 'unknown_schema' | 'no_messages' | 'no_self_conversation';

export class InstagramImportError extends Error {
  constructor(readonly reason: InstagramImportFailure) {
    super(reason);
    this.name = 'InstagramImportError';
  }
}

/** Um link lido da exportação, ainda sem normalizar. */
export interface ExportedLink {
  readonly url: string;
  readonly captured_at: string;
  readonly title: string | null;
  readonly author: string | null;
}

export interface ParsedLinks {
  readonly links: ExportedLink[];
  /** Entradas sem URL ou sem data válida. */
  readonly skipped: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown, max?: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return max !== undefined ? cutAtLength(trimmed, max) : clampShareParam(trimmed);
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** Lê o texto de um `links.json` (esquema `uniover.instagram-links/v1`). */
export function parseInstagramLinks(text: string): ParsedLinks {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new InstagramImportError('not_json');
  }
  if (!isRecord(doc) || doc['schema'] !== INSTAGRAM_LINKS_SCHEMA || !Array.isArray(doc['itens'])) {
    throw new InstagramImportError('unknown_schema');
  }
  const links: ExportedLink[] = [];
  let skipped = 0;
  for (const raw of doc['itens'].slice(0, MAX_IMPORT_LINKS)) {
    const url = isRecord(raw) ? cleanText(raw['url']) : null;
    const capturedAt = isRecord(raw) ? (isoDate(raw['data_utc']) ?? isoDate(raw['data'])) : null;
    if (!isRecord(raw) || !url || !capturedAt) {
      skipped++;
      continue;
    }
    links.push({
      url,
      captured_at: capturedAt,
      title: cleanText(raw['texto']),
      author: cleanText(raw['autor_original'], MAX_AUTHOR_LENGTH),
    });
  }
  return { links, skipped };
}

/** Lê o arquivo escolhido pelo dono, recusando antes de ler o que passa do teto. */
export async function readInstagramLinksFile(
  file: Blob,
  maxBytes = MAX_LINKS_FILE_BYTES,
): Promise<ParsedLinks> {
  if (file.size > maxBytes) throw new InstagramImportError('too_large');
  return parseInstagramLinks(await file.text());
}

/**
 * Higiene da telemetria de erros do cliente. Nada que chega ao servidor passa por aqui sem virar uma de poucas formas fixas:
 * a rota vira um MODELO de rota da lista permitida (`telemetry-routes.ts`), sem query, fragmento nem identificador; o código é
 * um nome curto (nunca a mensagem do erro), com o lugar no pacote do app quando há um (arquivo, linha e coluna); o rastro do
 * servidor só entra se tiver o formato de um identificador. Texto livre, pilha de erro, endereço com dado da pessoa e o que ela
 * digitou nunca saem do aparelho. O que o servidor aceita é conferido de novo lá (mesmos limites).
 */

import { API_ROUTES, PAGE_ROUTES } from './telemetry-routes';

export const ROUTE_MAX = 120;
export const CODE_MAX = 48;
export const VERSION_MAX = 40;

const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,47}$/;
const TRACE = /^[A-Za-z0-9-]{8,64}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_-]{0,39}$/;

/** O marcador fixo de um trecho de caminho que nenhum modelo da lista conhece. */
export const UNKNOWN_SEGMENT = ':x';
/** O marcador fixo de um parâmetro (o modelo diz que ali há um identificador). */
export const PARAM_SEGMENT = ':id';

interface RouteNode {
  readonly literals: Map<string, RouteNode>;
  param: RouteNode | null;
}

function buildTrie(templates: readonly string[]): RouteNode {
  const root: RouteNode = { literals: new Map(), param: null };
  for (const template of templates) {
    let node = root;
    for (const segment of template.split('/').filter((part) => part.length > 0)) {
      if (segment === PARAM_SEGMENT) {
        node.param ??= { literals: new Map(), param: null };
        node = node.param;
      } else {
        let next = node.literals.get(segment);
        if (!next) {
          next = { literals: new Map(), param: null };
          node.literals.set(segment, next);
        }
        node = next;
      }
    }
  }
  return root;
}

const PAGE_TRIE = buildTrie(PAGE_ROUTES);
const API_TRIE = buildTrie(API_ROUTES);

/** Só o caminho: sem endereço absoluto, query nem fragmento. */
function pathOf(input: string | null | undefined): string[] {
  if (!input) return [];
  let path = input;
  const cut = path.search(/[?#]/);
  if (cut >= 0) path = path.slice(0, cut);
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(path);
  if (scheme) path = path.slice(scheme[0].length);
  return path.split('/').filter((segment) => segment.length > 0);
}

/**
 * Caminha pela lista de modelos: trecho que é literal do modelo fica como está; onde o modelo tem parâmetro o trecho vira
 * `:id` (seja qual for o valor); trecho que o modelo não conhece vira `:x` e o resto do caminho é descartado. O resultado
 * só pode ser um modelo da lista, ou um prefixo dele seguido de `:x`.
 */
function toTemplate(segments: readonly string[], trie: RouteNode): string {
  const out: string[] = [];
  let node = trie;
  for (const segment of segments) {
    const literal = node.literals.get(segment);
    if (literal) {
      out.push(segment);
      node = literal;
    } else if (node.param) {
      out.push(PARAM_SEGMENT);
      node = node.param;
    } else {
      out.push(UNKNOWN_SEGMENT);
      break;
    }
  }
  const joined = `/${out.join('/')}`;
  return joined.length > ROUTE_MAX ? joined.slice(0, ROUTE_MAX) : joined;
}

/** A rota da tela como modelo da lista permitida (`/treino/rotinas/:id`); o que a lista não conhece vira `:x`. */
export function normalizeRoute(input: string | null | undefined): string {
  return toTemplate(pathOf(input), PAGE_TRIE);
}

/** O caminho da API como modelo da lista permitida (`/api/v1/tv/shortcuts/:id/launch`); o que a lista não conhece vira `:x`. */
export function normalizeApiPath(input: string | null | undefined): string {
  return toTemplate(pathOf(input), API_TRIE);
}

/** Um código curto no alfabeto seguro, ou `null`. Serve para o nome do erro (`TypeError`) e para códigos próprios (`http_503`). */
export function safeCode(value: unknown): string | null {
  return typeof value === 'string' && SAFE_CODE.test(value) ? value : null;
}

/** O `X-Trace-Id` da resposta, se tiver o formato de um identificador; senão `null`. */
export function safeTrace(value: unknown): string | null {
  return typeof value === 'string' && TRACE.test(value) ? value : null;
}

/** A versão do app, se for uma versão; senão `null`. */
export function safeVersion(value: unknown): string | null {
  return typeof value === 'string' && VERSION.test(value) ? value : null;
}

/**
 * O nome de um valor lançado (`TypeError`, `HttpErrorResponse`...). Só o nome da classe: a mensagem e a pilha podem
 * carregar texto da pessoa, endereço com dado, trecho de resposta. Qualquer outra coisa vira `unknown`.
 */
export function errorName(error: unknown): string {
  if (error instanceof Error) return safeCode(error.name) ?? 'Error';
  return 'unknown';
}

/** Um arquivo do pacote do app: fica na raiz da origem e termina em `.js`. Endereço de tela nunca tem esta forma. */
const BUNDLE_PATH = /^\/([A-Za-z0-9][A-Za-z0-9_.-]*\.m?js)$/;
/** Uma linha de pilha com endereço: `at f (URL:1:2)` no Chromium, `f@URL:1:2` no Firefox e no WebKit, ou só a URL. */
const CHROMIUM_FRAME = /^\s*at (?:.*\()?([a-z][a-z0-9+.-]*:[^\s()]+):(\d+):(\d+)\)?$/i;
const GECKO_WEBKIT_FRAME = /^(?:[^@]*@)?([a-z][a-z0-9+.-]*:[^\s()]+):(\d+):(\d+)$/i;
/** Quanto da pilha é lido: o que interessa está no começo, e uma pilha enorme não pode custar tempo. */
const STACK_LINES = 20;
const STACK_LINE_MAX = 500;

/** `URL.canParse` falta em navegadores que o app ainda atende. */
function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/**
 * O lugar no código do app, como `chunk-AB12CD34.js:1:20345`, ou `null` se o endereço não é de um arquivo do próprio pacote
 * (outra origem, extensão do navegador, página) ou se a posição não é legível. Query e caminho nunca entram.
 */
export function placeFrom(
  url: unknown,
  line: unknown,
  column: unknown,
  origin: string | undefined,
): string | null {
  const address = typeof url === 'string' && origin ? parseUrl(url) : null;
  if (!address) return null;
  const { protocol, origin: from, pathname } = address;
  // `blob:` devolve a origem de quem o criou: só vale o que veio mesmo do servidor.
  if (!/^https?:$/.test(protocol) || from !== origin) return null;
  const file = BUNDLE_PATH.exec(pathname)?.[1];
  const [row, col] = [Number(line), Number(column)];
  if (!file || !Number.isSafeInteger(row) || !Number.isSafeInteger(col)) return null;
  return row > 0 && col >= 0 ? `${file}:${row}:${col}` : null;
}

/**
 * As linhas de código da pilha. O Chromium a abre com `Nome: mensagem`, e a mensagem pode ter qualquer texto: sai inteira. No
 * Firefox e no WebKit não há esse começo.
 */
function framesOf(error: Error): string[] {
  const stack = typeof error.stack === 'string' ? error.stack : '';
  const at = error.message ? stack.indexOf(error.message) : -1;
  const headed = at >= 0 && /^(?:[^@\n]*: )?$/.test(stack.slice(0, at));
  return stack.slice(headed ? at + error.message.length : 0).split('\n', STACK_LINES);
}

/**
 * O lugar de onde o erro saiu, lido da primeira linha da pilha que aponta para um arquivo. Se esse arquivo não é do app, não há
 * lugar: a linha seguinte diria outra coisa. As linhas do próprio navegador (`<anonymous>`, `[native code]`) são puladas.
 */
export function errorPlace(error: unknown, origin: string | undefined): string | null {
  try {
    if (!(error instanceof Error)) return null;
    // O navegador às vezes avisa do erro sem o valor lançado; a pilha seria a de quem escuta, e o lugar vem no aviso.
    const { cause } = error;
    if (typeof ErrorEvent === 'function' && cause instanceof ErrorEvent) {
      return placeFrom(cause.filename, cause.lineno, cause.colno, origin);
    }
    for (const line of framesOf(error)) {
      if (line.length > STACK_LINE_MAX) continue;
      const frame = CHROMIUM_FRAME.exec(line) ?? GECKO_WEBKIT_FRAME.exec(line);
      if (frame) return placeFrom(frame[1], frame[2], frame[3], origin);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * O nome e o lugar num código só (`TypeError:chunk-AB12CD34.js:1:20345`). Se não couber, sai o começo do nome do arquivo: o fim
 * tem o hash, que diz qual é. Sem lugar, ou sem espaço para ele, fica só o nome.
 */
export function codeWithPlace(name: string, place: string | null): string {
  const parts = place === null ? null : /^(.+)(:\d+:\d+)$/.exec(place);
  if (!parts) return name;
  const room = CODE_MAX - name.length - 1 - parts[2].length;
  return room > 0 ? `${name}:${parts[1].slice(-room)}${parts[2]}` : name;
}

/** O nome da diretiva de uma política de segurança de conteúdo (`script-src-elem`); qualquer outra coisa vira `unknown`. */
export function directiveName(value: unknown): string {
  return typeof value === 'string' && /^[a-z][a-z-]{0,31}$/.test(value) ? value : 'unknown';
}

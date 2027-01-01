/** A diferença entre dois textos: apagar `erase` pontos de código do fim e digitar `insert`. */
export interface TextDiff {
  readonly erase: number;
  readonly insert: string;
}

/**
 * A diferença entre o texto que o PC já tem e o do campo, por prefixo comum e em pontos de código (um emoji é um, nunca
 * dois pedaços de 16 bits): apaga o que sobrou do texto antigo e digita o resto do novo. É a mesma conta do campo ao vivo
 * do controle da TV, e vale também para uma troca de palavra do teclado do celular (apaga a palavra, digita a nova).
 */
export function diffText(previous: string, next: string): TextDiff {
  const before = Array.from(previous);
  const after = Array.from(next);
  const limit = Math.min(before.length, after.length);
  let common = 0;
  while (common < limit && before[common] === after[common]) common++;
  return { erase: before.length - common, insert: after.slice(common).join('') };
}

/**
 * O caractere de preenchimento do campo: invisível, nunca digitado por ninguém e nunca enviado ao PC. Existe para apagar com
 * o campo "vazio" ainda gerar um evento (ver `SENTINEL` em `live-keyboard`).
 */
export const PADDING_CHAR = '​';

/** O que o campo escondido mostra, separado em texto digitado e quantidade de preenchimento. */
export interface FieldState {
  readonly typed: string;
  readonly padding: number;
}

export function fieldState(value: string): FieldState {
  let padding = 0;
  let typed = '';
  for (const char of value) {
    if (char === PADDING_CHAR) padding++;
    else typed += char;
  }
  return { typed, padding };
}

/**
 * O que o campo mudou desde `before`. O preenchimento nunca vira texto: a diferença é do texto digitado (sem ele). Se o
 * texto digitado não mudou e sobrou menos preenchimento, a pessoa apagou com o campo vazio: cada caractere de preenchimento
 * que sumiu é um Backspace. Se o texto mudou junto (selecionar tudo e digitar por cima, uma troca de palavra), só a mudança
 * do texto conta: o preenchimento que sumiu não era do PC.
 */
export function fieldDiff(
  before: FieldState,
  value: string,
  countPaddingDeletes = true,
): { diff: TextDiff; after: FieldState } {
  const after = fieldState(value);
  const diff = diffText(before.typed, after.typed);
  if (
    countPaddingDeletes &&
    diff.erase === 0 &&
    diff.insert === '' &&
    after.padding < before.padding
  ) {
    return { diff: { erase: before.padding - after.padding, insert: '' }, after };
  }
  return { diff, after };
}

/** Acima disto de pontos de código, um texto que chega num evento só (colado) vai pela área de transferência do PC. */
export const PASTE_MIN_CHARS = 40;

/**
 * Um texto que chegou de uma vez ao campo (num evento só) e é longo, ou tem quebra de linha: é colagem. Digitado ao vivo ele
 * sairia em lotes; pela área de transferência do PC e um colar, chega inteiro de uma vez.
 */
export function isLongPaste(insert: string): boolean {
  return /[\r\n]/.test(insert) || Array.from(insert).length > PASTE_MIN_CHARS;
}

/** A text pasted by a button, of one line and up to this many code points, is typed. */
export const PASTE_TYPED_MAX = 1000;

/**
 * Typing reaches every program, and the paste keys do not. Only a line break keeps a short text from being typed: it would
 * press Enter and could send half of a message.
 */
export function isTypedPaste(text: string): boolean {
  return !/[\r\n]/.test(text) && Array.from(text).length <= PASTE_TYPED_MAX;
}

/** Junta duas diferenças seguidas numa só: o que a segunda apaga do que a primeira ainda ia digitar nem chega a sair. */
export function mergeDiff(first: TextDiff, second: TextDiff): TextDiff {
  const typed = Array.from(first.insert);
  let erase = first.erase;
  if (second.erase <= typed.length) {
    typed.length -= second.erase;
  } else {
    erase += second.erase - typed.length;
    typed.length = 0;
  }
  return { erase, insert: typed.join('') + second.insert };
}

import type { RawSharePayload } from './video-inbox.model';

/**
 * Limite máximo de caracteres para cada campo recebido pelo Web Share Target.
 *
 * Impede DoS local por strings excessivamente longas: regex catastrófica,
 * travamento de UI ou QuotaExceededError no sessionStorage.
 */
export const MAX_SHARE_PARAM_LENGTH = 4096;

/** Corta em até `max` unidades UTF-16, sem partir um par substituto (ex.: emoji) ao meio. */
export function cutAtLength(value: string, max: number): string {
  if (value.length <= max) return value;
  // Um código acima de 0xFFFF na última posição mantida é um par que atravessa o limite.
  const splitsPair = (value.codePointAt(max - 1) ?? 0) > 0xffff;
  return value.slice(0, splitsPair ? max - 1 : max);
}

/** Trunca o valor ao limite de compartilhamento, quando presente. */
export function clampShareParam(value: string | null | undefined): string | null {
  if (value == null) return null;
  return cutAtLength(value, MAX_SHARE_PARAM_LENGTH);
}

export function clampSharePayload({
  url,
  text,
  title,
  timestamp,
}: RawSharePayload): RawSharePayload {
  return {
    url: clampShareParam(url),
    text: clampShareParam(text),
    title: clampShareParam(title),
    timestamp,
  };
}

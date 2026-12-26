/** A capacidade que o agente do PC declara quando oferece o canal direto (WebRTC). */
export const PC_RTC_CAPABILITY = 'pc.rtc.v1';
/** A capacidade que o agente declara quando o canal também leva as teclas e o texto da TV (escopo `tv` da oferta). */
export const TV_RTC_CAPABILITY = 'tv.rtc.v1';

/**
 * O que o canal pode levar, como a API o concede na oferta: `pc` (ponteiro, cliques, teclas, texto e mídia do PC) e `tv` (as
 * teclas e o texto da TV que o agente controla). É um canal do APARELHO: o PC e a TV usam o mesmo, cada um com o seu escopo.
 * `screen` e `files` vão cada um num canal próprio, ligado ao de controle.
 */
export type DirectScope = 'pc' | 'tv' | 'screen' | 'files';

/** Quem pediu o canal aberto: a tela do PC e a da TV. Ele fica aberto enquanto houver alguém que o queira. */
export type DirectOwner = 'pc' | 'tv';

/** As mensagens da TV no canal: o `tv.key.v3` (todas as teclas; o agente que tem o canal as entende) e o texto. */
export type TvDirectCommandType = 'tv.key.v3' | 'tv.text.v1';

/** A TV que a tela quer controlar pelo canal e se ela pode agora (agente conectado, com o canal da TV, e permissão de controlar). */
export interface DirectTvTarget {
  /** A TV escolhida; `null` quando a conta só tem uma (a API usa a única visível). */
  readonly tvId: string | null;
  /** O agente dela declarou `pc.rtc.v1` e `tv.rtc.v1`, está conectado, e a pessoa pode controlar a TV: o canal pode abrir. */
  readonly usable: boolean;
  /**
   * A sessão com a TV está aberta agora (`hot`): só então o canal leva as teclas. Com a TV dormindo ou acordando o agente reabre a
   * sessão antes de responder (a nuvem espera mais por isso que o prazo do canal), então a nuvem leva.
   */
  readonly live: boolean;
}

/** Os comandos que o canal de entrada leva: os mesmos tipos `pc.*` da nuvem, só os de entrada, e os da TV. */
export type DirectCommandType =
  | TvDirectCommandType
  | 'pc.click.v1'
  | 'pc.click.v2'
  | 'pc.key.v1'
  | 'pc.key.v2'
  | 'pc.text.v1'
  | 'pc.text.v2'
  | 'pc.text.v3'
  | 'pc.media.v1'
  | 'pc.pointer.zoom.v1'
  | 'pc.tap.v1'
  | 'pc.volume.v1';

/**
 * As mensagens v2 que só um agente que as lista no `ready` entende no canal (`caps`). Um agente anterior não manda o campo:
 * mandar a mensagem mesmo assim seria recusada (e contada como violação), e o clique ou o texto se perderia.
 */
export const CHANNEL_LISTED_TYPES: ReadonlySet<DirectCommandType> = new Set<DirectCommandType>([
  'pc.click.v2',
  'pc.text.v2',
  'pc.text.v3',
  'pc.pointer.zoom.v1',
  'pc.tap.v1',
  'pc.volume.v1',
  // As da TV só existem num canal que a API concedeu com o escopo `tv`: o `ready` as lista, e só então valem.
  'tv.key.v3',
  'tv.text.v1',
]);

/** Listed in the `ready`, not commands: the agent keeps the screen for the next channel after a drop, and logs why the last one ended. */
export const SCREEN_KEEP_CAPABILITY = 'pc.screen.keep.v1';
export const DROP_REPORT_CAPABILITY = 'pc.direct.drop.v1';

/** O ponto tocado na imagem da tela: o monitor, a posição relativa nele e o tamanho dele que o app viu. */
export interface DirectAbsoluteTarget {
  readonly m: number;
  /** A impressão do arranjo dos monitores do `s.mon` que o app usou: o PC recusa a posição num arranjo que mudou. */
  readonly l: number;
  readonly u: number;
  readonly v: number;
  readonly w: number;
  readonly h: number;
}

export const MAX_ABS_SEQ = 2_147_483_647;

export function parse(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string') return null;
  try {
    const value: unknown = JSON.parse(data);
    return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

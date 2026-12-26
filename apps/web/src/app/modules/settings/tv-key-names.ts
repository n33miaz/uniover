import type { TvKeyV3BodyKey } from '../../core/api/generated/agent/tv_key_v3';

type NumberKey = `NUM_${number}`;

/** O nome de cada tecla da TV no histórico. O tipo é o do contrato: uma tecla nova sem nome aqui não compila. */
const NAMES: Readonly<Record<Exclude<TvKeyV3BodyKey, NumberKey>, string>> = {
  POWER: $localize`:@@settings.audit.key.power:Ligar ou Desligar`,
  HOME: $localize`:@@settings.audit.key.home:Início`,
  BACK: $localize`:@@settings.audit.key.back:Voltar`,
  UP: $localize`:@@settings.audit.key.up:Cima`,
  DOWN: $localize`:@@settings.audit.key.down:Baixo`,
  LEFT: $localize`:@@settings.audit.key.left:Esquerda`,
  RIGHT: $localize`:@@settings.audit.key.right:Direita`,
  OK: $localize`:@@settings.audit.key.ok:OK`,
  VOLUME_UP: $localize`:@@settings.audit.key.volume-up:Aumentar Volume`,
  VOLUME_DOWN: $localize`:@@settings.audit.key.volume-down:Diminuir Volume`,
  MUTE: $localize`:@@settings.audit.key.mute:Mudo`,
  CHANNEL_UP: $localize`:@@settings.audit.key.channel-up:Canal Acima`,
  CHANNEL_DOWN: $localize`:@@settings.audit.key.channel-down:Canal Abaixo`,
  PLAY_PAUSE: $localize`:@@settings.audit.key.play-pause:Play e Pausa`,
  MENU: $localize`:@@settings.audit.key.menu:Menu`,
  MEDIA_NEXT: $localize`:@@settings.audit.key.media-next:Próxima Faixa`,
  MEDIA_PREVIOUS: $localize`:@@settings.audit.key.media-previous:Faixa Anterior`,
  INPUT: $localize`:@@settings.audit.key.input:Entradas`,
  INFO: $localize`:@@settings.audit.key.info:Informações`,
  GUIDE: $localize`:@@settings.audit.key.guide:Guia`,
  TOOLS: $localize`:@@settings.audit.key.tools:Ferramentas`,
  CHANNEL_LIST: $localize`:@@settings.audit.key.channel-list:Lista de Canais`,
  PREVIOUS_CHANNEL: $localize`:@@settings.audit.key.previous-channel:Último Canal`,
  EXIT: $localize`:@@settings.audit.key.exit:Sair`,
  PLAY: $localize`:@@settings.audit.key.play:Reproduzir`,
  PAUSE: $localize`:@@settings.audit.key.pause:Pausar`,
  STOP: $localize`:@@settings.audit.key.stop:Parar`,
  REWIND: $localize`:@@settings.audit.key.rewind:Retroceder`,
  FAST_FORWARD: $localize`:@@settings.audit.key.fast-forward:Avançar`,
  RED: $localize`:@@settings.audit.key.red:Vermelho`,
  GREEN: $localize`:@@settings.audit.key.green:Verde`,
  YELLOW: $localize`:@@settings.audit.key.yellow:Amarelo`,
  BLUE: $localize`:@@settings.audit.key.blue:Azul`,
  SUBTITLE: $localize`:@@settings.audit.key.subtitle:Legendas`,
  ASPECT: $localize`:@@settings.audit.key.aspect:Tamanho da Imagem`,
  SLEEP: $localize`:@@settings.audit.key.sleep:Temporizador`,
  E_MANUAL: $localize`:@@settings.audit.key.e-manual:Manual da TV`,
};

/** O nome da tecla; `null` para uma que o contrato não tem (o código dela não diz nada a quem lê). */
export function tvKeyName(key: string): string | null {
  const digit = /^NUM_(\d)$/.exec(key)?.[1];
  if (digit) return $localize`:@@settings.audit.key.number:Número ${digit}:digit:`;
  return Object.hasOwn(NAMES, key) ? NAMES[key as keyof typeof NAMES] : null;
}

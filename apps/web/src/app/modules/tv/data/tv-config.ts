import { InjectionToken } from '@angular/core';

/** Ajustes do controle. A API não expõe estes valores, então ficam aqui, num ponto só e fáceis de trocar. */
export interface TvConfig {
  /** Espera curta antes de desenhar o esqueleto: uma leitura rápida não pisca. */
  readonly skeletonDelayMs: number;
  /**
   * Quanto a primeira leitura (estado ou atalhos) pode demorar antes de virar "sem resposta". Até lá o controle fica
   * verde e o esqueleto é o único sinal de espera. A leitura vem da memória do servidor (não espera o agente), então
   * 8 s já é muito; a API espera até 25 s só pelo comando do agente, e isso não conta aqui. O relógio fica parado
   * enquanto o servidor acorda (partida a frio), que sozinho levaria a leitura além disso.
   */
  readonly readTimeoutMs: number;
  /** Quanto "TV ligando" pode durar sem outra notícia antes de virar "sem resposta"; o relógio também para com o servidor. */
  readonly wakingTimeoutMs: number;
  /** How long the screen shows a TV as turning on, or off, after the tap, before it says that the TV did not answer. */
  readonly powerOnExpectMs: number;
  readonly powerOffExpectMs: number;
  /** While it does, the state is read this often, in case the stream misses the change. */
  readonly powerRereadMs: number;
  /** The opacity of the remote of a TV that is off. */
  readonly tvOffDim: number;
  /** Quanto o "Tentar de Novo" espera a resposta antes de poder ser tocado outra vez. */
  readonly retryMaxMs: number;
  /** Até que idade o último estado recebido ainda vale ao voltar ao controle; mais velho que isto, ele é esquecido. */
  readonly stateFreshMs: number;
  /** Tempo que a sessão com a TV espera sem comandos antes de dormir (só para o aviso na tela). */
  readonly hibernateMinutes: number;
  /** Intervalo do pedido de "aquecer" enquanto a tela está visível. */
  readonly wakeIntervalMs: number;
  /** Com o PC no ar e a TV sem conexão: intervalo da conferência de "falta a permissão na TV?", com a tela visível. */
  readonly permissionCheckMs: number;
  /** Espaço mínimo entre dois sinais de presença ("alguém acabou de tocar na tela"): o agente só abre ADB sozinho logo depois de um. */
  readonly presenceMinIntervalMs: number;
  /**
   * Quanto quem vai pedir algo ao ADB espera o sinal de presença antes de mandar o pedido assim mesmo. Com o agente
   * reconectando, o gateway segura o sinal por até 25 s, e esperar tudo isso antes do comando (que ainda espera mais 25 s)
   * deixaria o toque parado quase um minuto. Passado este tempo o sinal segue a caminho e o pedido sai.
   */
  readonly presenceMaxWaitMs: number;
  /** Quanto o dedo precisa ficar parado numa tecla repetível antes de a repetição começar. */
  readonly repeatDelayMs: number;
  /** Intervalo da repetição (cerca de 4 por segundo, abaixo do limite de comandos do servidor). */
  readonly repeatIntervalMs: number;
  /** Quanto tempo um aviso fica na tela. */
  readonly noticeMs: number;
  /**
   * Cauda do envio do texto do Teclado: a primeira mudança depois de uma pausa vai na hora, e daí em diante dois
   * envios nunca começam com menos que isto de intervalo (o que se digita nesse meio tempo vai junto, só o mais
   * recente). Menor é mais rápido e manda mais requisições; maior junta mais letras por requisição.
   */
  readonly textTailMs: number;
  /**
   * Freio do ritmo do texto: no máximo `textMaxRequests` envios em qualquer janela deslizante de `textWindowMs`.
   * O servidor aceita 300 comandos por minuto por pessoa, num balde só para teclas, aquecer e abrir app, e a cauda
   * sozinha deixaria uma digitação contínua com a TV respondendo rápido chegar a 10 por segundo (600 por minuto).
   * 40 a cada 10 s dá no máximo 240 por minuto de texto, sobrando 60 por minuto para o resto, e ainda deixa uma
   * rajada de 40 envios sair sem esperar.
   */
  readonly textMaxRequests: number;
  readonly textWindowMs: number;
  /** As esperas entre as tentativas de um texto que não chegou à TV; a última vale daí em diante. */
  readonly textRetryMs: readonly number[];
  /** Quanto um envio pode demorar antes de a borda do campo se mexer: um envio comum não chega lá. */
  readonly textSlowMs: number;
  /** Quanto o texto precisa ficar parado na TV antes da marca de que chegou: ela não pisca a cada letra. */
  readonly textSettledMs: number;
  /** A volta da borda do anel a cada nova tentativa com o PC desligado; os toques durante ela são absorvidos. */
  readonly retrySpinMs: number;
  /** Quantas teclas sem resposta ainda cabem antes de a repetição esperar. */
  readonly maxKeysInFlight: number;
}

export const TV_CONFIG = new InjectionToken<TvConfig>('TV_CONFIG', {
  providedIn: 'root',
  factory: () => ({
    skeletonDelayMs: 200,
    readTimeoutMs: 8_000,
    wakingTimeoutMs: 60_000,
    powerOnExpectMs: 30_000,
    powerOffExpectMs: 8_000,
    powerRereadMs: 2_000,
    tvOffDim: 0.55,
    retryMaxMs: 25_000,
    stateFreshMs: 60_000,
    hibernateMinutes: 5,
    wakeIntervalMs: 120_000,
    permissionCheckMs: 15_000,
    presenceMinIntervalMs: 5_000,
    presenceMaxWaitMs: 1_500,
    repeatDelayMs: 400,
    repeatIntervalMs: 250,
    noticeMs: 6_000,
    textTailMs: 100,
    textMaxRequests: 40,
    textWindowMs: 10_000,
    textRetryMs: [1_000, 2_000, 4_000, 5_000],
    textSlowMs: 800,
    textSettledMs: 400,
    retrySpinMs: 1_300,
    maxKeysInFlight: 3,
  }),
});

import { Signal, computed } from '@angular/core';
import { TvAccess } from './data/tv-access';
import { tvLooksOff } from './data/tv-power-expect';
import { TvPrefs } from './data/tv-prefs';
import { powerWaitText, turnOnText } from './data/tv-status';
import { TvStore } from './data/tv-store';
import { offersTurnOn, showsSleep } from './ui/power-sheet';

/**
 * Até quantas letras o nome cabe numa linha no tamanho inteiro (curto) e no médio. A coluna do meio do cabeçalho é a
 * tela menos duas colunas iguais (a da volta e dos três pontos, e a do ponto de estado e do desligar), então o nome vai encolhendo
 * e, se preciso, passa a usar até duas linhas. Os limites só dependem do número de letras, sem medir a tela.
 */
const TITLE_SHORT_MAX = 6;
const TITLE_MEDIUM_MAX = 12;

/** What the header reads from the page. */
export interface TvPageHeaderSources {
  store: TvStore;
  prefs: TvPrefs;
  access: TvAccess;
  hasMenu: Signal<boolean>;
  noPcEver: Signal<boolean>;
}

/** What the header of the TV screen shows: the power button, the width of its sides and the title. */
export class TvPageHeader {
  constructor(private readonly sources: TvPageHeaderSources) {}

  /** Há um desligamento agendado (esperando ou já disparando): o botão de energia ganha o relógio miúdo. */
  readonly scheduled = computed(() => {
    const active = this.sources.store.powerSchedule();
    return active !== null && (active.status === 'pending' || active.status === 'dispatching');
  });
  /**
   * Quem só controla a TV (sem a permissão de desligar) também vê o botão de energia, para chegar ao "Apagar a Tela", em
   * toda TV que tem o Modo Dormir (não a Samsung): sem isso o botão abriria uma folha vazia.
   */
  readonly sleepOnly = computed(
    () =>
      this.sources.access.control() &&
      !this.sources.access.power() &&
      showsSleep(this.sources.store.selectedTv()?.kind),
  );
  /** The power key leads to turning the TV on, the same rule as the notice and the sheet. */
  readonly turnsOn = computed(() => offersTurnOn(this.sources.store, this.sources.access));
  /** A power tap the TV did not answer yet: the key takes no other. */
  readonly expected = computed(() => this.sources.store.expectedPower());
  /** The TV is off, in standby, changing or not confirmed as on: the remote is gray and the power key stands out. */
  readonly tvGray = computed(() => {
    const { store } = this.sources;
    return (
      this.expected() !== null ||
      store.unconfirmed() ||
      tvLooksOff(store.status(), store.linkState(), store.state()?.power)
    );
  });
  /** The sheet has something to send (a command, or the request to turn on). While it spins it is not dimmed. */
  readonly powerEnabled = computed(
    () => this.expected() !== null || this.sources.store.canSend() || this.turnsOn(),
  );
  /** The wait for a power tap shows here also for who turned the TV on by the notice and has no power key. */
  readonly powerShown = computed(
    () => this.sources.access.power() || this.sleepOnly() || this.expected() !== null,
  );
  readonly powerLabel = computed(() => {
    const expected = this.expected();
    if (expected) return powerWaitText(expected);
    if (this.turnsOn()) {
      return this.scheduled()
        ? $localize`:@@tv.power.label-on-scheduled:Ligar a TV, há desligamento agendado`
        : turnOnText();
    }
    if (!this.sources.access.power()) return $localize`:@@tv.power.label-sleep:Apagar a tela da TV`;
    return this.scheduled()
      ? $localize`:@@tv.power.label-scheduled:Desligar a TV, há desligamento agendado`
      : $localize`:@@tv.power.label:Desligar a TV`;
  });
  /**
   * Quantos botões tem o lado mais cheio do cabeçalho (a volta e os três pontos à esquerda; o ponto de estado e o desligar à
   * direita): as duas colunas dos lados têm a largura dele, e o nome fica no centro da tela.
   */
  readonly sideCount = computed(() =>
    Math.max(
      1 + (this.sources.hasMenu() ? 1 : 0),
      (this.sources.access.view() ? 1 : 0) + (this.sources.access.power() ? 1 : 0),
    ),
  );

  /** Tamanho do nome no cabeçalho: o CSS escolhe a letra e as linhas por esta classe. */
  readonly titleSize = computed<'short' | 'medium' | 'long'>(() => {
    const letters = this.sources.prefs.title().length;
    if (letters <= TITLE_SHORT_MAX) return 'short';
    return letters <= TITLE_MEDIUM_MAX ? 'medium' : 'long';
  });

  /** O nome do título falado pelo leitor de tela: o apelido e o que o toque faz. */
  readonly titleLabel = computed(() => {
    const name = this.sources.prefs.title();
    return this.sources.store.multiple()
      ? $localize`:@@tv.header.switch:${name}:name:, trocar de TV`
      : $localize`:@@tv.header.customize:${name}:name:, personalizar`;
  });
  /** Com várias TVs o nome é o seletor (qualquer conta que veja a TV); com uma só, é o atalho para Personalizar (de quem controla). */
  readonly titleAction = computed<'switch' | 'customize' | null>(() => {
    if (this.sources.store.multiple()) return 'switch';
    return this.sources.access.control() && !this.sources.noPcEver() ? 'customize' : null;
  });
}

import type { PcPowerAction } from '../data/pc-types';

/** As ações que pedem confirmação numa folha (e a API só aceita com ela): perdem trabalho ou derrubam a conexão. */
export type Confirmed = 'SLEEP' | 'HIBERNATE' | 'SHUTDOWN' | 'RESTART' | 'LOGOFF';

/** As duas que abrem a contagem do agente, que dá para cancelar. */
export type Countdown = 'SHUTDOWN' | 'RESTART';

export interface Action {
  readonly id: Exclude<PcPowerAction, 'CANCEL_SHUTDOWN'>;
  readonly label: string;
  readonly icon: string;
  /** Só existe com um agente que entende `pc.power.v2`; sem ele a janela nem mostra a linha. */
  readonly needsV2?: boolean;
  /** Só existe num PC com a hibernação ligada (o agente declara `pc.power.hibernate.v1`). */
  readonly needsHibernate?: boolean;
}

export interface Sheet {
  readonly title: string;
  /** The question with the name of the PC it is about. */
  readonly named: (pc: string) => string;
  readonly text: string;
  readonly confirm: string;
}

export function powerActions(): readonly Action[] {
  return [
    {
      id: 'RESTART',
      label: $localize`:@@pc.power.restart:Reiniciar`,
      icon: 'M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5',
      needsV2: true,
    },
    {
      id: 'LOCK',
      label: $localize`:@@pc.power.lock:Bloquear`,
      icon: 'M8 11V8a4 4 0 0 1 8 0v3M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z',
    },
    {
      id: 'MONITOR_OFF',
      label: $localize`:@@pc.power.monitor-off:Desligar o Monitor`,
      icon: 'M3 5h18v11H3zM8 20h8M12 16v4M6 8l12 5',
      needsV2: true,
    },
    {
      id: 'HIBERNATE',
      label: $localize`:@@pc.power.hibernate:Hibernar`,
      icon: 'M12 3v10M8.5 9.5 12 13l3.5-3.5M5 17h14M7 21h10',
      needsV2: true,
      needsHibernate: true,
    },
    {
      id: 'LOGOFF',
      label: $localize`:@@pc.power.logoff:Encerrar Sessão`,
      icon: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9',
      needsV2: true,
    },
  ];
}

export function powerSheets(): Readonly<Record<Confirmed, Sheet>> {
  return {
    SLEEP: {
      title: $localize`:@@pc.power.sleep-title:Suspender o PC?`,
      named: (pc) => $localize`:@@pc.power.sleep-title-named:Suspender ${pc}:pc:?`,
      text: $localize`:@@pc.power.sleep-text:A conexão cai e o PC só volta mexendo nele.`,
      confirm: $localize`:@@pc.power.sleep-confirm:Suspender`,
    },
    HIBERNATE: {
      title: $localize`:@@pc.power.hibernate-title:Hibernar o PC?`,
      named: (pc) => $localize`:@@pc.power.hibernate-title-named:Hibernar ${pc}:pc:?`,
      text: $localize`:@@pc.power.hibernate-text:O Windows guarda o que está aberto e desliga. A conexão cai e o PC só volta ligando o botão dele.`,
      confirm: $localize`:@@pc.power.hibernate-confirm:Hibernar`,
    },
    SHUTDOWN: {
      title: $localize`:@@pc.power.shutdown-title:Desligar o PC?`,
      named: (pc) => $localize`:@@pc.power.shutdown-title-named:Desligar ${pc}:pc:?`,
      text: $localize`:@@pc.power.shutdown-text:O agente espera alguns segundos antes de pedir ao Windows. Dá para cancelar aqui antes do fim.`,
      confirm: $localize`:@@pc.power.shutdown-confirm:Desligar`,
    },
    RESTART: {
      title: $localize`:@@pc.power.restart-title:Reiniciar o PC?`,
      named: (pc) => $localize`:@@pc.power.restart-title-named:Reiniciar ${pc}:pc:?`,
      text: $localize`:@@pc.power.restart-text:Em alguns segundos o PC reinicia, e o controle volta quando o Windows abrir.`,
      confirm: $localize`:@@pc.power.restart-confirm:Reiniciar`,
    },
    LOGOFF: {
      title: $localize`:@@pc.power.logoff-title:Encerrar a sessão do Windows?`,
      named: (pc) =>
        $localize`:@@pc.power.logoff-title-named:Encerrar a sessão do Windows em ${pc}:pc:?`,
      text: $localize`:@@pc.power.logoff-text:O Windows pode pedir para salvar o trabalho aberto. O controle só volta depois que alguém entrar no Windows de novo.`,
      confirm: $localize`:@@pc.power.logoff-confirm:Encerrar Sessão`,
    },
  };
}

/**
 * Sem `pc.power.cancel.v1` (0.77.0) o agente pode ser um de antes da 0.74.2, que agenda `shutdown /t`, e prazo maior que zero
 * implica `/f`: os programas fecham sem pedir para salvar. O caminho sem `/f` veio na 0.74.2 sem capacidade própria, então a
 * ausência é evidência conservadora, não certeza. O cancelamento segue valendo (`shutdown /a`).
 */
export function forcedSheetTexts(): Readonly<Record<Countdown, string>> {
  return {
    SHUTDOWN: $localize`:@@pc.power.shutdown-text-forced:Os apps abertos podem fechar sem pedir para salvar. Dá para cancelar aqui antes do fim.`,
    RESTART: $localize`:@@pc.power.restart-text-forced:Em alguns segundos o PC reinicia e pode fechar os apps sem salvar.`,
  };
}

import type { DeviceAgent } from './devices-api';

/**
 * As linhas que descrevem um computador na tela de Dispositivos: conexão, último contato, tempo ligado, sistema, versão e
 * TV. Funções puras: recebem o aparelho como a API o devolve e leem só o relógio, para se testarem sem componente.
 */

const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium' });
/** Curto, para caber na metade da largura do resumo: "18/10, 15:30". */
const sinceFormat = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function pairedAt(agent: DeviceAgent): string {
  return $localize`:@@devices.paired-at:Adicionado em ${dateFormat.format(new Date(agent.createdAt))}:date:`;
}

/** O último contato só tem linha quando o resumo do cartão ainda não o disse ("Conectado agora", "Sem contato desde…"). */
export function showsLastSeen(agent: DeviceAgent): boolean {
  return agent.revoked || (!agent.connected && (!!agent.presence || !agent.lastSeenAt));
}

export function lastSeen(agent: DeviceAgent): string {
  if (!agent.lastSeenAt) {
    return $localize`:@@devices.never-seen:Sem contato registrado`;
  }

  const elapsed = Math.max(0, Date.now() - new Date(agent.lastSeenAt).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) {
    return $localize`:@@devices.last-seen.now:Visto agora`;
  }
  if (minutes < 60) {
    return $localize`:@@devices.last-seen.minutes:Visto há ${minutes}:count: min`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return $localize`:@@devices.last-seen.hours:Visto há ${hours}:count: h`;
  }

  const days = Math.floor(hours / 24);
  return days === 1
    ? $localize`:@@devices.last-seen.day:Visto há 1 dia`
    : $localize`:@@devices.last-seen.days:Visto há ${days}:count: dias`;
}

/**
 * "Ligado há 3 h (desde 04/12, 03:12)": desde quando o PC está ligado, como o agente contou ao conectar (ou o serviço de
 * presença, com o agente fora). Só com um dos dois no ar: é o que separa "o PC acabou de voltar" (queda de energia,
 * reinício) de "o agente só reconectou".
 */
export function uptime(agent: DeviceAgent): string | null {
  if ((!agent.connected && !agent.presence) || !agent.bootedAt) return null;
  const bootedAt = new Date(agent.bootedAt);
  const since = sinceFormat.format(bootedAt);
  const minutes = Math.floor(Math.max(0, Date.now() - bootedAt.getTime()) / 60_000);
  if (minutes < 1) {
    return $localize`:@@devices.uptime.now:Ligado agora mesmo (desde ${since}:time:)`;
  }
  if (minutes < 60) {
    return $localize`:@@devices.uptime.minutes:Ligado há ${minutes}:count: min (desde ${since}:time:)`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return $localize`:@@devices.uptime.hours:Ligado há ${hours}:count: h (desde ${since}:time:)`;
  }

  const days = Math.floor(hours / 24);
  return days === 1
    ? $localize`:@@devices.uptime.day:Ligado há 1 dia (desde ${since}:time:)`
    : $localize`:@@devices.uptime.days:Ligado há ${days}:count: dias (desde ${since}:time:)`;
}

export function platform(agent: DeviceAgent): string {
  const system = agent.os ?? agent.platform;
  return $localize`:@@devices.platform:Sistema: ${system}:platform:`;
}

/** "Versão 0.1.0": o número do pacote instalado. */
export function version(agent: DeviceAgent): string | null {
  if (!agent.agentVersion) return null;
  const version = agent.agentVersion;
  return $localize`:@@devices.version:Versão ${version}:version:`;
}

/** O que a atualização do programa pede que se veja com a dobra fechada; o motivo e as datas ficam nos detalhes. */
export interface UpdateWarning {
  readonly text: string;
  readonly tone: 'bad' | 'warn';
}

export function updateWarning(agent: DeviceAgent): UpdateWarning | null {
  if (agent.revoked) return null;
  if (!agent.update) {
    // Quem nunca falou não tem versão a cobrar; quem falou e não conta a atualização é de uma versão antiga.
    return agent.agentVersion
      ? {
          text: $localize`:@@devices.update.unknown:Versão desconhecida: atualize o programa`,
          tone: 'warn',
        }
      : null;
  }
  switch (agent.update.state) {
    case 'failed':
      return { text: $localize`:@@devices.alert.update-failed:Falha de Atualização`, tone: 'bad' };
    case 'blocked':
      return {
        text: $localize`:@@devices.update.blocked:Versão nova bloqueada: ela caiu repetidamente`,
        tone: 'bad',
      };
    case 'pending':
      return { text: $localize`:@@devices.update.pending:Atualização pronta`, tone: 'warn' };
    case 'rolled_back':
      return {
        text: $localize`:@@devices.update.rolled-back:Voltou para a versão anterior`,
        tone: 'warn',
      };
    default:
      return null;
  }
}

/** Há versão nova e ela ainda não entrou: o cartão oferece a atualização sem abrir a dobra. */
export function updateReady(agent: DeviceAgent): boolean {
  return !agent.revoked && agent.update?.state === 'pending';
}

export function tv(agent: DeviceAgent): string | null {
  if (!agent.tvKind && !agent.tvHost) return null;
  const kind =
    agent.tvKind === 'samsung'
      ? $localize`:@@devices.tv-samsung:Samsung`
      : agent.tvKind === 'roku'
        ? $localize`:@@devices.tv-roku:Roku`
        : agent.tvKind === 'android'
          ? $localize`:@@devices.tv-android:Android TV`
          : $localize`:@@devices.tv-generic:TV`;
  const host = agent.tvHost;
  return host
    ? $localize`:@@devices.tv-info:${kind}:kind: · ${host}:host:`
    : $localize`:@@devices.tv-kind:${kind}:kind:`;
}

export function tvSummary(agent: DeviceAgent): string {
  return tv(agent) ?? $localize`:@@devices.summary.no-tv:Sem TV vinculada`;
}

/**
 * "Conectado agora", "Sem contato desde 18/10, 15:30" (último contato) ou "Desconectado" quando nunca houve contato. Com o
 * agente fora e o serviço de presença no ar, o que ele contou: "Ligado, sem sessão", tela bloqueada ou sessão aberta.
 */
export function connection(agent: DeviceAgent): string {
  if (agent.connected) return $localize`:@@devices.connected:Conectado agora`;
  const presence = agent.presence;
  if (presence) {
    if (presence.session === 'none') {
      return $localize`:@@devices.presence.no-session:Ligado, sem sessão`;
    }
    if (presence.session === 'locked') {
      return $localize`:@@devices.presence.locked:Ligado, tela bloqueada`;
    }
    if (presence.agent === 'running') {
      return $localize`:@@devices.presence.agent-offline:Ligado, programa sem conexão`;
    }
    if (presence.agent === 'unknown') {
      return $localize`:@@devices.presence.agent-unknown:Ligado, estado do programa desconhecido`;
    }
    return $localize`:@@devices.presence.agent-stopped:Ligado, programa fechado`;
  }
  if (!agent.lastSeenAt) return $localize`:@@devices.disconnected:Desconectado`;
  const since = sinceFormat.format(new Date(agent.lastSeenAt));
  return $localize`:@@devices.no-contact-since:Sem contato desde ${since}:time:`;
}

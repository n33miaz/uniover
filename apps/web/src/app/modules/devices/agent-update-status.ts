import { Component, computed, input } from '@angular/core';
import type { DeviceAgent } from './devices-api';

const TIME_FORMAT = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' });

function updateTime(value: string | null | undefined): string | null {
  return value ? TIME_FORMAT.format(new Date(value)) : null;
}

/**
 * A auto-atualização do programa de um computador: o estado, a versão instalada, a mais nova, a última checagem e a volta
 * à versão anterior. Só mostra o que o agente contou; pedir a atualização é da página.
 */
@Component({
  selector: 'app-agent-update-status',
  templateUrl: './agent-update-status.html',
  styleUrl: './agent-update-status.css',
})
export class AgentUpdateStatus {
  readonly agent = input.required<DeviceAgent>();

  private readonly update = computed(() => this.agent().update);

  /**
   * O estado da auto-atualização em uma frase. Agente conectado que nunca contou isso é de uma versão antiga: a tela diz
   * que a versão é desconhecida e pede para atualizar. Sem ter falado nunca (sem versão), não há o que dizer.
   */
  protected readonly state = computed<string | null>(() => {
    const update = this.update();
    if (!update) {
      return this.agent().agentVersion
        ? $localize`:@@devices.update.unknown:Versão desconhecida: atualize o programa`
        : null;
    }
    const when = updateTime(update.checkedAt);
    switch (update.state) {
      case 'current':
        return $localize`:@@devices.update.current:Atualizado`;
      case 'updating':
        return $localize`:@@devices.update.updating:Atualizando…`;
      case 'pending':
        return update.nextCheckAt
          ? $localize`:@@devices.update.pending-next:Atualização pronta: próxima checagem em ${updateTime(update.nextCheckAt)}:next:`
          : $localize`:@@devices.update.pending:Atualização pronta`;
      case 'failed': {
        const reason = update.reason ?? $localize`:@@devices.update.no-reason:sem detalhe`;
        return when
          ? $localize`:@@devices.update.failed-at:Falhou: ${reason}:reason: (${when}:time:)`
          : $localize`:@@devices.update.failed:Falhou: ${reason}:reason:`;
      }
      case 'blocked':
        return $localize`:@@devices.update.blocked:Versão nova bloqueada: ela caiu repetidamente`;
      case 'rolled_back':
        return $localize`:@@devices.update.rolled-back:Voltou para a versão anterior`;
      case 'unchecked':
        return $localize`:@@devices.update.unchecked:Aguardando a primeira checagem`;
      default:
        return null;
    }
  });

  /** Falha e bloqueio pedem o chip de erro; pendência e volta, o de aviso; versão desconhecida também. */
  protected readonly tone = computed<'bad' | 'warn' | 'ok' | ''>(() => {
    const update = this.update();
    switch (update?.state) {
      case 'failed':
      case 'blocked':
        return 'bad';
      case 'pending':
      case 'updating':
      case 'rolled_back':
        return 'warn';
      case 'current':
        return 'ok';
      default:
        return update ? '' : 'warn';
    }
  });

  /** "Instalada em 20 de out. de 2026, 09:15". */
  protected readonly installed = computed<string | null>(() => {
    const update = this.update();
    if (!update?.installedSha) return null;
    const when = updateTime(update.installedAt);
    return when
      ? $localize`:@@devices.update.installed-at:Instalada em ${when}:time:`
      : $localize`:@@devices.update.installed:Instalada`;
  });

  /** A mais nova que a última checagem viu; igual à instalada, não repete o que o estado e a checagem já dizem. */
  protected readonly newest = computed<string | null>(() => {
    const update = this.update();
    if (!update?.latestSha || update.latestSha === update.installedSha) return null;
    return $localize`:@@devices.update.newest:Há uma versão nova disponível`;
  });

  /** Por que a versão nova ainda não entrou, nas palavras do agente (com a hora, quando ele espera uma). */
  protected readonly waitReason = computed<string | null>(() => {
    const update = this.update();
    if (update?.state !== 'pending' || !update.reason) return null;
    return update.reason.charAt(0).toLocaleUpperCase('pt-BR') + update.reason.slice(1);
  });

  /** O que a última checagem concluiu, com a hora. */
  protected readonly lastCheck = computed<string | null>(() => {
    const update = this.update();
    const when = updateTime(update?.checkedAt);
    if (!update || !when) return null;
    switch (update.state) {
      case 'failed':
        return $localize`:@@devices.update.check-failed:Última checagem: ${when}:time:, falhou`;
      case 'updating':
        return $localize`:@@devices.update.check-running:Checagem em andamento desde ${when}:time:`;
      case 'blocked':
        return $localize`:@@devices.update.check-blocked:Última checagem: ${when}:time:, versão bloqueada`;
      case 'rolled_back':
        return $localize`:@@devices.update.check-rolled-back:Voltou à versão anterior em ${when}:time:`;
      case 'pending':
        return $localize`:@@devices.update.check-pending:Última checagem: ${when}:time:, há versão nova`;
      case 'current':
        return $localize`:@@devices.update.check-current:Última checagem: ${when}:time:, sem novidade`;
      default:
        return $localize`:@@devices.update.check:Última checagem: ${when}:time:`;
    }
  });

  /** A volta à versão anterior e a versão que ficou de fora, quando houve. */
  protected readonly rollbackNote = computed<string | null>(() => {
    const update = this.update();
    if (!update?.rolledBack) return null;
    return update.blockedSha
      ? $localize`:@@devices.update.rolled-back-blocked:Houve volta à versão anterior; a versão com problema não será instalada de novo.`
      : $localize`:@@devices.update.rolled-back-note:Houve volta à versão anterior.`;
  });
}

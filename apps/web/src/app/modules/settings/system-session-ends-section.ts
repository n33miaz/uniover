import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { SessionState } from '../../core/session/session-state';
import { LoadingSkeleton } from '../../shared/ui/skeleton/loading-skeleton';
import { SessionEndRank, SessionEnds, deviceLabel, reasonLabel } from './session-ends';
import { SettingsGlyph } from './settings-glyph';
import { SystemApi } from './system-api';

/**
 * Sistema > Por Que as Sessões Acabam: os motivos do mais ao menos frequente, em 7 e 30 dias, para corrigir primeiro o que mais
 * tira as pessoas do app. Ficam à parte as saídas pedidas, os pedidos sem sessão (incluem quem nunca entrou) e as repetições.
 * Só carrega para o administrador, como as outras seções de Sistema.
 */
@Component({
  selector: 'app-system-session-ends-section',
  imports: [LoadingSkeleton, SettingsGlyph],
  templateUrl: './system-session-ends-section.html',
  styleUrls: ['./settings-shared.css', './system-session-ends-section.css'],
})
export class SystemSessionEndsSection {
  private readonly api = inject(SystemApi);
  private readonly session = inject(SessionState);

  protected readonly ends = signal<SessionEnds | null>(null);
  protected readonly failed = signal(false);
  protected readonly days = signal(7);
  protected readonly period = computed(() => {
    const windows = this.ends()?.windows;
    return windows?.find((item) => item.days === this.days()) ?? windows?.[0] ?? null;
  });

  constructor() {
    effect(() => {
      if (
        this.session.status() === 'authenticated' &&
        this.session.role() === 'owner' &&
        untracked(() => this.ends()) === null &&
        !untracked(() => this.failed())
      ) {
        untracked(() => void this.load());
      }
    });
  }

  protected async load(): Promise<void> {
    this.failed.set(false);
    try {
      this.ends.set(await this.api.sessionEnds());
    } catch {
      this.ends.set(null);
      this.failed.set(true);
    }
  }

  protected readonly reason = reasonLabel;
  protected readonly device = deviceLabel;

  protected amount(rank: SessionEndRank): string {
    const total = this.period()?.total ?? 0;
    const percent = total > 0 ? Math.round((rank.count / total) * 100) : 0;
    return `${this.number(rank.count)} (${percent}%)`;
  }

  protected number(value: number): string {
    return value.toLocaleString('pt-BR');
  }
}

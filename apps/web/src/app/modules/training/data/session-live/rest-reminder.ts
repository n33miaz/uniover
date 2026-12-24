import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { type UniOverRestPlugin, readUniOverRest } from '../../../../core/native/native-plugins';

/**
 * Lembrete do fim do descanso dado pelo app do Android, que avisa com a tela bloqueada. No navegador, e num app sem essa
 * função, não faz nada. O app pode recusar (sem permissão de alarme, por exemplo): o timer da tela segue igual, por isso
 * ninguém espera a resposta.
 */
@Injectable({ providedIn: 'root' })
export class RestReminder {
  private readonly win = inject(DOCUMENT).defaultView;

  /** Pede o aviso no instante `endsAt`, no lugar do anterior. */
  set(endsAt: number): void {
    void this.ask((app) => app.set({ at: endsAt }));
  }

  /** Desiste do aviso e tira o que já apareceu. */
  cancel(): void {
    void this.ask((app) => app.cancel());
  }

  private async ask(work: (app: UniOverRestPlugin) => Promise<unknown>): Promise<void> {
    try {
      const app = this.win && readUniOverRest(this.win);
      if (app) await work(app);
    } catch {
      // Sem o lembrete: o cartão do descanso continua valendo.
    }
  }
}

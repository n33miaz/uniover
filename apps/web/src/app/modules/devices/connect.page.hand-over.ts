import { Injectable, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ConnectLink, type LocalProgram, readLocalProgram } from './connect-link';
import { ConnectVisit } from './connect-visit';

/**
 * A entrega da conta ao programa que abriu a página `/conectar`: quem espera, a entrega em curso e a falha dela. Vive e
 * morre com a página, que decide quando entregar e chama `reset` quando a conta muda.
 */
@Injectable()
export class ConnectHandOver {
  private readonly link = inject(ConnectLink);
  private readonly visit = inject(ConnectVisit);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  /** O programa deste computador abriu a página e espera a conta. */
  readonly program = signal<LocalProgram | null>(null);
  /** Entregando a conta ao programa: nada a fazer aqui. */
  readonly linking = signal(false);
  readonly linkFailed = signal(false);
  /** Número da última entrega; a falha de uma anterior não muda a tela. */
  private attempt = 0;

  /** O instalador abriu a página: guarda a porta dele e limpa o endereço, para recarregar não repetir a entrega. */
  takeProgram(): void {
    const program = readLocalProgram(this.route.snapshot.fragment);
    if (!program) return;
    this.program.set(program);
    void this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
  }

  async handOver(user: string, program: LocalProgram): Promise<void> {
    if (this.linking()) return;
    const attempt = ++this.attempt;
    this.linking.set(true);
    this.linkFailed.set(false);
    try {
      // A volta do programa recarrega a página: ela reabre já à espera do computador.
      await this.link.handOver(user, program, () => this.visit.installing());
    } catch {
      if (attempt !== this.attempt) return;
      this.linking.set(false);
      this.linkFailed.set(true);
    }
  }

  /** Outra conta nesta aba: a entrega da anterior não conta mais. O programa continua à espera. */
  reset(): void {
    this.attempt++;
    this.linking.set(false);
    this.linkFailed.set(false);
  }
}

import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { remoteServiceHints } from '../data/tv-status';
import { PhoneTvs } from '../data/transport/phone-tvs';
import { AdminMark } from '../../../shared/ui/admin-mark';
import { TvAddFlow } from '../ui/tv-add-flow';
import { TvPanel } from '../ui/tv-panel';

const LAST_STEP = 3;

/**
 * Passos de configuração da TV, sem enviar comandos ou supor que uma falha do serviço foi diagnosticada pelo app. No app
 * Android, que controla uma TV da mesma rede sozinho, a primeira etapa abre "Conectar nova TV" aqui mesmo (sem nenhuma TV na
 * conta o controle não tem essa entrada) e o computador é a alternativa; no navegador e no iPhone é o contrário.
 */
@Component({
  selector: 'app-tv-setup-guide-page',
  imports: [AdminMark, RouterLink, TvAddFlow, TvPanel],
  templateUrl: './setup-guide.page.html',
  styleUrl: './setup-guide.page.css',
})
export class SetupGuidePage {
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('stepHeading');

  protected readonly step = signal(0);
  protected readonly hints = remoteServiceHints();

  /** O app em que a página está controla TVs sem computador. */
  protected readonly phoneConnects = inject(PhoneTvs).present;
  protected readonly addTitle = $localize`:@@tv.add.title:Conectar nova TV`;
  protected readonly addOpen = signal(false);
  protected readonly addOpener = signal<HTMLElement | null>(null);
  /** A TV foi conectada: quando o painel terminar de sair, a pessoa vai ao controle. */
  private connected = false;

  protected openAdd(opener: HTMLElement): void {
    this.connected = false;
    this.addOpener.set(opener);
    this.addOpen.set(true);
  }

  protected addFinished(panel: TvPanel): void {
    this.connected = true;
    panel.close();
  }

  protected addClosed(): void {
    this.addOpen.set(false);
    if (this.connected) void this.router.navigateByUrl('/tv');
  }

  protected next(): void {
    this.moveTo(Math.min(LAST_STEP, this.step() + 1));
  }

  protected previous(): void {
    this.moveTo(Math.max(0, this.step() - 1));
  }

  private moveTo(step: number): void {
    if (step === this.step()) return;
    this.step.set(step);
    afterNextRender(() => this.heading()?.nativeElement.focus({ preventScroll: true }), {
      injector: this.injector,
    });
  }
}

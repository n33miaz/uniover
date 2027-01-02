import {
  Component,
  Injector,
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
} from '@angular/core';
import { SessionState } from '../session/session-state';
import { userCan } from '../session/access';
import { TvPermissionSheet } from './tv-permission-sheet';
import { TvPermissionService } from './tv-permission.service';
import { TvWaitingRequests } from './tv-waiting-requests';
import { TvWaitingWatch, byPc } from './tv-waiting-watch';

/** Permissão do catálogo da API que libera o módulo da TV. */
const TV_MODULE_PERMISSION = 'module:tv';

/**
 * Hospeda, na casca, a folha "Permissão da TV". Ao entrar (sessão confirmada e conta com a TV) pergunta à API se alguma
 * TV da conta precisa do aceite na tela dela; se precisar, a folha abre na hora, antes de qualquer outra tela (é um
 * diálogo modal: o resto fica inerte até a pessoa responder). Sem TV pendente não desenha nada.
 *
 * "Depois" adia só nesta visita (o serviço lembra por aba). Erro de rede ou resposta estranha nunca prende ninguém: a
 * lista fica vazia e o app segue como sempre.
 *
 * It also delivers the requests that wait for their TV (`TvWaitingWatch`): the sheet opens by itself when one reaches the TV,
 * and tells what still waits, or ended, when the app opens.
 */
@Component({
  selector: 'app-tv-permission',
  imports: [TvPermissionSheet],
  template: `
    @if (shown(); as tv) {
      @for (item of [tv]; track item.tvId) {
        <app-tv-permission-sheet
          [tvId]="item.tvId"
          [tvName]="item.name"
          [askNow]="permission.tapped() === item.tvId"
          [delivered]="delivered()"
          (asking)="permission.tapped.set(null)"
          (later)="permission.dismiss(item.tvId)"
          (closed)="closed($event)"
        />
      }
    }
  `,
})
export class TvPermissionHost {
  protected readonly permission = inject(TvPermissionService);
  private readonly session = inject(SessionState);
  private readonly requests = inject(TvWaitingRequests);
  private readonly watch = inject(TvWaitingWatch);
  protected readonly delivered = this.watch.delivered.asReadonly();
  /** The ones that waited already when the app opened: a new one was told by the screen that kept it. */
  private readonly before = linkedSignal<string | null, readonly string[]>({
    source: () => this.session.accountId(),
    computation: () => untracked(this.requests.all).map((request) => request.tvId),
  });
  private readonly waiting = computed(() =>
    this.requests
      .all()
      .find(
        (request) =>
          byPc(request) &&
          (this.requests.isOver(request) ||
            (this.before().includes(request.tvId) && !this.permission.isDismissed(request.tvId))),
      ),
  );
  /** The question on a TV comes first. */
  protected readonly shown = computed(
    () => this.delivered() ?? this.permission.current() ?? this.waiting() ?? null,
  );
  private checkedFor: string | null = null;

  constructor() {
    this.watch.start(inject(Injector));
    effect(() => {
      if (!this.session.isAuthenticated()) {
        this.checkedFor = null;
        return;
      }
      const account = this.session.accountId();
      if (account === null || !userCan(this.session.user(), TV_MODULE_PERMISSION)) return;
      // Uma leitura por conta e por visita: trocar de conta lê de novo, voltar ao app não repete.
      if (untracked(() => this.checkedFor) === account) return;
      this.checkedFor = account;
      untracked(() => void this.permission.refresh());
    });
  }

  /** A folha saiu: com o aceite dado, a lista é lida de novo (a próxima TV pendente, se houver, aparece). */
  protected closed(granted: boolean): void {
    this.watch.delivered.set(null);
    if (granted) void this.permission.refresh();
  }
}

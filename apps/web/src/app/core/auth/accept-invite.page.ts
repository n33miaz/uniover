import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { skip } from 'rxjs';
import { ModuleRegistry } from '../modules/module-registry';
import { AppHandover } from '../native/app-handover/app-handover.service';
import { INSTALL_ENV } from '../pwa/install-hint.service';
import { registerUnsavedWork } from '../pwa/unsaved-work';
import { problemOf } from './api-problem';
import { AuthLayout } from './auth-layout';
import { AuthState } from './auth-state';
import { AuthService } from './auth.service';
import { INVITE_SECRET, InviteAccount } from './invite-account';
import { InviteForm } from './invite-form';
import { inviteProgress } from './invite-progress';
import { InviteReady, inviteStep } from './invite-ready';

/** Quanto o "tudo pronto" sem nada a ler fica na tela antes de seguir sozinho (o botão "Continuar" segue na hora). */
export const WELCOME_MS = 1_200;

type InviteView = 'form' | 'missing' | 'incomplete' | 'gone' | 'welcome';
/** O módulo do catálogo que o link nomeou. */
interface InvitedModule {
  readonly id: string;
  readonly title: string;
  readonly path: string;
}

/**
 * Tela de aceite do convite do dono. O link traz o segredo no fragmento (`/convite#...`), que o navegador nunca
 * envia ao servidor nem a outro site; a tela o guarda só em memória, tira o fragmento do endereço e o manda no
 * corpo do pedido. A pessoa escolhe o próprio e-mail e a própria senha (o dono nunca a conhece) e, ao terminar, já
 * está dentro. A senha pode ser recuperada por e-mail depois.
 *
 * A tela tem cinco estados: o formulário; o endereço sem convite (`missing`) ou com convite fora do padrão
 * (`incomplete`); o convite que a API não aceita mais (`gone`); e o "tudo pronto" (`welcome`), que diz o próximo passo no aparelho da
 * pessoa (`InviteReady`) e espera a escolha dela; só segue sozinho quando não há nada a dizer.
 *
 * O link pode trazer a dica de um módulo (`/convite?m=tv#...`): quando ela vale, a tela diz o que o convite
 * libera, e o "tudo pronto" leva direto ao módulo (a convidada cai no controle da TV sem passar
 * pela Início). A dica não é segredo nem autoriza nada: quem abre o acesso continua sendo o segredo do fragmento.
 */
@Component({
  selector: 'app-accept-invite-page',
  imports: [RouterLink, AuthLayout, AuthState, InviteForm, InviteReady],
  providers: [InviteAccount],
  templateUrl: './accept-invite.page.html',
  styleUrl: './accept-invite.page.css',
})
export class AcceptInvitePage {
  private readonly auth = inject(AuthService);
  private readonly account = inject(InviteAccount);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly registry = inject(ModuleRegistry);
  private readonly injector = inject(Injector);
  private readonly handover = inject(AppHandover);
  private readonly win = inject(DOCUMENT).defaultView;

  private readonly stateBox = viewChild(AuthState);
  private readonly ready = viewChild(InviteReady);

  /** Só em memória: nunca em signal, em armazenamento ou na tela. */
  #secret: string | null = null;

  /** O módulo que a dica do link (`?m=`) nomeou, quando ele existe no catálogo e tem tela; `null` sem dica válida. */
  protected readonly invited = signal<InvitedModule | null>(null);

  /** O que o convite dá e o que vem depois, numa frase; com a dica do link ela diz o módulo. */
  protected readonly lead = computed(() => {
    const invited = this.invited();
    return invited
      ? $localize`:@@auth.invite.module-lead:Seu convite para usar ${invited.title}:title:: crie a conta e entre em seguida.`
      : $localize`:@@auth.invite.lead:Seu convite para o UniOver: crie a conta e entre em seguida.`;
  });

  /** O próximo passo neste aparelho, depois da conta criada. */
  protected readonly step = inviteStep(inject(INSTALL_ENV));
  /** O "tudo pronto" segue sozinho: acabou de aparecer e não tem nada a ler. */
  protected readonly leaving = signal(false);
  /** O navegador voltou para cá porque não havia app para abrir. */
  protected readonly withoutApp = this.route.snapshot.queryParamMap.has(this.handover.mark);

  protected readonly view = signal<InviteView>('form');

  private welcomeTimer: ReturnType<typeof setTimeout> | undefined;
  private continued = false;

  constructor() {
    // O segredo do convite só existe nesta memória (saiu do endereço): recarregar ou sair da tela o perde. Só conta enquanto o
    // formulário está à vista: um convite que não vale mais (410) ou já aceito não tem o que perder.
    registerUnsavedWork(() => this.#secret !== null && this.view() === 'form', 'secret');
    const fragment = this.route.snapshot.fragment;
    this.view.set(fragment ? 'form' : 'missing');
    if (fragment) this.readFragment(fragment);
    else this.resume();
    // Quem cola outro link de convite na mesma aba só muda o fragmento: a tela acompanha. (A emissão vazia que vem
    // de tirar o segredo do endereço é ignorada.)
    this.route.fragment
      .pipe(skip(1), takeUntilDestroyed())
      .subscribe((next) => next && this.readFragment(next));
    // A conta saiu deste navegador: o "tudo pronto" não é de quem chegar depois.
    effect(() => {
      if (this.view() !== 'welcome' || this.auth.status() !== 'anonymous') return;
      inviteProgress.clear(this.win);
      this.view.set('missing');
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.welcomeTimer);
    });
  }

  /** Envia o convite com o que o formulário tem; o que ele não trata (o convite que não vale mais) aparece aqui. */
  protected readonly create = async (): Promise<boolean> => {
    const secret = this.#secret;
    if (secret === null) return false;
    try {
      await this.auth.acceptInvite(secret, this.account.email().trim(), this.account.password());
    } catch (error) {
      if (problemOf(error)?.status !== 410) throw error;
      // Vencido, já usado ou revogado: a API não diz qual, e o convite não serve mais para nada.
      this.view.set('gone');
      afterNextRender(() => this.stateBox()?.focus(), { injector: this.injector });
      return false;
    }
    this.welcome();
    return true;
  };

  /** Segue para o app: com dica de módulo, direto a ele (o convite da TV cai no controle); sem ela, à Início. */
  protected continueToApp(): void {
    if (this.continued) return;
    this.continued = true;
    clearTimeout(this.welcomeTimer);
    // Se a próxima tela não abrir (sem rede, por exemplo), o botão volta a valer.
    void this.router
      .navigateByUrl(this.invited()?.path ?? '/', { replaceUrl: true })
      .finally(() => (this.continued = false));
  }

  /** A dica do link só vale para módulo do catálogo com tela; o resto (módulo planejado, `m` inventado) é ignorado. */
  private findModule(hint: string | null): InvitedModule | null {
    if (!hint) return null;
    const definition = this.registry.find(hint);
    const path = definition ? this.registry.path(definition) : null;
    return definition && path ? { id: definition.id, title: definition.title, path } : null;
  }

  /** Recarregar o "tudo pronto", ou voltar a ele sem ter o app, cai nele de novo: o link já foi usado e o segredo se foi. */
  private resume(): void {
    if (this.withoutApp) {
      this.handover.cameBack();
      void this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
    }
    const module = inviteProgress.read(this.win);
    if (module === null) return;
    this.invited.set(this.findModule(module));
    this.view.set('welcome');
  }

  /** Guarda o segredo se ele tem a forma certa, escolhe a tela e o tira do endereço (e do histórico). */
  private readFragment(fragment: string): void {
    const valid = INVITE_SECRET.test(fragment);
    this.#secret = valid ? fragment : null;
    // Cada link traz a sua dica: lida junto do segredo, antes da navegação que tira os dois do endereço.
    this.invited.set(this.findModule(this.route.snapshot.queryParamMap.get('m')));
    // Outro convite aberto na aba do "tudo pronto" toma o lugar dele.
    clearTimeout(this.welcomeTimer);
    inviteProgress.clear(this.win);
    this.view.set(valid ? 'form' : 'incomplete');
    this.account.renew();
    void this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
  }

  private welcome(): void {
    this.#secret = null;
    this.leaving.set(this.step === 'shell' || this.step === 'plain');
    this.view.set('welcome');
    if (this.step === 'shell') return this.continueToApp();
    inviteProgress.save(this.win, this.invited()?.id ?? null);
    afterNextRender(() => this.ready()?.focus(), { injector: this.injector });
    if (this.leaving()) this.welcomeTimer = setTimeout(() => this.continueToApp(), WELCOME_MS);
  }
}

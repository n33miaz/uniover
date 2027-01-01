import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { StepUpService } from '../../../core/auth/step-up/step-up.service';
import { PC_DIRECT_ICE_SERVERS } from '../../../core/direct/direct-channel';
import { PcChoice } from '../../../core/direct/pc-choice';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { PressFx } from '../../../shared/ui/press-fx';
import { PC_RTC_FACTORY } from '../data/pc-direct';
import type { PcKeyV1 } from '../data/pc-types';
import { PrelogonApi } from './prelogon.page-api';
import { PrelogonLink } from './prelogon.page-link';
import { prelogonErrorText, prelogonFailedText, prelogonRefusalText } from './prelogon.page-texts';

/** The query parameter of `/pc` that names the PC waiting for its first sign-in. */
export const PRELOGON_PARAM = 'entrada';
/** How often the page looks at the PC while no connection is open. */
export const PRELOGON_POLL_MS = 3_000;

const ACTION = 'devices.pc-prelogon';
/** The keys of the phone keyboard that change nothing in the empty field; Tab stays with the page. */
const FIELD_KEYS: Readonly<Record<string, PcKeyV1>> = {
  Enter: 'ENTER',
  Backspace: 'BACKSPACE',
};

/**
 * The Windows sign-in screen of a PC where nobody signed in yet (ADR 0046). One action, one passkey confirmation, and the
 * screen and the typing open. The connection is set up first, because the confirmation is worth only for that one, and it shows
 * and types nothing before the PC accepts the approval. When somebody signs in the connection ends, and
 * the remote of the PC opens by itself once its program connects.
 *
 * What is typed goes to the PC at once by the direct channel: the field is emptied at each key and nothing is kept here.
 */
@Component({
  selector: 'app-pc-prelogon-page',
  imports: [PressFx],
  host: { 'data-screen-ready': 'pc', '(document:visibilitychange)': 'look()' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './prelogon.page.html',
  styleUrls: ['../ui/key-button.css', '../ui/pc-frame.css', './prelogon.page.css'],
})
export class PrelogonPage {
  private readonly api = inject(PrelogonApi);
  private readonly stepUp = inject(StepUpService);
  private readonly router = inject(Router);
  private readonly choice = inject(PcChoice);
  private readonly factory = inject(PC_RTC_FACTORY);
  private readonly iceServers = inject(PC_DIRECT_ICE_SERVERS);
  private readonly injector = inject(Injector);
  private readonly life = inject(DestroyRef);
  private readonly surface = viewChild<ElementRef<HTMLCanvasElement>>('surface');
  private readonly typing = viewChild<ElementRef<HTMLInputElement>>('typing');
  private readonly pcId = inject(ActivatedRoute).snapshot.queryParamMap.get(PRELOGON_PARAM) ?? '';

  protected readonly pcText = $localize`:@@pc.header.title:PC`;
  protected readonly keys: readonly { key: PcKeyV1; text: string; label: string }[] = [
    { key: 'ESCAPE', text: 'Esc', label: $localize`:@@pc.key.escape:Esc (Escape)` },
    { key: 'TAB', text: 'Tab', label: $localize`:@@pc.key.tab:Tab` },
    { key: 'UP', text: '↑', label: $localize`:@@pc.prelogon.up:Para cima` },
    { key: 'DOWN', text: '↓', label: $localize`:@@pc.prelogon.down:Para baixo` },
    {
      key: 'BACKSPACE',
      text: $localize`:@@pc.key.backspace:Apagar`,
      label: $localize`:@@pc.key.backspace:Apagar`,
    },
    { key: 'ENTER', text: 'Enter', label: $localize`:@@pc.key.enter:Enter` },
  ];

  protected readonly name = signal<string | null>(null);
  protected readonly phase = signal<'idle' | 'opening' | 'live'>('idle');
  /** The PC takes a connection now; `null` while that is not known. */
  protected readonly ready = signal<boolean | null>(null);
  protected readonly signedIn = signal(false);
  protected readonly message = signal<string | null>(null);
  /** The screen was open in this visit. */
  private readonly opened = signal(false);

  /** What the page knows of the PC with no connection open; `null` when the action says it all. */
  protected readonly stateText = computed(() => {
    if (this.signedIn()) {
      return $localize`:@@pc.prelogon.signed-in:Alguém entrou no Windows. O PC abre aqui assim que o programa dele conectar.`;
    }
    if (this.ready() === null) return null;
    if (this.ready()) {
      return this.opened() && !this.message()
        ? $localize`:@@pc.prelogon.ended:A conexão terminou. Abra de novo para continuar.`
        : null;
    }
    return this.opened()
      ? $localize`:@@pc.prelogon.closed:A tela de entrada fechou. Se alguém entrou no Windows, o PC abre aqui sozinho.`
      : $localize`:@@pc.prelogon.not-waiting:O PC não está na tela de entrada agora. Quando alguém entrar no Windows, ele abre aqui sozinho.`;
  });

  private link: PrelogonLink | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading = false;
  /** Gives up the passkey confirmation this page asked for, while it has no answer. */
  private confirming: AbortController | null = null;

  constructor() {
    // An update of the app does not reload the page over an open connection.
    registerUnsavedWork(() => this.phase() !== 'idle', 'live');
    this.life.onDestroy(() => {
      clearTimeout(this.timer);
      this.dismiss();
      this.link?.close();
    });
    void this.look();
    // The person already tapped the action of this PC: the next thing is the passkey, not another button.
    if (this.router.currentNavigation()?.extras.state?.['prelogon'] === true) void this.open();
  }

  /** Reads the PC while no connection is open, and again after a while. A failed read keeps what is known. */
  protected async look(): Promise<void> {
    clearTimeout(this.timer);
    // Back in view, the page looks again; a connection that ends does the same.
    if (this.reading || this.phase() !== 'idle' || document.visibilityState === 'hidden') return;
    this.reading = true;
    const [pc, ready] = await Promise.allSettled([
      this.api.own(this.pcId),
      this.api.available(this.pcId),
    ]);
    this.reading = false;
    if (this.life.destroyed) return;
    if (pc.status === 'fulfilled' && pc.value) this.name.set(pc.value.name);
    if (this.phase() !== 'idle') return;
    if (pc.status === 'fulfilled' && pc.value?.connected) return this.leave(pc.value.name);
    if (ready.status === 'fulfilled') this.ready.set(ready.value);
    this.schedule();
  }

  protected async open(): Promise<void> {
    if (this.phase() !== 'idle') return;
    this.message.set(null);
    if (!this.factory) {
      this.message.set(
        $localize`:@@pc.prelogon.no-webrtc:Este navegador não consegue abrir a tela do PC.`,
      );
      return;
    }
    this.phase.set('opening');
    let link: PrelogonLink | null = null;
    try {
      link = new PrelogonLink({
        factory: this.factory,
        iceServers: this.iceServers(),
        canvas: () => this.surface()?.nativeElement,
        live: () => this.onLive(),
        ended: (signedIn) => this.onEnded(signedIn),
      });
      this.link = link;
      const sdp = await link.offer();
      if (this.link !== link) return;
      const session = await this.api.open(this.pcId, sdp);
      if (this.link !== link) return;
      await link.accept(session);
      if (this.link !== link) return;
      const confirming = (this.confirming = new AbortController());
      const confirmed = await this.stepUp.confirm(ACTION, session.sessionId, confirming.signal);
      if (this.link !== link) return;
      this.confirming = null;
      if (!confirmed) return this.stop(null);
      const result = await this.api.approve(this.pcId, session.sessionId);
      if (this.link !== link) return;
      if (result?.accepted === false) return this.stop(prelogonRefusalText(result.reason));
      link.approved();
    } catch (error) {
      // A connection that ended meanwhile already told the page.
      if (!this.life.destroyed && this.link === link) this.stop(prelogonErrorText(error));
    }
  }

  protected onInput(event: Event): void {
    // An accent still being composed comes whole with `compositionend`.
    if (!(event as InputEvent).isComposing) this.flush(event.target as HTMLInputElement);
  }

  protected flush(field = this.typing()?.nativeElement): void {
    if (!field) return;
    const text = field.value;
    field.value = '';
    if (text) this.link?.type(text);
  }

  protected onKey(event: KeyboardEvent): void {
    const key = FIELD_KEYS[event.key];
    if (!key || event.isComposing) return;
    event.preventDefault();
    this.press(key);
  }

  protected press(key: PcKeyV1): void {
    this.link?.press(key);
  }

  private onLive(): void {
    this.phase.set('live');
    this.opened.set(true);
    // The passkey dialog may still be leaving, and it gives the focus back at the end.
    const focus = () => void this.stepUp.gone().then(() => this.typing()?.nativeElement.focus());
    afterNextRender(focus, { injector: this.injector });
  }

  private onEnded(signedIn: boolean): void {
    if (this.life.destroyed) return;
    const failed = this.phase() !== 'live' && !signedIn;
    if (signedIn) this.signedIn.set(true);
    this.stop(failed ? prelogonFailedText() : null);
  }

  /** A connection that ended does not leave its passkey dialog open, nor waiting behind the one of something else. */
  private dismiss(): void {
    this.confirming?.abort();
    this.confirming = null;
  }

  /** No connection any more: what the PC is now has to be read again. */
  private stop(message: string | null): void {
    const { link } = this;
    this.link = null;
    link?.close();
    this.dismiss();
    if (link) this.ready.set(null);
    this.message.set(message);
    this.phase.set('idle');
    void this.look();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.life.destroyed) return;
    this.timer = setTimeout(() => void this.look(), PRELOGON_POLL_MS);
  }

  /** The program of the PC is on: somebody is in Windows, and the remote serves it. */
  private leave(name: string): void {
    this.signedIn.set(true);
    this.choice.choose({ id: this.pcId, name });
    void this.router.navigateByUrl('/pc', { replaceUrl: true });
  }
}

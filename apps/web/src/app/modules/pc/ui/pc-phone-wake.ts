import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  InjectionToken,
  computed,
  effect,
  inject,
  linkedSignal,
  untracked,
} from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import type { UniOverWakeInfo } from '../../../core/native/native-plugins';
import { PhoneWake } from '../data/phone-wake';

/** How often to look for the PC after the request, and for how long. */
export const PC_PHONE_WAKE = new InjectionToken<{ pollMs: number; waitMs: number }>(
  'PC_PHONE_WAKE',
  { providedIn: 'root', factory: () => ({ pollMs: 5_000, waitMs: 180_000 }) },
);

type Step = 'idle' | 'sending' | 'waiting' | 'missing';

/** Turns on the PC in use, which is off, from this phone. Shows nothing in a browser or for a PC the app does not know. */
@Component({
  selector: 'app-pc-phone-wake',
  host: {
    '[hidden]': '!offered()',
    '(document:visibilitychange)': 'look()',
    '(window:online)': 'look()',
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (offered(); as app) {
      @if (app.localNetwork) {
        <p i18n="@@pc.phone-wake.text">
          Ligar daqui só funciona com o celular na mesma rede do PC.
        </p>
        @if (app.needsPermission) {
          <p i18n="@@pc.phone-wake.permission">O Android vai pedir acesso à rede local.</p>
        }
      } @else {
        <p>{{ joinNetwork }}</p>
      }
      <button
        type="button"
        class="ui-btn"
        [disabled]="!app.localNetwork || step() === 'sending'"
        (click)="wake()"
        i18n="@@pc.phone-wake.button"
      >
        Ligar o PC
      </button>
      <div role="status">
        @if (step() === 'waiting') {
          <p class="ui-notice ok" i18n="@@pc.phone-wake.waiting">
            Pedido enviado. Esperando o PC conectar. Pode ser preciso entrar no Windows.
          </p>
        } @else if (step() === 'missing') {
          <p class="ui-notice bad" i18n="@@pc.phone-wake.missing">
            O PC ainda não apareceu. Confira se o celular está na mesma rede e se o PC aceita ser
            ligado pela rede.
          </p>
        } @else if (refusal()) {
          <p class="ui-notice bad">{{ refusal() }}</p>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--space-2);
      width: min(100%, 24rem);
    }
    :host([hidden]) {
      display: none;
    }
    p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    p:not(.ui-notice) {
      color: var(--a-ink2);
    }
    .ui-notice {
      text-align: start;
    }
  `,
})
export class PcPhoneWake {
  private readonly phone = inject(PhoneWake);
  private readonly availability = inject(PcAvailability);
  private readonly config = inject(PC_PHONE_WAKE);
  private readonly life = inject(DestroyRef);
  private timer: ReturnType<typeof setInterval> | undefined;

  protected readonly joinNetwork = $localize`:@@pc.phone-wake.join:Conecte o celular à mesma rede do PC para ligar daqui.`;

  /** The PC in use while it is off. */
  private readonly target = computed(() =>
    this.availability.status()?.online === false ? this.availability.inUse() : null,
  );
  /** These belong to one PC: another one in use starts clean. */
  private readonly info = linkedSignal<string | null, UniOverWakeInfo | null>({
    source: this.target,
    computation: () => null,
  });
  protected readonly step = linkedSignal<string | null, Step>({
    source: this.target,
    computation: () => 'idle',
  });
  protected readonly refusal = linkedSignal<string | null, string | null>({
    source: this.target,
    computation: () => null,
  });
  protected readonly offered = computed(() => {
    const info = this.info();
    return info?.known ? info : null;
  });

  constructor() {
    effect(() => {
      this.target();
      untracked(() => {
        this.stopWaiting();
        void this.look();
      });
    });
    this.life.onDestroy(() => this.stopWaiting());
  }

  /** The network of the phone changes while the page is open: asked again when the person comes back to it. */
  protected async look(): Promise<void> {
    const id = this.target();
    if (id === null) return;
    const info = await this.phone.info(id);
    if (this.target() === id) this.info.set(info);
  }

  protected async wake(): Promise<void> {
    const id = this.target();
    if (id === null || this.step() === 'sending') return;
    this.stopWaiting();
    this.step.set('sending');
    this.refusal.set(null);
    const code = await this.phone.wake(id);
    if (this.life.destroyed || this.target() !== id) return;
    if (code === null) {
      this.waitForPc();
      return;
    }
    this.step.set('idle');
    this.refusal.set(this.explain(code));
    void this.look();
  }

  private waitForPc(): void {
    this.step.set('waiting');
    let left = Math.floor(this.config.waitMs / this.config.pollMs);
    this.timer = setInterval(() => {
      if (left-- > 0) {
        void this.availability.refresh();
        return;
      }
      this.stopWaiting();
      this.step.set('missing');
    }, this.config.pollMs);
  }

  private stopWaiting(): void {
    clearInterval(this.timer);
  }

  private explain(code: string): string {
    switch (code) {
      case 'no_network':
        return this.joinNetwork;
      case 'permission':
        return $localize`:@@pc.phone-wake.denied:Para ligar o PC, permita o acesso à rede local nas configurações do Android.`;
      case 'rate_limited':
        return $localize`:@@pc.phone-wake.rate-limited:Espere alguns segundos e toque de novo.`;
      default:
        return $localize`:@@pc.phone-wake.failed:Não foi possível enviar o pedido. Tente de novo.`;
    }
  }
}

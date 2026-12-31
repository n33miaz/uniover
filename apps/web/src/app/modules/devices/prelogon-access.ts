import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Router } from '@angular/router';
import { DevicesApi } from './devices-api';

/** How often a PC that is out is asked whether it waits for a sign-in. */
export const PRELOGON_REFRESH_MS = 30_000;

/**
 * The way to the Windows sign-in screen of a PC that this account paired (ADR 0046). Only on show while the PC reports that
 * it waits there; a PC with its program connected has somebody signed in and is not even asked.
 */
@Component({
  selector: 'app-prelogon-access',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (waiting()) {
      <button
        type="button"
        class="ui-btn primary block"
        [attr.aria-label]="label()"
        (click)="open()"
        i18n="@@devices.prelogon.open"
      >
        Entrar no Windows
      </button>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    :host(:not(:has(button))) {
      display: none;
    }
  `,
})
export class PrelogonAccess {
  private readonly api = inject(DevicesApi);
  private readonly router = inject(Router);
  private readonly life = inject(DestroyRef);

  readonly agentId = input.required<string>();
  readonly name = input.required<string>();
  readonly connected = input.required<boolean>();

  private readonly available = signal(false);
  protected readonly waiting = computed(() => this.available() && !this.connected());
  protected readonly label = computed(
    () => $localize`:@@devices.prelogon.label:Entrar no Windows de ${this.name()}:name:`,
  );
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** An answer asked for another PC or before it connected no longer counts. */
  private turn = 0;

  constructor() {
    effect(() => {
      const id = this.agentId();
      const connected = this.connected();
      untracked(() => {
        this.stop();
        this.available.set(false);
        if (!connected) void this.ask(id, this.turn);
      });
    });
    this.life.onDestroy(() => this.stop());
  }

  protected open(): void {
    void this.router.navigate(['/pc'], {
      queryParams: { entrada: this.agentId() },
      state: { prelogon: true },
    });
  }

  private stop(): void {
    this.turn++;
    clearTimeout(this.timer);
  }

  private async ask(id: string, turn: number): Promise<void> {
    let available: boolean | null = false;
    if (document.visibilityState !== 'hidden') {
      try {
        available = await this.api.prelogonAvailable(id);
      } catch {
        // A failure only hides the action until the next read.
      }
      if (turn !== this.turn) return;
      this.available.set(available === true);
    }
    // Unknown to the server (the mode is off there): there is nothing to wait for.
    if (available === null) return;
    this.timer = setTimeout(() => void this.ask(id, turn), PRELOGON_REFRESH_MS);
  }
}

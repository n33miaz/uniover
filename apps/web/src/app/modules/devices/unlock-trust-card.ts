import { Component, Injectable, OnInit, computed, inject, input, signal } from '@angular/core';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { DevicesApi } from './devices-api';
import { UnlockApprove } from './unlock-approve';

/** `off`: trava desligada no servidor · `failed`: não deu para saber se a conta tem passkey. */
export type UnlockGate = 'off' | 'needs-passkey' | 'ready' | 'failed';

@Injectable({ providedIn: 'root' })
export class UnlockTrustGate {
  private readonly api = inject(DevicesApi);
  private readonly auth = inject(AuthService);
  private readonly authApi = inject(AuthApi);

  async read(): Promise<UnlockGate> {
    try {
      if (!(await this.api.unlockEnabled())) return 'off';
    } catch {
      return 'off';
    }
    try {
      const passkeys = await this.auth.authorized((token) => this.authApi.passkeys(token));
      return passkeys.length > 0 ? 'ready' : 'needs-passkey';
    } catch {
      return 'failed';
    }
  }
}

/** Código da trava (ADR 0042), guardado só com o cartão aberto; a primeira leitura só diz se o PC é da conta. */
@Component({
  selector: 'app-unlock-trust-card',
  imports: [UnlockApprove],
  templateUrl: './unlock-trust-card.html',
  styleUrl: './unlock-trust-card.css',
})
export class UnlockTrustCard implements OnInit {
  private readonly api = inject(DevicesApi);

  readonly agentId = input.required<string>();
  readonly name = input.required<string>();
  /** O PC está conectado e aceita aprovações agora. */
  readonly approvable = input(false);

  protected readonly available = signal(false);
  /** A API já respondeu que este PC é da conta. */
  protected readonly owned = signal(false);
  protected readonly open = signal(false);
  protected readonly loading = signal(false);
  protected readonly failed = signal(false);
  private readonly code = signal<string | null>(null);
  protected readonly groups = computed(() =>
    (this.code()?.split('-') ?? []).map((text) => ({ text, spoken: [...text].join(' ') })),
  );
  private request = 0;

  ngOnInit(): void {
    void this.fetch();
  }

  protected toggle(): void {
    if (this.open()) {
      this.request++;
      this.open.set(false);
      this.loading.set(false);
      this.failed.set(false);
      this.code.set(null);
      return;
    }
    this.open.set(true);
    void this.fetch();
  }

  protected async fetch(): Promise<void> {
    const request = ++this.request;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const code = await this.api.unlockTrustCode(this.agentId());
      if (request !== this.request) return;
      this.available.set(code !== null);
      this.owned.set(code !== null);
      this.code.set(this.open() ? code : null);
    } catch {
      if (request !== this.request) return;
      this.available.set(true);
      this.failed.set(true);
    }
    this.loading.set(false);
  }

  protected groupLabel(position: number): string {
    return $localize`:@@devices.unlock-trust.group:Grupo ${position}:position: de 4:`;
  }
}

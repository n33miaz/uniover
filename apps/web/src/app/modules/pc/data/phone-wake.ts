import { DOCUMENT } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Injectable, computed, effect, inject, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { APP_CONFIG } from '../../../core/config/app-config';
import { PcAvailability } from '../../../core/modules/pc-availability';
import {
  type UniOverWakeInfo,
  type UniOverWakePlugin,
  readUniOverWake,
} from '../../../core/native/native-plugins';
import { SessionState } from '../../../core/session/session-state';

/**
 * Turns a PC on from the phone itself, with no other PC (ADR 0027). While a PC is connected its address goes from the API
 * to the app, which keeps it for when the PC is off. In a browser, and in an app without the plugin, nothing happens here.
 */
@Injectable({ providedIn: 'root' })
export class PhoneWake {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionState);
  private readonly availability = inject(PcAvailability);
  private readonly win = inject(DOCUMENT).defaultView;
  /** The PCs the app already received since the page opened. */
  private readonly remembered = new Set<string>();

  /** The connected PCs of the administrator, the only one the API tells the address to. As text: equal lists are one. */
  private readonly connected = computed(() =>
    this.session.isAuthenticated() && this.session.role() === 'owner'
      ? (this.availability.status()?.pcs ?? [])
          .flatMap(({ id, online }) => (online && id !== undefined ? [id] : []))
          .join(' ')
      : '',
  );

  constructor() {
    effect(() => {
      const ids = this.connected();
      if (ids) untracked(() => ids.split(' ').forEach((id) => void this.remember(id)));
    });
  }

  /** What the app knows of this PC; `null` without the app. */
  async info(id: string): Promise<UniOverWakeInfo | null> {
    try {
      return (await this.plugin()?.info({ id })) ?? null;
    } catch {
      return null;
    }
  }

  /** `null` when the packets left, or the code of the refusal. */
  async wake(id: string): Promise<string | null> {
    try {
      const plugin = this.plugin();
      if (!plugin) return 'failed';
      await plugin.wake({ id });
      return null;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      return typeof code === 'string' ? code : 'failed';
    }
  }

  private async remember(id: string): Promise<void> {
    const plugin = this.plugin();
    if (!plugin || this.remembered.has(id)) return;
    this.remembered.add(id);
    try {
      const url = `${APP_CONFIG.apiBase}/v1/devices/agents/${encodeURIComponent(id)}/wake`;
      const mac = (await firstValueFrom(this.http.get<{ mac?: unknown } | null>(url)))?.mac;
      if (typeof mac === 'string') {
        await plugin.remember({ id, mac });
        return;
      }
    } catch {
      // An older API, or no answer: it is asked again the next time the PC connects.
    }
    this.remembered.delete(id);
  }

  private plugin(): UniOverWakePlugin | null {
    return this.win && readUniOverWake(this.win);
  }
}

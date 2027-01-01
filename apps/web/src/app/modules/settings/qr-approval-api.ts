import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { components } from '../../core/api/generated/schema';
import { APP_CONFIG } from '../../core/config/app-config';

type Schemas = components['schemas'];

type Preferences = Schemas['AccountPreferencesResponse'];

const PREFERENCES = `${APP_CONFIG.apiBase}/v1/identity/me/preferences`;

/**
 * The option of the account to confirm every QR sign-in, kept with its preferences. The interceptor of the `HttpClient` takes the
 * token and, when the API also asks for the passkey, opens the dialog and repeats the request once.
 */
@Injectable({ providedIn: 'root' })
export class QrApprovalApi {
  private readonly http = inject(HttpClient);

  /** `null`: an API from before this option. */
  async get(): Promise<boolean | null> {
    const answer = await firstValueFrom(this.http.get<Partial<Preferences>>(PREFERENCES));
    return answer.alwaysConfirmQrLogin ?? null;
  }

  /** `password` is needed only to turn it off. */
  async set(alwaysConfirm: boolean, password?: string): Promise<boolean> {
    const body: Schemas['ChangePreferencesRequest'] = {
      alwaysConfirmQrLogin: alwaysConfirm,
      password: password ?? null,
    };
    const answer = await firstValueFrom(this.http.patch<Preferences>(PREFERENCES, body));
    return answer.alwaysConfirmQrLogin;
  }
}

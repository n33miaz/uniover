import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { ClientTelemetry, TELEMETRY_CONFIG, type TelemetryConfig } from './client-telemetry';

export const LEGACY_KEY = 'uniover.telemetry.queue';
export const LAST_ACCOUNT_KEY = 'uniover.telemetry.last-account';
export const A = 'conta-a';
export const B = 'conta-b';
export const keyOf = (account: string) => `${LEGACY_KEY}.${account}`;

/** Um JWT só com o `sub` (o app só lê o payload para saber de quem é o token; quem valida é a API). */
export function jwtOf(sub: string): string {
  const part = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'none' })}.${part({ sub })}.assinatura`;
}

/** Um erro cuja pilha aponta para um arquivo do próprio app. */
export function errorAt(file: string, name = 'TypeError', position = '1:20345'): Error {
  const error = new Error('senha=1234');
  error.name = name;
  error.stack = `${name}: senha=1234\n    at x (${window.location.origin}/${file}:${position})`;
  return error;
}

/** O evento do navegador; o ambiente de teste não tem `SecurityPolicyViolationEvent`. */
export function violate(fields: Partial<SecurityPolicyViolationEvent> = {}): void {
  const event = new Event('securitypolicyviolation', { bubbles: true });
  document.dispatchEvent(
    Object.assign(event, {
      effectiveDirective: 'script-src-elem',
      disposition: 'enforce',
      blockedURI: 'https://bloqueado.exemplo/segredo.js?token=abc',
      sample: 'amostra-do-codigo',
      sourceFile: `${window.location.origin}/chunk-AB12CD34.js`,
      lineNumber: 1,
      columnNumber: 20345,
      ...fields,
    }),
  );
}

export function signIn(account: string, expiresInSeconds = 600) {
  const session = TestBed.inject(SessionState);
  session.setToken(jwtOf(account), expiresInSeconds);
  session.setUser({
    id: account,
    email: `${account}@exemplo.com`,
    displayName: account,
    role: 'owner',
  });
}

export interface Stored {
  account: string;
  event: Record<string, unknown>;
}
export const stored = (account = A): Stored[] =>
  JSON.parse(window.localStorage.getItem(keyOf(account)) ?? '[]') as Stored[];

export const baseConfig: TelemetryConfig = {
  queueMax: 20,
  batchMax: 20,
  flushDelayMs: 8_000,
  retryMs: 60_000,
  dedupeMs: 30_000,
  sessionMax: 100,
  earlyMax: 5,
  cspMax: 5,
  sampling: {
    'client-error': 1,
    'http-failure': 1,
    'command-failure': 1,
    'command-slow': 1,
    'csp-violation': 1,
  },
  random: () => 0,
};

/** `null` abre o app sem conta conhecida (a tela de entrada). */
export function setup(overrides: Partial<TelemetryConfig> = {}, account: string | null = A) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: TELEMETRY_CONFIG, useValue: { ...baseConfig, ...overrides } },
    ],
  });
  // Sem a dica da última sessão, que daria uma conta conhecida desde a partida.
  if (account === null) window.localStorage.removeItem('uniover.account-id');
  else signIn(account);
  return {
    telemetry: TestBed.inject(ClientTelemetry),
    backend: TestBed.inject(HttpTestingController),
  };
}

export function clearTelemetryStorage(): void {
  for (const account of [A, B]) window.localStorage.removeItem(keyOf(account));
  window.localStorage.removeItem(LEGACY_KEY);
  window.localStorage.removeItem(LAST_ACCOUNT_KEY);
}

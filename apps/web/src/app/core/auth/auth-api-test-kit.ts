import { TestBed } from '@angular/core/testing';
import { AuthApi, FETCH_FN } from './auth-api';
import { beforeEach, vi } from 'vitest';

export function reply(
  status: number,
  body?: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** Call inside a describe: registers the fake fetch before each test. */
export function setupAuthApi() {
  const fetchFn = vi.fn();

  beforeEach(() => {
    fetchFn.mockReset();
    TestBed.configureTestingModule({ providers: [{ provide: FETCH_FN, useValue: fetchFn }] });
  });

  const api = () => TestBed.inject(AuthApi);
  const lastCall = () => {
    const [url, init] = fetchFn.mock.calls.at(-1) as [string, RequestInit];
    return { url, init, headers: init.headers as Record<string, string> };
  };

  return { fetchFn, api, lastCall };
}

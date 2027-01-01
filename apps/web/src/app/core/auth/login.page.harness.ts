import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { ApiProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { LoginPage } from './login.page';

@Component({ template: '' })
class Blank {}

export const api = { login: vi.fn(), refresh: vi.fn(), me: vi.fn(), logout: vi.fn() };
export let harness: RouterTestingHarness;

/** Registers the reset of the API mocks, the router and the storage around each test. */
export function setupLoginPage() {
  beforeEach(() => {
    localStorage.clear();
    api.login.mockReset();
    api.logout.mockReset().mockResolvedValue(undefined);
    api.refresh.mockReset().mockRejectedValue(new ApiProblem(401, '', 'x'));
    api.me.mockReset().mockResolvedValue({ id: '1', email: 'a@b.c', displayName: 'A' });
    openPage();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
}

export function openPage() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'entrar', component: LoginPage },
        { path: 'tv', component: Blank },
        { path: '', component: Blank },
      ]),
      { provide: AuthApi, useValue: api },
    ],
  });
}

export async function createHarness() {
  harness = await RouterTestingHarness.create();
}

export async function render(url = '/entrar') {
  await createHarness();
  await harness.navigateByUrl(url);
  harness.fixture.detectChanges();
  await harness.fixture.whenStable();
  return harness.routeNativeElement as HTMLElement;
}

// A tela usa o tema do sistema (troca de tema): a consulta simulada também aceita ouvintes.
export const media = (matches: boolean) => ({
  matches,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
});
export const field = (el: HTMLElement, id: string) => el.querySelector<HTMLInputElement>(`#${id}`)!;
export const type = (el: HTMLElement, id: string, value: string) => {
  const input = field(el, id);
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
export const submitForm = async (el: HTMLElement) => {
  el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await harness.fixture.whenStable();
  harness.fixture.detectChanges();
};
export async function fillAndSubmit(
  el: HTMLElement,
  email = 'dono@exemplo.com',
  password = 'senha-boa',
) {
  type(el, 'login-email', email);
  type(el, 'login-password', password);
  await submitForm(el);
}
export const clean = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim();
export const text = (el: HTMLElement, selector = '.messages') =>
  clean(el.querySelector(selector)?.textContent);
export const submitButton = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.submit')!;
export const notice = (el: HTMLElement) => el.querySelector<HTMLElement>('app-auth-notice');

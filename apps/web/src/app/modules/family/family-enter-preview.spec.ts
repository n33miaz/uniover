import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';
import { PREVIEW_WAIT_MS } from './family-enter.page';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCde';
const OTHER = 'b'.repeat(43);
const TOKENS = { accessToken: 'h.e30.s', expiresIn: 600 };
const GOOD = { expiresAt: '2030-01-01T00:00:00Z' };
const DEAD = 'Este convite não vale mais';
const over = () => new ApiProblem(410, 'invite-invalid', 'x');

/** An answer of the server that the test gives when it wants. */
function later() {
  let resolve!: (body: unknown) => void;
  let reject!: (problem: ApiProblem) => void;
  const answer = new Promise<unknown>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { answer, resolve, reject };
}

/** What the invite of an account asks the server before it shows the form. */
describe('FamilyEnterPage and the question about the invite', () => {
  const api = { refresh: vi.fn(), me: vi.fn(), acceptInvite: vi.fn(), previewInvite: vi.fn() };
  let harness: RouterTestingHarness;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    localStorage.clear();
    sessionStorage.clear();
    for (const call of Object.values(api)) call.mockReset();
    api.refresh.mockRejectedValue(new ApiProblem(401, '', 'x'));
    api.me.mockResolvedValue({
      id: '1',
      email: 'ana@exemplo.com',
      displayName: 'Ana',
      displayNameConfirmed: true,
      role: 'guest',
      permissions: [],
    });
    api.acceptInvite.mockResolvedValue(TOKENS);
    api.previewInvite.mockResolvedValue(GOOD);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          ...routes.filter(({ path }) => path === 'convite'),
          { path: '**', component: Blank },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthApi, useValue: api },
        {
          provide: INSTALL_ENV,
          useValue: {
            userAgent: 'X11; Linux',
            uaPlatform: 'Linux',
            platform: '',
            maxTouchPoints: 0,
          },
        },
      ],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  const screen = () => harness.routeNativeElement as HTMLElement;
  const title = () => screen().querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const form = () => screen().querySelector('form');
  const holds = () => TestBed.inject(UnsavedWork).reasons().includes('secret');

  async function settle() {
    for (let i = 0; i < 10; i++) {
      harness.fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
    }
    harness.fixture.detectChanges();
  }
  async function go(url: string) {
    await harness.navigateByUrl(url);
    await settle();
  }
  async function render(secret = SECRET) {
    await TestBed.inject(AuthService).init();
    harness = await RouterTestingHarness.create();
    await go(`/convite#${secret}`);
  }
  async function waitOver() {
    await vi.advanceTimersByTimeAsync(PREVIEW_WAIT_MS);
    await settle();
  }
  function type(id: string, value: string) {
    const input = screen().querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }
  async function create() {
    type('invite-email', 'ana@exemplo.com');
    type('invite-password', 'uma-senha-longa');
    type('invite-confirmation', 'uma-senha-longa');
    form()!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  }

  it('a dead link says so and never shows the form', async () => {
    const { answer, reject } = later();
    api.previewInvite.mockReturnValue(answer);
    await render();
    expect(form()).toBeNull();
    expect(screen().querySelector('[role="status"]')?.textContent).toBe('Abrindo…');
    reject(over());
    await settle();
    expect(title()).toBe(DEAD);
    expect(form()).toBeNull();
    expect(holds()).toBe(false);
    await waitOver();
    expect(title()).toBe(DEAD);
    expect(api.acceptInvite).not.toHaveBeenCalled();
  });

  it('a good link opens the form after one question', async () => {
    const { answer, resolve } = later();
    api.previewInvite.mockReturnValue(answer);
    await render();
    expect(form()).toBeNull();
    resolve(GOOD);
    await settle();
    expect(form()).not.toBeNull();
    expect(holds()).toBe(true);
    expect(api.previewInvite.mock.calls).toEqual([[SECRET]]);
    const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    expect(TestBed.inject(Router).url + screen().innerHTML + stored).not.toContain(SECRET);
  });

  it.each([
    ['network', networkProblem()],
    ['429', new ApiProblem(429, 'rate-limited', 'x', null, null, 30)],
    ['404', new ApiProblem(404, '', 'x')],
    ['500', new ApiProblem(500, 'internal', 'x')],
  ])('opens the form when the server cannot answer: %s', async (_name, problem) => {
    api.previewInvite.mockRejectedValue(problem);
    await render();
    expect(form()).not.toBeNull();
    expect(screen().querySelector('[role="alert"]')).toBeNull();
    expect(screen().querySelector<HTMLButtonElement>('.submit')!.disabled).toBe(false);
    expect(holds()).toBe(true);
  });

  it('opens the form when the answer cannot be read', async () => {
    api.previewInvite.mockResolvedValue(null);
    await render();
    expect(form()).not.toBeNull();
  });

  it('opens the form after the wait', async () => {
    const { answer, resolve } = later();
    api.previewInvite.mockReturnValue(answer);
    await render();
    await vi.advanceTimersByTimeAsync(PREVIEW_WAIT_MS - 1);
    await settle();
    expect(form()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(form()).not.toBeNull();
    const shown = form();
    resolve(GOOD);
    await settle();
    expect(form()).toBe(shown);
    expect(api.previewInvite).toHaveBeenCalledTimes(1);
  });

  it('a late refusal closes an untouched form', async () => {
    const { answer, reject } = later();
    api.previewInvite.mockReturnValue(answer);
    await render();
    await waitOver();
    expect(form()).not.toBeNull();
    reject(over());
    await settle();
    expect(title()).toBe(DEAD);
    expect(form()).toBeNull();
    expect(holds()).toBe(false);
  });

  it.each(['invite-email', 'invite-password', 'invite-confirmation'])(
    'a late refusal leaves a typed form alone: %s',
    async (field) => {
      const { answer, reject } = later();
      api.previewInvite.mockReturnValue(answer);
      await render();
      await waitOver();
      type(field, 'a');
      reject(over());
      await settle();
      expect(screen().querySelector<HTMLInputElement>(`#${field}`)!.value).toBe('a');
      expect(holds()).toBe(true);
    },
  );

  it('a late refusal does not undo an account that was created', async () => {
    const { answer, reject } = later();
    api.previewInvite.mockReturnValue(answer);
    await render();
    await waitOver();
    await create();
    expect(title()).toBe('Tudo pronto');
    reject(over());
    await settle();
    expect(title()).not.toBe(DEAD);
  });

  it('an answer about the earlier link changes nothing', async () => {
    const first = later();
    const second = later();
    api.previewInvite.mockReturnValueOnce(first.answer).mockReturnValueOnce(second.answer);
    await render();
    await vi.advanceTimersByTimeAsync(PREVIEW_WAIT_MS - 1);
    await go(`/convite#${OTHER}`);
    // The wait of the earlier link went with it.
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(form()).toBeNull();
    first.reject(over());
    await settle();
    expect(form()).toBeNull();
    expect(title()).toBe('Criar Conta');
    expect(holds()).toBe(true);
    second.resolve(GOOD);
    await settle();
    expect(form()).not.toBeNull();
    await create();
    expect(api.acceptInvite.mock.calls[0][0]).toBe(OTHER);
  });

  it('an answer about the earlier link leaves a cut link explained', async () => {
    const { answer, resolve } = later();
    api.previewInvite.mockReturnValue(answer);
    await render();
    await go('/convite#curto');
    resolve(GOOD);
    await settle();
    await waitOver();
    expect(title()).toBe('Convite incompleto');
  });

  it('a link that died after the preview is refused by the acceptance', async () => {
    api.acceptInvite.mockRejectedValue(over());
    await render();
    await create();
    expect(api.acceptInvite).toHaveBeenCalledTimes(1);
    expect(title()).toBe(DEAD);
    expect(holds()).toBe(false);
  });

  it('asks about the open account only after the link is known to be good', async () => {
    const { answer, resolve } = later();
    api.refresh.mockResolvedValue(TOKENS);
    api.previewInvite.mockReturnValue(answer);
    await render();
    expect(title()).toBe('Criar Conta');
    resolve(GOOD);
    await settle();
    expect(title()).toBe('Você Já Entrou');
  });

  it('says that a link is over before any question about the open account', async () => {
    api.refresh.mockResolvedValue(TOKENS);
    api.previewInvite.mockRejectedValue(over());
    await render();
    expect(title()).toBe(DEAD);
  });
});

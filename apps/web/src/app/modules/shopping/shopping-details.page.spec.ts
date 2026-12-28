import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { IMPORT_POLL_MS, ShoppingDetailsPage } from './shopping-details.page';
import { ShoppingPeopleApi } from './shopping-people-api';
import { ShoppingSession } from './shopping-session';

const IMPORT = '/api/v1/shopping/import/economize';

describe('ShoppingDetailsPage', () => {
  let fixture: ComponentFixture<ShoppingDetailsPage>;
  let el: HTMLElement;
  let http: HttpTestingController;
  let group: () => Promise<{ id: string; isOwner: boolean }>;

  async function render(role: 'owner' | 'guest' = 'owner'): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SessionState, useValue: { role: signal(role) } },
        { provide: ShoppingSession, useValue: { store: signal(null) } },
        {
          provide: ShoppingPeopleApi,
          useValue: {
            group: () => group(),
          },
        },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ShoppingDetailsPage);
    el = fixture.nativeElement as HTMLElement;
    await settle();
  }

  async function settle(): Promise<void> {
    for (let round = 0; round < 3; round++) {
      await fixture.whenStable();
      fixture.detectChanges();
      await Promise.resolve();
    }
  }

  const text = (): string => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = (label: string): HTMLButtonElement | undefined =>
    Array.from(el.querySelectorAll('button')).find((b) =>
      b.textContent?.replace(/\s+/g, ' ').trim().startsWith(label),
    );

  beforeEach(() => {
    group = async () => ({ id: 'list-1', isOwner: true });
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  const link = (label: string): HTMLAnchorElement | undefined =>
    Array.from(el.querySelectorAll('a')).find((a) => a.textContent?.includes(label));

  it('"Compartilhar" opens the invite of the family with this list chosen', async () => {
    await render();
    expect(link('Compartilhar')!.getAttribute('href')).toBe(
      '/familia/convidar?modulo=module:shopping&coisa=list-1',
    );
    expect(link('Família')!.getAttribute('href')).toBe('/familia');
  });

  it('who did not create the list cannot give it, and an account that is not an administrator sees no Economize', async () => {
    group = async () => ({ id: 'list-1', isOwner: false });
    await render('guest');
    expect(link('Compartilhar')).toBeUndefined();
    expect(link('Família')).toBeDefined();
    expect(text()).not.toContain('Economize');
  });

  it('keeps the place of the entry while the list is read, and gives it up when it cannot be', async () => {
    let fail!: (error: Error) => void;
    group = () => new Promise((_, reject) => (fail = reject));
    await render();
    expect(el.querySelectorAll('.members .ui-row')).toHaveLength(2);
    expect(link('Compartilhar')).toBeUndefined();
    fail(new Error('offline'));
    await settle();
    expect(el.querySelectorAll('.members .ui-row')).toHaveLength(1);
    expect(link('Compartilhar')).toBeUndefined();
  });

  it('has nothing left of the people and the invites of the group', async () => {
    await render();
    expect(el.querySelector('app-shopping-people, app-qr-code')).toBeNull();
    expect(button('Gerar Convite')).toBeUndefined();
    expect(button('Sair do Grupo')).toBeUndefined();
  });

  it('fetches from the Economize and follows the progress every 2 s until it finishes', async () => {
    await render();
    vi.useFakeTimers();
    button('Buscar Compras')!.click();
    await vi.advanceTimersByTimeAsync(0);
    http
      .expectOne({ method: 'POST', url: IMPORT })
      .flush(null, { status: 202, statusText: 'Accepted' });
    await vi.advanceTimersByTimeAsync(0);
    http
      .expectOne({ method: 'GET', url: IMPORT })
      .flush({ running: true, finished: false, imported: 3, existing: 0, ignored: 0, error: null });
    await vi.advanceTimersByTimeAsync(IMPORT_POLL_MS);
    http.expectOne({ method: 'GET', url: IMPORT }).flush({
      running: false,
      finished: true,
      imported: 12,
      existing: 4,
      ignored: 1,
      error: null,
    });
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(text()).toContain('12 compras trazidas, 4 já existiam, 1 puladas.');
  });

  it('hides the fetch when the integration is off, keeping the file', async () => {
    await render();
    button('Buscar Compras')!.click();
    await settle();
    http
      .expectOne({ method: 'POST', url: IMPORT })
      .flush(null, { status: 202, statusText: 'Accepted' });
    await settle();
    http.expectOne({ method: 'GET', url: IMPORT }).flush({
      running: false,
      finished: true,
      imported: 0,
      existing: 0,
      ignored: 0,
      error: 'disabled',
    });
    await settle();

    expect(button('Buscar Compras')).toBeUndefined();
    expect(text()).toContain('Escolher Arquivo');
  });

  it.each([
    [400, 'fora do formato'],
    [413, 'passa de 2 MB'],
    [409, 'não está mais neste grupo'],
  ])('a file refused with %s is explained in plain words', async (status, message) => {
    await render();
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['{"trips":[]}'], 'compras.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const request = http.expectOne({ method: 'POST', url: `${IMPORT}/file` });
    expect(request.request.body).toEqual({ trips: [] });
    request.flush({ title: 'x' }, { status, statusText: 'Refused' });
    await settle();

    expect(text()).toContain(message);
  });

  it('a file that is not JSON never leaves the phone', async () => {
    await render();
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['isto não é json'], 'compras.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await settle();

    expect(text()).toContain('não é a exportação de compras do Economize');
  });
});

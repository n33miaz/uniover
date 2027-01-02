import {
  HttpBackend,
  HttpErrorResponse,
  HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Observable, of, throwError } from 'rxjs';
import { delay } from 'rxjs/operators';
import type { components } from '../../core/api/generated/schema';
import { AuthApi, type GuestInviteSummary, type GuestSummary } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { type AccountRole, SessionState } from '../../core/session/session-state';
import { FAMILY_ROUTES } from './family.routes';

type Schemas = components['schemas'];
export type Household = Schemas['HouseholdResponse'];
export type Member = Schemas['HouseholdMemberResponse'];

export const ME = '00000000-0000-4000-8000-000000000001';
export const DAUGHTER = '00000000-0000-4000-8000-000000000002';
export const VISIT = '00000000-0000-4000-8000-000000000003';
export const ROOM_TV = '00000000-0000-4000-8000-000000000011';
export const BED_TV = '00000000-0000-4000-8000-000000000012';
export const DESK_PC = '00000000-0000-4000-8000-000000000021';
export const UNIT = '00000000-0000-4000-8000-000000000031';
export const LIST = '00000000-0000-4000-8000-000000000041';

const TV_SCOPES = ['control', 'power', 'launch'];

export const THINGS: Schemas['HouseholdModuleResponse'][] = [
  {
    module: 'module:shopping',
    scopes: ['use'],
    things: [{ id: LIST, name: 'Lista de Compras' }],
  },
  {
    module: 'module:tv',
    scopes: TV_SCOPES,
    things: [
      { id: ROOM_TV, name: 'TV da Sala' },
      { id: BED_TV, name: 'TV do Quarto' },
    ],
  },
  {
    module: 'module:pc',
    scopes: ['control', 'screen', 'power'],
    things: [{ id: DESK_PC, name: 'Mesa' }],
  },
  { module: 'module:climate', scopes: ['use'], things: [{ id: UNIT, name: 'Ar da Sala' }] },
];

export const ALL_TVS = { module: 'module:tv', itemId: null, scopes: TV_SCOPES };
export const ALL_AIR = { module: 'module:climate', itemId: null, scopes: ['use'] };
export const THE_LIST = { module: 'module:shopping', itemId: null, scopes: ['use'] };

export function member(userId: string, displayName: string, more: Partial<Member> = {}): Member {
  return {
    userId,
    displayName,
    isOwner: false,
    joinedAt: '2026-12-20T12:00:00Z',
    kind: 'family',
    until: null,
    length: null,
    paused: false,
    shares: [],
    ...more,
  };
}

export function household(people: Member[], shares = [ALL_TVS, ALL_AIR, THE_LIST]): Household {
  return {
    id: 'own',
    name: 'Família de Ana',
    role: 'owner',
    members: [member(ME, 'Ana', { isOwner: true }), ...people],
    shares,
  };
}

/** The server of the tests: what each route answers, and every request that arrived. */
export class FakeServer {
  own: Household | null = null;
  others: Household[] = [];
  things = THINGS;
  /** The confirmation is in force; without it, giving more is refused. */
  confirmed = true;
  /** Milliseconds before each answer. */
  wait = 0;
  readonly requests: { method: string; path: string; query: string; body: unknown }[] = [];
  /** What a route answers instead, by `METHOD path`: a status, a body, or one of them for each query. */
  readonly answers = new Map<string, unknown>();

  writes(): string[] {
    return this.requests
      .filter(({ method }) => method !== 'GET')
      .map((r) => `${r.method} ${r.path}`);
  }

  body(route: string): unknown {
    return this.requests.filter((r) => `${r.method} ${r.path}` === route).at(-1)?.body;
  }

  handle(request: HttpRequest<unknown>): Observable<HttpResponse<unknown>> {
    const path = request.url.replace('/api/v1/', '').replace('identity/household', 'family');
    const { method, body } = request;
    const query = request.params.toString();
    this.requests.push({ method, path, query, body });
    let answer = this.answer(`${method} ${path}`, path, body);
    if (typeof answer === 'function') answer = (answer as (query: string) => unknown)(query);
    if (typeof answer !== 'number') {
      const response = new HttpResponse({ status: 200, body: structuredClone(answer) });
      return this.wait ? of(response).pipe(delay(this.wait)) : of(response);
    }
    const action = path.endsWith('/invites') ? 'household-invite' : 'household-manage';
    const error =
      answer === 403
        ? method === 'GET'
          ? { type: 'x/forbidden' }
          : { type: 'x/step-up-required', code: 'step_up_required', action: `identity.${action}` }
        : answer === 409
          ? { type: path.endsWith('/invites') ? 'x/too-many-invites' : 'x/household-extend-limit' }
          : null;
    return throwError(() => new HttpErrorResponse({ status: answer, error, url: request.url }));
  }

  private answer(route: string, path: string, body: unknown): unknown {
    if (this.answers.has(route)) return this.answers.get(route);
    const sent = body as { name?: string; shares?: Household['shares'] } | null;
    if (route === 'GET family') return { own: this.own, others: this.others };
    if (route === 'GET family/things') return this.things;
    if (route === 'POST family') {
      return (this.own = { ...household([], []), name: sent?.name ?? '' });
    }
    if (route.startsWith('GET ')) return 404;
    if (!this.confirmed && /\/(shares|invites|resume)$/.test(path)) return 403;
    if (route === 'PUT family/shares') return (this.own = { ...this.own!, shares: sent!.shares! });
    if (route === 'POST family/invites') {
      return { id: 'i1', token: 's'.repeat(43), expiresAt: '2026-12-30T12:00:00Z' };
    }
    return path.startsWith('family/members/') ? this.own : null;
  }
}

@Component({ template: '' })
class Blank {}

/** The routes of the identity: the confirmation with the password and the accounts. A test puts a spy in it. */
export const stepUp = {
  guests: (): Promise<readonly GuestSummary[]> => Promise.resolve([]),
  guestInvites: (): Promise<readonly GuestInviteSummary[]> => Promise.resolve([]),
  revokeGuestInvite: (token: string, id: string): Promise<unknown> =>
    Promise.resolve({ token, id }),
  stepUpWithPassword: (token: string, action: string): Promise<unknown> =>
    Promise.resolve({ token, action }),
};

export interface Screen {
  readonly el: HTMLElement;
  readonly fixture: ComponentFixture<unknown>;
}

/**
 * Opens an address of the family with the server and the account of a guest, who confirms with the password. `account` says
 * what is different in it: the role, or what it administers.
 */
export async function open(
  server: FakeServer,
  url = '/familia',
  permissions: string[] = [],
  account: { role?: AccountRole; manages?: string[] } = {},
) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'familia', children: FAMILY_ROUTES },
        { path: '**', component: Blank },
      ]),
      provideHttpClient(),
      { provide: HttpBackend, useValue: server },
      { provide: AuthApi, useValue: stepUp },
      {
        provide: AuthService,
        useValue: { authorized: (call: (token: string) => Promise<unknown>) => call('t') },
      },
    ],
  });
  const session = TestBed.inject(SessionState);
  session.setToken('t', 600);
  session.setUser({
    id: ME,
    email: 'ana@exemplo.com',
    displayName: 'Ana',
    role: 'guest',
    displayNameConfirmed: true,
    permissions,
    ...account,
  });
  const harness = await RouterTestingHarness.create();
  await harness.navigateByUrl(url);
  await settle(harness.fixture);
  return { el: harness.fixture.nativeElement as HTMLElement, fixture: harness.fixture };
}

export async function settle(fixture: ComponentFixture<unknown>): Promise<void> {
  for (let i = 0; i < 4; i++) {
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
  }
  fixture.detectChanges();
}

export const words = (el: Element | null | undefined) =>
  el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

export function button(el: HTMLElement, name: string): HTMLButtonElement {
  const found = [...el.querySelectorAll<HTMLButtonElement>('button, a')].find(
    (item) => words(item) === name || item.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`"${name}" is not on the screen: ${words(el)}`);
  return found;
}

export async function tap(screen: Screen, name: string): Promise<void> {
  button(screen.el, name).click();
  await settle(screen.fixture);
}

/** The switches of the screen: the label and whether it is on. */
export function switches(el: HTMLElement): Record<string, boolean> {
  const all = [...el.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
  return Object.fromEntries(
    all.map((input) => [
      words(input.closest('label')?.querySelector('.ui-row-title')),
      input.checked,
    ]),
  );
}

export async function flip(screen: Screen, name: string): Promise<void> {
  const input = [...screen.el.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find(
    (item) => words(item.closest('label')?.querySelector('.ui-row-title')) === name,
  );
  if (!input) throw new Error(`no switch "${name}": ${JSON.stringify(switches(screen.el))}`);
  input.click();
  await settle(screen.fixture);
}

export async function choose(screen: Screen, selector: string, value: string): Promise<void> {
  const field = screen.el.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
  field.value = value;
  field.dispatchEvent(new Event('change'));
  await settle(screen.fixture);
}

export async function type(screen: Screen, selector: string, value: string): Promise<void> {
  const field = screen.el.querySelector<HTMLInputElement>(selector)!;
  field.value = value;
  field.dispatchEvent(new Event('input'));
  await settle(screen.fixture);
}

export const url = () => TestBed.inject(Router).url;

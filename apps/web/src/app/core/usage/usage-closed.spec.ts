import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AppShell } from '../layout/app-shell';
import { SessionState } from '../session/session-state';
import { HttpErrorResponse } from '@angular/common/http';
import { UsageTime } from './usage-time';
import { opensAtText } from './usage-closed';

@Component({ template: '<p class="remote" i18n>controle</p>' })
class Remote {}
@Component({ template: '<p class="home" i18n>início</p>' })
class Home {}

const refusal = (module: string, opensAt: string | null, code = 'usage_minutes_ended') =>
  new HttpErrorResponse({
    status: 403,
    error: { type: 'https://uniover.app/problems/usage-time', module, opensAt, code },
  });

describe('the screen of a module whose time is over', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: '',
            component: AppShell,
            children: [
              { path: '', pathMatch: 'full', component: Home },
              { path: 'tv', component: Remote },
              { path: 'pc', component: Remote },
            ],
          },
        ]),
      ],
    });
    vi.spyOn(UsageTime.prototype, 'check').mockResolvedValue();
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    session.setUser({
      id: '2',
      email: 'a@b.c',
      displayName: 'A',
      role: 'guest',
      permissions: ['module:tv', 'module:pc', 'module:training'],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const settle = async (harness: RouterTestingHarness) => {
    await vi.dynamicImportSettled();
    await harness.fixture.whenStable();
    harness.detectChanges();
  };

  it('takes the place of the module, offers what is still open, and gives the module back', async () => {
    const harness = await RouterTestingHarness.create('/tv');
    const el = harness.fixture.nativeElement as HTMLElement;
    const usage = TestBed.inject(UsageTime);
    expect(el.querySelector('.remote')).not.toBeNull();

    usage.note(refusal('module:tv', null));
    await vi.waitFor(async () => {
      await settle(harness);
      expect(el.querySelector('app-usage-closed h1')?.textContent).toContain(
        'O tempo da TV acabou por hoje',
      );
    });
    expect(el.querySelector('.remote')).toBeNull();
    const links = Array.from(el.querySelectorAll('app-usage-closed a')).map((a) =>
      a.getAttribute('href'),
    );
    expect(links).toContain('/treino');
    expect(links).toContain('/');
    expect(links).not.toContain('/videos');
    expect(links).not.toContain('/tv');

    await harness.navigateByUrl('/');
    await settle(harness);
    expect(el.querySelector('app-usage-closed')).toBeNull();
    expect(el.querySelector('.home')).not.toBeNull();

    await harness.navigateByUrl('/tv');
    await settle(harness);
    expect(el.querySelector('app-usage-closed')).not.toBeNull();
    (usage as unknown as { closedModules: { set(v: object): void } }).closedModules.set({});
    await settle(harness);
    expect(el.querySelector('app-usage-closed')).toBeNull();
    expect(el.querySelector('.remote')).not.toBeNull();
  });

  it('says it is outside the hours, and the hour it opens again', async () => {
    const opensAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const harness = await RouterTestingHarness.create('/pc');
    TestBed.inject(UsageTime).note(refusal('module:pc', opensAt, 'usage_outside_hours'));
    const el = harness.fixture.nativeElement as HTMLElement;
    await vi.waitFor(async () => {
      await settle(harness);
      expect(el.querySelector('app-usage-closed h1')?.textContent).toContain(
        'O PC está fora do horário',
      );
    });
    expect(el.textContent).toContain(opensAtText(opensAt, new Date()));
  });

  it('tells the day of the opening the way a person would', () => {
    const now = new Date(2026, 11, 7, 22, 0);
    expect(opensAtText(new Date(2026, 11, 7, 23, 30).toISOString(), now)).toBe(
      'Abre de novo hoje às 23:30.',
    );
    expect(opensAtText(new Date(2026, 11, 8, 8, 0).toISOString(), now)).toBe(
      'Abre de novo amanhã às 08:00.',
    );
    expect(opensAtText(new Date(2026, 11, 12, 8, 0).toISOString(), now)).toBe(
      'Abre de novo sábado às 08:00.',
    );
    expect(opensAtText(null, now)).toBe('Fale com quem administra a sua conta.');
  });
});

import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AUTH_CONFIG } from '../auth/auth.service';
import { ResumeGrace } from '../connectivity/resume-grace';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { SessionNotice } from './session-notice';
import { SessionNoticeState } from './session-notice-state';
import { SessionState } from './session-state';

/** A page that draws its own notice line. */
@Component({ template: '' })
class OwnLinePage {
  constructor() {
    inject(SessionNoticeState).host();
  }
}

describe('SessionNotice', () => {
  // A dica da conta fica no armazenamento, dividido entre os arquivos do mesmo trabalhador: cada caso começa sem ela.
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  async function render() {
    const fixture = TestBed.createComponent(SessionNotice);
    await fixture.whenStable();
    return fixture;
  }

  it('is silent while the session is confirmed', async () => {
    TestBed.inject(SessionState).setToken('t', 600);
    const fixture = await render();
    expect((fixture.nativeElement as HTMLElement).querySelector('.notice')).toBeNull();
  });

  it('announces a session waiting for confirmation, in a status region, and clears when confirmed', async () => {
    const session = TestBed.inject(SessionState);
    session.setPending();
    const fixture = await render();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[role="status"] .notice')?.textContent).toBe(
      'Sem resposta do servidor. O app tenta de novo sozinho.',
    );
    expect(el.querySelector('.ui-collapse > .ui-collapse-inner > .notice')).not.toBeNull();

    session.setToken('t', 600);
    fixture.detectChanges();
    expect(el.querySelector('.notice')).toBeNull();
  });

  it('stays out while a page that draws its own line is open, and comes back when the last one leaves', async () => {
    TestBed.inject(SessionState).setPending();
    const fixture = await render();
    const shown = () => {
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).querySelector('.notice') !== null;
    };
    expect(shown()).toBe(true);
    const page = TestBed.createComponent(OwnLinePage);
    const next = TestBed.createComponent(OwnLinePage);
    expect(shown()).toBe(false);
    expect(TestBed.inject(SessionNoticeState).due()).toBe(true);
    page.destroy();
    expect(shown()).toBe(false);
    next.destroy();
    expect(shown()).toBe(true);
  });

  describe('right after coming back to the app', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    // Com temporizador falso `whenStable` nunca volta: cria e desenha à mão.
    const create = () => {
      const fixture = TestBed.createComponent(SessionNotice);
      fixture.detectChanges();
      return fixture;
    };

    const notice = (fixture: { nativeElement: unknown }) =>
      (fixture.nativeElement as HTMLElement).querySelector('.notice');

    it('does not show the banner while the grace period lasts, and keeps waiting for the quick retry', async () => {
      const session = TestBed.inject(SessionState);
      const grace = TestBed.inject(ResumeGrace);
      const fixture = create();
      grace.begin();
      session.setPending();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();

      // Passou a carência, mas a repetição rápida da renovação ainda não saiu: segue calada.
      await vi.advanceTimersByTimeAsync(5_000);
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();
    });

    it('shows the banner if the session is still pending after the quick retry should have happened', async () => {
      const session = TestBed.inject(SessionState);
      const grace = TestBed.inject(ResumeGrace);
      const fixture = create();
      grace.begin();
      session.setPending();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(TestBed.inject(AUTH_CONFIG).lostResponseRetryMs + 2_000);
      fixture.detectChanges();
      expect(notice(fixture)?.textContent).toContain('Sem resposta do servidor');
    });

    it('never shows the banner when the renewal works during the wait', async () => {
      const session = TestBed.inject(SessionState);
      const grace = TestBed.inject(ResumeGrace);
      const fixture = create();
      grace.begin();
      session.setPending();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5_000);
      session.setToken('t', 600);
      await vi.advanceTimersByTimeAsync(10_000);
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();
    });

    it('a pending session outside the grace period, with no known account, shows at once', async () => {
      const session = TestBed.inject(SessionState);
      session.setPending();
      const fixture = create();
      fixture.detectChanges();
      expect(notice(fixture)?.textContent).toContain('Sem resposta do servidor');
    });
  });

  describe('while the page opens on a device that knows an account', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      localStorage.setItem('uniover.account-id', 'conta-1');
    });
    afterEach(() => vi.useRealTimers());

    const create = () => {
      const fixture = TestBed.createComponent(SessionNotice);
      fixture.detectChanges();
      return fixture;
    };

    const notice = (fixture: { nativeElement: unknown }) =>
      (fixture.nativeElement as HTMLElement).querySelector('.notice');

    it('holds the notice for the quiet time, then shows it', async () => {
      const session = TestBed.inject(SessionState);
      const fixture = create();
      session.setPending();
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();
      expect(session.status()).toBe('pending');

      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS - 1);
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();

      await vi.advanceTimersByTimeAsync(1);
      fixture.detectChanges();
      expect(notice(fixture)?.textContent).toContain('Sem resposta do servidor');
    });

    it('never shows the notice when the session is confirmed within the quiet time', async () => {
      const session = TestBed.inject(SessionState);
      const fixture = create();
      session.setPending();
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS - 1);
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();
      session.setToken('t', 600);
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS);
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();
    });

    it('does not hold again a session that was confirmed in this page and was lost later', () => {
      const session = TestBed.inject(SessionState);
      const fixture = create();
      session.setToken('t', 0);
      fixture.detectChanges();
      session.setPending();
      fixture.detectChanges();
      expect(notice(fixture)?.textContent).toContain('Sem resposta do servidor');
    });

    it('stops holding when the account is no longer known', () => {
      const session = TestBed.inject(SessionState);
      const fixture = create();
      session.setPending();
      fixture.detectChanges();
      expect(notice(fixture)).toBeNull();

      // A recusa esquece a conta; o que vier depois já não é uma abertura à espera de resposta.
      session.clear('anonymous');
      fixture.detectChanges();
      session.setPending();
      fixture.detectChanges();
      expect(notice(fixture)?.textContent).toContain('Sem resposta do servidor');
    });
  });
});

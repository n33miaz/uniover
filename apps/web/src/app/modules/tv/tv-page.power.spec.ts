import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, HOT, createFakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage with the TV off or changing', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const remote = () => root.querySelector<HTMLElement>('.tv')!;
  const power = () => root.querySelector<HTMLButtonElement>('.power')!;
  const label = () => root.querySelector('.tv-notice.shown .label')?.textContent?.trim() ?? null;
  const gray = () => remote().classList.contains('tv-gray');
  const turnOffTv = () => {
    store.status.set('tv-off');
    store.linkState.set('tv_off');
    store.state.set({ ...HOT, power: 'off', link: 'tv_off' });
    store.disabledReason.set('A TV está desligada ou fora da rede.');
  };

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    store.tvs.set([makeTv('tv1')]);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: { hasPcPairingHistory: vi.fn().mockResolvedValue(true) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'tv-power-user',
      email: 'tv@example.com',
      displayName: 'TV',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  });

  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('a TV that is off grays the remote, rings the power button and is never called a PC', async () => {
    expect(gray()).toBe(false);
    turnOffTv();
    await render();
    expect(gray()).toBe(true);
    expect(remote().style.getPropertyValue('--tv-gray-dim')).toBe('0.55');
    expect(power().classList.contains('ringed')).toBe(true);
    expect(power().disabled).toBe(false);
    expect(label()).toBe('TV desligada');
    expect(root.querySelector('.tv-notice')!.textContent).not.toMatch(/PC|computador/i);
    expect(root.querySelector<HTMLButtonElement>('button[aria-label="Mudo"]')!.disabled).toBe(
      false,
    );
  });

  it('a TV in standby is gray too', async () => {
    store.state.set({ ...HOT, power: 'off', link: 'tv_standby' });
    store.linkState.set('tv_standby');
    await render();
    expect(gray()).toBe(true);
  });

  it('a TV that did not confirm it turned on is gray, offers to turn on and is never called off', async () => {
    store.state.set({ ...HOT, power: 'unknown' });
    await render();
    expect(gray()).toBe(false);
    store.unconfirmed.set(true);
    await render();
    expect(gray()).toBe(true);
    expect(label()).toBe('Sem Confirmação');
    expect(root.querySelector('.tv-notice')!.textContent).not.toMatch(/desligada/i);
    expect(power().classList.contains('ringed')).toBe(true);
    expect(power().getAttribute('aria-label')).toBe('Ligar a TV');
    expect(root.querySelector('app-status-indicator .trigger')!.getAttribute('aria-label')).toBe(
      'Estado do controle: Sem Confirmação',
    );
    expect(root.querySelector<HTMLButtonElement>('button[aria-label="Mudo"]')!.disabled).toBe(
      false,
    );
  });

  it('never adds its gray to the one of a PC that is off', async () => {
    turnOffTv();
    store.pcOff.set(true);
    await render();
    expect(gray()).toBe(false);
  });

  it('while turning on, the power button spins and takes no tap', async () => {
    turnOffTv();
    store.expectedPower.set('on');
    await render();
    expect(gray()).toBe(true);
    expect(label()).toBeNull();
    expect(root.querySelectorAll('.ui-spinner')).toHaveLength(1);
    expect(power().querySelector('.ui-spinner')).not.toBeNull();
    expect(power().getAttribute('aria-label')).toBe('Ligando a TV');
    expect(power().getAttribute('aria-disabled')).toBe('true');
    power().click();
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
    store.expectedPower.set(null);
    await render();
    power().click();
    await render();
    expect(root.querySelector('app-power-sheet')).not.toBeNull();
  });

  it('while turning off, the remote is gray although the TV still says it is on', async () => {
    store.expectedPower.set('off');
    await render();
    expect(gray()).toBe(true);
    expect(label()).toBeNull();
    expect(root.querySelectorAll('.ui-spinner')).toHaveLength(1);
    expect(power().querySelector('.ui-spinner')).not.toBeNull();
    expect(power().getAttribute('aria-label')).toBe('Desligando a TV');
    expect(power().getAttribute('aria-disabled')).toBe('true');
    const spoken = [...root.querySelectorAll('p.ui-visually-hidden[role="status"]')];
    expect(spoken.map((line) => line.textContent)).toContain('Desligando a TV');
    power().click();
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
  });

  it('the spinning power button is not dimmed when no command can leave', async () => {
    store.canSend.set(false);
    store.canTurnOn.set(false);
    await render();
    expect(power().disabled).toBe(true);
    store.expectedPower.set('on');
    await render();
    expect(power().disabled).toBe(false);
  });

  it('a failure to turn off is told by the notice of the page, and the button stops', async () => {
    store.powerOff.mockImplementationOnce(async () => {
      store.expectedPower.set(null);
      store.notice.set({ kind: 'error', text: 'A TV não respondeu a tempo.' });
      return null;
    });
    power().click();
    await render();
    root.querySelector<HTMLButtonElement>('app-power-sheet button.now')!.click();
    await render();
    expect(root.querySelector('app-power-sheet')).toBeNull();
    expect(root.querySelector('.tv-notice.shown')!.textContent).toContain(
      'A TV não respondeu a tempo.',
    );
    expect(root.querySelector('.ui-spinner')).toBeNull();
  });

  it('who may only turn on a TV without Sleep Mode sees the wait on the power button too', async () => {
    store.tvs.set([makeTv('tv1', { kind: 'samsung' })]);
    TestBed.inject(SessionState).setUser({
      id: 'tv-power-guest',
      email: 'guest@example.com',
      displayName: 'Guest',
      role: 'guest',
      permissions: ['module:tv', 'tv:control'],
    });
    turnOffTv();
    await render();
    expect(power()).toBeNull();
    store.expectedPower.set('on');
    await render();
    expect(power().querySelector('.ui-spinner')).not.toBeNull();
    expect(power().getAttribute('aria-label')).toBe('Ligando a TV');
  });
});

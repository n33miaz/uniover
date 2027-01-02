import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { MockInstance } from 'vitest';
import { SessionState } from '../../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../../core/tv-permission/tv-permission.service';
import { TvPromptLease } from '../../../../core/tv-permission/tv-prompt-lease';
import { TvPage } from '../../tv-page';
import { type FakeTvStore, createFakeTvStore, makeTv } from '../../tv-test-kit';
import { TvAddApi } from '../tv-add-api';
import { TvApi } from '../tv-api';
import { TvPrefs } from '../tv-prefs';
import { TvStore } from '../tv-store';

/** A TV that only a phone paired, opened where no phone reaches it: a PC of the account may be a second way. */
describe('a TV without a PC, by a PC that is on', () => {
  const PC = { slug: 'pc-sala', name: 'PC da sala', online: true };
  const FOUND = { id: '0123456789abcdef', kind: 'samsung', name: 'Samsung', controlled: false };
  let store: FakeTvStore;
  let ask: MockInstance<TvPermissionService['ask']>;
  let api: Record<'pcs' | 'reachablePcs' | 'scan' | 'select' | 'create', ReturnType<typeof vi.fn>>;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const show = async (status: 'app-only' | 'app-unpaired' | 'hot') => {
    TestBed.inject(SessionState).setUser({
      id: 'by-pc-user',
      email: 'tv@example.com',
      displayName: 'TV',
      role: 'owner',
    });
    store.tvs.set([makeTv('sala', { appOnly: true, agentSlug: null, kind: 'samsung' })]);
    store.selectTv('sala');
    store.status.set(status);
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  };
  const button = (text: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) =>
      item.textContent?.includes(text),
    );
  /** Waits for the page to hear from the PC, then opens the flow to say which TV it is. */
  const search = async () => {
    await vi.waitFor(async () => {
      await render();
      expect(offer()).toBeDefined();
    });
    offer()!.click();
    await vi.waitFor(async () => {
      await render();
      expect(card()).not.toBeNull();
    });
  };
  const card = () => root.querySelector<HTMLButtonElement>('app-tv-add-flow .card');
  const offer = () => button('Escolher a TV');

  beforeEach(() => {
    localStorage.clear();
    store = createFakeTvStore();
    api = {
      pcs: vi.fn().mockResolvedValue([PC]),
      reachablePcs: vi.fn().mockResolvedValue([PC]),
      scan: vi.fn().mockResolvedValue({ status: 'ok', items: [FOUND] }),
      select: vi.fn().mockResolvedValue('ok'),
      create: vi.fn().mockResolvedValue({ id: 'nova' }),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: { hasPcPairingHistory: vi.fn().mockResolvedValue(true) } },
        { provide: TvAddApi, useValue: api },
        {
          provide: TvPromptLease,
          useValue: { hold: async () => ({ lost: () => false, release: () => undefined }) },
        },
        { provide: WAIT_FOR_PAINT, useValue: async () => undefined },
      ],
    });
    const permission = TestBed.inject(TvPermissionService);
    ask = vi.spyOn(permission, 'ask').mockResolvedValue('asked');
    vi.spyOn(permission, 'waitForGrant').mockReturnValue(new Promise(() => undefined));
  });

  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('asks the PC that is on by itself, and changes nothing on it', async () => {
    await show('app-only');
    await vi.waitFor(async () => {
      await render();
      expect(root.textContent).toContain('vê uma TV deste tipo');
    });
    expect(api.scan).toHaveBeenCalledExactlyOnceWith(PC.slug);
    expect(api.select).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('shows the TVs of the network of that PC, from one button', async () => {
    await show('app-only');
    await search();
    expect(api.scan).toHaveBeenCalledWith(PC.slug);
    expect(card()?.textContent).toContain('Samsung');
    // Nothing changes on the PC until the person picks the TV.
    expect(api.select).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });

  it('pairs a Samsung by that PC, and says to accept it on the TV', async () => {
    // The search of the page and the one of the flow see it free; after the choice the PC controls it.
    api.scan
      .mockResolvedValueOnce({ status: 'ok', items: [FOUND] })
      .mockResolvedValueOnce({ status: 'ok', items: [FOUND] })
      .mockResolvedValue({ status: 'ok', items: [{ ...FOUND, controlled: true }] });
    await show('app-only');
    await search();
    card()!.click();
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith('nova'), { timeout: 4000 });
    await render();
    expect(api.select).toHaveBeenCalledExactlyOnceWith(PC.slug, FOUND.id);
    expect(api.create).toHaveBeenCalledExactlyOnceWith(PC.slug, 'Samsung');
    expect(root.querySelector('app-tv-add-flow .step-title')?.textContent).toContain(
      'Aceite na TV',
    );
  });

  it('leaves the pairing of this phone as the only offer where the app can do it', async () => {
    await show('app-unpaired');
    expect(button('Parear este celular')).toBeDefined();
    expect(offer()).toBeUndefined();
  });

  it('offers nothing while the phone controls the TV', async () => {
    await show('hot');
    expect(offer()).toBeUndefined();
  });
});

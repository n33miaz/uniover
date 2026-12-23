import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SLOW_COMMAND_CONFIG, SlowCommandWatch } from '../../core/connectivity/slow-command';
import { SessionState } from '../../core/session/session-state';
import { TvAdbPermission } from '../../modules/tv/data/tv-adb-permission';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, HOT, createFakeTvStore, makeTv } from './tv-test-kit';

/** Every place of the TV screen that draws a notice, by the name the tests give it. */
const DRAWN: Readonly<Record<string, string>> = {
  sheet: 'app-tv-adb-permission .sheet:not(.notice-leave)',
  wait: 'app-tv-adb-permission .notice:not(.done, .notice-leave)',
  done: 'app-tv-adb-permission .notice.done:not(.notice-leave)',
  wake: 'app-tv-wake-notice .notice:not(.notice-leave)',
  pairing: 'app-tv-pairing-notice',
  otherTv: '.other-tv',
  strip: 'app-tv-status-strip',
  reason: '.reason-row:not(.other-tv)',
  toast: 'app-tv-toast .toast:not(.toast-leave)',
  slow: 'app-slow-command-notice .slow:not(.slow-leave)',
  panel: 'app-tv-panel .notice',
};

interface Source {
  readonly name: string;
  /** What draws it. */
  readonly drawn: keyof typeof DRAWN;
  /** Sources of the same group never happen together (they are states of one thing). */
  readonly groups: readonly string[];
  readonly raise: () => void;
}

describe('TV screen: one notice at a time', () => {
  let store: FakeTvStore;
  let permission: TvAdbPermission;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const shown = () =>
    Object.entries(DRAWN)
      .filter(([, selector]) => root.querySelector(selector))
      .map(([name]) => name);

  const status = (value: 'pc-off' | 'offline' | 'tv-waking' | 'unresponsive' | 'not-paired') => {
    store.status.set(value);
    store.pcOff.set(value === 'pc-off');
    store.canSend.set(value !== 'pc-off' && value !== 'offline');
  };

  /** Highest priority first: what asks for an action, then an error, then progress, then information. */
  const SOURCES: readonly Source[] = [
    {
      name: 'the permission sheet',
      drawn: 'sheet',
      groups: ['adb-ask'],
      raise: () => permission.sheetOpen.set(true),
    },
    {
      name: 'the accept-on-the-TV notice',
      drawn: 'wait',
      groups: ['adb-ask', 'adb-note'],
      raise: () => permission.waiting.set(true),
    },
    {
      name: 'the pairing notice',
      drawn: 'pairing',
      groups: ['status', 'other'],
      raise: () => status('not-paired'),
    },
    {
      name: 'the other TV offer',
      drawn: 'otherTv',
      groups: ['other'],
      raise: () => {
        const other = makeTv('tv2');
        store.tvs.set([makeTv('tv1'), other]);
        store.otherTv.set(other);
      },
    },
    {
      name: 'the PC off strip',
      drawn: 'strip',
      groups: ['status', 'wake-hidden'],
      raise: () => status('pc-off'),
    },
    {
      name: 'the reason row with a retry',
      drawn: 'reason',
      groups: ['status'],
      raise: () => {
        status('unresponsive');
        store.disabledReason.set('No answer.');
      },
    },
    {
      name: 'the wake notice',
      drawn: 'wake',
      groups: ['wake-hidden'],
      raise: () => store.state.set({ ...HOT, wakeHints: ['replug'] }),
    },
    {
      name: 'an error toast',
      drawn: 'toast',
      groups: ['toast'],
      raise: () => store.notice.set({ kind: 'error', text: 'Failed.' }),
    },
    {
      name: 'the offline strip',
      drawn: 'strip',
      groups: ['status', 'other'],
      raise: () => status('offline'),
    },
    {
      name: 'the slow command notice',
      drawn: 'slow',
      groups: [],
      raise: () => void TestBed.inject(SlowCommandWatch).begin('tv'),
    },
    {
      name: 'the TV starting strip',
      drawn: 'strip',
      groups: ['status', 'other'],
      raise: () => status('tv-waking'),
    },
    {
      name: 'a success toast',
      drawn: 'toast',
      groups: ['toast'],
      raise: () => store.notice.set({ kind: 'info', text: 'Sent.' }),
    },
    {
      name: 'the permission done notice',
      drawn: 'done',
      groups: ['adb-note'],
      raise: () => permission.done.set(true),
    },
  ];

  const PAIRS = SOURCES.flatMap((first, at) =>
    SOURCES.slice(at + 1)
      .filter((second) => !first.groups.some((group) => second.groups.includes(group)))
      .map((second) => [first.name, second.name, first, second] as const),
  );

  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await render();
  };

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: { hasPcPairingHistory: vi.fn().mockResolvedValue(false) } },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
        {
          provide: SLOW_COMMAND_CONFIG,
          useValue: {
            thresholdMs: { tv: 0, pc: 0, training: 0 },
            longThresholdMs: { tv: 0, pc: 0, training: 0 },
          },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'tv-notice-user',
      email: 'tv@example.com',
      displayName: 'TV',
    });
    permission = TestBed.inject(TvAdbPermission);
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  it.each(SOURCES.map((source) => [source.name, source] as const))(
    'shows %s when it is alone',
    async (_name, source) => {
      source.raise();
      await settle();
      expect(shown()).toEqual([source.drawn]);
    },
  );

  it.each(PAIRS)('with %s and %s, shows only the first', async (_a, _b, first, second) => {
    second.raise();
    await settle();
    first.raise();
    await settle();
    expect(shown()).toEqual([first.drawn]);
  });

  it('brings back what was waiting once the one in front is over', async () => {
    status('tv-waking');
    store.notice.set({ kind: 'error', text: 'Failed.' });
    await settle();
    expect(shown()).toEqual(['toast']);
    store.notice.set(null);
    await settle();
    expect(shown()).toEqual(['strip']);
  });

  it('shows only the notice of an open panel, which covers the rest of the screen', async () => {
    status('unresponsive');
    store.disabledReason.set('No answer.');
    await settle();
    root.querySelector<HTMLButtonElement>('button[aria-label="Teclado"]')!.click();
    await settle();
    store.notice.set({ kind: 'error', text: 'Failed.' });
    await settle();
    expect(shown()).toEqual(['panel']);
  });
});

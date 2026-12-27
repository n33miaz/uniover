import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcApi } from './pc-api';
import { CANCELLED } from './pc-failure';
import { DOWN_TIMEOUT_MS, PcStoreButton, type PcStoreButtonHost } from './pc-store-button';
import { AccountChanged, UP_RETRY_BACKOFF_MS } from './pc-store-held-keys';

describe('PcStoreButton', () => {
  let scope: string;
  let sent: string[];
  let answers: ((action: string) => Promise<void>)[];
  let released: number;
  let tail: Promise<unknown>;

  const create = (): PcStoreButton => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PcApi,
          useValue: {
            click: (_button: string, action: string) => {
              sent.push(action);
              return answers.shift()?.(action) ?? Promise.resolve();
            },
          },
        },
        { provide: PcChoice, useValue: { scope: () => scope } },
      ],
    });
    const host: PcStoreButtonHost = {
      queue: <T>(task: () => Promise<T>) => {
        const run = tail.then(task, task);
        tail = run.catch(() => undefined);
        return run;
      },
      assertAccount: (owner) => {
        if (owner !== scope) throw new AccountChanged();
      },
      lateRelease: () => () => released++,
    };
    return TestBed.runInInjectionContext(() => new PcStoreButton(host));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    scope = 'ana';
    sent = [];
    answers = [];
    released = 0;
    tail = Promise.resolve();
  });

  afterEach(() => vi.useRealTimers());

  it('puts the press and the release in the queue of the host', async () => {
    let answer!: () => void;
    answers.push(() => new Promise<void>((resolve) => (answer = resolve)));
    const button = create();

    const down = button.down('ana', () => true);
    const up = button.up('ana');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['DOWN']);

    answer();
    expect(await down).toBe(false);
    await up;
    expect(sent).toEqual(['DOWN', 'UP']);
  });

  it('releases again when a press answers after its deadline', async () => {
    let answer!: () => void;
    answers.push(() => new Promise<void>((resolve) => (answer = resolve)));
    const button = create();

    const down = button.down('ana', () => true);
    await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS);
    expect(await down).toBe(true);

    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(released).toBe(1);
    expect(sent).toEqual(['DOWN', 'UP']);
  });

  it('retries the release and gives up once the account changed', async () => {
    const fail = () => Promise.reject(new Error('down'));
    answers.push(fail);
    const button = create();

    const retried = button.upWithRetry('ana', 2);
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS[0] ?? 0);
    expect(await retried).toBeNull();
    expect(sent).toEqual(['UP', 'UP']);

    scope = 'bia';
    expect(await button.upWithRetry('ana', 2)).toBe(CANCELLED);
    expect(sent).toEqual(['UP', 'UP']);
  });
});

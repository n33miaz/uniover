import { afterEach, beforeEach, vi } from 'vitest';
import { LiveTextOptions, LiveTextSync } from './live-text';
import { TvFailure } from './tv-errors';
import { isValidTvText } from './tv-store';

export const TAIL = 100;
export const MAX_REQUESTS = 40;
export const WINDOW = 10_000;
export const RETRY = [1_000, 2_000, 4_000, 5_000];

interface Deferred {
  readonly text: string;
  readonly at: number;
  resolve(failure?: TvFailure | null): void;
}

export let calls: Deferred[];
export let sync: LiveTextSync;
let ready: boolean;

export const setReady = (value: boolean) => {
  ready = value;
};

export const failure = (
  kind: TvFailure['kind'],
  retryAfterSeconds: number | null = null,
  code?: string,
): TvFailure => ({ kind, message: kind, retryAfterSeconds, help: 'unknown', code });
export const sentTexts = () => calls.map((call) => call.text);
/** Deixa o envio (por padrão o mais recente) terminar. */
export const finish = async (result: TvFailure | null = null, index = calls.length - 1) => {
  calls[index].resolve(result);
  await vi.advanceTimersByTimeAsync(0);
};
export const type = (text: string) => sync.change(text);
export const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Um sender que fica pendurado até o teste mandar terminar. */
export const pending = (): LiveTextOptions['sender'] => ({
  isValid: isValidTvText,
  ready: () => ready,
  send: (text) =>
    new Promise<TvFailure | null>((resolve) => {
      calls.push({ text, at: Date.now(), resolve: (result = null) => resolve(result) });
    }),
});
export const make = (overrides: Partial<LiveTextOptions> = {}) =>
  new LiveTextSync({
    tailMs: TAIL,
    maxRequests: MAX_REQUESTS,
    windowMs: WINDOW,
    retryMs: RETRY,
    sender: pending(),
    ...overrides,
  });

/** Relógio falso e um LiveTextSync novo para cada teste do bloco que chamar. */
export function useLiveTextSync(): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 9, 19, 14, 30));
    calls = [];
    ready = true;
    sync = make();
  });

  afterEach(() => {
    vi.useRealTimers();
  });
}

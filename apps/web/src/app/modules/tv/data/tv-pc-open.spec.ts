import { EnvironmentInjector, createEnvironmentInjector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { type FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { PhoneTvs } from './transport/phone-tvs';
import { PC_BACK_MS, PC_BACK_POLL_MS, TvPcOpen } from './tv-pc-open';
import { type PcOpenAnswer, TvPcApi } from './tv-pc-api';
import { TvStore } from './tv-store';
import type { TvSummary } from './tv-types';

const WITH_PC = { isOwner: true, link: 'ready' } as const;
const WITHOUT = {
  isOwner: true,
  appOnly: true,
  agentSlug: null,
  online: false,
  link: null,
} as const;

/** One PC and the TVs of one account: the list follows the TV the PC has, as the API does. */
class Server {
  on: string;
  /** The list keeps saying this of the TV with the PC: the program of the PC is starting again. */
  pc: Partial<TvSummary> = {};
  readonly asked: string[] = [];

  constructor(
    private readonly ids: readonly string[],
    on: string,
  ) {
    this.on = on;
  }

  list(): TvSummary[] {
    return this.ids.map((id) =>
      makeTv(id, id === this.on ? { ...WITH_PC, ...this.pc } : { ...WITHOUT, away: true }),
    );
  }

  open(id: string): PcOpenAnswer {
    this.asked.push(id);
    this.on = id;
    return { status: 'ok', tvId: id };
  }
}

/** One page of the account, with what it knows of the TVs. */
class Page {
  readonly store: FakeTvStore = createFakeTvStore();
  readonly open = vi.fn<TvPcApi['open']>();
  readonly byPhone = signal<readonly string[]>([]);
  readonly injector: EnvironmentInjector;
  readonly pc: TvPcOpen;

  constructor(read: () => readonly TvSummary[], selected: string) {
    this.store.refreshTvs.mockImplementation(async () => this.store.tvs.set(read()));
    this.injector = createEnvironmentInjector(
      [
        TvPcOpen,
        { provide: TvStore, useValue: this.store },
        { provide: TvPcApi, useValue: { open: this.open } },
        {
          provide: PhoneTvs,
          useValue: {
            asked: signal(true),
            find: (id: string) => (this.byPhone().includes(id) ? {} : null),
          },
        },
      ],
      TestBed.inject(EnvironmentInjector),
    );
    this.pc = this.injector.get(TvPcOpen);
    this.store.tvs.set(read());
    this.store.selectTv(selected);
    this.store.selectTv.mockClear();
    this.injector.runInContext(() => this.pc.start());
  }

  /** What the page does with the TV in use, when it has no PC and no phone reaches it. */
  show(): void {
    TestBed.tick();
    const tv = this.store.selectedTv();
    if (tv?.appOnly) this.pc.arrive(tv);
  }

  async settle(): Promise<void> {
    for (let turn = 0; turn < 4; turn++) {
      this.show();
      await vi.advanceTimersByTimeAsync(0);
    }
  }

  kind = () => this.pc.step()?.status ?? null;
}

describe('TvPcOpen', () => {
  let pages: Page[];
  const page = (read: () => readonly TvSummary[], selected: string) => {
    const one = new Page(read, selected);
    pages.push(one);
    return one;
  };
  const pageOf = (server: Server, selected: string) => {
    const one = page(() => server.list(), selected);
    one.open.mockImplementation(async (id) => server.open(id));
    return one;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    pages = [];
    TestBed.inject(SessionState).setUser({ id: '1', email: 'a@example.com', displayName: 'A' });
  });
  afterEach(() => {
    for (const one of pages) one.injector.destroy();
    vi.useRealTimers();
  });

  it('two pages of one account, each on its TV, never take the PC from each other', async () => {
    const server = new Server(['sala', 'quarto'], 'sala');
    const sala = pageOf(server, 'sala');
    await sala.settle();
    const quarto = pageOf(server, 'quarto');
    await quarto.settle();
    expect(server.asked).toEqual(['quarto']);

    // Each one reads the list again and again: coming back to the tab, a reconnection, the sheet of TVs.
    for (let turn = 0; turn < 5; turn++) {
      for (const one of [sala, quarto]) {
        await one.store.refreshTvs();
        await one.settle();
      }
    }
    expect(server.asked).toEqual(['quarto']);
    expect(sala.kind()).toBe('elsewhere');

    sala.pc.bring();
    await sala.settle();
    for (let turn = 0; turn < 5; turn++) {
      for (const one of [quarto, sala]) {
        await one.store.refreshTvs();
        await one.settle();
      }
    }
    expect(server.asked).toEqual(['quarto', 'sala']);
    expect(quarto.kind()).toBe('elsewhere');
    expect(sala.kind()).toBeNull();
  });

  it('opens again only a TV that the person chooses again', async () => {
    const server = new Server(['sala', 'quarto'], 'sala');
    const one = pageOf(server, 'sala');
    await one.settle();
    one.pc.choose('quarto');
    await one.settle();
    one.pc.choose('sala');
    await one.settle();
    expect(server.asked).toEqual(['quarto', 'sala']);
  });

  it('another TV that takes the place of the one in use is not a choice', async () => {
    let list = [makeTv('sala', WITH_PC), makeTv('quarto', { ...WITHOUT, away: true })];
    const one = page(() => list, 'sala');
    await one.settle();
    list = [list[1]];
    await one.store.refreshTvs();
    await one.settle();
    expect(one.open).not.toHaveBeenCalled();
    expect(one.kind()).toBe('elsewhere');
  });

  it('only the owner of the TV opens it', async () => {
    const one = page(() => [makeTv('sala', { ...WITHOUT, isOwner: false })], 'sala');
    await one.settle();
    expect(one.open).not.toHaveBeenCalled();
    expect(one.kind()).toBe('search');
  });

  it('selects the record of the answer, and waits with no error while the PC comes back', async () => {
    let list = [makeTv('celular', WITHOUT), makeTv('pc', { ...WITH_PC, link: 'pc_offline' })];
    const one = page(() => list, 'celular');
    one.open.mockResolvedValue({ status: 'ok', tvId: 'pc' });
    await one.settle();
    expect(one.store.selectTv).toHaveBeenCalledExactlyOnceWith('pc');
    expect(one.pc.returning()).toBe(true);

    // The program of the PC answers before it has anything to say of the TV.
    list = [list[0], makeTv('pc', { isOwner: true, link: 'tv_unresponsive' })];
    await vi.advanceTimersByTimeAsync(PC_BACK_POLL_MS);
    expect(one.pc.returning()).toBe(true);
    list = [list[0], makeTv('pc', WITH_PC)];
    await vi.advanceTimersByTimeAsync(PC_BACK_POLL_MS);
    expect(one.pc.returning()).toBe(false);
    expect(one.open).toHaveBeenCalledOnce();
  });

  it('a PC that does not come back leaves the page to say how it is', async () => {
    const server = new Server(['sala', 'quarto'], 'quarto');
    server.pc = { online: false, link: 'pc_offline' };
    const one = pageOf(server, 'sala');
    await one.settle();
    expect(one.pc.returning()).toBe(true);
    await vi.advanceTimersByTimeAsync(PC_BACK_MS + PC_BACK_POLL_MS);
    await one.settle();
    expect(one.pc.returning()).toBe(false);
    expect(one.kind()).toBeNull();
    expect(server.asked).toEqual(['sala']);
  });

  it('a late answer does not take the person from the TV chosen meanwhile', async () => {
    let answer: (value: PcOpenAnswer) => void = () => undefined;
    const one = page(() => [makeTv('sala', WITHOUT), makeTv('quarto', WITH_PC)], 'sala');
    one.open.mockReturnValue(new Promise((done) => (answer = done)));
    await one.settle();
    expect(one.kind()).toBe('wait');
    one.pc.choose('quarto');
    answer({ status: 'ok', tvId: 'sala' });
    await one.settle();
    expect(one.store.selectedTv()?.id).toBe('quarto');
    expect(one.kind()).toBeNull();
  });

  describe('a TV of the phone proven to be the one of a PC', () => {
    const list = [makeTv('celular', { ...WITHOUT, sameAs: 'pc' }), makeTv('pc', WITH_PC)];

    it('is used by the PC, which already has it', async () => {
      const one = page(() => list, 'celular');
      await one.settle();
      expect(one.store.selectedTv()?.id).toBe('pc');
      expect(one.open).not.toHaveBeenCalled();
    });

    it('stays with the phone that paired it', async () => {
      const one = page(() => list, 'pc');
      one.byPhone.set(['celular']);
      one.pc.choose('celular');
      TestBed.tick();
      expect(one.store.selectedTv()?.id).toBe('celular');
    });
  });
});

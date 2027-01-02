import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import {
  type FakeTvPlugin,
  createFakeTvPlugin,
  nativeError,
} from '../data/transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from '../data/transport/phone-tvs';
import { TV_LINK_QUESTION, TV_SAME_QUESTION } from '../data/transport/tv-link-question';
import { TvApi } from '../data/tv-api';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { type FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { PairSheet } from './pair-sheet';

describe('PairSheet for a TV the phone has to pair again', () => {
  const api = { layout: vi.fn(), pair: vi.fn(), cancelPair: vi.fn() };
  const lease = vi.fn();
  let paint: () => Promise<void>;
  let plugin: FakeTvPlugin;
  let phones: PhoneTvs;
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PairSheet>>;
  let root: HTMLElement;

  const settle = async () => {
    for (let turn = 0; turn < 30; turn++) await Promise.resolve();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  /** The tap that opens the sheet is the one that starts the search. */
  const open = async () => {
    fixture = TestBed.createComponent(PairSheet);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  };
  const tap = async (name: string) => {
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
    expect(button, name).toBeDefined();
    button!.click();
    await settle();
  };
  const title = () => root.querySelector('#pair-step')?.textContent?.trim();
  const type = async (code: string) => {
    const input = root.querySelector<HTMLInputElement>('input.code')!;
    input.value = code;
    input.dispatchEvent(new Event('input'));
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    vi.clearAllMocks();
    paint = () => Promise.resolve();
    plugin = createFakeTvPlugin();
    plugin.has('velha');
    plugin.install();
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      imports: [PairSheet],
      providers: [
        { provide: TvApi, useValue: api },
        { provide: TvStore, useValue: store },
        { provide: TvPromptLease, useValue: { hold: lease } },
        { provide: WAIT_FOR_PAINT, useValue: () => paint() },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    phones = TestBed.inject(PhoneTvs);
    await phones.start();
    await phones.keep({ id: 'velha', family: 'android', name: 'Sala' }, 'casa');
    TestBed.inject(TvSelection).setTvs([makeTv('casa')]);
    plugin.state('velha', { reachable: false, needsPairing: true });
  });

  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  it('searches, asks for the code and stays the same TV of the account, all by the phone', async () => {
    await open();
    expect(plugin.pairStart).toHaveBeenCalledWith({ id: 'f1', of: 'velha' });
    await type('a3f09c');
    expect(plugin.pairFinish).toHaveBeenCalledWith({ id: 'f1', code: 'A3F09C' });
    expect(title()).toBe('TV Pareada');
    expect(phones.find('casa')?.nativeId).toBe('n1');
    expect(plugin.forget).toHaveBeenCalledWith({ id: 'velha' });
    expect(store.selectTv).toHaveBeenCalledWith('casa');
    expect(api.pair).not.toHaveBeenCalled();
    expect(lease).not.toHaveBeenCalled();
  });

  it('asks which one it is when the phone finds more than one', async () => {
    plugin.discover.mockResolvedValue({
      tvs: [
        { id: 'f1', family: 'android', name: 'Sala' },
        { id: 'f2', family: 'android', name: 'Quarto' },
        { id: 'f3', family: 'roku', name: 'Cozinha' },
      ],
    });
    await open();
    expect(title()).toBe('Qual É a TV?');
    expect(plugin.pairStart).not.toHaveBeenCalled();
    expect(root.querySelectorAll('.cards button')).toHaveLength(2);
    await tap('Quarto');
    expect(plugin.pairStart).toHaveBeenCalledWith({ id: 'f2', of: 'velha' });
  });

  const finds = (...tvs: { id: string; name: string | null }[]) =>
    plugin.discover.mockResolvedValue({ tvs: tvs.map((tv) => ({ family: 'android', ...tv })) });
  /** The record `casa` still has its old pairing, and the app was not told to forget it. */
  const keepsTheOld = () => {
    expect(phones.find('casa')?.nativeId).toBe('velha');
    expect(plugin.forget).not.toHaveBeenCalled();
    expect(store.selectTv).not.toHaveBeenCalled();
  };

  it('with one other TV of the same kind on, no question is asked on it', async () => {
    plugin.pairStart.mockRejectedValue(nativeError('another_tv'));
    await open();
    expect(title()).toBe('É Outra TV da Sua Conta');
    keepsTheOld();
    plugin.pairStart.mockResolvedValue({ method: 'code' });
    await tap('Tentar de Novo');
    expect(title()).toBe('Digite o Código');
  });

  it.each(['Quarto', null])(
    'an older app, one found TV with another name (%s): the list is shown',
    async (name) => {
      finds({ id: 'f1', name });
      await open();
      expect(title()).toBe('Qual É a TV?');
      expect(plugin.pairStart).not.toHaveBeenCalled();
      await tap(name ?? 'Android TV');
      expect(plugin.pairStart).toHaveBeenCalledTimes(1);
    },
  );

  it('a TV the app knows as the one of the record is asked, whatever its name is now', async () => {
    finds({ id: 'velha', name: 'Sala Nova' });
    await open();
    expect(plugin.pairStart).toHaveBeenCalledWith({ id: 'velha', of: 'velha' });
  });

  it.each([
    ['another record', 'quarto'],
    ['a TV only of this phone', null],
  ])(
    'a TV that belongs to another record never replaces this one, and the old token stays: %s',
    async (_, record) => {
      plugin.has('n1');
      await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, record);
      plugin.state('velha', { reachable: false, needsPairing: true });
      const before = phones.linked();
      await open();
      await type('A3F09C');
      expect(title()).toBe('É Outra TV da Sua Conta');
      expect(phones.linked()).toEqual(before);
      keepsTheOld();
    },
  );

  it('a found TV the app knows as another record is not asked', async () => {
    plugin.has('n1');
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, 'quarto');
    plugin.state('velha', { reachable: false, needsPairing: true });
    finds({ id: 'n1', name: 'Sala' });
    await open();
    expect(title()).toBe('É Outra TV da Sua Conta');
    expect(plugin.pairStart).not.toHaveBeenCalled();
    keepsTheOld();
  });

  it('the same TV with a new certificate is paired again', async () => {
    await open();
    await type('A3F09C');
    expect(title()).toBe('TV Pareada');
    expect(phones.linked()).toEqual({ n1: 'casa' });
  });

  /** The TV accepts with no code, and the app knows it by `id`: `velha` only with the saved certificate. */
  const allowedAs = async (id: string) => {
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await open();
    expect(title()).toBe('Aceite na TV');
    expect(root.querySelector<HTMLElement>('app-tv-scene')!.dataset['scene']).toBe('allow');
    plugin.pairing({ id: 'f1', phase: 'done', tv: { id, family: 'android', name: 'Sala' } });
    await settle();
  };

  it('waits for "Allow" on the TV, which the saved certificate proves to be the same', async () => {
    await allowedAs('velha');
    expect(title()).toBe('TV Pareada');
    expect(phones.linked()).toEqual({ velha: 'casa' });
    expect(plugin.forget).not.toHaveBeenCalled();
  });

  it('a TV with the same name and another certificate replaces nothing by itself', async () => {
    await allowedAs('n1');
    expect(phones.linked()).toEqual({ velha: 'casa' });
    keepsTheOld();
    expect(title()).toBe('Foi na Sua TV?');
  });

  it('the person who accepted on the TV confirms its new certificate', async () => {
    await allowedAs('n1');
    await tap('Sim, Aceitei');
    expect(title()).toBe('TV Pareada');
    expect(phones.linked()).toEqual({ n1: 'casa' });
    expect(plugin.forget).toHaveBeenCalledWith({ id: 'velha' });
    expect(plugin.forget).not.toHaveBeenCalledWith({ id: 'n1' });
  });

  it.each(['Não', 'Esc', 'the page'])(
    'without the confirmation (%s) the new pairing is forgotten and the old one stays',
    async (how) => {
      await allowedAs('n1');
      if (how === 'Não') await tap(how);
      else if (how === 'the page') fixture.destroy();
      else root.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
      for (let turn = 0; turn < 30; turn++) await Promise.resolve();
      if (how === 'Não') expect(title()).toBe('Ninguém Aceitou na TV');
      expect(phones.linked()).toEqual({ velha: 'casa' });
      expect(phones.find('casa')?.nativeId).toBe('velha');
      expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
      expect(store.selectTv).not.toHaveBeenCalled();
    },
  );

  it('asks before a TV that shows nothing takes the place of the saved one', async () => {
    plugin.pairStart.mockResolvedValue({ method: 'none' });
    await open();
    plugin.pairing({ id: 'f1', phase: 'done', tv: { id: 'n1', family: 'android', name: 'Sala' } });
    await settle();
    expect(title()).toBe('Foi na Sua TV?');
    keepsTheOld();
  });

  const LATE = { id: 'n1', family: 'android', name: 'Sala' };
  /** The sheet is gone: the old pairing stays, and the one that came late is forgotten by the app. */
  const leftNothing = async () => {
    for (let turn = 0; turn < 30; turn++) await Promise.resolve();
    expect(phones.linked()).toEqual({ velha: 'casa' });
    expect(plugin.forget).toHaveBeenCalledWith({ id: 'n1' });
    expect(plugin.forget).not.toHaveBeenCalledWith({ id: 'velha' });
    expect(store.selectTv).not.toHaveBeenCalled();
  };

  it('a code answered after the person left saves no pairing', async () => {
    let answer!: (value: unknown) => void;
    plugin.pairFinish.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await open();
    await type('A3F09C');
    await tap('Cancelar');
    answer({ tv: LATE });
    await leftNothing();
  });

  it.each(['allow', 'none'])(
    'a TV that accepts (%s) after the person left leaves no pairing',
    async (method) => {
      plugin.pairStart.mockResolvedValue({ method });
      await open();
      fixture.destroy();
      plugin.pairing({ id: 'f1', phase: 'done', tv: LATE });
      await leftNothing();
    },
  );

  it('a TV that accepted before its late start answer leaves no pairing', async () => {
    let started!: (value: unknown) => void;
    plugin.pairStart.mockReturnValue(new Promise((resolve) => (started = resolve)));
    await open();
    plugin.pairing({ id: 'f1', phase: 'done', tv: LATE });
    fixture.destroy();
    started({ method: 'none' });
    await leftNothing();
  });

  it('says nobody accepted, and offers another try', async () => {
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await open();
    plugin.pairing({ id: 'f1', phase: 'failed', error: 'pair_closed' });
    await settle();
    expect(title()).toBe('Ninguém Aceitou na TV');
    await tap('Tentar de Novo');
    expect(plugin.pairStart).toHaveBeenCalledTimes(2);
  });

  it('a refused code needs a new one, and an absent TV is told so', async () => {
    await open();
    plugin.pairFinish.mockRejectedValue(nativeError('wrong_code'));
    await type('A3F09C');
    expect(title()).toBe('Peça Outro Código');
    plugin.discover.mockResolvedValue({ tvs: [] });
    await tap('Mostrar Outro Código');
    expect(title()).toBe('A TV Não Respondeu');
    expect(plugin.pairStart).toHaveBeenCalledTimes(1);
  });

  it('paints what it does before the search, and before the TV shows anything', async () => {
    const seen: string[] = [];
    plugin.discover.mockImplementation(async () => {
      seen.push(`search: ${title()}`);
      return { tvs: [{ id: 'f1', family: 'android', name: 'Sala' }] };
    });
    plugin.pairStart.mockImplementation(async () => {
      seen.push(`start: ${title()}`);
      return { method: 'code' };
    });
    paint = () => Promise.resolve().then(() => fixture.detectChanges());
    await open();
    expect(seen).toEqual(['search: Procurando a TV', 'start: Código na TV']);
  });

  it('closing with the code on the TV gives the pairing up in the app, not in the PC', async () => {
    await open();
    await tap('Cancelar');
    expect(plugin.pairCancel).toHaveBeenCalledWith({ id: 'f1' });
    expect(api.cancelPair).not.toHaveBeenCalled();
  });
});

describe('PairSheet for a TV of the account this phone never paired', () => {
  let plugin: FakeTvPlugin;
  let phones: PhoneTvs;
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<PairSheet>>;
  let root: HTMLElement;

  const settle = async () => {
    for (let turn = 0; turn < 30; turn++) await Promise.resolve();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const open = async () => {
    fixture = TestBed.createComponent(PairSheet);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  };
  const title = () => root.querySelector('#pair-step')?.textContent?.trim();

  beforeEach(async () => {
    localStorage.clear();
    plugin = createFakeTvPlugin();
    plugin.tellsAccount();
    plugin.install();
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      imports: [PairSheet],
      providers: [
        { provide: TvApi, useValue: { layout: vi.fn(), pair: vi.fn(), cancelPair: vi.fn() } },
        { provide: TvStore, useValue: store },
        { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'guest',
    });
    phones = TestBed.inject(PhoneTvs);
    await phones.start();
    TestBed.inject(TvSelection).setTvs([
      makeTv('sala', { appOnly: true, agentSlug: null, online: false, capabilities: [] }),
    ]);
  });

  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  const typeCode = async () => {
    const input = root.querySelector<HTMLInputElement>('input.code')!;
    input.value = 'A3F09C';
    input.dispatchEvent(new Event('input'));
    await settle();
  };

  it('pairs it and links it to that TV, with no second record', async () => {
    await open();
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Parear este celular');
    await typeCode();
    expect(title()).toBe('TV Pareada');
    expect(phones.linkedTo('n1')).toBe('sala');
    expect(phones.deviceTvs()).toEqual([]);
    expect(store.refresh).toHaveBeenCalledTimes(1);
  });

  it('a Samsung is told to be accepted on the TV before the TV asks', async () => {
    TestBed.inject(TvSelection).setTvs([
      makeTv('sala', { appOnly: true, agentSlug: null, kind: 'samsung', capabilities: [] }),
    ]);
    plugin.discover.mockResolvedValue({ tvs: [{ id: 'f1', family: 'samsung', name: 'Sala' }] });
    plugin.pairStart.mockReturnValue(new Promise(() => undefined));
    await open();
    expect(plugin.pairStart).toHaveBeenCalledTimes(1);
    expect(title()).toBe('Aceite na TV');
  });

  it('asks before replacing a saved pairing the phone could not read', async () => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ velha: 'sala' }));
    TestBed.inject(SessionState).setUser({
      id: '2',
      email: '2@example.com',
      displayName: '2',
      role: 'guest',
    });
    expect(phones.linked()).toEqual({});
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'guest',
    });
    expect(phones.linked()).toEqual({ velha: 'sala' });
    expect(phones.find('sala')).toBeNull();
    TestBed.inject(TvSelection).setTvs([
      makeTv('sala', { appOnly: true, agentSlug: null, online: false, capabilities: [] }),
    ]);
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await open();
    plugin.pairing({ id: 'f1', phase: 'done', tv: { id: 'n1', family: 'android', name: 'Sala' } });
    await settle();
    expect(title()).toBe('Foi na Sua TV?');
    expect(phones.linked()).toEqual({ velha: 'sala' });
    expect(plugin.forget).not.toHaveBeenCalled();
  });

  it('does not take the place of another TV of the account', async () => {
    plugin.has('n1');
    await phones.keep({ id: 'n1', family: 'android', name: 'Quarto' }, 'quarto');
    await open();
    await typeCode();
    expect(title()).toBe('É Outra TV da Sua Conta');
    expect(phones.linkedTo('n1')).toBe('quarto');
    expect(plugin.forget).not.toHaveBeenCalled();
  });
});

describe('TV_SAME_QUESTION', () => {
  const sheet = () => document.querySelector('app-tv-pair-same-sheet');
  const opened = async () => {
    await vi.waitFor(() => expect(sheet()?.querySelector('dialog[open]')).toBeTruthy());
    return [...sheet()!.querySelectorAll('button')];
  };

  beforeEach(() => {
    localStorage.clear();
    const api = { layout: vi.fn().mockResolvedValue(null) };
    TestBed.configureTestingModule({ providers: [{ provide: TvApi, useValue: api }] });
  });

  it.each([
    [0, 'same'],
    [1, 'other'],
    [2, null],
  ])('names the known TV and tells the answer (button %i)', async (index, expected) => {
    const answer = TestBed.inject(TV_SAME_QUESTION)(makeTv('casa', { nickname: 'Sala' }));
    const buttons = await opened();
    expect(sheet()!.querySelector('h2')?.textContent?.trim()).toBe('É a mesma TV?');
    expect(buttons[0].textContent).toContain('Sala');
    buttons[index].click();
    expect(await answer).toBe(expected);
    expect(sheet()).toBeNull();
  });

  it('closing it is no answer', async () => {
    const answer = TestBed.inject(TV_SAME_QUESTION)(makeTv('casa'));
    await opened();
    sheet()!
      .querySelector('dialog')!
      .dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(await answer).toBeNull();
  });
});

describe('TV_LINK_QUESTION', () => {
  const sheet = () => document.querySelector('app-tv-pair-link-sheet');
  const opened = async () => {
    await vi.waitFor(() => expect(sheet()?.querySelector('dialog[open]')).toBeTruthy());
    return [...sheet()!.querySelectorAll('button')];
  };

  it.each([
    [0, 'casa'],
    [2, null],
  ])('asks which TV it is and leaves nothing behind (button %i)', async (index, expected) => {
    const answer = TestBed.inject(TV_LINK_QUESTION)([
      makeTv('casa', { nickname: 'Sala' }),
      makeTv('quarto'),
    ]);
    const buttons = await opened();
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Sala', 'TV quarto', 'É Outra TV']);
    buttons[index].click();
    expect(await answer).toBe(expected);
    expect(sheet()).toBeNull();
  });

  it('closing it answers "none"', async () => {
    const answer = TestBed.inject(TV_LINK_QUESTION)([makeTv('casa')]);
    await opened();
    sheet()!
      .querySelector('dialog')!
      .dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(await answer).toBeNull();
  });
});

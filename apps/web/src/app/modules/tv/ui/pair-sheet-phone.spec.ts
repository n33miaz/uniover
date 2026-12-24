import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import {
  type FakeTvPlugin,
  createFakeTvPlugin,
  nativeError,
} from '../data/transport/fake-tv-plugin';
import { PhoneTvs } from '../data/transport/phone-tvs';
import { TV_LINK_QUESTION, TV_SAME_QUESTION } from '../data/transport/tv-link-question';
import { TvApi } from '../data/tv-api';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { type FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { PairSheet } from './pair-sheet';

describe('PairSheet for a TV the phone has to pair again', () => {
  const api = { pair: vi.fn(), cancelPair: vi.fn() };
  const lease = vi.fn();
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
  const tap = async (name: string) => {
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
    expect(button, name).toBeDefined();
    button!.click();
    await settle();
  };
  const text = () => root.querySelector('#pair-text')?.textContent?.trim();
  const type = async (code: string) => {
    const input = root.querySelector<HTMLInputElement>('input.code')!;
    input.value = code;
    input.dispatchEvent(new Event('input'));
    await settle();
  };

  beforeEach(async () => {
    localStorage.clear();
    vi.clearAllMocks();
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
        { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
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
    fixture = TestBed.createComponent(PairSheet);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
  });

  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  it('searches, asks for the code and stays the same TV of the account, all by the phone', async () => {
    await tap('Mostrar Código');
    expect(plugin.pairStart).toHaveBeenCalledWith({ id: 'f1' });
    await type('a3f09c');
    await tap('Parear');
    expect(plugin.pairFinish).toHaveBeenCalledWith({ id: 'f1', code: 'A3F09C' });
    expect(text()).toContain('TV pareada');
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
    await tap('Mostrar Código');
    expect(root.querySelectorAll('.choices button')).toHaveLength(2);
    await tap('Quarto');
    expect(plugin.pairStart).toHaveBeenCalledWith({ id: 'f2' });
  });

  it('waits for "Allow" on the TV', async () => {
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await tap('Mostrar Código');
    expect(text()).toContain('escolha Permitir');
    plugin.pairing({ id: 'f1', phase: 'done', tv: { id: 'n1', family: 'android', name: 'Sala' } });
    await settle();
    expect(text()).toContain('TV pareada');
  });

  it('says nobody accepted, and offers another try', async () => {
    plugin.pairStart.mockResolvedValue({ method: 'allow' });
    await tap('Mostrar Código');
    plugin.pairing({ id: 'f1', phase: 'failed', error: 'pair_closed' });
    await settle();
    expect(text()).toContain('Ninguém aceitou');
    await tap('Tentar de Novo');
    expect(plugin.pairStart).toHaveBeenCalledTimes(2);
  });

  it('a refused code needs a new one, and an absent TV is told so', async () => {
    await tap('Mostrar Código');
    plugin.pairFinish.mockRejectedValue(nativeError('wrong_code'));
    await type('A3F09C');
    await tap('Parear');
    expect(text()).toContain('O código não serviu');
    plugin.discover.mockResolvedValue({ tvs: [] });
    await tap('Tentar de Novo');
    expect(text()).toContain('A TV não respondeu');
  });

  it('closing with the code on the TV gives the pairing up in the app, not in the PC', async () => {
    await tap('Mostrar Código');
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
  const tap = async (name: string) => {
    [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!.click();
    await settle();
  };
  const text = () => root.querySelector('#pair-text')?.textContent?.trim();

  beforeEach(async () => {
    localStorage.clear();
    plugin = createFakeTvPlugin();
    plugin.tellsAccount();
    plugin.install();
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      imports: [PairSheet],
      providers: [
        { provide: TvApi, useValue: { pair: vi.fn(), cancelPair: vi.fn() } },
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
    fixture = TestBed.createComponent(PairSheet);
    root = fixture.nativeElement;
    fixture.detectChanges();
    await settle();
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
    expect(root.querySelector('h2')?.textContent?.trim()).toBe('Parear este celular');
    await tap('Procurar a TV');
    await typeCode();
    await tap('Parear');
    expect(text()).toContain('TV pareada');
    expect(phones.linkedTo('n1')).toBe('sala');
    expect(phones.deviceTvs()).toEqual([]);
    expect(store.refresh).toHaveBeenCalledTimes(1);
  });

  it('does not take the place of another TV of the account', async () => {
    plugin.has('n1');
    await phones.keep({ id: 'n1', family: 'android', name: 'Quarto' }, 'quarto');
    await tap('Procurar a TV');
    await typeCode();
    await tap('Parear');
    expect(text()).toContain('outra TV da sua conta');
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
    expect(sheet()!.querySelector('.text')?.textContent).toContain('Sala');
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

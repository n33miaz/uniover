import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../../core/session/session-state';
import { hiddenInfo } from '../data/tv-hidden';
import { TvAddApi } from '../data/tv-add-api';
import { TvOwnPcs } from '../data/tv-own-pcs';
import { TV_NAME_MAX, TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { TvStore } from '../data/tv-store';
import { createFakeTvPlugin } from '../data/transport/fake-tv-plugin';
import { PhoneTvAccount } from '../data/transport/phone-tv-account';
import { PhoneTvs } from '../data/transport/phone-tvs';
import { TvSummary } from '../data/tv-types';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvSwitcher } from './tv-switcher';

describe('TvSwitcher', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvSwitcher>>;
  let root: HTMLElement;
  let picked: string[];

  const CASA = makeTv('casa', { name: 'Casa', isDefault: true });
  const AMIGO = makeTv('amigo', { name: 'Quarto', kind: 'samsung' });
  const OFFLINE = makeTv('offline', { name: 'Offline', online: false });

  const rows = () => [...root.querySelectorAll<HTMLButtonElement>('button.ui-row')];
  const titles = () => rows().map((row) => row.querySelector('.ui-row-title')?.textContent?.trim());

  /** The text of the area under the TV in use, opened when it is not. */
  const about = (index = 0) => {
    if (rows()[index].getAttribute('aria-expanded') !== 'true') rows()[index].click();
    fixture.detectChanges();
    return root.querySelector('.about')?.textContent?.replace(/\s+/g, ' ') ?? '';
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  const mount = () => {
    store = createFakeTvStore();
    store.tvs.set([CASA, AMIGO, OFFLINE]);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: TvStore, useValue: store }],
    });
    fixture = TestBed.createComponent(TvSwitcher);
    picked = [];
    fixture.componentInstance.pick.subscribe((id) => picked.push(id));
    fixture.detectChanges();
    root = fixture.nativeElement;
  };

  it('lists the TVs the account sees and renews the list when it opens', () => {
    mount();
    expect(titles()).toEqual(['Casa', 'Quarto']);
    expect(store.refreshTvs).toHaveBeenCalledTimes(1);
  });

  it('marks the TV in use with aria-current, and only that one', () => {
    mount();
    expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual(['true', null]);
    store.selectTv('amigo');
    fixture.detectChanges();
    expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true']);
  });

  it('a TV without a PC never blames a PC, and says where it works', () => {
    mount();
    const lost = { appOnly: true, agentSlug: null, online: false, capabilities: [] };
    store.tvs.set([CASA, makeTv('sala', { ...lost, name: 'Sala' })]);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('.hid-toggle')!.click();
    fixture.detectChanges();
    const row = root.querySelector('.hid-list button')!;
    expect(row.textContent).toContain('Só pelo app Android');
    expect(row.textContent).not.toContain('PC');
    // Paired here and not answering.
    store.tvs.set([CASA, makeTv('sala', { ...lost, link: 'tv_unresponsive' })]);
    store.selectTv('sala');
    fixture.detectChanges();
    expect(root.querySelector('[aria-current]')?.textContent).toContain('Sem resposta');
    expect(root.querySelector('[aria-current]')?.textContent).not.toContain('PC');
  });

  it('shows one entry for the two records of a TV, by the PC and with the name of the phone', () => {
    mount();
    const lost = { appOnly: true, agentSlug: null, online: false, isOwner: true };
    const phone = makeTv('celular', { ...lost, name: 'Sala', sameAs: 'pc' });
    const list = [CASA, phone, makeTv('pc', { name: 'Samsung' })];
    TestBed.inject(TvSelection).setTvs(list);
    store.tvs.set(list);
    fixture.detectChanges();
    expect(titles()).toEqual(['Casa', 'Sala']);
    expect(root.querySelector('.hid-toggle')).toBeNull();
    rows()[1].click();
    expect(picked).toEqual(['pc']);

    TestBed.inject(TvSelection).select('pc');
    store.selectTv('pc');
    fixture.detectChanges();
    expect(titles()).toEqual(['Casa', 'Sala']);
    // A nickname typed here would be of the record whose name does not show.
    expect(about(1)).not.toContain('Apelido desta TV');
  });

  it('a TV without a PC that this phone may pair says so, and one tap opens it', async () => {
    const plugin = createFakeTvPlugin();
    plugin.install();
    mount();
    await TestBed.inject(PhoneTvs).start();
    const lost = { appOnly: true, agentSlug: null, online: false, capabilities: [] };
    store.tvs.set([CASA, makeTv('sala', lost), makeTv('roku', { ...lost, kind: 'roku' })]);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('.hid-toggle')!.click();
    fixture.detectChanges();
    const [sala, roku] = root.querySelectorAll<HTMLButtonElement>('.hid-list button');
    expect(sala.textContent).toContain('Falta conectar este celular');
    expect(sala.textContent).not.toContain('app');
    // This app does not control that kind of TV.
    expect(roku.textContent).toContain('Só pelo app Android');
    sala.click();
    expect(picked).toEqual(['sala']);
    plugin.remove();
  });

  it('a question the person closed may come back while the list is open', () => {
    const close = vi.fn();
    const listOpened = vi.fn(() => close);
    TestBed.configureTestingModule({
      providers: [{ provide: PhoneTvAccount, useValue: { listOpened } }],
    });
    mount();
    expect(listOpened).toHaveBeenCalledTimes(1);
    expect(listOpened.mock.invocationCallOrder[0]).toBeLessThan(
      store.refreshTvs.mock.invocationCallOrder[0],
    );
    fixture.destroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('says the state in words (the dot is only a drawing) and has a dot for each TV', () => {
    mount();
    const subs = rows().map((row) => row.querySelector('.ui-row-sub')?.textContent?.trim());
    expect(subs).toEqual(['Pronta', 'Pronta']);
    expect(root.querySelectorAll('app-status-dot')).toHaveLength(2);
    expect(root.querySelector('app-status-dot svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('says under the name of a received TV whose it is and until when, unless it has a problem to solve', () => {
    mount();
    const until = new Date();
    until.setDate(until.getDate() + 1);
    until.setHours(18, 0, 0, 0);
    store.tvs.set([
      CASA,
      { ...AMIGO, isOwner: false, sharedBy: 'Bia', until: until.toISOString() },
      { ...OFFLINE, isOwner: false, sharedBy: 'Caio' },
    ]);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('.hid-toggle')!.click();
    fixture.detectChanges();
    const under = rows().map((row) =>
      row.querySelector('app-received-from')?.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(under).toEqual([undefined, 'De Bia Até amanhã, 18h', undefined]);
  });

  it('shows one line by priority: the problem, then the state, then who shared the TV', () => {
    mount();
    const shared = { isOwner: false, sharedBy: 'Bia' };
    const line = (more: Partial<TvSummary>) => {
      store.tvs.set([CASA, { ...AMIGO, ...shared, ...more }]);
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('.hid-toggle')?.click();
      fixture.detectChanges();
      const lines = rows()[1].querySelectorAll('.ui-row-sub');
      expect(lines).toHaveLength(1);
      return lines[0].textContent?.trim();
    };
    expect(line({ link: 'tv_off' })).toBe('Desligada');
    expect(line({ link: 'ready' })).toBe('De Bia');
    // The state is still said to a screen reader.
    expect(rows()[1].textContent).toContain('Pronta');
    expect(line({ link: 'ready', sharedBy: undefined })).toBe('Pronta');
    expect(line({ link: 'tv_unresponsive' })).toBe('A TV não responde');
  });

  it('keeps the end date and what to do within reach while the row tells a problem', () => {
    mount();
    const until = new Date();
    until.setDate(until.getDate() + 1);
    until.setHours(18, 0, 0, 0);
    store.tvs.set([
      { ...CASA, link: 'pc_offline', sharedBy: 'Bia', until: until.toISOString() },
      AMIGO,
    ]);
    fixture.detectChanges();
    expect(rows()[0].querySelector('.problem')?.textContent).toBe('PC sem conexão');
    expect(about()).toContain('Ligue o PC');
    expect(about()).toMatch(/De Bia\s+Até amanhã, 18h/);
  });

  it('asks to switch to the TV that was touched, and opens the nickname for the one in use', () => {
    mount();
    rows()[1].click();
    rows()[0].click();
    expect(picked).toEqual(['amigo']);
    fixture.detectChanges();
    expect(rows()[0].getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('#tv-switcher-name')).not.toBeNull();
    rows()[0].click();
    fixture.detectChanges();
    expect(root.querySelector('#tv-switcher-name')).toBeNull();
  });

  it('saves the nickname typed under the TV in use and clears it back to the standard name', () => {
    mount();
    const prefs = TestBed.inject(TvPrefs);
    rows()[0].click();
    fixture.detectChanges();
    const field = root.querySelector<HTMLInputElement>('#tv-switcher-name');
    expect(field?.maxLength).toBe(TV_NAME_MAX);
    field!.value = 'Sala';
    field!.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(prefs.name()).toBe('Sala');
    root.querySelector<HTMLButtonElement>('.rename-line button')?.click();
    fixture.detectChanges();
    expect(prefs.name()).toBe('');
    expect(root.querySelector('.rename-line button')).toBeNull();
  });

  it('keeps an unavailable-looking TV in the main list when the link says the PC answered', () => {
    mount();
    store.tvs.set([CASA, { ...AMIGO, online: false, link: 'tv_off' }]);
    fixture.detectChanges();
    expect(titles()).toEqual(['Casa', 'Quarto']);
    expect(root.querySelector('button.hid-toggle')).toBeNull();
  });

  it.each([
    ['ready', true, 'connected', 'Pronta'],
    ['tv_off', true, 'sleeping', 'Desligada'],
    ['tv_standby', true, 'sleeping', 'Desligada'],
    ['tv_sleep', true, 'sleeping', 'Dormindo'],
    ['tv_unresponsive', true, 'no-reply', 'A TV não responde'],
    ['pc_offline', false, 'pc-off', 'PC sem conexão'],
    ['unknown', true, 'connecting', 'Estado desconhecido'],
    [null, true, 'connected', 'Pronta'],
    [null, false, 'agent-off', 'PC sem conexão'],
  ] as const)(
    'matches the icon and text for link %s with agent online: %s',
    (link, online, phase, label) => {
      mount();
      store.tvs.set([{ ...CASA, link, online }]);
      fixture.detectChanges();

      expect(rows()[0].textContent).toContain(label);
      expect(
        rows()[0].querySelector('app-status-dot [data-phase]')?.getAttribute('data-phase'),
      ).toBe(phase);
    },
  );

  it('keeps one line in the row and opens the model and the standard name with the TV in use', () => {
    mount();
    store.tvs.set([
      {
        ...CASA,
        nickname: 'Sala',
        brand: 'TCL',
        model: 'S65A',
        standardName: 'TCL 2',
        link: 'tv_standby',
      },
      { ...AMIGO, link: 'tv_unresponsive' },
    ]);
    fixture.detectChanges();
    expect(titles()).toEqual(['Sala']);
    const row = rows()[0];
    expect(row.querySelector('strong')?.textContent?.trim()).toBe('Sala');
    expect([...row.querySelectorAll('.ui-row-sub')].map((sub) => sub.textContent)).toEqual([
      'Desligada',
    ]);
    expect(about()).toContain('Modelo: TCL S65A');
    expect(about()).toContain('Nome padrão: TCL 2');
  });

  it('names a TV by its brand and adds the model only while another available TV shares the brand', () => {
    mount();
    const samsung = { brand: 'Samsung', nickname: null, link: null };
    store.tvs.set([
      { ...CASA, ...samsung, model: 'QN55Q60D', standardName: 'Samsung' },
      { ...AMIGO, ...samsung, model: 'QN43LS03D', standardName: 'Samsung 2' },
    ]);
    fixture.detectChanges();
    expect(titles()).toEqual(['Samsung · QN55Q60D', 'Samsung · QN43LS03D']);
    expect(about()).not.toContain('Nome padrão');
    store.selectTv('amigo');
    fixture.detectChanges();
    expect(about(1)).toContain('Nome padrão: Samsung 2');
    store.selectTv('casa');
    store.tvs.set([{ ...CASA, ...samsung, model: 'QN55Q60D', standardName: 'Samsung' }]);
    fixture.detectChanges();
    expect(titles()).toEqual(['Samsung']);
  });

  it('shows the standard name of a nicknamed TV whose brand is unknown', () => {
    mount();
    store.tvs.set([{ ...CASA, nickname: 'Sala', standardName: 'TV' }]);
    fixture.detectChanges();

    expect(about()).toContain('Nome padrão: TV');
  });

  it('omits the standard name when it differs from the hardware line only in case and spacing', () => {
    mount();
    store.tvs.set([
      { ...CASA, nickname: 'Sala', brand: 'TCL', model: 'S65A', standardName: ' tcl s65a ' },
    ]);
    fixture.detectChanges();

    expect(about()).not.toContain('Nome padrão');
  });

  it('omits the standard name when the hardware line already shows it', () => {
    mount();
    store.tvs.set([
      { ...CASA, nickname: 'Sala', brand: 'TCL', model: 'S65A', standardName: 'TCL S65A' },
    ]);
    fixture.detectChanges();

    expect(about()).toContain('Modelo: TCL S65A');
    expect(about()).not.toContain('Nome padrão');
  });

  it('keeps the TV in use in the list even while it cannot be reached', () => {
    mount();
    store.selectTv('offline');
    fixture.detectChanges();
    expect(titles()).toEqual(['Casa', 'Quarto', 'Offline']);
    expect(rows()[2].textContent).toContain('PC sem conexão');
  });

  it('reaches an unavailable TV through the collapsed hidden section', () => {
    mount();
    const toggle = root.querySelector<HTMLButtonElement>('button.hid-toggle');
    expect(toggle?.textContent).toContain('Ocultas (1)');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    toggle?.click();
    fixture.detectChanges();
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    const hidden = root.querySelector<HTMLButtonElement>('.hid-list button.ui-row');
    expect(hidden?.textContent).toContain('Offline');
    hidden?.click();
    expect(picked).toEqual(['offline']);
  });

  it.each([
    [{ online: false }, 'pc-off', 'PC sem conexão'],
    [{ online: true, link: 'pc_offline' as const }, 'pc-off', 'PC sem conexão'],
    [{ online: true, link: 'tv_unresponsive' as const }, 'tv-unreachable', 'A TV não responde'],
  ])('says why a hidden TV is unavailable (%o)', (state, reason, text) => {
    mount();
    store.tvs.set([CASA, AMIGO, { ...OFFLINE, ...state }]);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('button.hid-toggle')?.click();
    fixture.detectChanges();
    const label = root.querySelector('.hid-list .problem');
    expect(label?.getAttribute('data-reason')).toBe(reason);
    expect(label?.textContent?.trim()).toBe(text);
  });

  it('tells a silent PC from one that is off, and what to do in each case', () => {
    const info = hiddenInfo({ ...OFFLINE, online: true, link: 'pc_offline' });
    expect(info.title).toBe('PC sem conexão');
    expect(info.fix).toContain('confira a internet');
    expect(hiddenInfo({ ...OFFLINE, online: false }).fix).toContain('Ligue o PC');
  });

  it('has no hidden section when every TV is available, and moves the TV in use out of it', () => {
    mount();
    store.selectTv('offline');
    fixture.detectChanges();
    expect(root.querySelector('button.hid-toggle')).toBeNull();
    store.tvs.set([CASA, AMIGO]);
    fixture.detectChanges();
    expect(root.querySelector('button.hid-toggle')).toBeNull();
  });

  describe('keyboard focus across list refreshes', () => {
    const flush = () => new Promise<void>((resolve) => setTimeout(resolve));
    const openHidden = () => {
      root.querySelector<HTMLButtonElement>('button.hid-toggle')?.click();
      fixture.detectChanges();
    };

    afterEach(() => fixture.nativeElement.remove());

    it('keeps focus on the TV that moves from the hidden list to the main list', async () => {
      mount();
      document.body.appendChild(root);
      openHidden();
      root.querySelector<HTMLButtonElement>('.hid-list [data-tv-id="offline"]')?.focus();
      store.tvs.set([CASA, AMIGO, { ...OFFLINE, online: true }]);
      fixture.detectChanges();
      await flush();
      expect(document.activeElement?.getAttribute('data-tv-id')).toBe('offline');
    });

    it('keeps focus on the TV that moves from the main list to the hidden list', async () => {
      mount();
      document.body.appendChild(root);
      openHidden();
      root.querySelector<HTMLButtonElement>('button.ui-row[data-tv-id="amigo"]')?.focus();
      store.tvs.set([CASA, { ...AMIGO, online: false }, OFFLINE]);
      fixture.detectChanges();
      await flush();
      expect(document.activeElement?.getAttribute('data-tv-id')).toBe('amigo');
    });

    it('does not pull focus back from a control outside the switcher', async () => {
      mount();
      document.body.appendChild(root);
      const close = document.createElement('button');
      document.body.appendChild(close);
      openHidden();
      root.querySelector<HTMLButtonElement>('button.ui-row[data-tv-id="casa"]')?.focus();
      close.focus();
      store.tvs.set([CASA, AMIGO, { ...OFFLINE }]);
      fixture.detectChanges();
      await flush();
      expect(document.activeElement).toBe(close);
      close.remove();
    });

    it('moves focus off a leaving hidden TV while its exit animation still holds it in the page', async () => {
      mount();
      document.body.appendChild(root);
      openHidden();
      const button = root.querySelector<HTMLButtonElement>('.hid-list [data-tv-id="offline"]');
      button?.focus();
      // jsdom has no CSS animations: hold the collapse node in the page the way `animate.leave` does.
      const remove = Element.prototype.remove;
      const held = vi.spyOn(Element.prototype, 'remove').mockImplementation(function (
        this: Element,
      ) {
        if (!this.querySelector('.ui-collapse')) remove.call(this);
      });
      store.tvs.set([CASA, AMIGO, { ...OFFLINE, online: true }]);
      fixture.detectChanges();
      await flush();
      held.mockRestore();
      // The old button is still in the page, playing its exit animation, but it is not the focus target any more.
      expect(button?.isConnected).toBe(true);
      expect(document.activeElement).not.toBe(button);
      expect(document.activeElement?.getAttribute('data-tv-id')).toBe('offline');
    });

    it('sends focus to a control that remains when the hidden section disappears', async () => {
      mount();
      document.body.appendChild(root);
      openHidden();
      root.querySelector<HTMLButtonElement>('button.hid-toggle')?.focus();
      store.tvs.set([CASA, AMIGO]);
      fixture.detectChanges();
      await flush();
      expect(root.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
    });

    it('moves focus off the toggle when the last hidden TV leaves while the exit animation holds it', async () => {
      mount();
      document.body.appendChild(root);
      openHidden();
      const toggle = root.querySelector<HTMLButtonElement>('button.hid-toggle');
      toggle?.focus();
      const remove = Element.prototype.remove;
      const held = vi.spyOn(Element.prototype, 'remove').mockImplementation(function (
        this: Element,
      ) {
        if (!this.querySelector('.ui-collapse')) remove.call(this);
      });
      store.tvs.set([CASA, AMIGO]);
      fixture.detectChanges();
      await flush();
      held.mockRestore();
      expect(toggle?.isConnected).toBe(true);
      expect(document.activeElement).not.toBe(toggle);
      expect(document.activeElement?.matches('button.ui-row')).toBe(true);
    });
  });

  it('gives hidden TVs with the same hardware distinct accessible names', () => {
    mount();
    store.tvs.set([
      CASA,
      { ...AMIGO, online: false, brand: 'TCL', model: 'S65A', standardName: 'TCL' },
      { ...OFFLINE, online: false, brand: 'TCL', model: 'S65A', standardName: 'TCL 2' },
    ]);
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('button.hid-toggle')?.click();
    fixture.detectChanges();
    const names = [...root.querySelectorAll('.hid-list button.ui-row')].map((b) =>
      b.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(new Set(names).size).toBe(2);
  });

  it('says once that there are hidden TVs, and each one says why', () => {
    mount();
    const toggle = () => root.querySelector<HTMLButtonElement>('button.hid-toggle')!;
    expect(toggle().textContent?.trim()).toBe('Ocultas (1)');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    toggle().click();
    fixture.detectChanges();
    expect(toggle().textContent?.trim()).toBe('Ocultas (1)');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('#tv-switcher-hidden p')).toBeNull();
    expect(root.querySelectorAll('.hid-list .problem')).toHaveLength(1);
  });

  it('shows nothing while the list has not arrived', () => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: TvStore, useValue: store }],
    });
    fixture = TestBed.createComponent(TvSwitcher);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('button.ui-row')).toHaveLength(0);
    expect(fixture.nativeElement.querySelector('a')).toBeNull();
  });

  it('renders rows when inventory loads and emits the picked TV id', () => {
    store = createFakeTvStore();
    store.tvs.set([]);
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: TvStore, useValue: store }],
    });
    fixture = TestBed.createComponent(TvSwitcher);
    picked = [];
    fixture.componentInstance.pick.subscribe((id) => picked.push(id));
    fixture.detectChanges();
    root = fixture.nativeElement;
    expect(root.querySelectorAll('button.ui-row')).toHaveLength(0);

    store.tvs.set([CASA, AMIGO]);
    fixture.detectChanges();

    expect(titles()).toEqual(['Casa', 'Quarto']);

    const rowButtons = [...root.querySelectorAll('button.ui-row')] as HTMLButtonElement[];
    rowButtons[1].click();
    expect(picked).toEqual(['amigo']);
  });

  describe('"Conectar" by account', () => {
    const mountAs = (role: 'owner' | 'guest' | null, permissions: string[] = []) => {
      store = createFakeTvStore();
      store.tvs.set([CASA, AMIGO, OFFLINE]);
      TestBed.configureTestingModule({
        providers: [provideRouter([]), { provide: TvStore, useValue: store }],
      });
      if (role) {
        TestBed.inject(SessionState).setUser({
          id: 'u',
          email: 'u@example.com',
          displayName: 'Ana',
          role: role === 'guest' ? 'guest' : 'owner',
          permissions,
        });
      }
      fixture = TestBed.createComponent(TvSwitcher);
      fixture.detectChanges();
      root = fixture.nativeElement;
    };

    it('opens the add flow for another account, with or without a PC of its own', async () => {
      mountAs('guest', ['module:tv']);
      let added = 0;
      fixture.componentInstance.add.subscribe(() => added++);
      root.querySelector<HTMLButtonElement>('button.add')!.click();
      expect(added).toBe(1);

      vi.spyOn(TestBed.inject(TvAddApi), 'pcs').mockResolvedValue([]);
      await TestBed.inject(TvOwnPcs).load();
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('button.add')!.click();
      expect(added).toBe(2);
      expect(root.querySelector('a[href="/conectar"]')).toBeNull();
    });

    it('opens the add flow for the owner instead of leaving the remote', () => {
      mountAs('owner');
      let added = 0;
      fixture.componentInstance.add.subscribe(() => added++);
      const button = root.querySelector<HTMLButtonElement>('button.add');
      expect(button?.textContent?.trim()).toBe('Conectar');
      expect(button?.getAttribute('aria-haspopup')).toBe('dialog');
      expect(root.querySelector('a.add')).toBeNull();
      button?.click();
      expect(added).toBe(1);
    });

    it.each(['guest', null] as const)(
      'offers no way to connect a TV without the module, role %s',
      (role) => {
        mountAs(role);
        expect(root.querySelector('.add')).toBeNull();
        expect(root.textContent).not.toContain('Conectar');
      },
    );

    it('sends the owner focus to the add button when the hidden section disappears', async () => {
      mountAs('owner');
      document.body.appendChild(root);
      try {
        root.querySelector<HTMLButtonElement>('button.hid-toggle')?.focus();
        store.tvs.set([CASA, AMIGO]);
        fixture.detectChanges();
        await new Promise<void>((resolve) => setTimeout(resolve));
        expect(document.activeElement?.matches('button.add')).toBe(true);
      } finally {
        root.remove();
      }
    });
  });

  describe('what the owner saw on 0.83.0', () => {
    it('does not say the PC is off while the link says the PC answers and the TV does not', () => {
      const info = hiddenInfo({ ...OFFLINE, online: false, link: 'tv_unresponsive' });
      expect(info.reason).toBe('tv-unreachable');
      expect(info.title).toBe('A TV não responde');
    });

    it('does not say the PC is off for a TV whose link shows it is on (TV off, standby, ready)', () => {
      for (const link of ['tv_off', 'tv_standby', 'tv_sleep', 'ready'] as const) {
        expect(hiddenInfo({ ...OFFLINE, online: false, link }).reason).toBe('tv-unreachable');
      }
    });

    it('never repeats the name as the subtitle', () => {
      mount();
      store.tvs.set([
        { ...CASA, brand: 'Samsung', model: '', standardName: 'Samsung', link: 'ready' },
        { ...AMIGO, nickname: 'Sala', brand: 'Samsung', model: 'Q60D', link: 'ready' },
      ]);
      fixture.detectChanges();
      expect(about()).not.toContain('Modelo');
      expect(rows()[0].textContent?.match(/Samsung/g)).toHaveLength(1);
      store.selectTv('amigo');
      fixture.detectChanges();
      expect(about(1)).toContain('Modelo: Samsung Q60D');
    });

    it('shows only the model under a label that already carries the brand', () => {
      mount();
      store.tvs.set([{ ...CASA, brand: 'TCL', model: 'S65A', standardName: 'TCL', link: 'ready' }]);
      fixture.detectChanges();
      expect(about()).toContain('Modelo: S65A');
    });

    it('has neither "Tentar de novo" nor "Como conectar" next to an unavailable TV', () => {
      mount();
      store.tvs.set([CASA, { ...OFFLINE, online: false, link: 'pc_offline' }]);
      fixture.detectChanges();
      root.querySelector<HTMLButtonElement>('button.hid-toggle')?.click();
      fixture.detectChanges();
      expect(root.textContent).not.toContain('Tentar de novo');
      expect(root.textContent).not.toContain('Como conectar');
      expect(root.querySelector('a')).toBeNull();
    });

    it('says the PC is off only when nothing says it answered', () => {
      expect(hiddenInfo({ ...OFFLINE, online: false, link: 'unknown' }).reason).toBe('pc-off');
      expect(hiddenInfo({ ...OFFLINE, online: false, link: null }).reason).toBe('pc-off');
    });

    it('says what happened and what to do for the TV in use when it is unavailable', () => {
      mount();
      store.tvs.set([{ ...CASA, online: true, link: 'tv_unresponsive' }]);
      fixture.detectChanges();
      expect(rows()[0].querySelector('.problem')?.textContent).toBe('A TV não responde');
      expect(about()).toContain('tomada');
    });
  });

  describe('the nickname field', () => {
    const typeInto = (field: HTMLInputElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    };

    it('keeps a trailing space while a multi-word nickname is typed', () => {
      mount();
      rows()[0].click();
      fixture.detectChanges();
      const field = root.querySelector<HTMLInputElement>('#tv-switcher-name')!;
      typeInto(field, 'TV da');
      typeInto(field, 'TV ');
      expect(field.value).toBe('TV ');
    });

    it('returns the focus to the TV row when Enter closes the field', () => {
      mount();
      document.body.appendChild(root);
      rows()[0].click();
      fixture.detectChanges();
      const field = root.querySelector<HTMLInputElement>('#tv-switcher-name')!;
      field.focus();
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      fixture.detectChanges();
      expect(root.querySelector('#tv-switcher-name')).toBeNull();
      expect(document.activeElement).toBe(rows()[0]);
      root.remove();
    });

    it('returns the focus to the same row with the hidden list open, which keeps it on its button', async () => {
      mount();
      document.body.appendChild(root);
      try {
        const toggle = root.querySelector<HTMLButtonElement>('button.hid-toggle')!;
        toggle.focus();
        toggle.click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.activeElement).toBe(toggle);
        rows()[0].click();
        fixture.detectChanges();
        await fixture.whenStable();
        const field = root.querySelector<HTMLInputElement>('#tv-switcher-name')!;
        expect(document.activeElement).toBe(field);
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.activeElement).toBe(rows()[0]);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
      } finally {
        root.remove();
      }
    });

    it('shows the new nickname on the row of the TV in use', () => {
      mount();
      rows()[0].click();
      fixture.detectChanges();
      typeInto(root.querySelector<HTMLInputElement>('#tv-switcher-name')!, 'Sala');
      expect(titles()[0]).toBe('Sala');
      expect(titles()[1]).toBe('Quarto');
    });

    it('renames the header too, so the row and the top of the remote agree', () => {
      mount();
      const named = { ...CASA, nickname: 'Sala', standardName: 'TV' };
      store.tvs.set([named, AMIGO]);
      TestBed.inject(TvSelection).setTvs([named, AMIGO]);
      const prefs = TestBed.inject(TvPrefs);
      fixture.detectChanges();
      rows()[0].click();
      fixture.detectChanges();
      typeInto(root.querySelector<HTMLInputElement>('#tv-switcher-name')!, 'Quarto');
      expect(titles()[0]).toBe('Quarto');
      expect(prefs.title()).toBe('Quarto');
    });

    it('sends the typed nickname when the field or the sheet closes', () => {
      mount();
      const prefs = TestBed.inject(TvPrefs);
      const flush = vi.spyOn(prefs, 'flush');
      rows()[0].click();
      fixture.detectChanges();
      const field = root.querySelector<HTMLInputElement>('#tv-switcher-name')!;
      typeInto(field, 'Sala');
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(flush).toHaveBeenCalledTimes(1);
      expect(prefs.rawName()).toBe('Sala');
      fixture.destroy();
      expect(flush).toHaveBeenCalledTimes(2);
      expect(prefs.rawName()).toBe('Sala');
    });

    it('shows the nickname kept on this device on the rows of the other TVs', () => {
      mount();
      const prefs = TestBed.inject(TvPrefs);
      vi.spyOn(prefs, 'nameOf').mockImplementation((tv) =>
        tv?.id === 'amigo' ? 'Quarto novo' : '',
      );
      // A renewed list redraws the rows.
      store.tvs.set([CASA, AMIGO, OFFLINE]);
      fixture.detectChanges();
      expect(titles()).toEqual(['Casa', 'Quarto novo']);
    });

    it('reopens the editor with the nickname as typed, trailing space included', () => {
      mount();
      rows()[0].click();
      fixture.detectChanges();
      typeInto(root.querySelector<HTMLInputElement>('#tv-switcher-name')!, 'Sala ');
      rows()[0].click();
      fixture.detectChanges();
      rows()[0].click();
      fixture.detectChanges();
      expect(root.querySelector<HTMLInputElement>('#tv-switcher-name')!.value).toBe('Sala ');
    });

    it('moves the focus to the field when the editor opens', async () => {
      mount();
      document.body.appendChild(root);
      try {
        rows()[0].click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.activeElement).toBe(root.querySelector('#tv-switcher-name'));
      } finally {
        root.remove();
      }
    });

    it('closes the field when the TV in use changes', () => {
      mount();
      rows()[0].click();
      fixture.detectChanges();
      expect(root.querySelector('#tv-switcher-name')).not.toBeNull();
      store.selectTv('amigo');
      fixture.detectChanges();
      expect(root.querySelector('#tv-switcher-name')).toBeNull();
    });

    it('tells the owner the nickname is shared and the guest that it is personal', () => {
      mount();
      TestBed.inject(SessionState).setUser({
        id: 'u',
        email: 'u@example.com',
        displayName: 'Ana',
        role: 'owner',
        permissions: [],
      });
      rows()[0].click();
      fixture.detectChanges();
      expect(root.querySelector('.about small')?.textContent).toContain('Todos veem');
      TestBed.inject(SessionState).setUser({
        id: 'u',
        email: 'u@example.com',
        displayName: 'Ana',
        role: 'guest',
        permissions: [],
      });
      fixture.detectChanges();
      expect(root.querySelector('.about small')?.textContent).toContain('Só você vê');
    });
  });
});

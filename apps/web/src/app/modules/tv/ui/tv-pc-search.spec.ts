import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AddFoundTv, AddPc, TvAddApi } from '../data/tv-add-api';
import { type PcOpenAnswer, TvPcApi } from '../data/tv-pc-api';
import { TvPcOpen } from '../data/tv-pc-open';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvPcSearch } from './tv-pc-search';

const PC: AddPc = { slug: 'pc-sala', name: 'Sala', online: true };
const samsung = (id: string, controlled = false): AddFoundTv => ({
  id,
  kind: 'samsung',
  name: null,
  controlled,
});

describe('TvPcSearch', () => {
  let store: FakeTvStore;
  let api: {
    reachablePcs: ReturnType<typeof vi.fn<TvAddApi['reachablePcs']>>;
    scan: ReturnType<typeof vi.fn<TvAddApi['scan']>>;
  };
  let fixture: ReturnType<typeof TestBed.createComponent<TvPcSearch>>;
  let root: HTMLElement;
  const quarto = makeTv('quarto', { appOnly: true, agentSlug: null, kind: 'samsung' });

  const settle = async () => {
    // The search is made of plain promises, which the fixture does not wait for.
    await new Promise((done) => setTimeout(done));
    fixture.detectChanges();
  };
  const open = async (tv = quarto) => {
    fixture = TestBed.createComponent(TvPcSearch);
    root = fixture.nativeElement;
    fixture.componentRef.setInput('tv', tv);
    fixture.detectChanges();
    await settle();
  };
  const text = () => root.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = () => root.querySelector('button');
  const link = () => root.querySelector('a');

  beforeEach(() => {
    store = createFakeTvStore();
    api = {
      reachablePcs: vi.fn<TvAddApi['reachablePcs']>().mockResolvedValue([PC]),
      scan: vi.fn<TvAddApi['scan']>().mockResolvedValue({ status: 'ok', items: [] }),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvAddApi, useValue: api },
      ],
    });
  });

  it('asks the PC that is on without a tap, and names the one that did not find the TV', async () => {
    await open();
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-sala');
    expect(text()).toContain('O PC Sala não encontrou esta TV na rede dele.');
    expect(button()?.textContent?.trim()).toBe('Tentar de Novo');
    expect(text()).not.toContain('Conectar por um PC');
  });

  it('shows one calm line while the PC looks', async () => {
    let answer: (seen: { status: 'ok'; items: AddFoundTv[] }) => void = () => undefined;
    api.scan.mockReturnValue(new Promise((done) => (answer = done)));
    await open();
    expect(text()).toBe('Procurando esta TV pelo PC…');
    expect(button()).toBeNull();
    answer({ status: 'ok', items: [] });
    await settle();
    expect(text()).toContain('não encontrou');
  });

  it('a TV of another kind is not this one', async () => {
    api.scan.mockResolvedValue({ status: 'ok', items: [{ ...samsung('a'), kind: 'roku' }] });
    await open();
    expect(text()).toContain('não encontrou esta TV');
  });

  it('asks which one it is when the PC sees a TV of this kind, never by name', async () => {
    api.scan.mockResolvedValue({ status: 'ok', items: [samsung('a')] });
    const connect = vi.fn();
    await open();
    fixture.componentInstance.connect.subscribe(connect);
    expect(text()).toContain('O PC Sala vê uma TV deste tipo na rede dele.');
    button()!.click();
    expect(connect).toHaveBeenCalledExactlyOnceWith(button());
  });

  it('leads to the TV the PC already controls instead of a second record', async () => {
    store.tvs.set([quarto, makeTv('pc-tv', { name: 'Samsung 3', agentSlug: 'pc-sala' })]);
    api.scan.mockResolvedValue({ status: 'ok', items: [samsung('a', true)] });
    await open();
    expect(text()).toContain('Se for esta mesma, use Samsung 3.');
    button()!.click();
    expect(store.selectTv).toHaveBeenCalledExactlyOnceWith('pc-tv');
  });

  it('mentions turning a PC on only when none is on', async () => {
    api.reachablePcs.mockResolvedValue([{ ...PC, online: false }]);
    await open();
    expect(api.scan).not.toHaveBeenCalled();
    expect(text()).toContain('Para usar daqui, ligue o PC Sala na mesma rede da TV.');
  });

  it('names each PC that is off, and none of another person', async () => {
    const off = { ...PC, online: false };
    api.reachablePcs.mockResolvedValue([
      off,
      { ...off, slug: 'pc-b', name: 'Quarto' },
      { ...off, slug: 'pc-c', name: 'Visita', shared: true },
    ]);
    await open();
    expect(text()).toContain(
      'Para usar daqui, ligue um destes PCs na mesma rede da TV: Sala, Quarto.',
    );
  });

  it('asks for a PC when the account has none', async () => {
    api.reachablePcs.mockResolvedValue([]);
    await open();
    expect(text()).toContain('Para usar daqui, ligue um PC na mesma rede da TV.');
  });

  describe('an own Samsung TV that a PC sees', () => {
    const mine = { ...quarto, isOwner: true };
    const sees = () => api.scan.mockResolvedValue({ status: 'ok', items: [samsung('a')] });

    it('says that the PC needs an update, and leads to it', async () => {
      sees();
      await open(mine);
      expect(text()).toContain('Atualize o UniOver no PC Sala para ele receber a permissão da TV.');
      expect(link()?.textContent?.trim()).toBe('Atualizar o PC');
      expect(link()?.getAttribute('href')).toBe('/ajustes/dispositivos');
      expect(button()?.textContent?.trim()).toBe('Escolher a TV');
    });

    it('says that only the permission is missing when the PC takes it', async () => {
      api.reachablePcs.mockResolvedValue([{ ...PC, takesPermission: true }]);
      sees();
      await open(mine);
      expect(text()).toContain(
        'Falta a permissão da TV no PC Sala. Abra esta TV no app do celular ou escolha a TV aqui.',
      );
      expect(link()).toBeNull();
      expect(button()?.textContent?.trim()).toBe('Escolher a TV');
    });

    it('prefers the PC that takes the permission', async () => {
      api.reachablePcs.mockResolvedValue([
        PC,
        { ...PC, slug: 'pc-b', name: 'Quarto', takesPermission: true },
      ]);
      sees();
      await open(mine);
      expect(text()).toContain('Falta a permissão da TV no PC Quarto.');
    });

    it('asks nobody to update the PC of another person', async () => {
      api.reachablePcs.mockResolvedValue([{ ...PC, shared: true }]);
      sees();
      await open(mine);
      expect(text()).toContain('O PC Sala vê uma TV deste tipo na rede dele.');
      expect(link()).toBeNull();
    });
  });

  it('says that the program of the PC is too old', async () => {
    api.scan.mockResolvedValue({ status: 'unsupported', items: [] });
    await open();
    expect(text()).toContain('Atualize o UniOver');
    expect(link()?.getAttribute('href')).toBe('/ajustes/dispositivos');
  });

  it('a PC that did not finish the search did not say the TV is absent, and is asked again', async () => {
    api.scan.mockRejectedValueOnce(new Error('timeout'));
    await open();
    expect(text()).toContain('O PC Sala não respondeu à procura.');
    button()!.click();
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(2);
    expect(text()).toContain('não encontrou esta TV');
  });

  it('leaves out a shared PC in use', async () => {
    api.reachablePcs.mockResolvedValue([{ ...PC, slug: 'pc-b', shared: true, inUse: true }]);
    await open();
    expect(api.scan).not.toHaveBeenCalled();
    expect(text()).toContain('já controla outra TV');
  });

  describe('a TV of the account', () => {
    const openTv = vi.fn<TvPcApi['open']>();
    const buttons = () => [...root.querySelectorAll('button')];
    const names = () => buttons().map((one) => one.textContent?.trim());
    const openMine = async (answer: PcOpenAnswer | Promise<PcOpenAnswer>, away = false) => {
      openTv.mockReset().mockReturnValue(Promise.resolve(answer));
      TestBed.overrideProvider(TvPcApi, { useValue: { open: openTv } });
      const mine = { ...quarto, isOwner: true, ...(away && { away }) };
      store.tvs.set([mine]);
      TestBed.runInInjectionContext(() => TestBed.inject(TvPcOpen).start());
      TestBed.tick();
      fixture = TestBed.createComponent(TvPcSearch);
      root = fixture.nativeElement;
      fixture.componentRef.setInput('tv', mine);
      fixture.detectChanges();
      await settle();
    };

    it('waits with the same calm line, and looks with no PC meanwhile', async () => {
      await openMine(new Promise<never>(() => undefined));
      expect(openTv).toHaveBeenCalledExactlyOnceWith('quarto', false);
      expect(text()).toBe('Procurando esta TV pelo PC…');
      expect(api.reachablePcs).not.toHaveBeenCalled();
    });

    it('goes on waiting while the PC that took the TV comes back', async () => {
      await openMine({ status: 'ok', tvId: 'quarto' });
      expect(text()).toBe('Procurando esta TV pelo PC…');
      expect(buttons()).toEqual([]);
    });

    it('says which TV somebody else is using, and goes on only if the person says so', async () => {
      await openMine({ status: 'in_use', inUseTv: 'TV Sala' });
      expect(text()).toContain('Outra pessoa está usando a TV Sala por este PC.');
      expect(names()).toEqual(['Usar Mesmo Assim', 'Deixar Como Está']);
      buttons()[0].click();
      await settle();
      expect(openTv.mock.calls).toEqual([
        ['quarto', false],
        ['quarto', true],
      ]);
    });

    it('leaves the PC where it is, with the way to bring it later', async () => {
      await openMine({ status: 'in_use', inUseTv: 'Sala' });
      buttons()[1].click();
      await settle();
      expect(openTv).toHaveBeenCalledOnce();
      expect(text()).toContain('O PC desta TV está em outra TV agora.');
      expect(names()).toEqual(['Trazer o PC']);
      buttons()[0].click();
      await settle();
      expect(openTv).toHaveBeenLastCalledWith('quarto', false);
    });

    it('names the PC that did not find the TV, and never says that the PC is off', async () => {
      await openMine({ status: 'not_found', pc: 'Notebook' });
      expect(text()).toContain(
        'O PC Notebook não encontrou esta TV agora. A TV pode estar desligada.',
      );
      expect(names()).toEqual(['Tentar de Novo']);
      expect(text()).not.toMatch(/PC (está )?desligado|ligue (o|um) PC/i);
      buttons()[0].click();
      await settle();
      expect(openTv).toHaveBeenCalledTimes(2);
    });

    it('offers to try again when nobody gave a clear answer', async () => {
      await openMine({ status: 'failed' });
      expect(text()).toContain('Não deu para abrir esta TV pelo PC agora.');
      expect(names()).toEqual(['Tentar de Novo']);
      expect(api.reachablePcs).not.toHaveBeenCalled();
      buttons()[0].click();
      await settle();
      expect(openTv).toHaveBeenCalledTimes(2);
    });

    it('searches as before when there is no way by this route', async () => {
      await openMine({ status: 'search' });
      await settle();
      // The list is read again often, and that is no new search.
      fixture.componentRef.setInput('tv', { ...quarto, isOwner: true });
      fixture.detectChanges();
      await settle();
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-sala');
      expect(text()).toContain('O PC Sala não encontrou esta TV na rede dele.');
      buttons()[0].click();
      await settle();
      expect(api.scan).toHaveBeenCalledTimes(2);
      expect(openTv).toHaveBeenCalledOnce();
    });
  });
});

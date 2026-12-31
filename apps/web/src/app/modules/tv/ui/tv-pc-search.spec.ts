import { TestBed } from '@angular/core/testing';
import { AddFoundTv, AddPc, TvAddApi } from '../data/tv-add-api';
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
    pcs: ReturnType<typeof vi.fn<TvAddApi['pcs']>>;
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
  const open = async () => {
    fixture = TestBed.createComponent(TvPcSearch);
    root = fixture.nativeElement;
    fixture.componentRef.setInput('tv', quarto);
    fixture.detectChanges();
    await settle();
  };
  const text = () => root.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const button = () => root.querySelector('button');

  beforeEach(() => {
    store = createFakeTvStore();
    api = {
      pcs: vi.fn<TvAddApi['pcs']>().mockResolvedValue([PC]),
      scan: vi.fn<TvAddApi['scan']>().mockResolvedValue({ status: 'ok', items: [] }),
    };
    TestBed.configureTestingModule({
      providers: [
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
    api.pcs.mockResolvedValue([{ ...PC, online: false }]);
    await open();
    expect(api.scan).not.toHaveBeenCalled();
    expect(text()).toContain('ligue um PC na mesma rede');
  });

  it('says that the program of the PC is too old', async () => {
    api.scan.mockResolvedValue({ status: 'unsupported', items: [] });
    await open();
    expect(text()).toContain('Atualize o UniOver');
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

  it('leaves out this phone and a shared PC in use', async () => {
    api.pcs.mockResolvedValue([
      { slug: 'phone:', name: 'Este celular', online: true },
      { ...PC, slug: 'pc-b', shared: true, inUse: true },
    ]);
    await open();
    expect(api.scan).not.toHaveBeenCalled();
    expect(text()).toContain('já controla outra TV');
  });
});

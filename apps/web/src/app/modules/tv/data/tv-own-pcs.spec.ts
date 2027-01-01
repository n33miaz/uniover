import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { AddPc, TvAddApi } from './tv-add-api';
import { TvOwnPcs } from './tv-own-pcs';

describe('TvOwnPcs', () => {
  const PC: AddPc = { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' };
  const EMPTY: AddPc = { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null };
  let pcs: ReturnType<typeof vi.fn<() => Promise<AddPc[]>>>;
  let own: TvOwnPcs;

  const signIn = (role: 'owner' | 'guest', id = 'ana', permissions = ['module:tv']) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role,
      permissions,
    });

  beforeEach(() => {
    localStorage.clear();
    pcs = vi.fn<() => Promise<AddPc[]>>().mockResolvedValue([PC, EMPTY]);
    TestBed.configureTestingModule({ providers: [{ provide: TvAddApi, useValue: { pcs } }] });
    own = TestBed.inject(TvOwnPcs);
  });
  afterEach(() => localStorage.clear());

  it('leads the administrator to the flow without reading the own PCs', async () => {
    signIn('owner');
    await own.load();
    expect(own.entry()).toBe('flow');
    expect(pcs).not.toHaveBeenCalled();
  });

  it('has no entry without a known role or without the TV module', async () => {
    expect(own.entry()).toBeNull();
    signIn('guest', 'ana', ['module:training']);
    await own.load();
    expect(own.entry()).toBeNull();
    expect(pcs).not.toHaveBeenCalled();
  });

  it.each([[[]], [[EMPTY]], [[PC]]])(
    'leads to the flow whatever PCs there are: %j',
    async (list) => {
      signIn('guest');
      expect(own.entry()).toBe('flow');
      pcs.mockResolvedValue(list);
      await own.load();
      expect(own.entry()).toBe('flow');
    },
  );

  it('knows which TV an own PC drives, and no other', async () => {
    signIn('guest');
    expect(own.drives('tv-ana')).toBe(false);
    await own.load();
    expect(own.drives('tv-ana')).toBe(true);
    expect(own.drives('tv-casa')).toBe(false);
    expect(own.drives(undefined)).toBe(false);
  });

  it('does not take the TV of a PC shared with the account as its own', async () => {
    signIn('guest');
    pcs.mockResolvedValue([{ ...PC, shared: true, inUse: true }]);
    await own.load();
    expect(own.drives('tv-ana')).toBe(false);
  });

  it('keeps what was known when a read fails', async () => {
    signIn('guest');
    await own.load();
    pcs.mockRejectedValue(new Error('rede'));
    await own.load();
    expect(own.drives('tv-ana')).toBe(true);
  });

  it('forgets the list when the account changes and drops a late answer of the previous one', async () => {
    signIn('guest');
    await own.load();
    let answer!: (list: AddPc[]) => void;
    pcs.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const late = own.load();
    signIn('guest', 'bia');
    expect(own.drives('tv-ana')).toBe(false);
    answer([PC]);
    await late;
    expect(own.drives('tv-ana')).toBe(false);
  });

  it('keeps the newest read when an older one answers last', async () => {
    signIn('guest');
    let answer!: (list: AddPc[]) => void;
    pcs.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const older = own.load();
    await own.load();
    answer([]);
    await older;
    expect(own.drives('tv-ana')).toBe(true);
  });

  it('lets the administrator choose the TV of a PC, and another account only of its own PC', async () => {
    signIn('owner');
    await expect(own.mayChoose('tv-casa')).resolves.toBe(true);
    signIn('guest', 'bia');
    await expect(own.mayChoose('tv-ana')).resolves.toBe(true);
    await expect(own.mayChoose('tv-casa')).resolves.toBe(false);
  });

  it('lets nobody without the TV module choose the TV of a PC', async () => {
    signIn('guest', 'ana', ['module:training']);
    await expect(own.mayChoose('tv-ana')).resolves.toBe(false);
  });
});

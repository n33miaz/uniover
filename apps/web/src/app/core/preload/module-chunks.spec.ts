import { MODULE_CHUNKS, addressParts, chunksOf, loadTogether } from './module-chunks';

const load = () => Promise.resolve();
const page = () => Promise.resolve();
const chunks = { '': { routes: load, page }, tv: { routes: load, page } };

describe('module chunks', () => {
  it('reads the parts of an address without the query and the fragment', () => {
    expect(addressParts('/tv/?painel=apps#x')).toEqual(['tv']);
    expect(addressParts('/compras/lista')).toEqual(['compras', 'lista']);
    expect(addressParts('/')).toEqual([]);
  });

  it('asks for the routes and the opening screen of an area, and only for the routes of an inner screen', () => {
    expect(chunksOf('/', chunks)).toEqual([load, page]);
    expect(chunksOf('/tv/', chunks)).toEqual([load, page]);
    expect(chunksOf('/tv/configurar', chunks)).toEqual([load]);
    expect(chunksOf('/conectar', chunks)).toEqual([]);
    expect(chunksOf('/constructor', chunks)).toEqual([]);
  });

  it('starts every file before any of them arrives', async () => {
    const started: string[] = [];
    let arrive!: () => void;
    const gate = new Promise<void>((resolve) => (arrive = resolve));
    const all = loadTogether([
      () => (started.push('routes'), gate),
      () => (started.push('page'), gate),
    ]);
    expect(started).toEqual(['routes', 'page']);
    arrive();
    expect(await all).toBe(true);
  });

  it('says that a file did not come, and never fails', async () => {
    expect(await loadTogether([load, () => Promise.reject(new Error('gone'))])).toBe(false);
  });

  it('knows every area of the app', () => {
    expect(Object.keys(MODULE_CHUNKS)).toEqual([
      '',
      'tv',
      'pc',
      'treino',
      'compras',
      'videos',
      'ajustes',
    ]);
  });
});

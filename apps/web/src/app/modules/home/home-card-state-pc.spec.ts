import type { PcStatus } from '../../core/modules/pc-availability';
import type { HomeStatus } from '../../core/status/home-status.port';
import { cardStateOf } from './home-card-state';

describe('cardStateOf: the PC in use', () => {
  const home: HomeStatus = {
    userName: null,
    agent: 'online',
    watcher: 'unknown',
    serviceDown: false,
    agentLinked: true,
    pcs: { online: 1, total: 2 },
  };
  const pc = (online: boolean, name?: string): PcStatus => ({
    available: true,
    online,
    apps: [],
    capabilities: [],
    volume: null,
    ...(name ? { name } : {}),
  });

  it('is told by its name, on or off, whatever the other PCs are', () => {
    expect(cardStateOf('pc', home, pc(true, 'Escritório'))).toEqual({
      label: 'Conectado a Escritório',
      on: true,
    });
    expect(cardStateOf('pc', home, pc(false, 'Escritório'))).toEqual({
      label: 'Sem conexão com Escritório',
      on: false,
    });
  });

  it('without a name, the count of always', () => {
    expect(cardStateOf('pc', home, pc(true))?.label).toBe('1 computador conectado');
  });

  it('is not told while nobody knows it', () => {
    const unknown: HomeStatus = { ...home, pcs: undefined };
    expect(cardStateOf('pc', unknown, pc(true, 'Escritório'))).toBeNull();
    const down = { ...unknown, agent: 'unknown' as const, serviceDown: true };
    expect(cardStateOf('pc', down, pc(true, 'Escritório'))).toBeNull();
    expect(cardStateOf('pc', home, null)?.label).toBe('1 computador conectado');
  });
});

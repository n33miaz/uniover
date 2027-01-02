import type { HomeStatus, AgentState } from '../../core/status/home-status.port';
import { cardStateOf } from './home-card-state';

const BASE: HomeStatus = {
  userName: null,
  agent: 'online',
  watcher: 'unknown',
  serviceDown: false,
  agentLinked: true,
};
const of = (online: number, total: number) => ({ online, total });

describe('cardStateOf', () => {
  describe('returns null for unsupported module ids', () => {
    it.each(['climate', 'training', 'shopping', 'videos', 'health', 'monitor', 'network', 'backup', 'notifications'])(
      'module %s',
      (id) => expect(cardStateOf(id, BASE)).toBeNull(),
    );
  });

  describe('returns null when the target module count is missing or total is 0', () => {
    it('tv: missing tvs', () => expect(cardStateOf('tv', BASE)).toBeNull());
    it('tv: tvs.total === 0', () => expect(cardStateOf('tv', { ...BASE, tvs: of(0, 0) })).toBeNull());
    it('pc: missing pcs', () => expect(cardStateOf('pc', BASE)).toBeNull());
    it('pc: pcs.total === 0', () => expect(cardStateOf('pc', { ...BASE, pcs: of(0, 0) })).toBeNull());
  });

  describe('returns null when online === 0 and agent is not offline', () => {
    it.each<AgentState>(['online', 'unknown'])('agent %s', (agent) => {
      expect(cardStateOf('tv', { ...BASE, agent, tvs: of(0, 2) })).toBeNull();
      expect(cardStateOf('pc', { ...BASE, agent, pcs: of(0, 2) })).toBeNull();
    });
  });

  describe('returns { on: false, label } when online === 0, total > 0, agent === offline', () => {
    it('tv', () => {
      const state = cardStateOf('tv', { ...BASE, agent: 'offline', tvs: of(0, 2) });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(false);
      expect(state!.label).toBe('Nenhuma TV conectada');
    });

    it('pc', () => {
      const state = cardStateOf('pc', { ...BASE, agent: 'offline', pcs: of(0, 2) });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(false);
      expect(state!.label).toBe('Nenhum computador conectado');
    });
  });

  describe('returns { on: true, label } when online > 0, passing only that module counts', () => {
    it('tv: online > 0, even if agent was offline', () => {
      const state = cardStateOf('tv', {
        ...BASE,
        agent: 'offline',
        tvs: of(1, 2),
        pcs: of(3, 3),
      });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(true);
      expect(state!.label).toBe('1 TV conectada');
    });

    it('pc: online > 0, even if agent was offline', () => {
      const state = cardStateOf('pc', {
        ...BASE,
        agent: 'offline',
        pcs: of(1, 2),
        tvs: of(3, 3),
      });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(true);
      expect(state!.label).toBe('1 computador conectado');
    });

    it('tv: multiple online TVs, pc count does not leak into label', () => {
      const state = cardStateOf('tv', {
        ...BASE,
        agent: 'online',
        tvs: of(2, 3),
        pcs: of(5, 5),
      });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(true);
      expect(state!.label).toBe('2 TVs conectadas');
    });

    it('pc: multiple online PCs, tv count does not leak into label', () => {
      const state = cardStateOf('pc', {
        ...BASE,
        agent: 'online',
        pcs: of(2, 3),
        tvs: of(5, 5),
      });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(true);
      expect(state!.label).toBe('2 computadores conectados');
    });

    it('tv: both online, only tv count used', () => {
      const state = cardStateOf('tv', {
        ...BASE,
        agent: 'online',
        tvs: of(1, 2),
        pcs: of(1, 2),
      });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(true);
      expect(state!.label).toBe('1 TV conectada');
    });

    it('pc: both online, only pc count used', () => {
      const state = cardStateOf('pc', {
        ...BASE,
        agent: 'online',
        pcs: of(1, 2),
        tvs: of(1, 2),
      });
      expect(state).not.toBeNull();
      expect(state!.on).toBe(true);
      expect(state!.label).toBe('1 computador conectado');
    });
  });
});

import { reachOf } from '../../core/status/device-reach';
import type { HomeStatus } from '../../core/status/home-status.port';
import { devicesLabel } from './home-devices-label';

const BASE: HomeStatus = {
  userName: null,
  agent: 'online',
  watcher: 'unknown',
  serviceDown: false,
  agentLinked: true,
};
const of = (online: number, total: number) => ({ online, total });

describe('devicesLabel', () => {
  it.each([
    [1, 0, '1 computador conectado'],
    [2, 0, '2 computadores conectados'],
    [0, 1, '1 TV conectada'],
    [0, 3, '3 TVs conectadas'],
    [1, 2, '1 computador e 2 TVs conectados'],
    [2, 1, '2 computadores e 1 TV conectados'],
  ])('%i PCs and %i TVs: %s', (pcs, tvs, text) =>
    expect(devicesLabel({ ...BASE, pcs: of(pcs, 3), tvs: of(tvs, 3) })).toBe(text),
  );

  it.each([
    [0, 1, 'Nenhuma TV conectada'],
    [1, 0, 'Nenhum computador conectado'],
    [1, 1, 'Nenhum computador ou TV conectado'],
  ])('off, with %i PCs and %i TVs in the account: %s', (pcs, tvs, text) =>
    expect(devicesLabel({ ...BASE, agent: 'offline', pcs: of(0, pcs), tvs: of(0, tvs) })).toBe(
      text,
    ),
  );

  it('does not say that nothing is connected while a TV cannot be told', () => {
    const reach = reachOf({ pcs: [false], tvs: [{ id: 'a', answers: null }], phone: [] });
    expect(devicesLabel({ ...BASE, ...reach })).toBe(
      'Estado dos computadores e TVs ainda não conhecido',
    );
  });

  it('tells a remembered state, a state not known and a service that does not answer', () => {
    expect(devicesLabel(BASE)).toBe('Conectado na última leitura');
    expect(devicesLabel({ ...BASE, agent: 'unknown' })).toBe(
      'Estado dos computadores e TVs ainda não conhecido',
    );
    expect(devicesLabel({ ...BASE, agent: 'unknown', serviceDown: true })).toBe(
      'Serviço sem resposta',
    );
  });
});

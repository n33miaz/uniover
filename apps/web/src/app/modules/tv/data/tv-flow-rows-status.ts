import { NEVER } from 'rxjs';
import { nativeError } from './transport/fake-tv-plugin';
import {
  type FlowState,
  type Row,
  SECOND,
  BACK_HOME,
  problem,
  HOT,
  AWAY,
  APP_ONLY,
  nothing,
  waits,
  answers,
  unpaired,
  pairsByPhone,
  silent,
  signIn,
} from './tv-flow-harness';

/** The rows of `tv-flow-table.spec.ts` for the TV in use. */
export const STATUS_ROWS: Readonly<Record<Extract<FlowState, `status:${string}`>, Row>> = {
  // The TV in use: ready, lost, in another network, refused.
  'status:hot': {
    shows: 'Conectada',
    tap: 'Desligar a TV',
    ways: [
      { how: 'the TV answers', reach: nothing },
      {
        how: 'the session sleeps, which the screen shows as ready',
        given: answers({ 'GET /state': { ...HOT, connection: 'hibernating' } }),
        reach: nothing,
      },
    ],
  },
  // Only `lastKnownStatus` tells it: the screen shows a session that sleeps as ready (above).
  'status:hibernating': { shows: '', ways: [] },
  'status:loading': {
    shows: 'Reconectando…',
    ways: [
      {
        how: 'the first reading gets no answer',
        given: answers({ 'GET /state': NEVER }),
        reach: nothing,
        wait: waits(8 * SECOND, 'status:unresponsive'),
      },
      {
        how: 'the list of TVs of another account is refused',
        reach: async (tv) => {
          tv.world.routes['GET /tvs'] = problem(500);
          signIn('outra', null);
          await tv.settle();
        },
        wait: waits(8 * SECOND, 'status:unresponsive'),
      },
      {
        how: 'the list of TVs of another account gets no answer',
        reach: async (tv) => {
          tv.world.routes['GET /tvs'] = NEVER;
          signIn('outra', null);
          await tv.settle();
        },
        wait: waits(8 * SECOND, 'status:unresponsive'),
      },
      {
        how: 'the phone does not say if it reaches its TV',
        given: (world) => {
          world.routes['GET /tvs'] = { items: [APP_ONLY] };
          world.phone({ velha: 'casa' }).wake.mockImplementation(silent);
        },
        reach: nothing,
        wait: waits(40 * SECOND, 'status:tv-off'),
      },
    ],
  },
  'status:unresponsive': {
    shows: 'TV sem Resposta',
    tap: 'Tentar',
    ways: [
      {
        how: 'the first reading missed its deadline',
        given: answers({ 'GET /state': NEVER }),
        reach: (tv) => tv.pass(9 * SECOND),
      },
      {
        how: 'the list of TVs of another account did not come',
        reach: async (tv) => {
          tv.world.routes['GET /tvs'] = problem(500);
          signIn('outra', null);
          await tv.settle();
          await tv.pass(9 * SECOND);
        },
      },
      {
        how: 'the TV was turning on and never answered',
        tap: 'Ligar a TV',
        reach: async (tv) => {
          tv.world.routes['GET /state'] = { ...HOT, connection: 'waking' };
          await tv.told({ connection: 'waking' });
          await tv.pass(61 * SECOND);
        },
      },
    ],
  },
  'status:trying': {
    shows: 'Estado do controle',
    ways: [
      {
        how: 'the PC is off, and the new try gets no answer',
        given: answers({
          'GET /state': { ...AWAY, agentOnline: false, offlineSince: '2026-10-19T14:02:00Z' },
        }),
        reach: async (tv) => {
          tv.world.routes['GET /state'] = NEVER;
          await tv.tap('Tentar');
        },
        wait: waits(25 * SECOND, 'status:pc-off'),
      },
      {
        how: 'the first reading got no answer, and neither does the new try',
        given: answers({ 'GET /state': NEVER }),
        reach: async (tv) => {
          await tv.pass(9 * SECOND);
          await tv.tap('Tentar');
        },
        wait: waits(25 * SECOND, 'status:unresponsive'),
      },
    ],
  },
  'status:tv-waking': {
    shows: 'Ligando',
    ways: [
      {
        how: 'the TV is turning on and never answers',
        reach: (tv) => tv.told({ connection: 'waking' }),
        wait: waits(60 * SECOND, 'status:unresponsive', 'Ligar a TV'),
      },
    ],
  },
  'status:tv-off': {
    shows: 'TV desligada',
    tap: 'Ligar a TV',
    ways: [
      {
        how: 'the TV does not answer the phone that controls it, and its PC is off',
        shows: 'TV sem Resposta',
        given: (world) => {
          world.routes['GET /state'] = { ...AWAY, agentOnline: false };
          world.phone({ velha: 'casa' }).wake.mockRejectedValue(nativeError('unreachable'));
        },
        reach: nothing,
      },
      {
        how: 'the PC says that the TV is off',
        given: answers({ 'GET /state': { ...HOT, power: 'off' } }),
        reach: nothing,
      },
    ],
  },
  'status:tv-unreachable': {
    shows: 'TV sem Resposta',
    tap: 'Ligar a TV',
    ways: [
      {
        how: 'the TV is off or moved to another network',
        given: answers({ 'GET /state': AWAY }),
        reach: nothing,
      },
    ],
  },
  'status:permission-needed': {
    shows: 'Aceite na TV',
    tap: 'Pedir',
    ways: [
      {
        how: 'the TV did not accept the PC',
        given: answers({
          'GET /state': AWAY,
          'GET /permission': { items: [{ tvId: 'casa', name: 'Casa' }] },
        }),
        reach: nothing,
      },
    ],
  },
  'status:not-paired': {
    shows: 'Pareie a TV',
    tap: 'Parear',
    ways: [{ how: 'the TV refuses the PC', given: unpaired(), reach: nothing }],
  },
  'status:pc-off': {
    shows: 'Falha ao Conectar',
    tap: 'Tentar',
    ways: [
      {
        how: 'the server knows since when the PC is off',
        given: answers({
          'GET /state': { ...AWAY, agentOnline: false, offlineSince: '2026-10-19T14:02:00Z' },
        }),
        reach: nothing,
      },
    ],
  },
  'status:agent-off': {
    shows: 'Falha ao Conectar',
    tap: 'Tentar',
    ways: [
      {
        how: 'the server only knows that the PC is off',
        given: answers({ 'GET /state': problem(503, 'agent-offline') }),
        reach: nothing,
      },
    ],
  },
  'status:unconfigured': {
    shows: 'Nenhuma TV Configurada',
    tap: 'Configurar TV',
    ways: [
      {
        how: 'no PC was chosen for the TV',
        given: answers({
          'GET /state': problem(503, 'agent-not-configured'),
          'POST /wake': problem(503, 'agent-not-configured'),
        }),
        reach: nothing,
      },
    ],
  },
  'status:offline': {
    shows: 'Sem Conexão',
    leave: BACK_HOME,
    ways: [
      {
        how: 'this device has no network',
        reach: async (tv) => {
          tv.world.online.set(false);
          tv.world.serverState.set('offline');
          await tv.settle();
        },
      },
    ],
  },
  'status:app-unpaired': {
    shows: 'Falta parear',
    tap: 'Parear este celular',
    ways: [{ how: 'another phone paired the TV', given: pairsByPhone(), reach: nothing }],
  },
  'status:app-only': {
    shows: 'Esta TV funciona só pelo app Android',
    leave: BACK_HOME,
    ways: [
      {
        how: 'a TV without a PC, seen in a browser',
        given: answers({ 'GET /tvs': { items: [APP_ONLY] } }),
        reach: nothing,
      },
    ],
  },
};

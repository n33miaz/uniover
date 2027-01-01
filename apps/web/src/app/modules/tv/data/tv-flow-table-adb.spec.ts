import { NEVER } from 'rxjs';
import {
  type FlowState,
  type Row,
  SECOND,
  problem,
  agentError,
  APP_ONLY,
  nothing,
  waits,
  silent,
  asksAdb,
  adbAnswers,
  describeFlow,
  HOT,
} from './tv-flow-harness';

/** The rows of `tv-flow-table.spec.ts` for the permission on the TV. */
const TABLE: Readonly<Record<Extract<FlowState, `adb:${string}`>, Row>> = {
  // The permission on the TV, for the apps.
  'adb:intro': {
    shows: 'Aceite na TV',
    tap: 'Pedir',
    ways: [
      {
        how: 'the TV forgot the PC',
        reach: (tv) => tv.told({ adbPermission: 'missing', adbPermissionReason: 'tv_forgot' }),
      },
    ],
  },
  'adb:asking': {
    shows: 'Aceite na TV',
    ways: [
      {
        how: 'the PC does not answer',
        given: adbAnswers(NEVER),
        reach: asksAdb,
        wait: waits(45 * SECOND, 'adb:noanswer'),
      },
      {
        how: 'the PC does not say if it took the new device as the TV',
        given: adbAnswers(agentError('adb_device_changed'), { 'POST /adb/rebind': NEVER }),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.tap('É a Mesma TV', 'Sim, É a Mesma');
        },
        wait: waits(45 * SECOND, 'adb:noanswer'),
      },
      {
        how: 'the TV does not answer the phone',
        given: (world) => {
          world.routes['GET /tvs'] = { items: [APP_ONLY] };
          world.phone({ velha: 'casa' }).allowAdb.mockImplementation(silent);
        },
        reach: async (tv) => {
          tv.world.plugin!.state('velha', { adb: 'missing' });
          await tv.settle();
          await tv.tap('Pedir');
        },
        wait: waits(45 * SECOND, 'adb:unreachable'),
      },
    ],
  },
  'adb:on-the-tv': {
    shows: 'Aceite na TV',
    ways: [
      {
        how: 'nobody accepts',
        given: adbAnswers(NEVER, { 'GET /state': { ...HOT, adbPermission: 'pending' } }),
        reach: nothing,
        wait: waits(100 * SECOND, 'adb:expired'),
      },
    ],
  },
  'adb:noanswer': {
    shows: 'Sem Resposta',
    tap: 'Tentar',
    ways: [{ how: 'the PC is off', given: adbAnswers(problem(503)), reach: asksAdb }],
  },
  'adb:unreachable': {
    shows: 'A TV está desligada ou em outra rede.',
    tap: 'Tentar',
    ways: [
      {
        how: 'the TV is off or moved to another network',
        given: adbAnswers(agentError('adb_unreachable')),
        reach: asksAdb,
      },
    ],
  },
  'adb:expired': {
    shows: 'Ninguém Aceitou',
    tap: 'Pedir',
    ways: [
      {
        how: 'the question left the TV',
        reach: async (tv) => {
          await tv.told({ adbPermission: 'pending' });
          await tv.told({ adbPermission: 'missing' });
        },
      },
    ],
  },
  'adb:failed': {
    shows: 'Falha ao Conectar',
    tap: 'Tentar',
    ways: [{ how: 'the API fails', given: adbAnswers(problem(500)), reach: asksAdb }],
  },
  'adb:outdated': {
    shows: 'Atualize o PC',
    tap: 'Tentar',
    ways: [
      {
        how: 'the PC is older than the question about the same TV',
        given: adbAnswers(agentError('adb_device_changed'), {
          'POST /adb/rebind': problem(409, 'adb-rebind-unsupported'),
        }),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.tap('É a Mesma TV');
          await tv.tap('Sim, É a Mesma');
        },
      },
    ],
  },
  'adb:noprompt': {
    shows: 'A TV não mostrou o pedido.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the debugging of the TV is off',
        given: adbAnswers(agentError('adb_unauthorized'), {
          'GET /state': { ...HOT, adbPermission: 'missing' },
        }),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.pass(4 * SECOND);
        },
      },
    ],
  },
  'adb:refused': {
    shows: 'A TV recusou o UniOver.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'somebody refused on the TV',
        reach: async (tv) => {
          await tv.told({ adbPermission: 'pending' });
          await tv.told({ adbPermission: 'missing', adbPermissionReason: 'tv_refused' });
        },
      },
    ],
  },
  'adb:notfound': {
    shows: 'Outro aparelho respondeu no endereço da TV.',
    tap: 'É a Mesma TV',
    ways: [
      {
        how: 'another device has the address of the TV',
        given: adbAnswers(agentError('adb_device_changed')),
        reach: asksAdb,
      },
    ],
  },
  'adb:confirmsame': {
    shows: 'Esta é a mesma TV?',
    tap: 'Sim, É a Mesma',
    ways: [
      {
        how: 'the person says it is the same TV',
        given: adbAnswers(agentError('adb_device_changed')),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.tap('É a Mesma TV');
        },
      },
    ],
  },
};

describeFlow('the flow of a TV: the permission on the TV ends or has a way out', TABLE, []);

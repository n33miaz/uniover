import { NEVER } from 'rxjs';
import { nativeError } from './transport/fake-tv-plugin';
import {
  type FlowState,
  type Row,
  type Way,
  SECOND,
  problem,
  agentError,
  NOT_PAIRED,
  ANDROID,
  waits,
  finds,
  answers,
  byPhone,
  silent,
  toTheCode,
  pairRefuses,
  switchFails,
  signIn,
  FRESH_PC,
  SAMSUNG,
} from './tv-flow-harness';

/** The TV of the phone answers the question with this code of the app. */
const phoneTells = (how: string, error: string): Way => ({
  how,
  given: byPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
  reach: async (tv) => {
    await tv.toAccept();
    tv.world.plugin!.pairing({ id: 'f1', phase: 'failed', error });
    await tv.settle();
  },
});

/** The rows of `tv-flow-table.spec.ts` for adding a TV: the accept on the TV and its failures. */
export const ACCEPT_ROWS: Readonly<
  Record<Extract<FlowState, `accept:${string}` | `failure:${string}`>, Row>
> = {
  'accept:switching': {
    shows: 'O PC está passando para esta TV.',
    ways: [
      {
        how: 'the PC does not answer the request',
        given: finds({ ...SAMSUNG, controlled: false }, { 'POST /tvs/nearby/select': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(40 * SECOND, 'failure:timeout'),
      },
      {
        how: 'the PC never shows the TV as its own',
        given: finds(
          { ...SAMSUNG, controlled: false },
          { 'POST /tvs/nearby/select': { status: 'ok' } },
        ),
        reach: (tv) => tv.toAccept(),
        wait: waits(120 * SECOND, 'failure:switch'),
      },
    ],
  },
  'accept:creating': {
    shows: 'Falando com a TV...',
    ways: [
      {
        how: 'the API does not say if the TV was created',
        given: answers({ 'POST /tvs': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(30 * SECOND, 'failure:failed'),
      },
      {
        how: 'the API does not say if the TV of the PC still knows it',
        given: finds(ANDROID, {
          'GET /config': { agents: [{ slug: 'pc-casa', name: 'pc-de-casa', online: true }] },
          'GET /state': NOT_PAIRED,
        }),
        reach: async (tv) => {
          await tv.openAdd();
          tv.world.routes['GET /state'] = NEVER;
          await tv.tap('TCL');
        },
        wait: waits(15 * SECOND, 'failure:failed'),
      },
    ],
  },
  'accept:asking': {
    shows: 'A TV vai mostrar',
    ways: [
      {
        how: 'the PC does not say if the TV shows the question',
        given: answers({ 'POST /permission/request': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(18 * SECOND, 'failure:failed'),
      },
      {
        how: 'the PC does not say if the TV shows the code',
        given: finds(ANDROID, { 'POST /pair': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(40 * SECOND, 'failure:timeout'),
      },
      {
        how: 'the TV does not answer the phone',
        given: byPhone((plugin) => plugin.pairStart.mockImplementation(silent)),
        reach: (tv) => tv.toAccept(),
        wait: waits(40 * SECOND, 'failure:timeout'),
      },
    ],
  },
  'accept:waiting': {
    shows: 'Aguardando você aceitar na TV.',
    ways: [
      {
        how: 'nobody accepts, and the API cannot tell',
        reach: (tv) => tv.toAccept(),
        wait: waits(60 * SECOND, 'accept:confirm'),
      },
      {
        how: 'nobody accepts, and the phone tells',
        given: byPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: (tv) => tv.toAccept(),
        wait: waits(60 * SECOND, 'accept:expired'),
      },
    ],
  },
  'accept:confirm': {
    shows: 'O aviso sumiu da TV',
    tap: 'Já aceitei',
    ways: [
      {
        how: 'the question left the TV',
        reach: async (tv) => {
          await tv.toAccept();
          await tv.pass(63 * SECOND);
        },
      },
    ],
  },
  'accept:expired': {
    shows: 'O aviso sumiu da TV',
    tap: 'Mostrar de novo',
    ways: [
      {
        how: 'the phone knows that nobody accepted',
        given: byPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: async (tv) => {
          await tv.toAccept();
          await tv.pass(61 * SECOND);
        },
      },
    ],
  },
  'accept:code': {
    shows: 'Código da TV (0-9 e A-F)',
    ways: [
      {
        how: 'the PC waits for the code',
        given: finds(ANDROID),
        reach: (tv) => tv.toAccept(),
        wait: waits(180 * SECOND, 'failure:code'),
      },
      {
        how: 'the phone waits for the code',
        given: byPhone(),
        reach: (tv) => tv.toAccept(),
        wait: waits(180 * SECOND, 'failure:code'),
      },
    ],
  },
  'failure:taken': {
    shows: 'Este PC já controla uma TV.',
    tap: 'Entendi',
    ways: [
      {
        how: 'the API knows a TV this list does not',
        given: answers({ 'POST /tvs': problem(409) }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:unreachable': {
    shows: 'A TV não respondeu',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the TV does not answer the PC',
        given: answers({ 'POST /permission/request': agentError('tv_unreachable') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:refused': {
    shows: 'A TV recusou este celular',
    tap: 'Tentar de novo',
    ways: [phoneTells('somebody refused on the TV', 'refused')],
  },
  'failure:blocked': {
    shows: 'A TV recusou sem perguntar',
    tap: 'Tentar de novo',
    ways: [phoneTells('the TV refused with nothing on its screen', 'refused_at_once')],
  },
  'failure:standby': {
    shows: 'A TV está desligada',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the TV tells the phone that it is off',
        given: byPhone((plugin) => plugin.pairStart.mockRejectedValue(nativeError('tv_off'))),
        reach: (tv) => tv.toAccept(),
      },
      {
        how: 'the TV is in standby',
        given: answers({ 'POST /permission/request': agentError('tv_standby') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:unsupported': {
    shows: 'O PC precisa de atualização',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the PC cannot ask',
        given: answers({ 'POST /permission/request': problem(409, 'permission-unsupported') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:code': {
    shows: 'O código não serviu',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the TV refuses the code',
        given: finds(ANDROID, { 'POST /pair': toTheCode(agentError('invalid_code')) }),
        reach: async (tv) => {
          await tv.toAccept();
          await tv.type('input.code', 'A3F09C');
        },
      },
    ],
  },
  'failure:wait': {
    shows: 'Espere um pouco',
    tap: 'Tentar de novo',
    ways: [pairRefuses('two codes were asked too fast', problem(429))],
  },
  'failure:stepup': {
    shows: 'A passkey não foi confirmada.',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the passkey was closed',
        given: answers({ 'POST /tvs': problem(403, 'step-up-required') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:timeout': {
    shows: 'A TV demorou para responder',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the request for the code missed its deadline',
        given: finds(ANDROID, { 'POST /pair': NEVER }),
        reach: async (tv) => {
          await tv.toAccept();
          await tv.pass(41 * SECOND);
        },
      },
    ],
  },
  'failure:offline': {
    shows: 'O PC não respondeu',
    tap: 'Tentar de novo',
    ways: [switchFails('the PC went off before the switch', 'offline')],
  },
  'failure:gone': {
    shows: 'A TV sumiu da rede',
    tap: 'Procurar de novo',
    ways: [switchFails('the TV left the network of the PC', 'not_found')],
  },
  'failure:switch': {
    shows: 'O PC não trocou de TV',
    tap: 'Tentar de novo',
    ways: [
      {
        ...switchFails('the PC never confirmed', 'ok'),
        reach: async (tv) => {
          await tv.toAccept();
          await tv.pass(121 * SECOND);
        },
      },
    ],
  },
  'failure:permission': {
    shows: 'Sua conta não conecta TVs',
    leave: 'Entendi',
    ways: [
      {
        how: 'the account lost the control of the TV on the way',
        given: (world) => {
          world.permissions = ['module:tv', 'tv:control'];
          world.routes['GET /config/agent'] = { agents: [{ ...FRESH_PC, tvId: 'casa' }] };
          world.routes['GET /tvs/nearby'] = {
            status: 'ok',
            items: [{ ...SAMSUNG, controlled: false }],
          };
        },
        reach: async (tv) => {
          await tv.openAdd();
          const go = tv.find('Samsung')!;
          signIn('1', ['module:tv']);
          go.click();
          await tv.settle();
        },
      },
    ],
  },
  'failure:failed': {
    shows: 'Não deu para conectar',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the API fails',
        given: answers({ 'POST /tvs': problem(500) }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
};

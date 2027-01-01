import { NEVER } from 'rxjs';
import { nativeError } from './transport/fake-tv-plugin';
import {
  type FlowState,
  type Row,
  SECOND,
  BACK_HOME,
  problem,
  agentError,
  HOT,
  NOT_PAIRED,
  AWAY,
  APP_ONLY,
  ANDROID,
  nothing,
  waits,
  finds,
  answers,
  byPhone,
  unpaired,
  pairsByPhone,
  startPhonePairing,
  silent,
  toTheCode,
  failsWith,
  pairRefuses,
  pairSheetRefuses,
  switchFails,
  signIn,
  describeFlow,
  CASA,
  FRESH_PC,
  SAMSUNG,
} from './tv-flow-harness';

const TABLE: Readonly<Record<Exclude<FlowState, `adb:${string}` | `pc:${string}`>, Row>> = {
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

  // Adding a TV.
  'add:reading-pcs': {
    shows: 'Procurando TVs',
    ways: [
      {
        how: 'the list of PCs gets no answer',
        given: answers({ 'GET /config': NEVER }),
        reach: (tv) => tv.openAdd(),
        wait: waits(40 * SECOND, 'add:pcs-failed'),
      },
    ],
  },
  'add:pcs-failed': {
    shows: 'Não deu para procurar',
    tap: 'Tentar de novo',
    ways: [
      {
        how: 'the list of PCs is refused',
        given: answers({ 'GET /config': problem(500) }),
        reach: (tv) => tv.openAdd(),
      },
    ],
  },
  'add:no-way': {
    shows: 'Ligue um PC da casa',
    tap: 'Procurar de novo',
    ways: [
      {
        how: 'every PC is off',
        given: answers({ 'GET /config': { agents: [{ ...FRESH_PC, online: false }] } }),
        reach: (tv) => tv.openAdd(),
      },
      {
        how: 'the account has no PC',
        given: answers({ 'GET /config': { agents: [] } }),
        reach: (tv) => tv.openAdd(),
      },
    ],
  },
  'scan:searching': {
    shows: 'Procurando TVs',
    ways: [
      {
        how: 'the PC gets no answer',
        given: answers({ 'GET /tvs/nearby': NEVER }),
        reach: (tv) => tv.openAdd(),
        wait: waits(40 * SECOND, 'scan:timeout'),
      },
      {
        how: 'the phone gets no answer',
        given: byPhone((plugin) => plugin.discover.mockImplementation(silent)),
        reach: (tv) => tv.openAdd(),
        wait: waits(40 * SECOND, 'scan:timeout'),
      },
    ],
  },
  'scan:timeout': {
    shows: 'O PC não respondeu',
    tap: 'Procurar de novo',
    ways: [
      {
        how: 'the search missed its deadline',
        given: answers({ 'GET /tvs/nearby': NEVER }),
        reach: async (tv) => {
          await tv.openAdd();
          await tv.pass(41 * SECOND);
        },
      },
    ],
  },
  'scan:offline': {
    shows: 'O PC não respondeu',
    tap: 'Procurar de novo',
    ways: [failsWith('the PC went off', { status: 'offline' })],
  },
  'scan:unsupported': {
    shows: 'O PC precisa de atualização',
    tap: 'Procurar de novo',
    ways: [failsWith('the PC is old', { status: 'unsupported' })],
  },
  'scan:busy': {
    shows: 'O PC já está procurando',
    tap: 'Procurar de novo',
    ways: [failsWith('another search is on', { status: 'busy' })],
  },
  'scan:failed': {
    shows: 'A procura falhou',
    tap: 'Procurar de novo',
    ways: [failsWith('the API fails', problem(500))],
  },
  'add:found': {
    shows: 'Toque na sua TV',
    tap: 'Samsung',
    ways: [{ how: 'one TV answers', reach: (tv) => tv.openAdd() }],
  },
  'add:none': {
    shows: 'Nenhuma TV encontrada',
    tap: 'Procurar de novo',
    ways: [
      {
        how: 'no TV answers',
        given: answers({ 'GET /tvs/nearby': { status: 'ok', items: [] } }),
        reach: (tv) => tv.openAdd(),
      },
    ],
  },
  'add:swap': {
    shows: 'Trocar de TV?',
    tap: 'Trocar',
    ways: [
      {
        how: 'the PC controls another TV',
        given: finds(
          { ...SAMSUNG, controlled: false },
          { 'GET /config': { agents: [{ slug: 'pc-casa', name: 'pc-de-casa', online: true }] } },
        ),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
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
  'add:done': {
    shows: 'TV conectada',
    tap: 'Abrir o controle',
    ways: [
      {
        how: 'the TV accepted',
        reach: async (tv) => {
          await tv.toAccept();
          await tv.tap('Já aceitei');
        },
      },
      {
        how: 'the TV accepted the phone, which then does not tell its TVs again',
        given: byPhone(),
        reach: async (tv) => {
          await tv.toAccept();
          tv.world.plugin!.list.mockImplementation(silent);
          await tv.type('input.code', 'A3F09C');
          await tv.pass(11 * SECOND);
        },
      },
    ],
  },
  'add:saving': {
    shows: 'TV conectada',
    ways: [
      {
        how: 'the list of TVs gets no answer',
        reach: async (tv) => {
          await tv.toAccept();
          await tv.tap('Já aceitei');
          tv.world.routes['GET /tvs'] = NEVER;
          await tv.tap('Abrir o controle');
        },
        wait: waits(40 * SECOND, 'closed'),
      },
      {
        how: 'the phone does not say which TV it is',
        given: (world) => {
          byPhone()(world);
          // No other TV of the account may be this one, so nothing is asked of the person.
          world.routes['GET /tvs'] = { items: [{ ...CASA, kind: 'roku' }] };
        },
        reach: async (tv) => {
          await tv.toAccept();
          await tv.type('input.code', 'A3F09C');
          tv.world.plugin!.accountHash.mockImplementation(silent);
          await tv.tap('Abrir o controle');
        },
        wait: waits(10 * SECOND, 'closed'),
      },
    ],
  },

  // Pairing again a TV that refuses the PC or the phone.
  'pair:asking': {
    shows: 'A TV vai mostrar um código na tela.',
    ways: [
      {
        how: 'the PC does not answer',
        given: unpaired({ 'POST /pair': NEVER }),
        reach: (tv) => tv.toPairCode(),
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
      {
        how: 'the TV does not answer the phone',
        given: pairsByPhone((plugin) => plugin.pairStart.mockImplementation(silent)),
        reach: startPhonePairing,
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
    ],
  },
  'pair:searching': {
    shows: 'Procurando a TV',
    ways: [
      {
        how: 'the phone does not end the search',
        given: pairsByPhone((plugin) => plugin.discover.mockImplementation(silent)),
        reach: startPhonePairing,
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
    ],
  },
  'pair:choose': {
    shows: 'Qual É a TV?',
    tap: 'Quarto',
    ways: [
      {
        how: 'the phone finds two',
        given: pairsByPhone((plugin) =>
          plugin.discover.mockResolvedValue({
            tvs: [
              { id: 'f1', family: 'android', name: 'Sala' },
              { id: 'f2', family: 'android', name: 'Quarto' },
            ],
          }),
        ),
        reach: startPhonePairing,
      },
    ],
  },
  'pair:entry': {
    shows: 'Digite o código que aparece na TV.',
    ways: [
      {
        how: 'the PC waits for the code',
        given: unpaired(),
        reach: (tv) => tv.toPairCode(),
        wait: waits(180 * SECOND, 'pair:refused'),
      },
      {
        how: 'the phone waits for the code',
        given: pairsByPhone(),
        reach: startPhonePairing,
        wait: waits(180 * SECOND, 'pair:refused'),
      },
    ],
  },
  'pair:pairing': {
    shows: 'Pareando…',
    ways: [
      {
        how: 'the PC does not answer',
        given: unpaired({ 'POST /pair': toTheCode(NEVER) }),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
        },
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
      {
        how: 'the TV took the code and stays not paired',
        given: unpaired(),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
        },
        wait: waits(20 * SECOND, 'pair:unconfirmed'),
      },
      {
        how: 'the TV does not answer the phone',
        given: pairsByPhone((plugin) => plugin.pairFinish.mockImplementation(silent)),
        reach: async (tv) => {
          await startPhonePairing(tv);
          await tv.type('input.code', 'A3F09C');
        },
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
    ],
  },
  'pair:allow': {
    shows: 'Aceite na TV',
    ways: [
      {
        how: 'nobody accepts',
        given: pairsByPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: startPhonePairing,
        wait: waits(60 * SECOND, 'pair:expired'),
      },
    ],
  },
  'pair:confirm': {
    shows: 'Foi na Sua TV?',
    tap: 'Não',
    ways: [
      {
        how: 'the TV that accepted does not have the saved certificate',
        given: (world) => {
          world.routes['GET /state'] = { ...AWAY, agentOnline: false };
          const plugin = world.phone({ velha: 'casa' });
          plugin.wake.mockRejectedValue(nativeError('not_paired'));
          plugin.pairStart.mockResolvedValue({ method: 'allow' });
        },
        reach: async (tv) => {
          await tv.tap('Parear');
          const accepted = { id: 'n1', family: 'android', name: 'Sala' };
          tv.world.plugin!.pairing({ id: 'f1', phase: 'done', tv: accepted });
          await tv.pass(SECOND);
        },
      },
    ],
  },
  'pair:done': {
    shows: 'TV Pareada',
    tap: 'Pronto',
    ways: [
      {
        how: 'the TV accepted the code',
        given: unpaired(),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
          tv.world.routes['GET /state'] = HOT;
          await tv.told(HOT);
          await tv.pass(SECOND);
        },
        wait: waits(2 * SECOND, 'closed'),
      },
    ],
  },
  'pair:expired': {
    shows: 'Ninguém Aceitou na TV',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the question left the TV',
        given: pairsByPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: async (tv) => {
          await startPhonePairing(tv);
          await tv.pass(61 * SECOND);
        },
      },
    ],
  },
  'pair:another': {
    shows: 'É Outra TV da Sua Conta',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the TV found is another one of the account',
        given: (world) => {
          world.routes['GET /tvs'] = {
            items: [APP_ONLY, { ...APP_ONLY, id: 'quarto', name: 'Quarto', isDefault: false }],
          };
          world.phone({ n1: 'quarto' });
        },
        reach: async (tv) => {
          await startPhonePairing(tv);
          await tv.type('input.code', 'A3F09C');
        },
      },
    ],
  },
  'pair:unreachable': {
    shows: 'A TV Não Respondeu',
    tap: 'Tentar de Novo',
    ways: [pairSheetRefuses('the PC is off', problem(503, 'agent-offline'))],
  },
  'pair:refused': {
    shows: 'O código não serviu ou venceu.',
    tap: 'Mostrar Outro Código',
    ways: [pairSheetRefuses('the TV closed the pairing', agentError('pair_closed'))],
  },
  'pair:unconfirmed': {
    shows: 'A TV Não Aceitou',
    tap: 'Mostrar Outro Código',
    ways: [
      {
        how: 'the TV stayed not paired',
        given: unpaired(),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
          await tv.pass(21 * SECOND);
        },
      },
    ],
  },
  'pair:wait': {
    shows: 'Espere um Instante',
    tap: 'Mostrar Outro Código',
    ways: [pairSheetRefuses('two codes were asked too fast', problem(429))],
  },
  'pair:failed': {
    shows: 'Não Deu Certo',
    tap: 'Tentar de Novo',
    ways: [pairSheetRefuses('the API fails', problem(500))],
  },
  'pair:unsupported': {
    shows: 'Pareamento Indisponível',
    leave: 'Fechar',
    ways: [pairSheetRefuses('the PC is old', problem(409, 'pair-unsupported'))],
  },
  'pair:elsewhere': {
    shows: 'O PC Está em Outra TV',
    tap: 'Escolher Esta TV',
    ways: [
      {
        how: 'the PC drives another TV, and the account may choose this one',
        given: (world) => {
          world.mayChoose = true;
          unpaired({ 'POST /pair': agentError('tv_not_selected') })(world);
        },
        reach: (tv) => tv.toPairCode(),
      },
    ],
  },
  'pair:elsewhereLocked': {
    shows: 'Peça a quem cuida do PC para escolher esta TV.',
    leave: 'Fechar',
    ways: [
      pairSheetRefuses('the PC drives another TV of someone else', agentError('tv_not_selected')),
    ],
  },
  'pair:forbidden': {
    shows: 'Só Quem Administra',
    leave: 'Fechar',
    ways: [pairSheetRefuses('the account may not pair', problem(403, 'forbidden'))],
  },
};

describeFlow('the flow of a TV: every state ends or has a way out', TABLE, ['status:hibernating']);

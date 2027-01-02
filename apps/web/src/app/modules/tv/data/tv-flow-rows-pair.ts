import { NEVER } from 'rxjs';
import { nativeError } from './transport/fake-tv-plugin';
import {
  AWAY,
  type FlowState,
  type Row,
  SECOND,
  problem,
  agentError,
  HOT,
  APP_ONLY,
  waits,
  unpaired,
  pairsByPhone,
  startPhonePairing,
  silent,
  toTheCode,
  pairSheetRefuses,
} from './tv-flow-harness';

/** The rows of `tv-flow-table.spec.ts` for pairing again. */
export const PAIR_ROWS: Readonly<Record<Extract<FlowState, `pair:${string}`>, Row>> = {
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

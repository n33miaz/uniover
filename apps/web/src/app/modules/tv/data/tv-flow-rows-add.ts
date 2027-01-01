import { NEVER } from 'rxjs';
import {
  type FlowState,
  type Row,
  SECOND,
  problem,
  waits,
  finds,
  answers,
  byPhone,
  silent,
  failsWith,
  CASA,
  FRESH_PC,
  SAMSUNG,
} from './tv-flow-harness';

/** The rows of `tv-flow-table.spec.ts` for adding a TV: the search and the end. */
export const ADD_ROWS: Readonly<
  Record<Extract<FlowState, `add:${string}` | `scan:${string}`>, Row>
> = {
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
};

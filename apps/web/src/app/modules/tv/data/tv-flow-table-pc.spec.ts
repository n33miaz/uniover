import { NEVER } from 'rxjs';
import { nativeError } from './transport/fake-tv-plugin';
import {
  APP_ONLY,
  FRESH_PC,
  type FlowState,
  type Row,
  SECOND,
  type Way,
  describeFlow,
  problem,
  waits,
} from './tv-flow-harness';

const TV = { ...APP_ONLY, kind: 'samsung', isOwner: true };
const QUARTO = {
  ...TV,
  id: 'quarto',
  name: 'Quarto',
  appOnly: undefined,
  agentSlug: FRESH_PC.slug,
};
const OFFER = {
  status: 'ok',
  agentId: FRESH_PC.slug,
  tvId: 'nearby-1',
  transferId: '00000000-0000-4000-8000-000000000001',
  publicKey: 'chave-publica-inventada',
};
const BEGIN = 'POST /tvs/casa/phone-access';
const PUT = `${BEGIN}/put`;
const SCAN = 'GET /tvs/nearby';
const SELECT = 'POST /tvs/nearby/select';
const ELSEWHERE = { [BEGIN]: { status: 'tv_not_selected' } };
const samsung = (id: string, controlled = false) => ({ id, kind: 'samsung', name: id, controlled });
const sees = (...items: object[]) => ({ [SCAN]: { status: 'ok', items } });
const BOTH = sees(samsung('a', true), samsung('b'));

type Routes = Record<string, unknown>;
/** The app gives the permission, the account owns the TV and one PC is on. */
const way = (
  how: string,
  routes: Routes,
  taps: readonly string[] = [],
  more: Partial<Way> = {},
): Way => ({
  how,
  given: (world) => {
    world.phone({ n1: 'casa' }, 'samsung').givesPermission();
    Object.assign(
      world.routes,
      {
        'GET /tvs': { items: [TV, QUARTO] },
        'GET /config/agent': { agents: [FRESH_PC] },
        [BEGIN]: OFFER,
        [PUT]: { status: 'ok' },
      },
      routes,
    );
  },
  reach: (tv) => tv.tap('Mais opções', 'Usar Também pelo PC', ...taps),
  ...more,
});
const TYPE = 'Digitar Código';
const begins = (shows: string, status: string, button: 'tap' | 'leave' = 'tap'): Row => ({
  shows,
  [button]: button === 'tap' ? 'Tentar de Novo' : 'Fechar',
  ways: [way(`the API says ${status}`, { [BEGIN]: { status } })],
});
const ends = (shows: string, status: string, button: 'tap' | 'leave' = 'tap'): Row => ({
  shows,
  [button]: button === 'tap' ? 'Tentar de Novo' : 'Fechar',
  ways: [way(`the PC says ${status}`, { [PUT]: { status } }, [TYPE])],
});
const refuses = (shows: string, code: string, button: string, leaves = true): Row => ({
  shows,
  [leaves ? 'leave' : 'tap']: button,
  ways: [
    {
      ...way(`the app says ${code}`, {}),
      reach: async (tv) => {
        await tv.tap('Mais opções', 'Usar Também pelo PC');
        const plugin = tv.world.plugin!;
        plugin.givesPermission().mockRejectedValue(nativeError(code));
        await tv.tap(TYPE);
      },
    },
  ],
});
const refused = (route: string, status: number, taps: readonly string[] = []) =>
  way(`the API refuses with ${status}`, { [route]: problem(status) }, taps);

/** The PC says it is on another TV only until it switches. */
const ELSEWHERE_ONCE = (): Routes => {
  let asked = 0;
  return { [BEGIN]: () => (asked++ === 0 ? { status: 'tv_not_selected' } : OFFER) };
};
/** The PC leaves TV `a` for TV `b` when asked, and goes back unless it is `lost`: each search shows the one it drives. */
function switches(
  how: string,
  routes: Routes,
  taps: readonly string[],
  more: Partial<Way> = {},
  lost = false,
): Way {
  const first = way(how, routes, taps, more);
  return {
    ...first,
    given: (world) => {
      let driven = 'a';
      first.given!(world);
      world.routes[SELECT] = (request: { body: unknown }) => {
        const { tvId } = request.body as { tvId: string };
        if (lost && tvId === 'a') return NEVER;
        driven = tvId;
        return { status: 'ok' };
      };
      world.routes[SCAN] = () => ({
        status: 'ok',
        items: [samsung('a', driven === 'a'), samsung('b', driven === 'b')],
      });
    },
  };
}

/** The rows of `tv-flow-table.spec.ts` for the permission of the phone that goes to a PC. */
const TABLE: Readonly<Record<Extract<FlowState, `pc:${string}`>, Row>> = {
  'pc:choose': {
    shows: 'Qual PC?',
    tap: 'pc-do-quarto',
    ways: [
      way('two PCs are on', {
        'GET /config/agent': {
          agents: [FRESH_PC, { slug: 'pc-quarto', name: 'pc-do-quarto', online: true }],
        },
      }),
    ],
  },
  'pc:finding': {
    shows: 'O PC pc-da-sala está procurando',
    ways: [
      way('the API does not answer', { [BEGIN]: NEVER }, [], {
        wait: waits(75 * SECOND, 'pc:begin:no_answer'),
      }),
    ],
  },
  'pc:code': {
    shows: 'O código está na tela do PC pc-da-sala.',
    ways: [way('nobody types the code', {}, [], { wait: waits(300 * SECOND, 'pc:put:expired') })],
  },
  'pc:window': {
    shows: 'Use a janela que o app abriu.',
    leave: 'Cancelar',
    // The window of the app is over the sheet, and only the person ends it.
    ways: [],
  },
  'pc:sending': {
    shows: 'Enviando ao PC',
    ways: [
      way('the answer is lost', { [PUT]: NEVER }, [TYPE], {
        wait: waits(60 * SECOND, 'pc:put:unknown'),
      }),
    ],
  },
  'pc:looking': {
    shows: 'Procurando esta TV pelo PC pc-da-sala.',
    ways: [
      way('the PC does not answer the search', { ...ELSEWHERE, [SCAN]: NEVER }, [], {
        wait: waits(45 * SECOND, 'pc:begin:no_answer'),
      }),
    ],
  },
  'pc:which': {
    shows: 'O PC pc-da-sala achou mais de uma.',
    tap: 'b',
    ways: [
      way('two TVs can be it', {
        ...ELSEWHERE,
        ...sees(samsung('a', true), samsung('b'), samsung('c')),
      }),
    ],
  },
  'pc:move': {
    shows: 'O PC pc-da-sala vai deixar a TV Quarto e passar para esta.',
    tap: 'Trocar a TV',
    ways: [way('the PC drives another TV', { ...ELSEWHERE, ...BOTH })],
  },
  'pc:moving': {
    shows: 'Trocando a TV do PC',
    ways: [
      way(
        'the PC never says it switched',
        { ...ELSEWHERE, ...BOTH, [SELECT]: { status: 'ok' } },
        ['Trocar a TV'],
        {
          wait: waits(120 * SECOND, 'pc:move:not_moved'),
        },
      ),
    ],
  },
  'pc:back': {
    shows: 'O PC pc-da-sala está voltando para a TV Quarto.',
    ways: [
      switches(
        'the PC does not answer the way back',
        { [PUT]: { status: 'tv_standby' }, ...ELSEWHERE_ONCE() },
        ['Trocar a TV', TYPE],
        { wait: waits(40 * SECOND, 'pc:put:tv_standby') },
        true,
      ),
    ],
  },

  'pc:begin:already_allowed': {
    shows: 'O PC pc-da-sala já tem a permissão dela.',
    tap: 'Pronto',
    ways: [way('the PC had it', { [BEGIN]: { status: 'already_allowed' } })],
  },
  'pc:begin:busy': begins('Ele ainda espera um código.', 'busy'),
  'pc:begin:no_screen': begins('está bloqueada ou desligada.', 'no_screen'),
  'pc:begin:tv_not_selected': {
    shows: 'O PC Não Vê Esta TV',
    tap: 'Tentar de Novo',
    ways: [switches('the PC switched, and still says no', ELSEWHERE, ['Trocar a TV'])],
  },
  'pc:begin:drop_pending': begins('apagando a permissão de antes.', 'drop_pending'),
  'pc:begin:offline': begins('O PC Não Respondeu', 'offline'),
  'pc:begin:unsupported': begins('Atualize o PC', 'unsupported', 'leave'),
  'pc:begin:failed': begins('não conseguiu começar.', 'failed'),
  'pc:begin:no_answer': {
    shows: 'Sem Resposta',
    tap: 'Tentar de Novo',
    ways: [refused(BEGIN, 0)],
  },
  'pc:begin:gone': { shows: 'saiu da sua conta.', leave: 'Fechar', ways: [refused(BEGIN, 404)] },
  'pc:begin:limit': {
    shows: 'Foram muitos pedidos seguidos.',
    tap: 'Tentar de Novo',
    ways: [refused(BEGIN, 429)],
  },

  'pc:app:invalid': refuses('O App Recusou o Pedido', 'invalid', 'Fechar'),
  'pc:app:unknown_tv': refuses('A TV Saiu do Celular', 'unknown_tv', 'Fechar'),
  'pc:app:unsupported': refuses('Só com TV Samsung', 'unsupported', 'Fechar'),
  'pc:app:not_paired': refuses('Pareie o Celular Antes', 'not_paired', 'Fechar'),
  'pc:app:no_identity': refuses('aperte uma tecla neste celular', 'no_identity', 'Fechar'),
  'pc:app:code_refused': refuses('Foram 5 erros.', 'code_refused', 'Tentar de Novo', false),
  'pc:app:cancelled': {
    shows: 'Ele continua na tela do PC pc-da-sala.',
    ways: [
      {
        ...refuses('', 'cancelled', TYPE, false).ways[0],
        wait: waits(300 * SECOND, 'pc:put:expired'),
      },
    ],
  },
  'pc:app:hidden': {
    shows: 'O App Saiu da Tela',
    ways: [
      {
        ...refuses('', 'hidden', TYPE, false).ways[0],
        wait: waits(300 * SECOND, 'pc:put:expired'),
      },
    ],
  },
  'pc:app:origin': refuses('Abra o App de Novo', 'origin', 'Fechar'),
  'pc:app:failed': refuses('não conseguiu ler a permissão.', 'failed', 'Tentar de Novo', false),

  'pc:put:ok': {
    shows: 'O PC pc-da-sala também controla esta TV.',
    tap: 'Pronto',
    ways: [way('the TV accepted', {}, [TYPE])],
  },
  'pc:put:busy': ends('terminando outro envio', 'busy'),
  'pc:put:expired': ends('O Código Venceu', 'expired'),
  'pc:put:sealed_invalid': ends('O PC Não Abriu o Envio', 'sealed_invalid'),
  'pc:put:tv_not_selected': {
    shows: 'A TV que o PC pc-da-sala usa não é esta.',
    tap: 'Tentar de Novo',
    ways: [
      switches('the PC switched, and still says no', { [PUT]: { status: 'tv_not_selected' } }, [
        TYPE,
        'Trocar a TV',
        TYPE,
      ]),
    ],
  },
  'pc:put:tv_unreachable': ends('na mesma rede do PC.', 'tv_unreachable'),
  'pc:put:tv_standby': ends('A TV Está Desligada', 'tv_standby'),
  'pc:put:phone_permission_refused': ends(
    'Este celular continua controlando a TV.',
    'phone_permission_refused',
    'leave',
  ),
  'pc:put:offline': ends('Nada foi enviado.', 'offline'),
  'pc:put:failed': ends('A TV não confirmou o PC pc-da-sala.', 'failed'),
  'pc:put:unknown': ends('Pode ter dado certo.', 'unknown'),
  'pc:put:gone': {
    shows: 'saiu da sua conta.',
    leave: 'Fechar',
    ways: [refused(PUT, 404, [TYPE])],
  },
  'pc:put:limit': {
    shows: 'Foram muitos pedidos seguidos.',
    tap: 'Tentar de Novo',
    ways: [refused(PUT, 429, [TYPE])],
  },

  'pc:move:absent': {
    shows: 'O PC Não Achou a TV',
    tap: 'Tentar de Novo',
    ways: [way('only its own TV is there', { ...ELSEWHERE, ...sees(samsung('a', true)) })],
  },
  'pc:move:held': {
    shows: 'Ligue a Outra TV',
    tap: 'Tentar de Novo',
    ways: [way('its own TV is away', { ...ELSEWHERE, ...sees(samsung('b')) })],
  },
  'pc:move:in_use': {
    shows: 'Só quem compartilhou o PC pc-da-sala troca a TV dele.',
    leave: 'Fechar',
    ways: [way('a shared PC is in use', { ...ELSEWHERE, [SCAN]: problem(409) })],
  },
  'pc:move:not_moved': {
    shows: 'O PC Não Trocou de TV',
    tap: 'Tentar de Novo',
    ways: [
      way('the PC lost the TV', { ...ELSEWHERE, ...BOTH, [SELECT]: { status: 'not_found' } }, [
        'Trocar a TV',
      ]),
    ],
  },
};

describeFlow('The permission of the phone for a PC, state by state', TABLE, ['pc:window']);

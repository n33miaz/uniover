import {
  blankOf,
  failureText,
  isLost,
  searchFailureText,
  vacuumErrorCode,
  SEARCH,
} from './vacuum-errors';

/** The codes after which nobody reaches the robot by a PC. */
const PC_CODES = [
  'agent_offline',
  'agent_outdated',
  'agent_stalled',
  'agent_timeout',
  'agent_starting',
  'agent_stopping',
  'no_pc',
  'no_server',
  'forbidden',
  'unknown_robot',
  'unreachable',
  'not_paired',
  'not_known',
];

describe('vacuum error helpers', () => {
  describe('vacuumErrorCode', () => {
    it('returns a string code', () => {
      expect(vacuumErrorCode({ code: 'busy' })).toBe('busy');
    });

    it.each([null, undefined, 'busy', 42, true, {}, { code: 42 }, { code: null }])(
      'falls back to failed for %s',
      (error) => {
        expect(vacuumErrorCode(error)).toBe('failed');
      },
    );
  });

  describe('failureText', () => {
    it.each([
      [
        'permission',
        'Permita o acesso aos aparelhos por perto nas configurações do Android e tente de novo.',
      ],
      ['no_network', 'Conecte o celular ao Wi-Fi da casa e tente de novo.'],
      ['unreachable', 'O robô não respondeu. Veja se ele está ligado e no Wi-Fi da casa.'],
      ['busy', 'O robô ainda está com outro pedido. Espere um pouco e tente de novo.'],
      ['rate_limited', 'Muitas tentativas seguidas. Espere 10 minutos e tente de novo.'],
      ['not_paired', 'O robô não aceitou a chave. Se ele foi pareado de novo, pegue a chave nova.'],
      ['project_refused', 'A Tuya recusou o projeto. Copie de novo o Access ID e o Access Secret.'],
      ['wrong_region', 'O projeto é de outra região. Escolha a região que aparece nele.'],
      ['project_ended', 'O prazo do projeto acabou. Renove no site da Tuya e tente de novo.'],
      ['offline', 'A Tuya não respondeu. Confira a internet do celular e tente de novo.'],
    ])('maps %s to its help text', (code, text) => {
      expect(failureText(code)).toBe(text);
    });

    it('uses the generic sentence for an unknown code', () => {
      expect(failureText('unknown_code')).toBe('Não deu certo. Tente de novo.');
    });
  });

  describe('failureText by the PC', () => {
    it.each([
      ['agent_offline', 'O PC está desligado. Ligue o PC e tente de novo.'],
      ['agent_outdated', 'Atualize o UniOver no PC.'],
      ['agent_stalled', 'O PC está lento e não respondeu. Tente de novo em instantes.'],
      ['agent_timeout', 'O PC não respondeu a tempo. Tente de novo.'],
      ['agent_starting', 'O UniOver está iniciando no PC. Tente de novo em instantes.'],
      ['agent_stopping', 'O UniOver está fechando no PC. Tente de novo em instantes.'],
      ['no_pc', 'Nenhum PC tem a chave deste robô. Entregue a chave pelo app do celular.'],
      ['no_server', 'O servidor não respondeu. Confira a internet e tente de novo.'],
      ['forbidden', 'Sua conta não pode usar o Aspirador. Peça ao dono da conta para liberar.'],
      ['unknown_robot', 'Este robô saiu do PC. Entregue a chave de novo pelo app do celular.'],
      ['unreachable', 'O robô não respondeu. Veja se ele está ligado e no Wi-Fi da casa.'],
      ['not_paired', 'A chave do robô mudou. Entregue de novo pelo app do celular.'],
      ['not_known', 'Este modelo ainda não funciona pelo PC. Use o app no celular.'],
      ['busy', 'O robô ainda está com outro pedido. Espere um pouco e tente de novo.'],
      ['uncertain', 'O robô não confirmou o pedido.'],
      ['rate_limited', 'Muitas tentativas seguidas. Espere um pouco e tente de novo.'],
      ['invalid', 'O robô não aceita esse pedido.'],
      ['failed', 'Não deu certo. Tente de novo.'],
    ])('maps %s to what to do', (code, text) => {
      expect(failureText(code, 'pc')).toBe(text);
    });

    it.each([...PC_CODES, 'no_network', 'permission', 'constructor'])(
      'speaks of no phone network, of no Android and of no agent after %s',
      (code) => {
        const { title, text } = blankOf(code, 'pc');
        expect([failureText(code, 'pc'), title, text].join(' ')).not.toMatch(
          /Android|agente|celular (ao|no|está no) Wi-Fi|celular sem/i,
        );
      },
    );

    it.each(['unreachable', 'not_paired', 'no_server', 'forbidden', 'busy', 'uncertain'])(
      'does not blame the PC for %s',
      (code) => {
        const { title, text } = blankOf(code, 'pc');
        expect([failureText(code, 'pc'), title, text].join(' ')).not.toContain('PC');
      },
    );
  });

  describe('of a robot received from the family', () => {
    it.each([
      [
        'no_pc',
        'Nenhum PC tem a chave deste robô. O dono do robô precisa entregar a chave de novo.',
      ],
      ['unknown_robot', 'Este robô saiu do PC. O dono do robô precisa entregar a chave de novo.'],
      ['not_paired', 'A chave do robô mudou. O dono do robô precisa entregar de novo.'],
    ])('asks the holder for the key after %s', (code, text) => {
      expect(failureText(code, 'pc', true)).toBe(text);
    });

    it.each([
      [
        'no_pc',
        'Nenhum PC tem a chave deste robô. O dono do robô precisa entregar a chave de novo.',
      ],
      ['unknown_robot', 'Este robô saiu do PC. O dono do robô precisa entregar a chave de novo.'],
      ['not_paired', 'O dono do robô precisa entregar a chave de novo.'],
    ])('says in the empty state who gives the key after %s', (code, text) => {
      expect(blankOf(code, 'pc', true).text).toBe(text);
      expect(blankOf(code, 'pc', true).title).toBe(blankOf(code, 'pc').title);
    });

    it('keeps the other sentences', () => {
      expect(failureText('agent_offline', 'pc', true)).toBe(failureText('agent_offline', 'pc'));
    });
  });

  describe('searchFailureText', () => {
    const searchBusy = 'Outra busca está terminando. Espere alguns segundos e procure de novo.';

    it.each(['busy', 'rate_limited'])('uses the search message for %s', (code) => {
      expect(searchFailureText(code)).toBe(searchBusy);
    });

    it('delegates other codes to failureText', () => {
      expect(searchFailureText('permission')).toBe(failureText('permission'));
      expect(searchFailureText('unknown_code')).toBe(failureText('unknown_code'));
    });
  });

  describe('isLost', () => {
    it.each(['unreachable', 'no_network', 'permission', 'not_paired', 'unknown_unit', 'not_known'])(
      'returns true for %s',
      (code) => expect(isLost(code)).toBe(true),
    );

    it.each(['busy', 'uncertain', 'failed'])('returns false for %s', (code) => {
      expect(isLost(code)).toBe(false);
    });

    it.each(PC_CODES)('returns true for %s by the PC', (code) => {
      expect(isLost(code, 'pc')).toBe(true);
    });

    it.each(['busy', 'rate_limited', 'invalid', 'failed', 'uncertain'])(
      'returns false for %s by the PC, which says nothing of the state',
      (code) => expect(isLost(code, 'pc')).toBe(false),
    );
  });

  describe('blankOf', () => {
    it.each([
      [
        'unreachable',
        {
          title: 'Robô sem Conexão',
          text: 'Veja se ele está ligado e se o celular está no Wi-Fi da casa.',
          way: 'read',
          action: 'Tentar de Novo',
        },
      ],
      [
        'no_network',
        {
          title: 'Celular sem Wi-Fi',
          text: 'O robô só obedece com o celular no Wi-Fi da casa.',
          way: 'read',
          action: 'Tentar de Novo',
        },
      ],
      [
        'permission',
        {
          title: 'Falta uma Permissão',
          text: 'O Android vai pedir para o app falar com os aparelhos da casa.',
          way: 'search',
          action: SEARCH,
        },
      ],
      [
        'not_paired',
        {
          title: 'A Chave Mudou',
          text: 'Isso acontece quando o robô é pareado de novo.',
          way: 'search',
          action: 'Conectar de Novo',
        },
      ],
    ])('returns the blank for %s', (code, blank) => {
      expect(blankOf(code)).toEqual(blank);
    });

    it.each([
      ['unreachable', 'Robô sem Conexão', 'Veja se ele está ligado e no Wi-Fi da casa.'],
      ['not_paired', 'A Chave Mudou', 'Entregue a chave de novo pelo app do celular.'],
      ['agent_offline', 'Robô Indisponível', failureText('agent_offline', 'pc')],
    ])('only reads again after %s by the PC', (code, title, text) => {
      expect(blankOf(code, 'pc')).toEqual({ title, text, way: 'read', action: 'Tentar de Novo' });
    });

    it('uses the generic blank and failure text for other codes', () => {
      expect(blankOf('unknown_code')).toEqual({
        title: 'Robô Indisponível',
        text: failureText('unknown_code'),
        way: 'read',
        action: 'Tentar de Novo',
      });
    });
  });
});

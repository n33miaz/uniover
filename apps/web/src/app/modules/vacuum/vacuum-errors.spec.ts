import {
  blankOf,
  failureText,
  isLost,
  searchFailureText,
  vacuumErrorCode,
  SEARCH,
} from './vacuum-errors';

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
      ['permission', 'Permita o acesso aos aparelhos por perto nas configurações do Android e tente de novo.'],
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

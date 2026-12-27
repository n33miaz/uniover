import { ApiProblem } from '../../core/auth/api-problem';
import { createError } from './guests-section.errors';

const failed = 'Não foi possível criar o convite agora.';

describe('createError', () => {
  it.each<[string, number, string, string]>([
    [
      'too many pending invites',
      409,
      'too-many-invites',
      'Há convites pendentes demais. Remova um antes de criar outro.',
    ],
    [
      'a TV that cannot be shared',
      400,
      'invite-tv-unavailable',
      'O convite não foi criado: uma das TVs escolhidas não pode ser compartilhada. Confira a lista e tente de novo.',
    ],
    [
      'a TV without the TV module',
      400,
      'invite-tvs-need-module',
      'O convite não foi criado: para compartilhar uma TV, ligue "Ver a TV" no que a pessoa poderá fazer.',
    ],
    [
      'a permission the account does not hold',
      403,
      'permission-not-held',
      'O convite não foi criado: você só pode liberar o que a sua conta também tem.',
    ],
    [
      'a missing passkey confirmation',
      403,
      'step-up-required',
      'O convite não foi criado: falta a confirmação com a passkey. Cadastre uma passkey em Segurança e tente de novo.',
    ],
    [
      'an invalid request',
      400,
      'validation',
      'O convite não foi criado: confira o nome e o que a pessoa poderá fazer.',
    ],
    ['the rate limit', 429, 'rate-limited', 'Muitas tentativas seguidas. Espere um pouco.'],
    ['a network failure', 0, 'network', 'Sem conexão. Tente de novo.'],
    ['any other refusal', 500, 'boom', failed],
  ])('explains %s', (_, status, kind, text) => {
    expect(createError(new ApiProblem(status, kind, 'x'))).toBe(text);
  });

  it('falls back to the generic text for an error that is not from the API', () => {
    expect(createError(new Error('x'))).toBe(failed);
  });
});

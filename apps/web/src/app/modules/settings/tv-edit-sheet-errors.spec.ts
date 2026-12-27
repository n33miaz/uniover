import { ApiProblem } from '../../core/auth/api-problem';
import { Step, errorText } from './tv-edit-sheet-errors';

function problem(
  status: number,
  kind = '',
  fieldErrors: ApiProblem['fieldErrors'] = {},
): ApiProblem {
  return { status, kind, fieldErrors } as ApiProblem;
}

const failed = 'Não foi possível salvar agora. Tente de novo.';

describe('errorText', () => {
  it.each<[string, ApiProblem, Step, string]>([
    ['network', problem(0), 'update', 'Sem conexão. Tente de novo.'],
    [
      'unsupported light settings',
      problem(409, 'tv-light-settings-unsupported'),
      'update',
      'Não Suportado Nesta TV.',
    ],
    [
      'refused merge',
      problem(409, 'tv-merge-refused'),
      'merge',
      'Essas duas TVs não podem ser a mesma.',
    ],
    [
      'invalid app list',
      problem(400, '', { focusPackages: ['invalid'] }),
      'update',
      'A lista de apps tem algo inválido. Atualize a lista e escolha de novo.',
    ],
    ['other 400', problem(400), 'update', failed],
    ['missing TV', problem(404), 'update', 'Essa TV não existe mais. Feche e veja a lista.'],
    ['default TV', problem(409), 'delete', 'A TV padrão não pode ser removida.'],
    [
      'computer in use',
      problem(409),
      'create',
      'Esse computador já controla outra TV. Escolha outro.',
    ],
    ['rate limit', problem(429), 'update', 'Muitas tentativas seguidas. Espere um pouco.'],
    [
      'people not saved',
      problem(500),
      'members',
      'A TV foi salva, mas as pessoas não. Salve de novo.',
    ],
  ])('explains %s', (_, value, step, text) => {
    expect(errorText(value, step)).toBe(text);
  });

  it('falls back to the generic text without a problem', () => {
    expect(errorText(null, 'create')).toBe(failed);
  });
});

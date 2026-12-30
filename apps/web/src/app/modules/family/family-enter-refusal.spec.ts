import { ApiProblem } from '../../core/auth/api-problem';
import {
  CLOSED,
  CUT_INVITE,
  FAILED,
  LOST,
  NO_INVITE,
  OVER,
  OVER_INVITE,
  refusalOf,
  thingRefusalOf,
  type EnterRefusal,
} from './family-enter-refusal';

describe('family enter refusals', () => {
  const banner = (heading: string, detail: string | null, more = {}) => ({
    tone: 'warn',
    role: 'alert',
    icon: 'alert-circle',
    heading,
    detail,
    waiting: false,
    ...more,
  });

  it('exports the shared lost, expired, and failed refusals', () => {
    expect(LOST).toEqual({
      way: 'home',
      banner: banner('O convite se perdeu.', 'Abra o link de novo.'),
    });
    expect(OVER).toEqual({
      way: 'home',
      banner: banner('Este link não vale mais.', 'Peça outro a quem convidou.'),
    });
    expect(FAILED).toEqual({
      way: 'retry',
      banner: banner('Não deu certo.', 'Tente de novo.'),
    });
  });

  it('exports account invite refusals with their advice and banner overrides', () => {
    expect(NO_INVITE).toEqual({
      way: 'account',
      banner: banner('Convite não encontrado', 'Abra o link do convite que você recebeu.', {
        icon: 'link-off',
      }),
      advice: 'Se não o encontrar, peça um novo a quem convidou você.',
    });
    expect(CUT_INVITE).toEqual({
      way: 'account',
      banner: banner(
        'Convite incompleto',
        'O link parece cortado. Abra o link que você recebeu, do começo ao fim.',
        { icon: 'link-off' },
      ),
      advice: 'Se continuar assim, peça um novo a quem convidou você.',
    });
    expect(OVER_INVITE).toEqual({
      way: 'account',
      banner: banner('Este convite não vale mais', null, { tone: 'bad', icon: 'mail-off' }),
      advice: 'Peça um novo link a quem convidou você.',
    });
  });

  it('exports the closed module refusals with their home way and banner fields', () => {
    expect(CLOSED.tv).toEqual({
      way: 'home',
      banner: banner('Sua conta ainda não usa a TV.', 'Peça ao administrador para liberar e abra o link de novo.'),
    });
    expect(CLOSED.pc).toEqual({
      way: 'home',
      banner: banner('Sua conta ainda não usa o PC.', 'Peça ao administrador para liberar e abra o link de novo.'),
    });
    expect(CLOSED.shopping).toEqual({
      way: 'home',
      banner: banner('Sua conta ainda não usa as Compras.', 'Peça a quem convidou para liberar.'),
    });
  });

  describe('thingRefusalOf', () => {
    const closed: EnterRefusal = CLOSED.pc;
    const problem = (status: number, kind = 'unknown') => new ApiProblem(status, kind, 'API error');

    it.each([404, 410])('returns OVER for status %i before checking the problem kind', (status) => {
      expect(thingRefusalOf(problem(status, 'usage-time'), closed)).toBe(OVER);
    });

    it('maps usage-time to a retry banner', () => {
      expect(thingRefusalOf(problem(403, 'usage-time'), closed)).toEqual({
        way: 'retry',
        banner: banner('Seu tempo de PC acabou por agora.', 'Tente de novo mais tarde.'),
      });
    });

    it('maps a member in another shopping group to home', () => {
      expect(thingRefusalOf(problem(409, 'shopping-member-in-another-group'), closed)).toEqual({
        way: 'home',
        banner: banner(
          'Você já tem uma lista com itens ou compras registradas.',
          'Tire todos os itens da lista ou saia dela em Família e abra o link de novo.',
        ),
      });
    });

    it('maps a changed shopping group to retry', () => {
      expect(thingRefusalOf(problem(409, 'shopping-group-changed'), closed)).toEqual({
        way: 'retry',
        banner: banner('A situação mudou.', 'Tente de novo.'),
      });
    });

    it('uses the provided closed refusal for an otherwise unknown 403', () => {
      expect(thingRefusalOf(problem(403), closed)).toBe(closed);
    });

    it.each([null, problem(0), problem(401), problem(500)])(
      'falls back to FAILED for %s',
      (value) => {
        expect(thingRefusalOf(value, closed)).toBe(FAILED);
      },
    );
  });

  describe('refusalOf', () => {
    const problem = (kind: string, status = 409) => new ApiProblem(status, kind, 'API error');

    it('returns OVER for status 410 before checking the kind', () => {
      expect(refusalOf(new ApiProblem(410, 'household-full', 'API error'), true)).toBe(OVER);
    });

    it('maps household-full to retry', () => {
      expect(refusalOf(problem('household-full'), true)).toEqual({
        way: 'retry',
        banner: banner('A família já está completa.', 'Avise quem convidou.'),
      });
    });

    it('maps household-already-in to home', () => {
      expect(refusalOf(problem('household-already-in'), true)).toEqual({
        way: 'home',
        banner: banner('Você já está nesta família.', 'O link é para outra pessoa.'),
      });
    });

    it('maps household-too-many to families', () => {
      expect(refusalOf(problem('household-too-many'), true)).toEqual({
        way: 'families',
        banner: banner('Você está em famílias demais.', 'Saia de uma e abra o link.'),
      });
    });

    it('maps household-too-many-shares to retry', () => {
      expect(refusalOf(problem('household-too-many-shares'), true)).toEqual({
        way: 'retry',
        banner: banner('Há coisas demais na família.', 'Avise quem convidou.'),
      });
    });

    it.each(['household-not-allowed', 'household-new-accounts-limit'])(
      'maps %s to home for a signed-in user',
      (kind) => {
        expect(refusalOf(problem(kind), true)).toEqual({
          way: 'home',
          banner: banner('Esta conta não pode entrar.', 'Fale com quem convidou.'),
        });
      },
    );

    it.each(['household-not-allowed', 'household-new-accounts-limit'])(
      'maps %s to sign-in for a signed-out user',
      (kind) => {
        expect(refusalOf(problem(kind), false)).toEqual({
          way: 'sign-in',
          banner: banner('Este link não cria contas.', 'Entre com a sua conta.'),
        });
      },
    );

    it.each([null, problem('unknown'), problem('unknown', 403), problem('unknown', 404)])(
      'returns null when no refusal branch applies',
      (value) => {
        expect(refusalOf(value, true)).toBeNull();
      },
    );
  });
});

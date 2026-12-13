import { FAILURE_HELP, failureHelpFor, type FailureHelpKind } from './failure-help';

const KINDS: readonly FailureHelpKind[] = [
  'network',
  'session',
  'forbidden',
  'pc-off',
  'tv-off',
  'timeout',
  'rate-limited',
  'unknown',
];

describe('FAILURE_HELP', () => {
  it('has a title, a message and a fix for every known cause', () => {
    for (const kind of KINDS) {
      const help = FAILURE_HELP[kind];
      expect(help.title.length).toBeGreaterThan(0);
      expect(help.message.length).toBeGreaterThan(0);
      expect(help.fix.length).toBeGreaterThan(0);
    }
  });

  it('maps each cause to the sentence the person reads', () => {
    expect(FAILURE_HELP.network).toEqual({
      title: 'Sem Internet',
      message: 'O celular não está conseguindo falar com o servidor.',
      fix: 'Confira a internet do celular.',
    });
    expect(FAILURE_HELP.session).toEqual({
      title: 'Sessão Expirada',
      message: 'Sua sessão acabou.',
      fix: 'Entre de novo para continuar.',
    });
    expect(FAILURE_HELP.forbidden).toEqual({
      title: 'Sem Permissão',
      message: 'Sua conta não pode fazer isso.',
      fix: 'Peça ao dono da conta para liberar esta permissão.',
    });
    expect(FAILURE_HELP['pc-off']).toEqual({
      title: 'PC Desligado',
      message: 'O computador está desligado ou sem internet.',
      fix: 'Ligue o PC e espere ele conectar.',
    });
    expect(FAILURE_HELP['tv-off']).toEqual({
      title: 'TV Fora do Ar',
      message: 'A TV não respondeu.',
      fix: 'Confira se a TV está ligada e na mesma rede do PC.',
    });
    expect(FAILURE_HELP.timeout).toEqual({
      title: 'Sem Resposta',
      message: 'O pedido não voltou a tempo.',
      fix: 'Espere alguns segundos.',
    });
    expect(FAILURE_HELP.unknown).toEqual({
      title: 'Não Deu Certo',
      message: 'O pedido não foi concluído.',
      fix: 'Tente de novo daqui a pouco.',
    });
  });

  it('keeps every title in Title Case and in one line', () => {
    for (const kind of KINDS) {
      const { title } = FAILURE_HELP[kind];
      expect(title).not.toMatch(/\n/);
      // Só os conectivos ficam em minúscula (ver DESIGN.md, seção 2).
      for (const word of title.split(' ')) {
        if (['de', 'do', 'da', 'em', 'para', 'como'].includes(word)) continue;
        expect(word[0]).toBe(word[0].toUpperCase());
      }
    }
  });

  it('never carries a name, a code or a number', () => {
    for (const kind of KINDS) {
      const help = FAILURE_HELP[kind];
      expect(`${help.title} ${help.message} ${help.fix}`).not.toMatch(/\d/);
    }
  });
});

describe('failureHelpFor', () => {
  it('gives the default text of the cause', () => {
    expect(failureHelpFor('tv-off')).toEqual(FAILURE_HELP['tv-off']);
  });

  it('swaps only the message when the module knows the exact failure', () => {
    const help = failureHelpFor('tv-off', 'A TV não respondeu. Confira se ela está ligada.');
    expect(help.message).toBe('A TV não respondeu. Confira se ela está ligada.');
    expect(help.title).toBe('TV Fora do Ar');
    expect(help.fix).toBe(FAILURE_HELP['tv-off'].fix);
  });

  it('ignores an empty detail', () => {
    expect(failureHelpFor('unknown', '')).toEqual(FAILURE_HELP.unknown);
    expect(failureHelpFor('unknown', null)).toEqual(FAILURE_HELP.unknown);
  });
});

describe('the text of the help sheet and its buttons', () => {
  it('never tells the person to tap a button that may not be there', () => {
    for (const help of Object.values(FAILURE_HELP)) {
      expect(help.fix).not.toContain('Tentar de Novo');
    }
  });

  it('has its own cause for too many commands', () => {
    expect(FAILURE_HELP['rate-limited'].title).toBe('Muitos Pedidos');
  });
});

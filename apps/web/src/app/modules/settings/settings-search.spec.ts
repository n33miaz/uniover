import { SETTINGS_ROUTES } from '../../settings.routes';
import { ownerOnlyGuard } from '../../core/auth/role.guard';
import { SettingsAccount, settingsGroups } from './settings-entries';
import { searchSettings, settingsPlaces } from './settings-search';

const OWNER: SettingsAccount = { role: 'owner', canUse: () => true, hasTours: true };
const GUEST: SettingsAccount = { role: 'guest', canUse: () => true, hasTours: true };

const search = (account: SettingsAccount, typed: string) =>
  searchSettings(settingsPlaces(settingsGroups(account)), typed);
const titles = (account: SettingsAccount, typed: string) =>
  search(account, typed).map((place) => place.title);

describe('settings search', () => {
  it.each([
    ['senha', '/ajustes/seguranca', 'password-title'],
    ['tema', '/ajustes', 'tema'],
    ['modo escuro', '/ajustes', 'tema'],
    ['sair', '/ajustes/perfil', 'session-title'],
    ['celular perdido', '/ajustes/seguranca', 'sessions-title'],
  ])('finds "%s" by everyday words and knows where it is', (typed, link, fragment) => {
    for (const account of [OWNER, GUEST]) {
      expect(search(account, typed)[0]).toMatchObject({ link, fragment });
    }
  });

  it('finds "tirar acesso" in the people for the administrator, and in the own devices for a guest', () => {
    expect(search(OWNER, 'tirar acesso').map((place) => place.link)).toContain('/ajustes/pessoas');
    expect(titles(GUEST, 'tirar acesso')).toEqual(['Aparelhos com Acesso']);
  });

  it.each(['família', 'convite', 'convidar', 'compartilhar', 'visita'])(
    'finds the family by "%s", for every account',
    (typed) => {
      for (const account of [OWNER, GUEST]) {
        expect(search(account, typed)[0]).toMatchObject({ link: '/familia', admin: false });
      }
    },
  );

  it('ignores case, accents, small words and the end of a word still being typed', () => {
    expect(titles(OWNER, '  SEGURANCA ')[0]).toBe('Segurança');
    expect(titles(OWNER, 'trocar a senha')[0]).toBe('Senha');
    expect(titles(OWNER, 'permiss')).toContain('Pessoas e Permissões');
  });

  it('puts what has the word in its name before what only has it among its words', () => {
    expect(titles(OWNER, 'tv')[0]).toMatch(/TVs/);
  });

  it('finds nothing for an unknown word or an empty field', () => {
    expect(search(OWNER, 'xyzzy')).toEqual([]);
    expect(search(OWNER, '   ')).toEqual([]);
  });

  it('gives a guest no place of the administrator, whatever is typed', () => {
    const closed = SETTINGS_ROUTES.filter((route) => route.canMatch?.includes(ownerOnlyGuard)).map(
      (route) => `/ajustes/${route.path}`,
    );
    const places = settingsPlaces(settingsGroups(GUEST));
    expect(places.length).toBeGreaterThan(5);
    expect(places.filter((place) => closed.includes(place.link))).toEqual([]);
    expect(places.some((place) => place.admin)).toBe(false);
  });

  it('leaves out what the account has no permission for', () => {
    const noTraining = { ...GUEST, canUse: () => false, hasTours: false };
    expect(titles(GUEST, 'creditos')).toEqual(['Créditos']);
    expect(titles(noTraining, 'creditos')).toEqual([]);
  });
});

/** What the search found before the rows lost their line: the place, who sees it and every word that led to it. */
const FOUND_BEFORE: readonly (readonly [place: string, who: 'guest' | 'owner', words: string])[] = [
  ['/ajustes/perfil', 'guest', 'Perfil Seu nome, permissões e sair conta e-mail'],
  ['/ajustes/perfil#name-title', 'guest', 'Seu Nome Perfil apelido mudar trocar como me chamar'],
  ['/ajustes/perfil#abilities-title', 'guest', 'O Que Você Pode Fazer Perfil permissões liberado'],
  [
    '/ajustes/perfil#usage-title',
    'guest',
    'Seu Tempo de Uso Perfil limite horário minutos tv pc quanto resta medido',
  ],
  [
    '/ajustes/perfil#session-title',
    'guest',
    'Sair da Conta Perfil desconectar logout apagar dados deste aparelho',
  ],
  [
    '/ajustes/seguranca',
    'guest',
    'Segurança Senha e aparelhos com acesso à conta proteger proteção',
  ],
  ['/ajustes/seguranca#password-title', 'guest', 'Senha Segurança trocar mudar alterar nova'],
  [
    '/ajustes/seguranca#recovery-code-title',
    'guest',
    'Esqueci a Senha Segurança perdi código de recuperação',
  ],
  [
    '/ajustes/seguranca#totp-title',
    'guest',
    'Aplicativo Autenticador Segurança código duas etapas verificação celular novo recuperação',
  ],
  [
    '/ajustes/seguranca#sessions-title',
    'guest',
    'Aparelhos com Acesso Segurança tirar encerrar celular perdido roubado desconectar outros sessões',
  ],
  [
    '/ajustes/seguranca#security-title',
    'guest',
    'Passkeys Segurança rosto digital biometria confirmar chave',
  ],
  [
    '/ajustes/seguranca#qr-approval-title',
    'guest',
    'Entrada pelo QR Segurança sempre confirmar aprovar computador código senha passkey',
  ],
  ['/ajustes/seguranca/siri', 'owner', 'Atalhos da Siri Segurança iphone voz comando atalho tv'],
  [
    '/ajustes/dispositivos',
    'guest',
    'Dispositivos Conectar um PC e ver os seus computador computadores notebook aparelho parear programa windows',
  ],
  [
    '/instalar',
    'guest',
    'Instalar o UniOver Ter o app no celular ou no computador baixar aplicativo atalho tela de início android iphone atualizar',
  ],
  [
    '/ajustes#tema',
    'guest',
    'Tema Aparência cor cores claro escuro automático modo noturno aparência',
  ],
  [
    '/familia',
    'guest',
    'Família Dar o que é seu a quem você escolher convite convidar convidado visita compartilhar dividir emprestar prazo pessoas casa',
  ],
  [
    '/ajustes/pessoas',
    'owner',
    'Pessoas e Permissões Liberar, pausar e tirar o acesso convidado conta remover pausar bloquear liberar',
  ],
  [
    '/ajustes/tvs-por-pessoa',
    'owner',
    'TVs por Pessoa Quem vê e quem controla cada TV televisão usa',
  ],
  [
    '/ajustes/tours',
    'guest',
    'Tours Aprender a usar cada parte do app ajuda tutorial como usar ensinar',
  ],
  ['/ajustes/sobre', 'guest', 'Sobre Versão do app informações atualização'],
  ['/ajustes/sobre/creditos', 'guest', 'Créditos Sobre licença autores imagens exercícios'],
  ['/ajustes/sistema', 'owner', 'Sistema TVs da casa, limites e saúde do app configuração'],
  [
    '/ajustes/sistema#system-tv-title',
    'owner',
    'TVs da Casa Sistema televisão adicionar remover computador da apelido',
  ],
  [
    '/ajustes/sistema#health-title',
    'owner',
    'Saúde do Sistema Sistema funcionando ligado conexão versão lento atraso',
  ],
  [
    '/ajustes/sistema#agent-errors-title',
    'owner',
    'Erros dos Computadores Sistema problema falha pc',
  ],
  [
    '/ajustes/sistema#session-ends-title',
    'owner',
    'Por Que as Sessões Acabam Sistema entrar de novo saiu sozinho login motivo',
  ],
  ['/ajustes/sistema#capacity-title', 'owner', 'Capacidade Sistema espaço memória cheio dados'],
  [
    '/ajustes/sistema#system-devices-title',
    'owner',
    'Limite de Computadores Sistema quantos pcs por convidado aviso desconectado minutos',
  ],
  [
    '/ajustes/sistema#system-home-title',
    'owner',
    'Módulos em Breve Sistema início mostrar esconder tela inicial',
  ],
  [
    '/ajustes/sistema#system-cleanup-title',
    'owner',
    'Limpeza da TV Sistema automática leve profunda memória lenta travando',
  ],
  [
    '/ajustes/sistema#system-contact-title',
    'owner',
    'Contato de Alimentos Sistema e-mail comida treino busca',
  ],
  [
    '/ajustes/auditoria',
    'owner',
    'Atividades Quem fez o quê e quando auditoria histórico registro registros entrou',
  ],
];

describe('what the search already found', () => {
  const found = (account: SettingsAccount, typed: string) =>
    search(account, typed).map((place) => `${place.link}#${place.fragment ?? ''}`);

  it.each(FOUND_BEFORE)('every option found today is still found: %s (%s)', (place, who, words) => {
    const key = place.includes('#') ? place : `${place}#`;
    for (const account of who === 'guest' ? [OWNER, GUEST] : [OWNER]) {
      const lost = words.split(/[^\p{L}\p{N}]+/u).filter((word) => {
        const places = word ? found(account, word) : [key];
        return !places.includes(key);
      });
      expect(lost).toEqual([]);
      expect(found(account, words)).toContain(key);
    }
  });

  it('has no place without a line that says where it is, unless the name already says it', () => {
    for (const place of settingsPlaces(settingsGroups(OWNER))) {
      if (place.link === '/familia') expect(place.where).toBe('');
      else expect(place.where, place.title).not.toBe('');
      expect(place.where).not.toBe(place.title);
    }
  });
});

describe('settings entries', () => {
  const places = settingsPlaces(settingsGroups(OWNER));

  it('reach and mark every screen that only the administrator opens', () => {
    for (const route of SETTINGS_ROUTES) {
      // A screen of one item (`tv/:id/historico`) opens from that item, not from the list.
      if (!route.canMatch?.includes(ownerOnlyGuard) || route.path?.includes(':')) continue;
      const link = `/ajustes/${route.path}`;
      const leading = places.filter((place) => place.link === link);
      expect(leading.length, `${link} is not in the settings`).toBeGreaterThan(0);
      expect(
        leading.every((place) => place.admin),
        `${link} without the mark`,
      ).toBe(true);
    }
  });

  it('only lead to addresses that exist, and never twice to the same screen', () => {
    const known = ['/ajustes', '/familia', '/instalar', '/ajustes/sobre/creditos'].concat(
      SETTINGS_ROUTES.map((route) => `/ajustes/${route.path}`),
    );
    expect(places.map((place) => place.link).filter((link) => !known.includes(link))).toEqual([]);
    const links = settingsGroups(OWNER).flatMap((group) =>
      group.entries.map((entry) => entry.link),
    );
    expect(new Set(links).size).toBe(links.length);
  });

  it('keep the ones of the administrator at the end of each group', () => {
    for (const group of settingsGroups(OWNER)) {
      const marks = group.entries.map((entry) => entry.admin);
      expect(marks, group.title).toEqual([...marks].sort((a, b) => Number(a) - Number(b)));
    }
  });
});

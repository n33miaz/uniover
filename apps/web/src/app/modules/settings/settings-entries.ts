import { opensToPeopleManager } from '../../core/auth/role.guard';
import type { AccountRole } from '../../core/session/session-state';
import { isOwnerOnly } from '../../shared/ui/admin-mark';
import { SETTINGS_ROUTES } from '../../settings.routes';
import type { SettingsGlyphName } from './settings-glyph';
import { SETTINGS_TITLES } from './settings-titles';

/** O que se sabe da conta para decidir o que ela pode abrir. */
export interface SettingsAccount {
  readonly role: AccountRole | null;
  readonly canUse: (module: string) => boolean;
  readonly hasTours: boolean;
  /** Tem `people` em `manages`: abre as telas de pessoas sem ser o dono. */
  readonly managesPeople?: boolean;
  /** This app connects robot vacuums and there is none yet: with one, the way in is the card of Início. */
  readonly connectsVacuum?: boolean;
}

/** Uma opção dentro de uma tela: a busca a acha pelo nome e pelas palavras do dia a dia, e abre a tela já nela. */
interface OptionSource {
  readonly title: string;
  /** Como a pessoa chamaria isto, além do nome. */
  readonly words: string;
  /** O `id` do título da opção na tela. */
  readonly fragment?: string;
  /** Só quando a opção é outra tela, e não uma parte da tela da linha. */
  readonly link?: string;
  readonly when?: (account: SettingsAccount) => boolean;
}

interface EntrySource {
  readonly id: string;
  readonly link: string;
  readonly glyph: SettingsGlyphName;
  readonly title: string;
  /** O que há dentro e como a pessoa chamaria isto: a linha mostra só o nome, e a busca acha por estas palavras. */
  readonly words: string;
  readonly when?: (account: SettingsAccount) => boolean;
  readonly options?: readonly OptionSource[];
}

interface GroupSource {
  readonly id: string;
  readonly title: string;
  readonly entries: readonly EntrySource[];
}

export interface SettingsOption {
  readonly title: string;
  readonly words: string;
  readonly link: string;
  readonly fragment?: string;
  /** Só o administrador abre (a rota diz). */
  readonly admin: boolean;
}

export interface SettingsEntry {
  readonly id: string;
  readonly link: string;
  readonly glyph: SettingsGlyphName;
  readonly title: string;
  readonly words: string;
  readonly admin: boolean;
  readonly options: readonly SettingsOption[];
}

export interface SettingsGroup {
  readonly id: string;
  readonly title: string;
  readonly entries: readonly SettingsEntry[];
}

const LIST = '/ajustes';

/** O tema muda na própria lista, sem abrir outra tela. */
export const THEME_OPTION: SettingsOption = {
  title: $localize`:@@settings.option.theme:Tema`,
  words: $localize`:@@settings.words.theme:cor cores claro escuro automático modo noturno aparência`,
  link: LIST,
  fragment: 'tema',
  admin: false,
};

const known = (account: SettingsAccount) => account.role !== null;
const training = (account: SettingsAccount) => account.canUse('training');

/**
 * Tudo o que há em Configurações, do que mais se usa ao que menos se usa. Uma tela nova é mais uma linha aqui; as que só o
 * administrador abre ficam todas no último grupo. O tema não é uma linha: fica no alto da lista (`THEME_OPTION`).
 */
const GROUPS: readonly GroupSource[] = [
  {
    id: 'personal',
    title: $localize`:@@settings.list.personal:Você`,
    entries: [
      {
        id: 'profile',
        link: '/ajustes/perfil',
        glyph: 'user',
        title: SETTINGS_TITLES.profile,
        words: $localize`:@@settings.words.profile:conta e-mail seu nome permissões e sair`,
        options: [
          {
            title: $localize`:@@settings.option.name:Seu Nome`,
            words: $localize`:@@settings.words.name:apelido mudar trocar como me chamar`,
            fragment: 'name-title',
          },
          {
            title: $localize`:@@settings.option.abilities:O Que Você Pode Fazer`,
            words: $localize`:@@settings.words.abilities:permissões liberado`,
            fragment: 'abilities-title',
          },
          {
            title: $localize`:@@settings.option.usage:Seu Tempo de Uso`,
            words: $localize`:@@settings.words.usage:limite horário minutos tv pc quanto resta medido`,
            fragment: 'usage-title',
          },
          {
            title: $localize`:@@settings.option.leave:Sair da Conta`,
            words: $localize`:@@settings.words.leave:desconectar logout apagar dados deste aparelho`,
            fragment: 'session-title',
          },
        ],
      },
      {
        id: 'security',
        link: '/ajustes/seguranca',
        glyph: 'shield',
        title: SETTINGS_TITLES.security,
        words: $localize`:@@settings.words.security:proteger proteção senha e aparelhos com acesso à conta`,
        when: known,
        options: [
          {
            title: $localize`:@@settings.option.password:Senha`,
            words: $localize`:@@settings.words.password:trocar mudar alterar nova`,
            fragment: 'password-title',
          },
          {
            title: $localize`:@@settings.option.forgot:Esqueci a Senha`,
            words: $localize`:@@settings.words.forgot:perdi código de recuperação`,
            fragment: 'recovery-code-title',
          },
          {
            title: $localize`:@@settings.option.totp:Aplicativo Autenticador`,
            words: $localize`:@@settings.words.totp:código duas etapas verificação celular novo recuperação`,
            fragment: 'totp-title',
          },
          {
            title: $localize`:@@settings.option.sessions:Aparelhos com Acesso`,
            words: $localize`:@@settings.words.sessions:tirar encerrar celular perdido roubado desconectar outros sessões`,
            fragment: 'sessions-title',
          },
          {
            title: $localize`:@@settings.option.passkeys:Passkeys`,
            words: $localize`:@@settings.words.passkeys:rosto digital biometria confirmar chave`,
            fragment: 'security-title',
          },
          {
            title: $localize`:@@settings.option.qr-approval:Entrada pelo QR`,
            words: $localize`:@@settings.words.qr-approval:sempre confirmar aprovar computador código senha passkey`,
            fragment: 'qr-approval-title',
          },
          {
            title: SETTINGS_TITLES.siri,
            words: $localize`:@@settings.words.siri:iphone voz comando atalho tv`,
            link: '/ajustes/seguranca/siri',
          },
        ],
      },
    ],
  },
  {
    id: 'family',
    title: SETTINGS_TITLES.family,
    entries: [
      {
        // Every account has a family of its own and may be in others.
        id: 'family',
        link: '/familia',
        glyph: 'heart',
        title: SETTINGS_TITLES.family,
        words: $localize`:@@settings.words.family:convite convidar convidado visita compartilhar dividir emprestar prazo pessoas casa dar o que é seu a quem você escolher`,
      },
    ],
  },
  {
    id: 'devices',
    title: $localize`:@@settings.list.devices:Seus Aparelhos`,
    entries: [
      {
        id: 'devices',
        link: '/ajustes/dispositivos',
        glyph: 'laptop',
        title: $localize`:@@settings.devices.link:Dispositivos`,
        words: $localize`:@@settings.words.devices:computador computadores notebook aparelho parear programa windows conectar um pc e ver os seus`,
        when: known,
      },
      {
        // Para todos e em todo aparelho: dentro do app Android a página diz se há uma versão mais nova.
        id: 'install',
        link: '/instalar',
        glyph: 'download',
        title: SETTINGS_TITLES.install,
        words: $localize`:@@settings.words.install:baixar aplicativo atalho tela de início android iphone atualizar ter o app no celular ou no computador`,
      },
      {
        id: 'vacuum',
        link: '/aspirador',
        glyph: 'vacuum',
        title: $localize`:@@settings.vacuum.link:Conectar Aspirador`,
        words: $localize`:@@settings.words.vacuum:robô limpar limpeza casa parear adicionar`,
        when: (account) => account.connectsVacuum === true && account.canUse('vacuum'),
      },
    ],
  },
  {
    id: 'help',
    title: $localize`:@@settings.list.help:Ajuda`,
    entries: [
      {
        id: 'tours',
        link: '/ajustes/tours',
        glyph: 'compass',
        title: SETTINGS_TITLES.tours,
        words: $localize`:@@settings.words.tours:ajuda tutorial como usar ensinar aprender a cada parte do app`,
        when: (account) => known(account) && account.hasTours,
      },
      {
        id: 'about',
        link: '/ajustes/sobre',
        glyph: 'info',
        title: SETTINGS_TITLES.about,
        words: $localize`:@@settings.words.about:informações atualização versão do app`,
        options: [
          {
            title: $localize`:@@settings.about.credits:Créditos`,
            words: $localize`:@@settings.words.credits:licença autores imagens exercícios`,
            link: '/ajustes/sobre/creditos',
            when: training,
          },
        ],
      },
    ],
  },
  {
    id: 'admin',
    title: $localize`:@@settings.list.admin:Administração`,
    entries: [
      {
        id: 'people',
        link: '/ajustes/pessoas',
        glyph: 'users',
        title: SETTINGS_TITLES.people,
        words: $localize`:@@settings.words.people:convidado conta remover pausar bloquear liberar tirar o acesso`,
      },
      {
        id: 'tv-people',
        link: '/ajustes/tvs-por-pessoa',
        glyph: 'tv',
        title: SETTINGS_TITLES.tvPeople,
        words: $localize`:@@settings.words.tv-people:televisão usa quem vê e quem controla cada tv`,
      },
      {
        id: 'system',
        link: '/ajustes/sistema',
        glyph: 'gear',
        title: SETTINGS_TITLES.system,
        words: $localize`:@@settings.words.system:configuração tvs da casa limites e saúde do app`,
        options: [
          {
            title: $localize`:@@settings.option.tvs:TVs da Casa`,
            words: $localize`:@@settings.words.tvs:televisão adicionar remover computador da apelido`,
            fragment: 'system-tv-title',
          },
          {
            title: $localize`:@@settings.option.health:Saúde do Sistema`,
            words: $localize`:@@settings.words.health:funcionando ligado conexão versão lento atraso`,
            fragment: 'health-title',
          },
          {
            title: $localize`:@@settings.option.errors:Erros dos Computadores`,
            words: $localize`:@@settings.words.errors:problema falha pc`,
            fragment: 'agent-errors-title',
          },
          {
            title: $localize`:@@settings.option.session-ends:Por Que as Sessões Acabam`,
            words: $localize`:@@settings.words.session-ends:entrar de novo saiu sozinho login motivo`,
            fragment: 'session-ends-title',
          },
          {
            title: $localize`:@@settings.option.capacity:Capacidade`,
            words: $localize`:@@settings.words.capacity:espaço memória cheio dados`,
            fragment: 'capacity-title',
          },
          {
            title: $localize`:@@settings.option.limits:Limite de Computadores`,
            words: $localize`:@@settings.words.limits:quantos pcs por convidado aviso desconectado minutos`,
            fragment: 'system-devices-title',
          },
          {
            title: $localize`:@@settings.option.soon:Módulos em Breve`,
            words: $localize`:@@settings.words.soon:início mostrar esconder tela inicial`,
            fragment: 'system-home-title',
          },
          {
            title: $localize`:@@settings.option.cleanup:Limpeza da TV`,
            words: $localize`:@@settings.words.cleanup:automática leve profunda memória lenta travando`,
            fragment: 'system-cleanup-title',
          },
          {
            title: $localize`:@@settings.option.food:Contato de Alimentos`,
            words: $localize`:@@settings.words.food:e-mail comida treino busca`,
            fragment: 'system-contact-title',
          },
        ],
      },
      {
        id: 'audit',
        link: '/ajustes/auditoria',
        glyph: 'audit',
        title: SETTINGS_TITLES.audit,
        words: $localize`:@@settings.words.audit:auditoria histórico registro registros entrou quem fez o quê e quando`,
      },
    ],
  },
];

const routeOf = (link: string) => SETTINGS_ROUTES.find((route) => `${LIST}/${route.path}` === link);

/** Se só o administrador abre este endereço de Configurações: quem responde é o guarda da rota. */
function ownerOnly(link: string): boolean {
  return isOwnerOnly(routeOf(link));
}

/** Se a conta abre este endereço, pela mesma regra do guarda. */
function opens(link: string, account: SettingsAccount): boolean {
  if (!ownerOnly(link) || account.role === 'owner') return true;
  return account.managesPeople === true && opensToPeopleManager(routeOf(link));
}

/** Os grupos com só o que esta conta pode abrir; o grupo que fica vazio some. */
export function settingsGroups(account: SettingsAccount): readonly SettingsGroup[] {
  const open = (link: string, when?: (account: SettingsAccount) => boolean) =>
    (when?.(account) ?? true) && opens(link, account);
  const optionsOf = (parent: string, options: readonly OptionSource[] = []) =>
    options
      .filter((option) => open(option.link ?? parent, option.when))
      .map(({ title, words, fragment, link = parent }): SettingsOption => ({
        title,
        words,
        link,
        ...(fragment ? { fragment } : {}),
        admin: ownerOnly(link),
      }));
  return GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    entries: group.entries
      .filter((entry) => open(entry.link, entry.when))
      .map(({ id, link, glyph, title, words, options }) => ({
        id,
        link,
        glyph,
        title,
        words,
        admin: ownerOnly(link),
        options: optionsOf(link, options),
      })),
  })).filter((group) => group.entries.length > 0);
}

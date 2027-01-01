/** O id da conta do dono no simulador (o `sub` dos tokens dele e o `id` do `/me`): nomeia o banco local dele no aparelho. */
/** Os módulos que ainda não têm tela (o catálogo do app); o administrador escolhe quais a Início mostra. */
export const SOON_MODULES = ['health', 'monitor', 'network', 'backup', 'notifications', 'pc'];

export const OWNER_ID = 'u1';

/** Dados da conta de teste (só existem neste arquivo e nos testes; a API real não é usada). */
export const OWNER = {
  email: 'dono@exemplo.com',
  password: 'senha-de-teste-123',
  displayName: 'Dono da Casa',
};

/** A convidada que o dono convida nos testes: ela escolhe o próprio e-mail e a própria senha no aceite. */
export const GUEST = {
  email: 'convidada@exemplo.com',
  password: 'senha-da-convidada-123',
  displayName: 'Alice',
};

export interface MockInvite {
  id: string;
  displayName: string;
  /** O segredo do link, que a API só devolve na criação. */
  token: string;
  status: 'pending' | 'used' | 'revoked' | 'expired';
  createdAt: string;
  expiresAt: string;
  /** O que o convite concede (ausente vale o modelo "só controle da TV", como na API). */
  permissions?: string[];
  /** As TVs que o convite compartilha. */
  tvIds?: string[];
}

export interface MockGuest {
  id: string;
  displayName: string;
  email: string;
  password: string;
  createdAt: string;
  disabledAt: string | null;
  /** O dono pausou o acesso (reversível); ausente vale sem pausa. */
  pausedAt?: string | null;
  /** O nome já foi escolhido pela pessoa (o `displayNameConfirmed` do `/me`); ausente vale como escolhido. */
  nameConfirmed?: boolean;
  /** O que a pessoa pode fazer (ausente vale `guestPermissions` do simulador). */
  permissions?: string[];
}

/** Todas as permissões do catálogo da API, na ordem em que ela as devolve (é o que o administrador tem). */
export const ALL_PERMISSIONS = [
  'module:tv',
  'tv:control',
  'tv:power',
  'tv:launch',
  'tv:edit-shortcuts',
  'tv:history',
  'module:training',
  'module:shopping',
  'module:pc',
  'pc:screen',
  'pc:files',
  'module:climate',
  'module:vacuum',
] as const;

/**
 * O modelo "acesso completo" do convite: tudo o que a tela oferece (a permissão legada do histórico não aparece nela), menos o
 * Ar e o Aspirador, que se ligam um a um.
 */
export const COMPLETE_ACCESS = ALL_PERMISSIONS.filter(
  (item) => !['tv:history', 'module:climate', 'module:vacuum'].includes(item),
);

/** O modelo "só controle da TV" da API: o que a convidada tem (a TV inteira, desligar inclusive, sem editar atalhos). */
export const TV_CONTROL_ONLY = [
  'module:tv',
  'tv:control',
  'tv:power',
  'tv:launch',
  'tv:history',
] as const;

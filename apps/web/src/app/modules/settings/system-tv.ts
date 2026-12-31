/** Sent when a TV is registered or listed: this app follows a TV without a PC that was joined to another one. */
export const FOLLOWS_JOINED = { followsJoined: 'true' } as const;

/** Os tipos de TV que o agente declara. */
export type SystemTvKind = 'android' | 'samsung' | 'roku';
export function readTvKind(value: unknown): SystemTvKind | null {
  return value === 'android' || value === 'samsung' || value === 'roku' ? value : null;
}

/**
 * Uma TV como o administrador a vê em `GET /api/v1/tv/tvs`. O tipo é local enquanto os tipos HTTP gerados não incluem
 * estas rotas (e um módulo de tela não importa de outro): `agentSlug` é o computador que a controla, `kind` o tipo
 * declarado por ele (nulo com o computador desligado), `online` se o computador está ligado e `capabilities` o que ele
 * anunciou ao conectar.
 */
export interface TvItem {
  readonly nickname?: string | null;
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly agentSlug: string | null;
  readonly kind: SystemTvKind | null;
  readonly online: boolean;
  readonly capabilities: readonly string[];
  /** A limpeza pode fechar apps em segundo plano nesta TV. Desligado até o administrador ligar. */
  readonly allowBackgroundAppClosing: boolean;
  readonly focusModeEnabled?: boolean;
  /** Com o Modo Foco ligado, fecha os outros apps em segundo plano. Só existe em TV cujo agente anuncia a capacidade. */
  readonly focusClosesBackground?: boolean;
  readonly shortAnimationsEnabled?: boolean;
  readonly restrictedBackgroundPackages?: readonly string[];
  /** A TV Samsung esqueceu o UniOver: falta alguém escolher "Permitir" na tela dela (o agente não pede sozinho). */
  readonly permissionNeeded?: boolean;
  /**
   * Manutenção automática desta TV (a Samsung a oferece: anuncia `tv.maintenance.v1`). A API a entrega ligada por padrão;
   * o campo só aparece quando está desligada.
   */
  readonly autoMaintenanceEnabled?: boolean;
  /** The TV is of this account. An API that does not send it only had TVs with a PC, and names the PC to the owner alone. */
  readonly isOwner?: boolean;
  /** The TV has no PC: only the app controls it, from the network of the TV. */
  readonly appOnly?: boolean;
}

export function readTv(value: unknown): TvItem | null {
  if (!value || typeof value !== 'object') return null;
  const dto = value as Record<string, unknown>;
  if (typeof dto['id'] !== 'string' || typeof dto['name'] !== 'string') return null;
  return {
    id: dto['id'],
    name: dto['name'],
    ...(typeof dto['standardName'] === 'string' && {
      nickname: typeof dto['nickname'] === 'string' ? dto['nickname'] : null,
    }),
    isDefault: dto['isDefault'] === true,
    agentSlug: typeof dto['agentSlug'] === 'string' ? dto['agentSlug'] : null,
    kind: readTvKind(dto['kind']),
    online: dto['online'] === true,
    allowBackgroundAppClosing: dto['allowBackgroundAppClosing'] === true,
    ...(dto['focusModeEnabled'] === true ? { focusModeEnabled: true } : {}),
    ...(dto['focusClosesBackground'] === true ? { focusClosesBackground: true } : {}),
    ...(dto['shortAnimationsEnabled'] === true ? { shortAnimationsEnabled: true } : {}),
    ...(dto['permissionNeeded'] === true ? { permissionNeeded: true } : {}),
    ...(dto['autoMaintenanceEnabled'] === false ? { autoMaintenanceEnabled: false } : {}),
    ...(dto['isOwner'] === true ? { isOwner: true } : {}),
    ...(dto['appOnly'] === true ? { appOnly: true } : {}),
    ...(Array.isArray(dto['restrictedBackgroundPackages'])
      ? {
          restrictedBackgroundPackages: dto['restrictedBackgroundPackages'].filter(
            (item): item is string => typeof item === 'string',
          ),
        }
      : {}),
    capabilities: Array.isArray(dto['capabilities'])
      ? dto['capabilities'].filter((item): item is string => typeof item === 'string')
      : [],
  };
}

export function readTvOrThrow(value: unknown): TvItem {
  const tv = readTv(value);
  if (!tv) throw new Error('TV em formato inesperado.');
  return tv;
}

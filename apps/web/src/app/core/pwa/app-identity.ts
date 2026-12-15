import identities from '../../../../public/app-identity.json';
import { ScopedModuleSlug } from '../modules/module-slugs';

/** Os apps instaláveis: o principal (`root`) e um por módulo com escopo. É o valor de `uniover_app` no `start_url`. */
export type AppKey = 'root' | ScopedModuleSlug;

export interface AppIdentity {
  /** Caminho do manifest do app. */
  readonly manifest: string;
  /** O apple-touch-icon com a versão do conteúdo (`?v=`): é o endereço que o iOS grava ao adicionar à tela de início. */
  readonly appleTouchIcon: string;
  /** Impressão do nome, do nome curto e dos ícones: muda quando o app instalado ganha outro nome ou ícone. */
  readonly identity: string;
}

/**
 * Gerado por `scripts/app-icons.mjs` a partir dos manifests em `public/` (a auditoria `audit:pwa` falha se estiver velho).
 * O servidor lê o mesmo arquivo para escrever o apple-touch-icon no HTML.
 */
export const APP_IDENTITIES: Readonly<Record<AppKey, AppIdentity>> = identities;

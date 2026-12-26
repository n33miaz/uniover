import { pcActionLabel } from '../../core/audit/pc-action-labels';
import { AuditItem, AuditOutcome, AuditPeriod, AuditSources, isOutcome } from './audit-model';
import { countAfter } from './audit-target';
import type { SettingsGlyphName } from './settings-glyph';
import { permissionLabels } from './settings-titles';

export { describeTarget } from './audit-target';

/*
 * Tudo que a trilha mostra em palavras de gente. A API devolve códigos estáveis (`login_failed`, `tv.key`); a tela nunca
 * os exibe: um código que a tela ainda não conhece vira um texto genérico, não o código.
 */

/** O nome de uma ação em português, ou `null` quando a tela ainda não conhece o código. */
export function knownActionLabel(code: string): string | null {
  switch (code) {
    // Conta e acesso
    case 'login_succeeded':
      return $localize`:@@settings.audit.action.login-succeeded:Entrou na conta`;
    case 'login_failed':
      return $localize`:@@settings.audit.action.login-failed:Tentou entrar`;
    case 'login_locked':
      return $localize`:@@settings.audit.action.login-locked:Entrada bloqueada`;
    case 'password_changed':
      return $localize`:@@settings.audit.action.password-changed:Senha trocada`;
    case 'password_change_failed':
      return $localize`:@@settings.audit.action.password-change-failed:Troca de senha recusada`;
    case 'password_recovery_requested':
      return $localize`:@@settings.audit.action.password-recovery-requested:Recuperação de senha pedida`;
    case 'password_recovered':
      return $localize`:@@settings.audit.action.password-recovered:Senha recuperada`;
    case 'password_recovery_failed':
      return $localize`:@@settings.audit.action.password-recovery-failed:Recuperação de senha falhou`;
    case 'refresh_succeeded':
      return $localize`:@@settings.audit.action.refresh-succeeded:Acesso renovado`;
    case 'refresh_reuse_detected':
      return $localize`:@@settings.audit.action.refresh-reuse:Sessão encerrada pelo sistema por segurança`;
    case 'refresh_proof_requested':
      return $localize`:@@settings.audit.action.refresh-proof-requested:Confirmação do aparelho pedida`;
    case 'refresh_recovered':
      return $localize`:@@settings.audit.action.refresh-recovered:Acesso recuperado`;
    case 'logout':
      return $localize`:@@settings.audit.action.logout:Saiu da conta`;
    case 'owner_created':
      return $localize`:@@settings.audit.action.owner-created:Conta de administrador criada`;
    case 'passkey_registered':
      return $localize`:@@settings.audit.action.passkey-registered:Passkey cadastrada`;
    case 'passkey_renamed':
      return $localize`:@@settings.audit.action.passkey-renamed:Passkey renomeada`;
    case 'passkey_removed':
      return $localize`:@@settings.audit.action.passkey-removed:Passkey removida`;
    case 'totp_activated':
      return $localize`:@@settings.audit.action.totp-activated:Autenticador ativado`;
    case 'totp_disabled':
      return $localize`:@@settings.audit.action.totp-disabled:Autenticador desativado`;
    case 'totp_recovery_codes_renewed':
      return $localize`:@@settings.audit.action.totp-codes-renewed:Códigos de recuperação trocados`;
    case 'totp_change_failed':
      return $localize`:@@settings.audit.action.totp-change-failed:Mudança no autenticador recusada`;
    case 'step_up_succeeded':
      return $localize`:@@settings.audit.action.step-up-succeeded:Confirmou com a passkey`;
    case 'step_up_failed':
      return $localize`:@@settings.audit.action.step-up-failed:Confirmação com a passkey falhou`;
    case 'guest_invite_created':
      return $localize`:@@settings.audit.action.invite-created:Convite criado`;
    case 'guest_invite_accepted':
      return $localize`:@@settings.audit.action.invite-accepted:Convite aceito`;
    case 'guest_invite_revoked':
      return $localize`:@@settings.audit.action.invite-revoked:Convite removido`;
    case 'guest_paused':
      return $localize`:@@settings.audit.action.guest-paused:Acesso pausado`;
    case 'guest_resumed':
      return $localize`:@@settings.audit.action.guest-resumed:Acesso retomado`;
    case 'guest_revoked':
      return $localize`:@@settings.audit.action.guest-revoked:Acesso removido`;
    case 'people_manager_granted':
      return $localize`:@@settings.audit.action.manager-granted:Passou a administrar pessoas`;
    case 'people_manager_removed':
      return $localize`:@@settings.audit.action.manager-removed:Deixou de administrar pessoas`;
    case 'usage_limits_changed':
      return $localize`:@@settings.audit.action.limits-changed:Limite de tempo alterado`;
    case 'usage_extra_given':
      return $localize`:@@settings.audit.action.extra-given:Mais tempo no dia`;
    case 'usage_time_closed':
      return $localize`:@@settings.audit.action.time-closed:Tempo de uso acabou`;
    case 'session_revoked':
      return $localize`:@@settings.audit.action.session-revoked:Acesso encerrado`;
    case 'permissions_changed':
      return $localize`:@@settings.audit.action.permissions-changed:Permissões alteradas`;
    case 'profile_updated':
      return $localize`:@@settings.audit.action.profile-updated:Perfil atualizado`;
    case 'qr_login_approved':
      return $localize`:@@settings.audit.action.qr-login-approved:Confirmou a entrada de um computador`;
    case 'qr_login_denied':
      return $localize`:@@settings.audit.action.qr-login-denied:Recusou a entrada de um computador`;
    case 'qr_login_succeeded':
      return $localize`:@@settings.audit.action.qr-login-succeeded:Computador entrou pelo QR`;
    case 'audit_exported':
      return $localize`:@@settings.audit.action.audit-exported:Atividades exportadas`;
    case 'system_setting_changed':
      return $localize`:@@settings.audit.action.system-setting-changed:Configuração do sistema alterada`;
    case 'household_created':
      return $localize`:@@settings.audit.action.household-created:Família criada`;
    case 'household_renamed':
      return $localize`:@@settings.audit.action.household-renamed:Nome da família alterado`;
    case 'household_deleted':
      return $localize`:@@settings.audit.action.household-deleted:Família apagada`;
    case 'household_invite_created':
      return $localize`:@@settings.audit.action.household-invite-created:Convite da família criado`;
    case 'household_invite_revoked':
      return $localize`:@@settings.audit.action.household-invite-revoked:Convite da família cancelado`;
    case 'household_invite_accepted':
      return $localize`:@@settings.audit.action.household-invite-accepted:Convite da família aceito`;
    case 'household_member_removed':
      return $localize`:@@settings.audit.action.household-member-removed:Pessoa removida da família`;
    case 'household_member_left':
      return $localize`:@@settings.audit.action.household-member-left:Pessoa saiu da família`;
    case 'household_owner_transferred':
      return $localize`:@@settings.audit.action.household-owner-transferred:Responsável pela família trocado`;
    // Dispositivos
    case 'pairing_started':
      return $localize`:@@settings.audit.action.pairing-started:Conexão do computador iniciada`;
    case 'pairing_approved':
      return $localize`:@@settings.audit.action.pairing-approved:Conexão do computador aprovada`;
    case 'pairing_denied':
      return $localize`:@@settings.audit.action.pairing-denied:Conexão do computador recusada`;
    case 'pairing_expired':
      return $localize`:@@settings.audit.action.pairing-expired:Código do computador venceu`;
    case 'pairing_token_issued':
      return $localize`:@@settings.audit.action.pairing-token:Acesso do computador liberado`;
    case 'agent_revoked':
      return $localize`:@@settings.audit.action.agent-revoked:Acesso do computador removido`;
    case 'agent_renamed':
      return $localize`:@@settings.audit.action.agent-renamed:Nome do computador alterado`;
    case 'agent_logs_viewed':
      return $localize`:@@settings.audit.action.agent-logs-viewed:Registro do computador visto`;
    case 'agent_update_requested':
      return $localize`:@@settings.audit.action.agent-update-requested:Atualização do programa pedida`;
    case 'agent_restart_requested':
      return $localize`:@@settings.audit.action.agent-restart-requested:Reinício do programa pedido`;
    case 'agent_offline':
      return $localize`:@@settings.audit.action.agent-offline:Computador sem sinal`;
    case 'agent_online':
      return $localize`:@@settings.audit.action.agent-online:Computador de volta`;
    case 'agent_rollback_requested':
      return $localize`:@@settings.audit.action.agent-rollback-requested:Volta do programa à versão anterior pedida`;
    case 'presence_token_issued':
      return $localize`:@@settings.audit.action.presence-token-issued:Serviço de presença do PC ativado`;
    case 'presence_token_revoked':
      return $localize`:@@settings.audit.action.presence-token-revoked:Serviço de presença do PC desativado`;
    // TV
    case 'tv.add':
      return $localize`:@@settings.audit.action.tv-add:TV criada`;
    case 'tv.remove':
      return $localize`:@@settings.audit.action.tv-remove:TV removida`;
    case 'tv.key':
      return $localize`:@@settings.audit.action.tv-key:Tecla enviada à TV`;
    case 'tv.text':
      return $localize`:@@settings.audit.action.tv-text:Texto enviado à TV`;
    case 'tv.app.launch':
      return $localize`:@@settings.audit.action.tv-app-launch:App aberto na TV`;
    case 'tv.wake':
      return $localize`:@@settings.audit.action.tv-wake:Conexão Preparada`;
    case 'tv.power-off':
      return $localize`:@@settings.audit.action.tv-power-off:TV desligada`;
    case 'tv.cleanup':
      return $localize`:@@settings.audit.action.tv-cleanup:Limpeza da TV`;
    case 'tv.cleanup.setting':
      return $localize`:@@settings.audit.action.tv-cleanup-setting:Fechar apps em segundo plano alterado`;
    case 'tv.input.select':
      return $localize`:@@settings.audit.action.tv-input-select:Entrada da TV trocada`;
    case 'tv.settings.open':
      return $localize`:@@settings.audit.action.tv-settings-open:Tela da TV aberta`;
    case 'tv.permission.request':
      return $localize`:@@settings.audit.action.tv-permission-request:Permissão da TV pedida`;
    case 'tv.adb.rebind':
      return $localize`:@@settings.audit.action.tv-adb-rebind:Registro do ADB refeito para a TV de agora`;
    case 'tv.discover':
      return $localize`:@@settings.audit.action.tv-discover:TVs da rede procuradas`;
    case 'tv.select':
      return $localize`:@@settings.audit.action.tv-select:TV da rede escolhida`;
    case 'tv.apps.refresh':
      return $localize`:@@settings.audit.action.tv-apps-refresh:Lista de apps atualizada`;
    case 'tv.shortcuts.reorder':
      return $localize`:@@settings.audit.action.tv-shortcuts-reorder:Atalhos reordenados`;
    case 'tv.shortcut.update':
      return $localize`:@@settings.audit.action.tv-shortcut-update:Atalho editado`;
    case 'tv.config.bind':
      return $localize`:@@settings.audit.action.tv-config-bind:Computador da TV trocado`;
    case 'tv.siri.create':
      return $localize`:@@settings.audit.action.tv-siri-create:Chave dos Atalhos criada`;
    case 'tv.siri.revoke':
      return $localize`:@@settings.audit.action.tv-siri-revoke:Chave dos Atalhos removida`;
    case 'tv.siri.denied':
      return $localize`:@@settings.audit.action.tv-siri-denied:Atalho recusado`;
    case 'tv.share.create':
      return $localize`:@@settings.audit.action.tv-share-create:Link da TV criado`;
    case 'tv.share.revoke':
      return $localize`:@@settings.audit.action.tv-share-revoke:Link da TV cancelado`;
    case 'tv.share.accept':
      return $localize`:@@settings.audit.action.tv-share-accept:Pessoa entrou na TV por link`;
    case 'tv.member.add':
      return $localize`:@@settings.audit.action.tv-member-add:Pessoa incluída na TV`;
    case 'tv.member.remove':
      return $localize`:@@settings.audit.action.tv-member-remove:Pessoa removida da TV`;
    case 'tv.livre.refresh':
      return $localize`:@@settings.audit.action.tv-livre-refresh:Estado do TV Livre lido`;
    case 'tv.livre.install':
      return $localize`:@@settings.audit.action.tv-livre-install:TV Livre instalado`;
    case 'tv.livre.apply':
      return $localize`:@@settings.audit.action.tv-livre-apply:TV Livre configurado`;
    case 'tv.livre.set-home':
      return $localize`:@@settings.audit.action.tv-livre-set-home:TV Livre definido como padrão`;
    case 'tv.livre.restore':
      return $localize`:@@settings.audit.action.tv-livre-restore:TV devolvida ao original`;
    case 'tv.livre.set-apps':
      return $localize`:@@settings.audit.action.tv-livre-set-apps:Apps da TV desativados ou reativados`;
    case 'tv.livre.sleep':
      return $localize`:@@settings.audit.action.tv-livre-sleep:Modo Dormir ativado`;
    // Compras
    case 'shopping.member.add':
      return $localize`:@@settings.audit.action.shopping-member-add:Pessoa incluída no grupo de compras`;
    case 'shopping.member.remove':
      return $localize`:@@settings.audit.action.shopping-member-remove:Pessoa saiu do grupo de compras`;
    case 'shopping.member.join':
      return $localize`:@@settings.audit.action.shopping-member-join:Pessoa entrou no grupo de compras por convite`;
    case 'shopping.invite.create':
      return $localize`:@@settings.audit.action.shopping-invite-create:Convite de compras criado`;
    case 'shopping.invite.revoke':
      return $localize`:@@settings.audit.action.shopping-invite-revoke:Convite de compras cancelado`;
    default:
      return pcActionLabel(code);
  }
}

/** O nome da ação para a linha da lista: sempre um texto, nunca o código. */
export function auditActionLabel(code: string): string {
  return knownActionLabel(code) ?? $localize`:@@settings.audit.action.other:Outra ação`;
}

/** De onde vem o registro (a fonte da trilha), em palavras. */
export function moduleLabel(code: string): string {
  switch (code) {
    case 'identity':
      return $localize`:@@settings.audit.module.identity:Conta e acesso`;
    case 'devices':
      return $localize`:@@settings.audit.module.devices:Dispositivos`;
    case 'tv':
      return $localize`:@@settings.audit.module.tv:TV`;
    case 'shopping':
      return $localize`:@@settings.audit.module.shopping:Compras`;
    default:
      return $localize`:@@settings.audit.module.other:Outro módulo`;
  }
}

/** O resultado de uma linha: o texto, a forma (ícone) e o tom do chip. O tom nunca é a única pista. */
export interface OutcomeView {
  readonly label: string;
  readonly glyph: SettingsGlyphName;
  readonly tone: 'ok' | 'warn' | 'bad' | 'plain';
}

export function outcomeView(code: string): OutcomeView {
  switch (code as AuditOutcome) {
    case 'success':
      return {
        label: $localize`:@@settings.audit.outcome.success:Sucesso`,
        glyph: 'check',
        tone: 'ok',
      };
    case 'denied':
      return {
        label: $localize`:@@settings.audit.outcome.denied:Recusado`,
        glyph: 'ban',
        tone: 'warn',
      };
    case 'failure':
      return {
        label: $localize`:@@settings.audit.outcome.failure:Erro`,
        glyph: 'alert',
        tone: 'bad',
      };
    default:
      return {
        label: $localize`:@@settings.audit.outcome.unknown:Sem resultado`,
        glyph: 'info',
        tone: 'plain',
      };
  }
}

/** Os resultados que a folha de filtros oferece: os que a API diz e que a tela sabe nomear, na ordem da API. */
export function outcomeChoices(sources: AuditSources | null): readonly AuditOutcome[] {
  const fromApi = sources?.outcomes.filter(isOutcome) ?? [];
  return fromApi.length > 0 ? fromApi : ['success', 'denied', 'failure'];
}

export function periodLabel(period: AuditPeriod): string {
  switch (period) {
    case '24h':
      return $localize`:@@settings.audit.period.24h:Últimas 24 horas`;
    case '7d':
      return $localize`:@@settings.audit.period.7d:Últimos 7 dias`;
    case '30d':
      return $localize`:@@settings.audit.period.30d:Últimos 30 dias`;
    default:
      return $localize`:@@settings.audit.period.any:Todo o período`;
  }
}

/** Quem agiu: o nome atual da conta; nunca o e-mail. */
export function actorLabel(item: AuditItem): string {
  if (!item.actor) return $localize`:@@settings.audit.actor.none:Sem conta`;
  return item.actor.displayName ?? $localize`:@@settings.audit.actor.deleted:Conta apagada`;
}

/** Separa `"+a,b|-c"` (o que entrou e o que saiu numa mudança de permissões) em duas listas. */
function permissionChanges(detail: string): { added: string[]; removed: string[] } {
  const part = (prefix: string) =>
    detail
      .split('|')
      .find((piece) => piece.startsWith(prefix))
      ?.slice(1)
      .split(',')
      .filter((permission) => permission.length > 0) ?? [];
  return { added: part('+'), removed: part('-') };
}

/**
 * O que mudou, quando a linha carrega isso (permissões trocadas, o que um convite concede, o tamanho de uma
 * exportação). Só o que a tela sabe dizer em palavras: o detalhe cru nunca aparece.
 */
export function describeChange(item: AuditItem): string | null {
  const detail = item.detail?.trim();
  if (!detail) return null;

  switch (item.action) {
    case 'permissions_changed': {
      const { added, removed } = permissionChanges(detail);
      const parts: string[] = [];
      const gained = permissionLabels(added);
      const lost = permissionLabels(removed);
      if (gained.length > 0) {
        parts.push(
          $localize`:@@settings.audit.change.gained:Passou a poder: ${gained.join(', ')}:list:`,
        );
      }
      if (lost.length > 0) {
        parts.push(
          $localize`:@@settings.audit.change.lost:Deixou de poder: ${lost.join(', ')}:list:`,
        );
      }
      return parts.length > 0 ? parts.join('. ') : null;
    }
    case 'guest_invite_created': {
      const labels = permissionLabels(detail.split(',').filter((p) => p.length > 0));
      return labels.length > 0
        ? $localize`:@@settings.audit.change.invite:Acesso do convite: ${labels.join(', ')}:list:`
        : null;
    }
    case 'audit_exported': {
      const rows = countAfter(detail, 'rows');
      if (rows === null) return null;
      return rows === 1
        ? $localize`:@@settings.audit.change.rows-one:1 linha no arquivo`
        : $localize`:@@settings.audit.change.rows-many:${rows}:count: linhas no arquivo`;
    }
    default:
      return null;
  }
}

/**
 * Por que o sistema encerrou a sessão, em palavras. Um motivo que a tela não conhece vira uma frase genérica, nunca o
 * código; as outras ações não têm motivo a mostrar.
 */
export function describeReason(item: AuditItem): string | null {
  const reason = item.detail?.trim();
  if (item.action !== 'refresh_reuse_detected' || !reason) return null;

  switch (reason) {
    case 'no-proof':
      return $localize`:@@settings.audit.reason.no-proof:O aparelho não confirmou que era ele`;
    case 'no-key':
      return $localize`:@@settings.audit.reason.no-key:Este aparelho não tinha como confirmar que era ele`;
    case 'window':
      return $localize`:@@settings.audit.reason.window:O aparelho voltou com um acesso antigo demais`;
    case 'successor-used':
      return $localize`:@@settings.audit.reason.successor-used:O aparelho voltou com um acesso antigo, e o novo já estava em uso`;
    case 'chained':
      return $localize`:@@settings.audit.reason.chained:O acesso já tinha sido recuperado antes`;
    case 'bad-signature':
      return $localize`:@@settings.audit.reason.bad-signature:A confirmação não era deste aparelho`;
    case 'challenge-invalid':
      return $localize`:@@settings.audit.reason.challenge-invalid:A confirmação do aparelho não valia para esta sessão`;
    case 'challenge-replayed':
      return $localize`:@@settings.audit.reason.challenge-replayed:A confirmação do aparelho já tinha sido usada`;
    case 'revoked':
      return $localize`:@@settings.audit.reason.revoked:A sessão já tinha sido encerrada antes`;
    default:
      return $localize`:@@settings.audit.reason.other:O sistema não reconheceu este acesso`;
  }
}

/** O nome do navegador e do aparelho a partir do `User-Agent`; `null` quando não há nada registrado. */
export function summarizeUserAgent(userAgent: string | null): string | null {
  const ua = userAgent?.trim();
  if (!ua) return null;

  const browser = browserOf(ua);
  const device = deviceOf(ua);
  if (browser && device) {
    return $localize`:@@settings.audit.device.browser-on:${browser}:browser: no ${device}:device:`;
  }
  if (browser ?? device) return browser ?? device;

  // Programas que não são navegador (o agente do computador, por exemplo) anunciam só "Nome/versão".
  const product = /^([A-Za-z][A-Za-z0-9._-]{1,29})\//.exec(ua)?.[1];
  return product && product !== 'Mozilla'
    ? product
    : $localize`:@@settings.audit.device.unknown:Aparelho não identificado`;
}

function browserOf(ua: string): string | null {
  if (/\b(Edg|EdgA|EdgiOS)\//.test(ua)) return 'Edge';
  if (/\b(OPR|OPiOS)\//.test(ua) || /\bOpera\b/.test(ua)) return 'Opera';
  if (/\b(Firefox|FxiOS)\//.test(ua)) return 'Firefox';
  if (/\bSamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/\b(CriOS|Chrome|Chromium)\//.test(ua)) return 'Chrome';
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua)) return 'Safari';
  return null;
}

function deviceOf(ua: string): string | null {
  if (/\biPhone\b/.test(ua)) return 'iPhone';
  if (/\biPad\b/.test(ua)) return 'iPad';
  if (/\bAndroid\b/.test(ua)) return 'Android';
  if (/\bCrOS\b/.test(ua)) return 'Chromebook';
  if (/\bWindows\b/.test(ua)) return 'Windows';
  if (/\bMacintosh\b/.test(ua)) return 'Mac';
  if (/\b(Linux|X11)\b/.test(ua)) return 'Linux';
  return null;
}

function daysText(days: number): string {
  return days === 1
    ? $localize`:@@settings.audit.retention.day:1 dia`
    : $localize`:@@settings.audit.retention.days:${days}:days: dias`;
}

/**
 * "Guardamos por N dias", numa frase só quando todas as trilhas em vista guardam o mesmo tempo; quando diferem (os
 * comandos da TV duram menos), a exceção vem entre parênteses. O que a trilha guarda sem prazo (a remoção de uma TV)
 * também vem como exceção, para a frase nunca prometer menos do que acontece. `modules` vazio = todas as trilhas.
 * `null` se não há prazo a dizer.
 */
export function retentionText(
  sources: AuditSources | null,
  modules: readonly string[],
): string | null {
  if (!sources) return null;
  const visible = sources.sources.filter(
    (source) => modules.length === 0 || modules.includes(source.module),
  );
  if (visible.length === 0) return null;

  const byDays = new Map<number, string[]>();
  for (const source of visible) {
    const days = Number(source.retentionDays);
    if (!Number.isFinite(days) || days <= 0) continue;
    byDays.set(days, [...(byDays.get(days) ?? []), moduleLabel(source.module)]);
  }
  if (byDays.size === 0) return null;

  // O prazo mais longo é o geral; o que guarda menos (os comandos da TV) vem entre parênteses, com o nome da trilha.
  const [[longest], ...shorter] = [...byDays.entries()].sort(([a], [b]) => b - a);
  const forever = $localize`:@@settings.audit.retention.forever:sem prazo`;
  const permanent = new Set(visible.flatMap((source) => source.permanentActions ?? []));
  const exceptions = [
    ...shorter.map(([days, labels]) => `${labels.join(', ')}: ${daysText(days)}`),
    ...[...permanent].map((code) => `${auditActionLabel(code)}: ${forever}`),
  ].join('; ');
  if (exceptions === '') {
    return $localize`:@@settings.audit.retention.one:Guardamos por ${daysText(longest)}:days:`;
  }
  return $localize`:@@settings.audit.retention.many:Guardamos por ${daysText(longest)}:days: (${exceptions}:exceptions:)`;
}

/**
 * Data e hora de uma linha no formato e no fuso do navegador. O ano só aparece quando não é o ano de `now` (a trilha
 * guarda meses, então uma data de dezembro lida em janeiro precisa dele). O espaço é o que não quebra: a hora não desce
 * sozinha para a linha de baixo.
 */
export function formatWhen(value: string, now: Date = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(date)
    .replace(/ /g, '\u00a0');
}

/** A data e a hora por extenso, com os segundos (a folha de detalhes). */
export function formatWhenFull(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'medium' }).format(date);
}

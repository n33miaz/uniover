import { actionLabel as stepUpActionLabel } from '../../core/auth/step-up/step-up-dialog';
import type { AuditItem } from './audit-model';
import { tvKeyName } from './tv-key-names';

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** O número que vem depois de `chave=` num alvo da trilha (`length=5`); `null` se o formato não é esse. */
export function countAfter(target: string, key: string): number | null {
  const prefix = `${key}=`;
  if (!target.startsWith(prefix)) return null;
  const digits = target.slice(prefix.length);
  const value = Number(digits);
  // Number() também aceita vazio, `0x10` e `1e3`; e dígitos demais viram Infinity.
  return /^\d+$/.test(digits) && Number.isInteger(value) ? value : null;
}

/**
 * O alvo da ação em palavras: a conta sobre a qual se agiu, o app, a tecla, o computador. Identificador opaco (id de
 * convite, de passkey, de pareamento) não ajuda ninguém a ler e fica de fora, assim como qualquer alvo cujo formato a
 * tela não conhece.
 */
export function describeTarget(
  item: Pick<AuditItem, 'action' | 'target' | 'targetAccount'>,
): string | null {
  const target = item.target?.trim();
  if (item.targetAccount) {
    const person =
      item.targetAccount.displayName ?? $localize`:@@settings.audit.actor.deleted:Conta apagada`;
    // Quem perdeu ou teve o acesso mudado num computador compartilhado: a pessoa e o nome do computador.
    return target && PC_MEMBER_ACTIONS.has(item.action) ? `${person} · ${target}` : person;
  }
  if (!target) return null;

  // As teclas e os textos que o canal direto levou não passam pela API um a um: a trilha guarda a abertura e a soma ao fechar.
  if (target.startsWith(DIRECT_PREFIX) && (item.action === 'tv.key' || item.action === 'tv.text')) {
    return describeDirect(item.action, target);
  }

  // A ordem que veio de um atalho do iPhone leva `via=siri` no fim do alvo: o alvo de sempre, mais a porta por onde chegou.
  if (target.endsWith(SIRI_SUFFIX)) {
    const base = describeBaseTarget(item.action, target.slice(0, -SIRI_SUFFIX.length));
    const via = $localize`:@@settings.audit.target.via-siri:Atalho da Siri`;
    return base ? `${base} · ${via}` : via;
  }
  return describeBaseTarget(item.action, target);
}

const PC_MEMBER_ACTIONS = new Set(['pc_member_changed', 'pc_member_removed']);

const SIRI_SUFFIX = ' via=siri';

/** O começo do alvo de um canal direto da TV: `via=direct opened` ou `via=direct count=N reason=motivo`. */
const DIRECT_PREFIX = 'via=direct';

function describeDirect(action: string, target: string): string {
  const count = Number(/\bcount=(\d{1,7})\b/.exec(target)?.[1] ?? Number.NaN);
  if (!Number.isInteger(count)) {
    return $localize`:@@settings.audit.target.direct-opened:Conexão direta aberta`;
  }
  if (action === 'tv.text') {
    return count === 1
      ? $localize`:@@settings.audit.target.direct-text-one:1 texto pela conexão direta`
      : $localize`:@@settings.audit.target.direct-text-many:${count}:count: textos pela conexão direta`;
  }
  return count === 1
    ? $localize`:@@settings.audit.target.direct-key-one:1 tecla pela conexão direta`
    : $localize`:@@settings.audit.target.direct-key-many:${count}:count: teclas pela conexão direta`;
}

function describeBaseTarget(action: string, target: string): string | null {
  switch (action) {
    case 'tv.key':
      return tvKeyName(target.split('/')[0]);
    case 'tv.text': {
      const length = countAfter(target, 'length');
      if (length === null) return null;
      return length === 1
        ? $localize`:@@settings.audit.target.char-one:1 caractere`
        : $localize`:@@settings.audit.target.char-many:${length}:count: caracteres`;
    }
    case 'tv.shortcuts.reorder': {
      const count = countAfter(target, 'count');
      if (count === null) return null;
      return count === 1
        ? $localize`:@@settings.audit.target.shortcut-one:1 atalho`
        : $localize`:@@settings.audit.target.shortcut-many:${count}:count: atalhos`;
    }
    case 'tv.app.launch':
      return $localize`:@@settings.audit.target.app:App ${target}:app:`;
    case 'tv.settings.open':
      return target === 'WIFI'
        ? $localize`:@@settings.audit.target.settings-wifi:Rede`
        : target === 'SETTINGS'
          ? $localize`:@@settings.audit.target.settings-screen:Configurações`
          : null;
    case 'tv.cleanup.setting':
      return target === 'background-app-closing=on'
        ? $localize`:@@settings.audit.target.close-background-on:Ligado`
        : target === 'background-app-closing=off'
          ? $localize`:@@settings.audit.target.close-background-off:Desligado`
          : null;
    case 'tv.config.bind':
      return $localize`:@@settings.audit.target.computer:Computador ${target}:computer:`;
    case 'tv.add':
    case 'tv.remove':
      return tvConfigurationTarget(target);
    case 'tv.siri.create':
    case 'tv.siri.revoke':
      // O alvo é o nome que o administrador deu à chave.
      return target;
    case 'step_up_succeeded':
    case 'step_up_failed':
      return capitalize(stepUpActionLabel(target));
    case 'pairing_started':
    case 'pairing_approved':
    case 'pairing_denied':
    case 'pairing_expired':
    case 'pairing_token_issued':
    case 'agent_revoked':
    case 'agent_renamed':
    case 'agent_logs_viewed':
    case 'agent_update_requested':
    case 'agent_restart_requested':
    case 'agent_rollback_requested':
    case 'agent_offline':
    case 'agent_online':
    case 'pc_lock':
    case 'pc_sleep':
    case 'pc_shutdown':
    case 'pc_shutdown_cancelled':
    case 'pc_app_launch':
    case 'pc_wake':
    case 'pc_restart':
    case 'pc_logoff':
    case 'pc_hibernate':
    case 'pc_monitor_off':
    case 'pc_lid_changed':
    case 'pc_clipboard_read':
    case 'pc_clipboard_write':
    case 'pc_lock_failed':
    case 'pc_sleep_failed':
    case 'pc_shutdown_failed':
    case 'pc_shutdown_cancel_failed':
    case 'pc_restart_failed':
    case 'pc_logoff_failed':
    case 'pc_hibernate_failed':
    case 'pc_monitor_off_failed':
    case 'pc_lid_change_failed':
    case 'pc_clipboard_read_failed':
    case 'pc_clipboard_write_failed':
    case 'pc_app_launch_failed':
    case 'pc_wake_failed':
    case 'presence_token_issued':
    case 'presence_token_revoked':
    case 'pc_direct_opened':
    case 'pc_direct_closed':
    case 'pc_screen_opened':
    case 'pc_screen_closed':
    case 'pc_files_session_opened':
    case 'pc_files_session_opened_failed':
    case 'pc_files_session_opened_refused':
    case 'pc_files_sent':
    case 'pc_files_sent_failed':
    case 'pc_files_sent_refused':
    case 'pc_files_received':
    case 'pc_files_received_failed':
    case 'pc_files_received_refused':
    case 'pc_files_changed':
    case 'pc_files_changed_failed':
    case 'pc_files_changed_refused':
    case 'pc_remote_ice_issued':
    case 'pc_remote_ice_revoked':
    case 'pc_remote_ice_refused':
    case 'pc_remote_ice_quota_stopped':
    case 'pc_remote_ice_switched_off':
    case 'pc_remote_ice_failed':
    case 'pc_unlock_approved':
    case 'pc_unlock_refused_role':
    case 'pc_unlock_refused_owner':
    case 'pc_unlock_refused_limit':
    case 'pc_unlock_refused_offline':
    case 'pc_unlock_refused_outdated':
    case 'pc_unlock_refused_busy':
    case 'pc_unlock_refused_passkey':
    case 'pc_unlock_refused_codes':
    case 'pc_unlock_refused_key':
    case 'pc_unlock_failed':
    case 'pc_share_created':
    case 'pc_share_revoked':
    case 'pc_share_accepted':
    case 'pc_member_changed':
    case 'pc_member_removed':
    case 'pc_member_left':
      // Nesta fonte o alvo é o nome do aparelho no cadastro (texto de gente).
      return target;
    default:
      return null;
  }
}

function tvConfigurationTarget(target: string): string | null {
  const match = /^kind=(android|samsung|roku|unknown) agent=([a-z0-9-]{1,40})$/.exec(target);
  if (!match) return null;

  const kind =
    match[1] === 'android'
      ? $localize`:@@settings.audit.target.tv-kind-android:Android TV`
      : match[1] === 'samsung'
        ? $localize`:@@settings.audit.target.tv-kind-samsung:Samsung TV`
        : match[1] === 'roku'
          ? $localize`:@@settings.audit.target.tv-kind-roku:Roku`
          : $localize`:@@settings.audit.target.tv-kind-unknown:Tipo de TV não identificado`;
  return $localize`:@@settings.audit.target.tv-configuration:${kind}:kind: · Computador ${match[2]}:computer:`;
}

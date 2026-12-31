/**
 * O nome de cada ação `pc_*` da trilha, ou `null` para um código que não é daqui. Fica em `core/` porque a página de
 * Atividades e o histórico de um computador compartilhado contam os mesmos passos com as mesmas palavras.
 */
export function pcActionLabel(code: string): string | null {
  switch (code) {
    case 'pc_lock':
      return $localize`:@@settings.audit.action.pc-lock:PC bloqueado`;
    case 'pc_sleep':
      return $localize`:@@settings.audit.action.pc-sleep:PC suspenso`;
    case 'pc_shutdown':
      return $localize`:@@settings.audit.action.pc-shutdown:Desligamento do PC pedido`;
    case 'pc_shutdown_cancelled':
      return $localize`:@@settings.audit.action.pc-shutdown-cancelled:Desligamento do PC cancelado`;
    case 'pc_restart':
      return $localize`:@@settings.audit.action.pc-restart:Reinício do PC pedido`;
    case 'pc_logoff':
      return $localize`:@@settings.audit.action.pc-logoff:Pedido de encerramento da sessão aceito`;
    case 'pc_hibernate':
      return $localize`:@@settings.audit.action.pc-hibernate:Pedido de hibernação do PC aceito`;
    case 'pc_monitor_off':
      return $localize`:@@settings.audit.action.pc-monitor-off:Monitor do PC desligado`;
    case 'pc_lid_changed':
      return $localize`:@@settings.audit.action.pc-lid-changed:Ação da tampa do PC trocada`;
    case 'pc_clipboard_read':
      return $localize`:@@settings.audit.action.pc-clipboard-read:Área de transferência do PC lida`;
    case 'pc_clipboard_write':
      return $localize`:@@settings.audit.action.pc-clipboard-write:Texto enviado à área de transferência do PC`;
    case 'pc_app_launch':
      return $localize`:@@settings.audit.action.pc-app-launch:App aberto no PC`;
    case 'pc_wake':
      return $localize`:@@settings.audit.action.pc-wake:Pedido para ligar o PC enviado`;
    case 'pc_share_created':
      return $localize`:@@settings.audit.action.pc-share-created:Link do computador criado`;
    case 'pc_share_revoked':
      return $localize`:@@settings.audit.action.pc-share-revoked:Link do computador cancelado`;
    case 'pc_share_accepted':
      return $localize`:@@settings.audit.action.pc-share-accepted:Pessoa entrou no computador por link`;
    case 'pc_member_changed':
      return $localize`:@@settings.audit.action.pc-member-changed:Acesso da pessoa ao computador alterado`;
    case 'pc_member_removed':
      return $localize`:@@settings.audit.action.pc-member-removed:Pessoa removida do computador`;
    case 'pc_member_left':
      return $localize`:@@settings.audit.action.pc-member-left:Pessoa saiu do computador`;
    case 'pc_lock_failed':
      return $localize`:@@settings.audit.action.pc-lock-failed:Bloqueio do PC falhou`;
    case 'pc_sleep_failed':
      return $localize`:@@settings.audit.action.pc-sleep-failed:Suspensão do PC falhou`;
    case 'pc_shutdown_failed':
      return $localize`:@@settings.audit.action.pc-shutdown-failed:Desligamento do PC falhou`;
    case 'pc_shutdown_cancel_failed':
      return $localize`:@@settings.audit.action.pc-shutdown-cancel-failed:Cancelamento do desligamento falhou`;
    case 'pc_restart_failed':
      return $localize`:@@settings.audit.action.pc-restart-failed:Reinício do PC falhou`;
    case 'pc_logoff_failed':
      return $localize`:@@settings.audit.action.pc-logoff-failed:Encerramento da sessão do PC falhou`;
    case 'pc_hibernate_failed':
      return $localize`:@@settings.audit.action.pc-hibernate-failed:Hibernação do PC falhou`;
    case 'pc_monitor_off_failed':
      return $localize`:@@settings.audit.action.pc-monitor-off-failed:Desligar o monitor do PC falhou`;
    case 'pc_lid_change_failed':
      return $localize`:@@settings.audit.action.pc-lid-change-failed:Troca da ação da tampa do PC falhou`;
    case 'pc_clipboard_read_failed':
      return $localize`:@@settings.audit.action.pc-clipboard-read-failed:Leitura da área de transferência do PC falhou`;
    case 'pc_clipboard_write_failed':
      return $localize`:@@settings.audit.action.pc-clipboard-write-failed:Envio à área de transferência do PC falhou`;
    case 'pc_app_launch_failed':
      return $localize`:@@settings.audit.action.pc-app-launch-failed:Abertura de app no PC falhou`;
    case 'pc_wake_failed':
      return $localize`:@@settings.audit.action.pc-wake-failed:Pedido para ligar o PC falhou`;
    case 'pc_direct_opened':
      return $localize`:@@settings.audit.action.pc-direct-opened:Conexão direta com o PC aberta`;
    case 'pc_direct_closed':
      return $localize`:@@settings.audit.action.pc-direct-closed:Conexão direta com o PC encerrada`;
    case 'pc_screen_opened':
      return $localize`:@@settings.audit.action.pc-screen-opened:Tela do PC vista ao vivo`;
    case 'pc_screen_closed':
      return $localize`:@@settings.audit.action.pc-screen-closed:Tela do PC deixou de ser vista`;
    case 'pc_files_session_opened':
      return $localize`:@@settings.audit.action.pc-files-session-opened:Sessão de arquivos do PC aberta`;
    case 'pc_files_session_opened_failed':
      return $localize`:@@settings.audit.action.pc-files-session-opened-failed:Abertura da sessão de arquivos do PC falhou`;
    case 'pc_files_session_opened_refused':
      return $localize`:@@settings.audit.action.pc-files-session-opened-refused:Sessão de arquivos do PC não permitida`;
    case 'pc_files_sent':
      return $localize`:@@settings.audit.action.pc-files-sent:Envio de arquivo ao PC iniciado`;
    case 'pc_files_sent_failed':
      return $localize`:@@settings.audit.action.pc-files-sent-failed:Envio de arquivo ao PC falhou`;
    case 'pc_files_sent_refused':
      return $localize`:@@settings.audit.action.pc-files-sent-refused:Envio de arquivo ao PC recusado`;
    case 'pc_files_received':
      return $localize`:@@settings.audit.action.pc-files-received:Busca de arquivo do PC iniciada`;
    case 'pc_files_received_failed':
      return $localize`:@@settings.audit.action.pc-files-received-failed:Busca de arquivo do PC falhou`;
    case 'pc_files_received_refused':
      return $localize`:@@settings.audit.action.pc-files-received-refused:Busca de arquivo do PC recusada`;
    case 'pc_files_changed':
      return $localize`:@@settings.audit.action.pc-files-changed:Arquivos do PC alterados`;
    case 'pc_files_changed_failed':
      return $localize`:@@settings.audit.action.pc-files-changed-failed:Alteração de arquivos do PC falhou`;
    case 'pc_files_changed_refused':
      return $localize`:@@settings.audit.action.pc-files-changed-refused:Alteração de arquivos do PC recusada`;
    case 'pc_remote_ice_issued':
      return $localize`:@@settings.audit.action.pc-remote-ice-issued:Acesso ao PC por outra rede liberado`;
    case 'pc_remote_ice_revoked':
      return $localize`:@@settings.audit.action.pc-remote-ice-revoked:Acesso ao PC por outra rede encerrado`;
    case 'pc_remote_ice_refused':
      return $localize`:@@settings.audit.action.pc-remote-ice-refused:Acesso ao PC por outra rede recusado`;
    case 'pc_remote_ice_quota_stopped':
      return $localize`:@@settings.audit.action.pc-remote-ice-quota-stopped:Acesso ao PC por outra rede parado pelo limite de uso`;
    case 'pc_remote_ice_switched_off':
      return $localize`:@@settings.audit.action.pc-remote-ice-switched-off:Acesso ao PC por outra rede desligado`;
    case 'pc_remote_ice_failed':
      return $localize`:@@settings.audit.action.pc-remote-ice-failed:Acesso ao PC por outra rede falhou`;
    case 'pc_unlock_approved':
      return $localize`:@@settings.audit.action.pc-unlock-approved:Liberação da tela de bloqueio aprovada`;
    case 'pc_unlock_refused_role':
      return $localize`:@@settings.audit.action.pc-unlock-refused-role:Tela de bloqueio não liberada: a conta não tinha permissão`;
    case 'pc_unlock_refused_owner':
      return $localize`:@@settings.audit.action.pc-unlock-refused-owner:Tela de bloqueio não liberada: o PC não foi conectado por esta conta`;
    case 'pc_unlock_refused_limit':
      return $localize`:@@settings.audit.action.pc-unlock-refused-limit:Tela de bloqueio não liberada: muitas tentativas`;
    case 'pc_unlock_refused_offline':
      return $localize`:@@settings.audit.action.pc-unlock-refused-offline:Tela de bloqueio não liberada: PC sem sinal`;
    case 'pc_unlock_refused_outdated':
      return $localize`:@@settings.audit.action.pc-unlock-refused-outdated:Tela de bloqueio não liberada: o programa do PC não tem essa função`;
    case 'pc_unlock_refused_busy':
      return $localize`:@@settings.audit.action.pc-unlock-refused-busy:Tela de bloqueio não liberada: já havia um pedido em andamento`;
    case 'pc_unlock_refused_passkey':
      return $localize`:@@settings.audit.action.pc-unlock-refused-passkey:Tela de bloqueio não liberada: faltou a confirmação com a passkey`;
    case 'pc_unlock_refused_codes':
      return $localize`:@@settings.audit.action.pc-unlock-refused-codes:Tela de bloqueio não liberada: o PC não preparou a liberação`;
    case 'pc_unlock_refused_key':
      return $localize`:@@settings.audit.action.pc-unlock-refused-key:Tela de bloqueio não liberada: o PC não aceita a chave deste servidor`;
    case 'pc_unlock_failed':
      return $localize`:@@settings.audit.action.pc-unlock-failed:O PC não concluiu a liberação da tela de bloqueio`;
    default:
      return null;
  }
}

/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  actorLabel,
  auditActionLabel,
  describeChange,
  describeReason,
  describeTarget,
  formatWhen,
  formatWhenFull,
  knownActionLabel,
  moduleLabel,
  outcomeChoices,
  outcomeView,
  periodLabel,
  retentionText,
  summarizeUserAgent,
} from './audit-labels';
import { AuditItem, AuditSources } from './audit-model';

/** Todo código de ação que as três fontes da API gravam hoje (a lista do que `/audit/sources` devolve). */
/** Read from the API's own constants: a new code there without a name here fails the test. */
const IDENTITY_SOURCE = readFileSync(
  resolve(
    process.cwd(),
    '../api/src/Modules/Identity/UniOver.Modules.Identity/Domain/AuditEvents.cs',
  ),
  'utf8',
);
const IDENTITY_ACTIONS = Array.from(
  IDENTITY_SOURCE.matchAll(/public const string \w+ = "([^"]+)";/g),
  (match) => match[1],
);
/** Lidos do mapa da própria API: um código novo lá sem nome aqui derruba o teste. */
const DEVICES_SOURCE = readFileSync(
  resolve(
    process.cwd(),
    '../api/src/Modules/Devices/UniOver.Modules.Devices/Audit/DevicesAuditSource.cs',
  ),
  'utf8',
);
const DEVICES_ACTIONS = Array.from(
  DEVICES_SOURCE.matchAll(/\(PairingEvents\.\w+,\s*"([^"]+)"\)/g),
  (match) => match[1],
);
const VACUUM_SOURCE = readFileSync(
  resolve(
    process.cwd(),
    '../api/src/Modules/Vacuum/UniOver.Modules.Vacuum/Audit/VacuumAuditSource.cs',
  ),
  'utf8',
);
const VACUUM_ACTIONS = Array.from(
  VACUUM_SOURCE.matchAll(/public const string \w+ = "(vacuum\.[^"]+)";/g),
  (match) => match[1],
);
const TV_ACTIONS = [
  'tv.add',
  'tv.remove',
  'tv.key',
  'tv.text',
  'tv.app.launch',
  'tv.wake',
  'tv.power-off',
  'tv.cleanup',
  'tv.cleanup.setting',
  'tv.settings.open',
  'tv.input.select',
  'tv.permission.request',
  'tv.adb.rebind',
  'tv.discover',
  'tv.select',
  'tv.access.begin',
  'tv.access.put',
  'tv.access.drop',
  'tv.apps.refresh',
  'tv.shortcuts.reorder',
  'tv.shortcut.update',
  'tv.config.bind',
  'tv.siri.create',
  'tv.siri.revoke',
  'tv.siri.denied',
  'tv.share.create',
  'tv.share.revoke',
  'tv.share.accept',
  'tv.member.add',
  'tv.member.remove',
  'tv.livre.refresh',
  'tv.livre.install',
  'tv.livre.apply',
  'tv.livre.set-home',
  'tv.livre.restore',
  'tv.livre.set-apps',
  'tv.livre.sleep',
];

function item(overrides: Partial<AuditItem> = {}): AuditItem {
  return {
    id: 'a1',
    module: 'identity',
    action: 'login_succeeded',
    outcome: 'success',
    occurredAt: '2026-10-21T15:00:00Z',
    actor: { id: 'u1', displayName: 'Dono da Casa' },
    target: null,
    targetAccount: null,
    detail: null,
    ip: '203.0.113.7',
    userAgent: null,
    ...overrides,
  };
}

function sources(
  retention: Record<string, number | string>,
  permanent: Record<string, string[]> = {},
): AuditSources {
  return {
    outcomes: ['success', 'failure', 'denied'],
    sources: Object.entries(retention).map(([module, retentionDays]) => ({
      module,
      retentionDays,
      actions: [],
      permanentActions: permanent[module] ?? [],
    })),
  };
}

describe('action labels', () => {
  it('reads every entry of the devices map of the API', () => {
    expect(DEVICES_ACTIONS.length).toBe(DEVICES_SOURCE.match(/\(PairingEvents\./g)?.length);
    expect(DEVICES_ACTIONS).toContain('pc_unlock_failed');
  });

  it('reads every identity event of the API', () => {
    expect(IDENTITY_ACTIONS.length).toBe(IDENTITY_SOURCE.match(/public const string /g)?.length);
    expect(IDENTITY_ACTIONS).toContain('refresh_proof_requested');
  });

  it('reads every vacuum action of the API', () => {
    expect(VACUUM_ACTIONS).toEqual([
      'vacuum.robot.add',
      'vacuum.robot.rename',
      'vacuum.robot.remove',
      'vacuum.robot.command',
    ]);
  });

  it.each([...IDENTITY_ACTIONS, ...DEVICES_ACTIONS, ...TV_ACTIONS, ...VACUUM_ACTIONS])(
    'has a plain-language name for %s, and it is not the code',
    (code) => {
      const label = knownActionLabel(code);
      expect(label).not.toBeNull();
      expect(label).not.toMatch(/[_.]/);
      expect(label).not.toBe(code);
    },
  );

  it('gives every action a different name, so two rows are never confused', () => {
    const labels = [...IDENTITY_ACTIONS, ...DEVICES_ACTIONS, ...TV_ACTIONS, ...VACUUM_ACTIONS].map(
      (c) => knownActionLabel(c),
    );
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('gives the missing permission as the reason, true for the old entries of the same code too', () => {
    expect(knownActionLabel('pc_unlock_refused_role')).toBe(
      'Tela de bloqueio não liberada: a conta não tinha permissão',
    );
  });

  it.each([
    ['pc_prelogon_approved', 'Tela de entrada do PC liberada'],
    ['pc_prelogon_refused_owner', 'Tela de entrada do PC não liberada: outra conta conectou o PC'],
    ['pc_prelogon_refused_limit', 'Tela de entrada do PC não liberada: muitas tentativas'],
    ['pc_prelogon_refused_passkey', 'Tela de entrada do PC não liberada: faltou a passkey'],
    ['pc_prelogon_refused_offline', 'Tela de entrada do PC não liberada: PC sem sinal'],
    ['pc_prelogon_refused_busy', 'Tela de entrada do PC não liberada: já havia uma conexão'],
    ['pc_prelogon_failed', 'O PC não abriu a tela de entrada'],
    ['prelogon_token_issued', 'Acesso à tela de entrada do PC preparado'],
    ['prelogon_token_revoked', 'Acesso à tela de entrada do PC removido'],
  ])('names %s of the access before the first sign-in', (code, label) => {
    expect(knownActionLabel(code)).toBe(label);
  });

  it('names an old wake entry as a prepared connection', () => {
    expect(knownActionLabel('tv.wake')).toBe('Conexão Preparada');
  });

  it('never shows a code it does not know: a new action reads as a generic one', () => {
    expect(knownActionLabel('algo_novo')).toBeNull();
    expect(auditActionLabel('algo_novo')).toBe('Outra ação');
  });
});

describe('module and outcome', () => {
  it('names each source in words, with a generic name for a new one', () => {
    expect(moduleLabel('identity')).toBe('Conta e acesso');
    expect(moduleLabel('devices')).toBe('Dispositivos');
    expect(moduleLabel('tv')).toBe('TV');
    expect(moduleLabel('vacuum')).toBe('Aspirador');
    expect(moduleLabel('novo')).toBe('Outro módulo');
  });

  it('shows the outcome with a word AND a shape, never the colour alone', () => {
    expect(outcomeView('success')).toMatchObject({ label: 'Sucesso', glyph: 'check', tone: 'ok' });
    expect(outcomeView('denied')).toMatchObject({ label: 'Recusado', glyph: 'ban', tone: 'warn' });
    expect(outcomeView('failure')).toMatchObject({ label: 'Erro', glyph: 'alert', tone: 'bad' });
    const unknown = outcomeView('talvez');
    expect(unknown.label).toBe('Sem resultado');
    expect(unknown.glyph).toBe('info');
    const glyphs = ['success', 'denied', 'failure'].map((o) => outcomeView(o).glyph);
    expect(new Set(glyphs).size).toBe(3);
  });

  it('offers the outcomes the API lists, in its order, and the three by default', () => {
    expect(outcomeChoices({ outcomes: ['denied', 'success', 'estranho'], sources: [] })).toEqual([
      'denied',
      'success',
    ]);
    expect(outcomeChoices(null)).toEqual(['success', 'denied', 'failure']);
  });

  it('names the periods', () => {
    expect(periodLabel('any')).toBe('Todo o período');
    expect(periodLabel('24h')).toBe('Últimas 24 horas');
    expect(periodLabel('7d')).toBe('Últimos 7 dias');
    expect(periodLabel('30d')).toBe('Últimos 30 dias');
  });
});

describe('actorLabel', () => {
  it('shows the current name of the account, never an e-mail', () => {
    expect(actorLabel(item())).toBe('Dono da Casa');
  });

  it('says "Conta apagada" when the account has no name any more', () => {
    expect(actorLabel(item({ actor: { id: 'u9', displayName: null } }))).toBe('Conta apagada');
  });

  it('says "Sem conta" when nobody was signed in', () => {
    expect(actorLabel(item({ actor: null }))).toBe('Sem conta');
  });
});

describe('describeTarget', () => {
  it.each([
    'pc_lock',
    'pc_lock_failed',
    'pc_sleep_failed',
    'pc_shutdown_failed',
    'pc_shutdown_cancel_failed',
    'pc_restart_failed',
    'pc_logoff_failed',
    'pc_hibernate_failed',
    'pc_monitor_off_failed',
    'pc_clipboard_read',
    'pc_clipboard_read_failed',
    'pc_clipboard_write_failed',
    'pc_app_launch_failed',
    'pc_wake',
    'pc_wake_failed',
    'presence_token_issued',
    'presence_token_revoked',
    'pc_direct_opened',
    'pc_direct_closed',
    'pc_screen_opened',
    'pc_screen_closed',
    'pc_files_session_opened',
    'pc_files_session_opened_failed',
    'pc_files_session_opened_refused',
    'pc_files_sent',
    'pc_files_sent_failed',
    'pc_files_sent_refused',
    'pc_files_received',
    'pc_files_received_failed',
    'pc_files_received_refused',
    'pc_files_changed',
    'pc_files_changed_failed',
    'pc_files_changed_refused',
    'pc_remote_ice_issued',
    'pc_remote_ice_revoked',
    'pc_remote_ice_refused',
    'pc_remote_ice_quota_stopped',
    'pc_remote_ice_switched_off',
    'pc_remote_ice_failed',
    'pc_unlock_approved',
    'pc_unlock_refused_role',
    'pc_unlock_refused_owner',
    'pc_unlock_refused_limit',
    'pc_unlock_refused_offline',
    'pc_unlock_refused_outdated',
    'pc_unlock_refused_busy',
    'pc_unlock_refused_passkey',
    'pc_unlock_refused_codes',
    'pc_unlock_refused_key',
    'pc_unlock_failed',
    'pc_share_created',
    'pc_share_revoked',
    'pc_share_accepted',
    'pc_member_left',
  ])('shows the device name as the target of %s', (action) => {
    expect(describeTarget(item({ action, target: 'PC da sala' }))).toBe('PC da sala');
  });

  it('names the account the action was about, or says it was deleted', () => {
    expect(
      describeTarget(
        item({ action: 'permissions_changed', targetAccount: { id: 'g1', displayName: 'Bruno' } }),
      ),
    ).toBe('Bruno');
    expect(
      describeTarget(
        item({ action: 'guest_revoked', targetAccount: { id: 'g2', displayName: null } }),
      ),
    ).toBe('Conta apagada');
  });

  it('names the person who got or lost a TV, and never shows the ids of the entry', () => {
    const target = 'person=0123 source=manual granted-by=4567';
    const added = item({ module: 'tv', action: 'tv.member.add', target });
    const removed = item({ module: 'tv', action: 'tv.member.remove', target });

    expect(auditActionLabel(added.action)).toBe('Pessoa incluída na TV');
    expect(auditActionLabel(removed.action)).toBe('Pessoa removida da TV');
    expect(describeTarget({ ...added, targetAccount: { id: 'g1', displayName: 'Bruno' } })).toBe(
      'Bruno',
    );
    expect(describeTarget(added)).toBeNull();
    expect(describeTarget(removed)).toBeNull();
  });

  it.each(['pc_member_changed', 'pc_member_removed'])(
    'names the person and the computer in %s',
    (action) => {
      const entry = item({ module: 'devices', action, target: 'PC da sala' });

      expect(describeTarget({ ...entry, targetAccount: { id: 'g1', displayName: 'Bruno' } })).toBe(
        'Bruno · PC da sala',
      );
      expect(describeTarget({ ...entry, targetAccount: { id: 'g2', displayName: null } })).toBe(
        'Conta apagada · PC da sala',
      );
      expect(
        describeTarget({
          ...entry,
          target: null,
          targetAccount: { id: 'g1', displayName: 'Bruno' },
        }),
      ).toBe('Bruno');
      expect(describeTarget(entry)).toBe('PC da sala');
    },
  );

  it('says in words what the direct channel carried, and never reads the sum as a key', () => {
    expect(describeTarget(item({ action: 'tv.key', target: 'via=direct opened' }))).toBe(
      'Conexão direta aberta',
    );
    expect(
      describeTarget(item({ action: 'tv.key', target: 'via=direct count=42 reason=idle' })),
    ).toBe('42 teclas pela conexão direta');
    expect(
      describeTarget(item({ action: 'tv.key', target: 'via=direct count=1 reason=idle' })),
    ).toBe('1 tecla pela conexão direta');
    expect(
      describeTarget(item({ action: 'tv.text', target: 'via=direct count=3 reason=requested' })),
    ).toBe('3 textos pela conexão direta');
  });

  it('puts the TV targets in words: the key, the number of characters (never the text), the shortcuts, the app', () => {
    expect(describeTarget(item({ action: 'tv.key', target: 'VOLUME_UP/SHORT' }))).toBe(
      'Aumentar Volume',
    );
    expect(describeTarget(item({ action: 'tv.key', target: 'VOLUME_UP via=siri' }))).toBe(
      'Aumentar Volume · Atalho da Siri',
    );
    expect(describeTarget(item({ action: 'tv.power-off', target: 'POWER via=siri' }))).toBe(
      'Atalho da Siri',
    );
    expect(describeTarget(item({ action: 'tv.siri.create', target: 'Meu iPhone' }))).toBe(
      'Meu iPhone',
    );
    expect(describeTarget(item({ action: 'tv.text', target: 'length=6' }))).toBe('6 caracteres');
    expect(describeTarget(item({ action: 'tv.text', target: 'length=1' }))).toBe('1 caractere');
    expect(describeTarget(item({ action: 'tv.shortcuts.reorder', target: 'count=12' }))).toBe(
      '12 atalhos',
    );
    expect(describeTarget(item({ action: 'tv.shortcuts.reorder', target: 'count=1' }))).toBe(
      '1 atalho',
    );
    expect(describeTarget(item({ action: 'tv.app.launch', target: 'com.exemplo.app' }))).toBe(
      'App com.exemplo.app',
    );
    expect(describeTarget(item({ action: 'tv.config.bind', target: 'pc-casa' }))).toBe(
      'Computador pc-casa',
    );
    expect(
      describeTarget(item({ action: 'tv.remove', target: 'kind=samsung agent=pc-sala' })),
    ).toBe('Samsung TV · Computador pc-sala');
    expect(describeTarget(item({ action: 'tv.remove', target: 'kind=roku agent=pc-casa' }))).toBe(
      'Roku · Computador pc-casa',
    );
    expect(
      describeTarget(item({ action: 'tv.cleanup.setting', target: 'background-app-closing=on' })),
    ).toBe('Ligado');
    expect(describeTarget(item({ action: 'tv.settings.open', target: 'WIFI' }))).toBe('Rede');
    expect(describeTarget(item({ action: 'tv.settings.open', target: 'SETTINGS' }))).toBe(
      'Configurações',
    );
    expect(describeTarget(item({ action: 'tv.settings.open', target: 'OUTRA' }))).toBeNull();
  });

  it('says what was confirmed with the passkey, in words', () => {
    expect(
      describeTarget(item({ action: 'step_up_succeeded', target: 'identity.permissions-change' })),
    ).toBe('Mudar as permissões de uma pessoa');
  });

  it('shows the name of the device in the pairing trail', () => {
    expect(
      describeTarget(item({ module: 'devices', action: 'pairing_approved', target: 'PC de casa' })),
    ).toBe('PC de casa');
  });

  it('names a renamed PC in the history and shows which one it is', () => {
    const renamed = item({ module: 'devices', action: 'agent_renamed', target: 'PC de casa' });

    expect(auditActionLabel(renamed.action)).toBe('Nome do computador alterado');
    expect(describeTarget(renamed)).toBe('PC de casa');
  });

  it('hides what is only an opaque id (invite, passkey, pairing) and any shape it does not know', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(describeTarget(item({ action: 'guest_invite_revoked', target: id }))).toBeNull();
    expect(describeTarget(item({ action: 'passkey_removed', target: id }))).toBeNull();
    expect(describeTarget(item({ action: 'tv.text', target: 'conteudo-estranho' }))).toBeNull();
    expect(describeTarget(item({ action: 'tv.wake', target: null }))).toBeNull();
  });
});

describe('describeChange', () => {
  it('says what a person gained and lost, in the words of the permissions', () => {
    expect(
      describeChange(
        item({ action: 'permissions_changed', detail: '+module:training,tv:control|-tv:power' }),
      ),
    ).toBe('Passou a poder: Controlar a TV, Usar o Treino. Deixou de poder: Desligar a TV');
  });

  it('says only the side that happened', () => {
    expect(describeChange(item({ action: 'permissions_changed', detail: '+tv:launch|-' }))).toBe(
      'Passou a poder: Abrir apps',
    );
    // A permissão legada do histórico não tem nome em nenhuma tela: uma mudança só dela não vira frase.
    expect(
      describeChange(item({ action: 'permissions_changed', detail: '+|-tv:history' })),
    ).toBeNull();
  });

  it('says what an invite grants, and how many rows an export carried', () => {
    expect(
      describeChange(
        item({ action: 'guest_invite_created', detail: 'module:training,module:tv,tv:control' }),
      ),
    ).toBe('Acesso do convite: Controlar a TV, Usar o Treino');
    expect(describeChange(item({ action: 'audit_exported', detail: 'rows=120' }))).toBe(
      '120 linhas no arquivo',
    );
    expect(describeChange(item({ action: 'audit_exported', detail: 'rows=1' }))).toBe(
      '1 linha no arquivo',
    );
  });

  it('never prints a raw detail: an error code or a shape it does not know says nothing', () => {
    expect(describeChange(item({ action: 'tv.key', detail: 'agent_offline' }))).toBeNull();
    expect(describeChange(item({ action: 'permissions_changed', detail: 'estranho' }))).toBeNull();
    expect(describeChange(item({ action: 'permissions_changed', detail: null }))).toBeNull();
  });
});

describe('describeReason', () => {
  const reuse = (detail: string | null) =>
    describeReason(item({ action: 'refresh_reuse_detected', detail }));
  const REASONS = [
    'no-proof',
    'no-key',
    'window',
    'successor-used',
    'chained',
    'bad-signature',
    'challenge-invalid',
    'challenge-replayed',
    'revoked',
  ];

  it('has its own sentence for every reason a session ended, and never the code', () => {
    const sentences = REASONS.map(reuse);
    expect(new Set([...sentences, reuse('something-new')]).size).toBe(REASONS.length + 1);
    sentences.forEach((sentence, index) => expect(sentence).not.toContain(REASONS[index]));
    expect(reuse('no-key')).toBe('Este aparelho não tinha como confirmar que era ele');
  });

  it('says one generic sentence for a reason it does not know, and nothing without one', () => {
    expect(reuse('something-new')).toBe('O sistema não reconheceu este acesso');
    expect(reuse(null)).toBeNull();
    expect(reuse(' ')).toBeNull();
  });

  it('leaves the detail of any other action out', () => {
    expect(describeReason(item({ action: 'refresh_recovered', detail: 'after-12s' }))).toBeNull();
    expect(describeReason(item({ action: 'login_failed', detail: 'no-key' }))).toBeNull();
  });
});

describe('summarizeUserAgent', () => {
  it.each([
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
      'Safari no iPhone',
    ],
    [
      'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      'Chrome no Android',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
      'Edge no Windows',
    ],
    [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Chrome no Windows',
    ],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0', 'Firefox no Linux'],
    [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
      'Safari no Mac',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1',
      'Chrome no iPhone',
    ],
  ])('reads %#', (ua, expected) => {
    expect(summarizeUserAgent(ua)).toBe(expected);
  });

  it('says nothing when nothing was recorded', () => {
    expect(summarizeUserAgent(null)).toBeNull();
    expect(summarizeUserAgent('   ')).toBeNull();
  });

  it('keeps the name of a program that is not a browser (the computer agent), and never the whole string', () => {
    expect(summarizeUserAgent('AgenteUniOver/1.2.3 (windows)')).toBe('AgenteUniOver');
    expect(summarizeUserAgent('Mozilla/5.0')).toBe('Aparelho não identificado');
    expect(summarizeUserAgent('???')).toBe('Aparelho não identificado');
  });
});

describe('retentionText', () => {
  it('says one number when every trail keeps the same time', () => {
    expect(retentionText(sources({ identity: 180, devices: 180, tv: 180 }), [])).toBe(
      'Guardamos por 180 dias',
    );
  });

  it('says the longest time and puts the shorter trail in parentheses when they differ', () => {
    expect(retentionText(sources({ identity: 180, devices: 180, tv: 30 }), [])).toBe(
      'Guardamos por 180 dias (TV: 30 dias)',
    );
    expect(retentionText(sources({ identity: 180, devices: 90, tv: 30 }), [])).toBe(
      'Guardamos por 180 dias (Dispositivos: 90 dias; TV: 30 dias)',
    );
  });

  it('says what a trail keeps without a time limit, so the number never promises less than what happens', () => {
    const all = sources({ identity: 180, devices: 180, tv: 30 }, { tv: ['tv.remove'] });
    expect(retentionText(all, [])).toBe(
      'Guardamos por 180 dias (TV: 30 dias; TV removida: sem prazo)',
    );
    expect(retentionText(all, ['tv'])).toBe('Guardamos por 30 dias (TV removida: sem prazo)');
    expect(retentionText(all, ['identity', 'devices'])).toBe('Guardamos por 180 dias');
  });

  it('tolerates a source without the permanent list', () => {
    const old = { outcomes: [], sources: [{ module: 'tv', retentionDays: 30, actions: [] }] };
    expect(retentionText(old as unknown as AuditSources, [])).toBe('Guardamos por 30 dias');
  });

  it('counts only the trails in view when modules are filtered', () => {
    const all = sources({ identity: 180, devices: 180, tv: 30 });
    expect(retentionText(all, ['tv'])).toBe('Guardamos por 30 dias');
    expect(retentionText(all, ['identity', 'devices'])).toBe('Guardamos por 180 dias');
  });

  it('reads the days even when the API sends them as text, and says "1 dia"', () => {
    expect(retentionText(sources({ identity: '90' }), [])).toBe('Guardamos por 90 dias');
    expect(retentionText(sources({ identity: 1 }), [])).toBe('Guardamos por 1 dia');
  });

  it('says nothing when there is no usable number or no source', () => {
    expect(retentionText(null, [])).toBeNull();
    expect(retentionText(sources({}), [])).toBeNull();
    expect(retentionText(sources({ identity: 0 }), [])).toBeNull();
    expect(retentionText(sources({ identity: 180 }), ['tv'])).toBeNull();
  });
});

describe('dates', () => {
  // Montadas na hora local: o resultado não depende do fuso de quem roda o teste.
  const at = new Date(2026, 9, 21, 14, 32).toISOString();

  it('shows day, month and the time of the browser, and the year only when it is not this year', () => {
    const sameYear = formatWhen(at, new Date(2026, 11, 1));
    expect(sameYear).toContain('21/10');
    expect(sameYear).toContain('14:32');
    expect(sameYear).not.toContain('2026');
    // Sem espaço comum: a hora não desce sozinha para a linha de baixo.
    expect(sameYear).not.toContain(' ');

    const otherYear = formatWhen(at, new Date(2027, 0, 5));
    expect(otherYear).toContain('21/10/2026');
  });

  it('shows the long form with the seconds in the details', () => {
    const full = formatWhenFull(at);
    expect(full).toContain('2026');
    expect(full).toContain('14:32:00');
  });

  it('shows nothing for a date it cannot read', () => {
    expect(formatWhen('não é data')).toBe('');
    expect(formatWhenFull('não é data')).toBe('');
  });
});

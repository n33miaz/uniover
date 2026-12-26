/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuditItem } from './audit-model';
import { countAfter, describeTarget } from './audit-target';

// What the screen shows for the common targets is covered in audit-labels.spec.ts; this file holds the rest.

function describe_(action: string, target: string | null): string | null {
  return describeTarget({ action, target, targetAccount: null });
}

describe('countAfter', () => {
  it.each([
    ['length=0', 'length', 0],
    ['length=5', 'length', 5],
    ['count=1234', 'count', 1234],
  ])('reads %s with the key %s', (target, key, expected) => {
    expect(countAfter(target, key)).toBe(expected);
  });

  it.each([
    ['another key', 'count=5'],
    ['the key in the middle', 'x length=5'],
    ['the key without the equals sign', 'length5'],
    ['a negative number', 'length=-1'],
    ['a fraction', 'length=1.5'],
    ['a word', 'length=abc'],
    ['text after the number', 'length=5 more'],
    ['infinity', 'length=Infinity'],
  ])('gives null for %s', (_case, target) => {
    expect(countAfter(target, 'length')).toBeNull();
  });

  it.each([
    ['an empty value', 'length='],
    ['a hexadecimal number', 'length=0x10'],
    ['an exponent', 'length=1e3'],
  ])('accepts only decimal digits, not %s', (_case, target) => {
    expect(countAfter(target, 'length')).toBeNull();
  });
});

describe('describeTarget, account and empty targets', () => {
  const known: AuditItem['targetAccount'] = { id: 'g1', displayName: 'Bruno' };
  const deleted: AuditItem['targetAccount'] = { id: 'g2', displayName: null };

  it.each([
    [known, 'Bruno'],
    [deleted, 'Conta apagada'],
  ])('puts the account before a target it could also read (%#)', (targetAccount, expected) => {
    expect(describeTarget({ action: 'tv.key', target: 'VOLUME_UP via=siri', targetAccount })).toBe(
      expected,
    );
  });

  it.each([null, '', '   '])('says nothing for the target %j', (target) => {
    expect(describe_('pc_lock', target)).toBeNull();
  });

  it('ignores the spaces around a target', () => {
    expect(describe_('pc_lock', '  PC da sala  ')).toBe('PC da sala');
    expect(describe_('tv.text', ' length=2 ')).toBe('2 caracteres');
  });
});

describe('describeTarget, direct channel', () => {
  it('says that a text channel was only opened', () => {
    expect(describe_('tv.text', 'via=direct opened')).toBe('Conexão direta aberta');
  });

  it('counts one text and no key at all', () => {
    expect(describe_('tv.text', 'via=direct count=1 reason=idle')).toBe(
      '1 texto pela conexão direta',
    );
    expect(describe_('tv.key', 'via=direct count=0 reason=idle')).toBe(
      '0 teclas pela conexão direta',
    );
  });

  it('says nothing for a direct target on another action', () => {
    expect(describe_('tv.power-off', 'via=direct count=2 reason=idle')).toBeNull();
  });
});

describe('describeTarget, keys of the TV', () => {
  const schema = JSON.parse(
    readFileSync(
      resolve(process.cwd(), '../../contracts/agent/messages/tv.key.v3.schema.json'),
      'utf8',
    ),
  );
  const keys: string[] = schema.properties.body.properties.key.enum;

  it('gives every key of the contract a name of its own, never its code', () => {
    expect(keys.length).toBeGreaterThan(40);
    const names = keys.map((key) => describe_('tv.key', `${key}/SHORT`));
    expect(new Set(names).size).toBe(keys.length);
    for (const name of names) expect(name).not.toMatch(/^Tecla|_|^$/);
    expect(describe_('tv.key', 'VOLUME_DOWN')).toBe('Diminuir Volume');
    expect(describe_('tv.key', 'CHANNEL_UP')).toBe('Canal Acima');
  });

  it('leaves out a key it does not know instead of showing its code', () => {
    expect(describe_('tv.key', 'NEW_KEY/SHORT')).toBeNull();
    expect(describe_('tv.key', 'toString')).toBeNull();
    expect(describe_('tv.key', 'NEW_KEY via=siri')).toBe('Atalho da Siri');
  });
});

describe('describeTarget, Siri shortcut', () => {
  it('adds the shortcut to any target it can read', () => {
    expect(describe_('tv.app.launch', 'com.exemplo.app via=siri')).toBe(
      'App com.exemplo.app · Atalho da Siri',
    );
  });

  it('names only the shortcut when the rest has an unknown format', () => {
    expect(describe_('tv.text', 'conteudo-estranho via=siri')).toBe('Atalho da Siri');
  });
});

describe('describeTarget, each action', () => {
  it.each([
    ['tv.key', 'HOME', 'Início'],
    ['tv.key', 'PLAY_PAUSE/START_LONG', 'Play e Pausa'],
    ['tv.key', 'NUM_5/SHORT', 'Número 5'],
    ['tv.text', 'length=0', '0 caracteres'],
    ['tv.shortcuts.reorder', 'count=0', '0 atalhos'],
    ['tv.cleanup.setting', 'background-app-closing=off', 'Desligado'],
    ['tv.add', 'kind=android agent=pc-sala', 'Android TV · Computador pc-sala'],
    ['tv.add', 'kind=unknown agent=pc-sala', 'Tipo de TV não identificado · Computador pc-sala'],
    ['tv.siri.revoke', 'Meu iPhone', 'Meu iPhone'],
    ['step_up_failed', 'devices.pc-files', 'Ver e trocar arquivos com o PC'],
    ['step_up_failed', 'algo.novo', 'Fazer uma ação protegida'],
  ])('reads %s with the target %s', (action, target, expected) => {
    expect(describe_(action, target)).toBe(expected);
  });

  // The device actions that audit-labels.spec.ts does not list.
  it.each([
    'pairing_started',
    'pairing_denied',
    'pairing_expired',
    'pairing_token_issued',
    'agent_revoked',
    'agent_logs_viewed',
    'agent_update_requested',
    'agent_restart_requested',
    'agent_rollback_requested',
    'agent_offline',
    'agent_online',
    'pc_sleep',
    'pc_shutdown',
    'pc_shutdown_cancelled',
    'pc_app_launch',
    'pc_restart',
    'pc_logoff',
    'pc_hibernate',
    'pc_monitor_off',
    'pc_lid_changed',
    'pc_lid_change_failed',
    'pc_clipboard_write',
  ])('shows the device name as the target of %s', (action) => {
    expect(describe_(action, 'PC da sala')).toBe('PC da sala');
  });

  it.each([
    ['tv.shortcuts.reorder', 'count=muitos'],
    ['tv.shortcuts.reorder', 'length=3'],
    ['tv.cleanup.setting', 'background-app-closing=talvez'],
    ['tv.add', 'kind=lg agent=pc-sala'],
    ['tv.add', 'kind=roku agent=PC_SALA'],
    ['tv.add', `kind=roku agent=${'a'.repeat(41)}`],
    ['tv.remove', 'kind=roku agent=pc-sala extra=1'],
    ['tv.remove', 'agent=pc-sala kind=roku'],
  ])('says nothing for %s with the unknown format %s', (action, target) => {
    expect(describe_(action, target)).toBeNull();
  });

  it.each(['session_revoked', 'tv.share.revoke', 'acao_nova'])(
    'never shows the opaque identifier of %s',
    (action) => {
      expect(describe_(action, '0123456789abcdef0123456789abcdef')).toBeNull();
    },
  );
});

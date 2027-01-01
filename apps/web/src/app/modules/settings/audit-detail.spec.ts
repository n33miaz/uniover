import { AuditItem } from './audit-model';
import { describeChange, describeReason } from './audit-detail';

function item(action: string, detail: string | null): AuditItem {
  return {
    id: 'audit-1',
    module: 'identity',
    action,
    outcome: 'success',
    occurredAt: '2026-12-30T12:00:00.000Z',
    actor: null,
    target: null,
    targetAccount: null,
    detail,
    ip: null,
    userAgent: null,
  };
}

describe('describeChange', () => {
  it.each([null, '', '   '])('returns null when detail is %j', (detail) => {
    expect(describeChange(item('permissions_changed', detail))).toBeNull();
  });

  it('returns null for an unsupported action', () => {
    expect(describeChange(item('login_succeeded', 'rows=3'))).toBeNull();
  });

  it.each([
    ['+tv:control', 'Passou a poder: Controlar a TV'],
    ['-module:training', 'Deixou de poder: Usar o Treino'],
    [
      '+module:climate|-module:vacuum',
      'Passou a poder: Usar o Ar. Deixou de poder: Usar o Aspirador',
    ],
    [
      '+tv:control|-module:training',
      'Passou a poder: Controlar a TV. Deixou de poder: Usar o Treino',
    ],
  ])('formats permission changes from %s', (detail, expected) => {
    expect(describeChange(item('permissions_changed', detail))).toBe(expected);
  });

  it('returns null when a permission change has no permission entries', () => {
    expect(describeChange(item('permissions_changed', '+|-'))).toBeNull();
  });

  it('formats known guest invite permissions', () => {
    expect(describeChange(item('guest_invite_created', 'module:tv,pc:files'))).toBe(
      'Acesso do convite: Ver a TV, Trocar arquivos com o PC',
    );
  });

  it('returns null when a guest invite has no permission entries', () => {
    expect(describeChange(item('guest_invite_created', ','))).toBeNull();
  });

  it.each([
    ['rows=1', '1 linha no arquivo'],
    ['rows=24', '24 linhas no arquivo'],
  ])('formats export row count %s', (detail, expected) => {
    expect(describeChange(item('audit_exported', detail))).toBe(expected);
  });

  it('returns null when the export row count is absent', () => {
    expect(describeChange(item('audit_exported', 'format=csv'))).toBeNull();
  });
});

describe('describeReason', () => {
  it.each([
    ['no-proof', 'O aparelho não confirmou que era ele'],
    ['no-key', 'Este aparelho não tinha como confirmar que era ele'],
    ['window', 'O aparelho voltou com um acesso antigo demais'],
    ['successor-used', 'O aparelho voltou com um acesso antigo, e o novo já estava em uso'],
    ['chained', 'O acesso já tinha sido recuperado antes'],
    ['bad-signature', 'A confirmação não era deste aparelho'],
    ['challenge-invalid', 'A confirmação do aparelho não valia para esta sessão'],
    ['challenge-replayed', 'A confirmação do aparelho já tinha sido usada'],
    ['revoked', 'A sessão já tinha sido encerrada antes'],
  ])('describes reason %s', (reason, expected) => {
    expect(describeReason(item('refresh_reuse_detected', reason))).toBe(expected);
  });

  it('returns the generic message for an unknown reason', () => {
    expect(describeReason(item('refresh_reuse_detected', 'new-reason'))).toBe(
      'O sistema não reconheceu este acesso',
    );
  });

  it.each([
    ['login_succeeded', 'no-proof'],
    ['refresh_reuse_detected', '   '],
  ])('returns null for action %s and blank detail', (action, detail) => {
    expect(describeReason(item(action, detail))).toBeNull();
  });
});

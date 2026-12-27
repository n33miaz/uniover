import { AuditItem } from './audit-model';
import { countAfter } from './audit-target';
import { permissionLabels } from './settings-titles';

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

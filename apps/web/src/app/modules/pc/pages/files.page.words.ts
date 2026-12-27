import type { PcFilesQuestion } from '../data/pc-files-manager';
import { fileSize } from '../data/pc-files-trouble';

interface Words {
  readonly heading: string;
  readonly text: string;
  readonly yes: string;
}

/** The words of a question that takes a yes or a no; the conflict has its own sheet. */
export function wordsOf(question: PcFilesQuestion | null): Words {
  switch (question?.kind) {
    case 'recycle': {
      const { rows } = question;
      return {
        heading:
          rows.length === 1
            ? $localize`:@@pc.files.recycle.one:Mandar 1 item para a Lixeira do PC?`
            : $localize`:@@pc.files.recycle.many:Mandar ${rows.length}:count: itens para a Lixeira do PC?`,
        text:
          rows.length === 1
            ? rows[0].name
            : $localize`:@@pc.files.recycle.text:Dá para restaurar pela Lixeira, no PC.`,
        yes: $localize`:@@pc.files.recycle.yes:Mandar`,
      };
    }
    case 'move-folder': {
      const { names, to } = question;
      return {
        heading:
          names.length === 1
            ? $localize`:@@pc.files.move.one:Mover ${names[0]}:name: para ${to}:folder:?`
            : $localize`:@@pc.files.move.many:Mover ${names.length}:count: itens para ${to}:folder:?`,
        text: $localize`:@@pc.files.move.text:Uma pasta vai com tudo o que há nela.`,
        yes: $localize`:@@pc.files.action.move:Mover`,
      };
    }
    case 'bring':
      return {
        heading: $localize`:@@pc.files.confirm.bring:Trazer ${question.rows.length}:count: Arquivos para o Celular?`,
        text: totalOf(question.rows),
        yes: $localize`:@@pc.files.confirm.bring-yes:Trazer`,
      };
    case 'send':
      return {
        heading: $localize`:@@pc.files.confirm.title:Enviar ${question.files.length}:count: Arquivos ao PC?`,
        text: totalOf(question.files),
        yes: $localize`:@@pc.files.confirm.send:Enviar`,
      };
    default:
      return { heading: '', text: '', yes: '' };
  }
}

/** The heading of the sheet that asks what to do with names already taken. */
export function conflictHeading(names: readonly string[]): string {
  return names.length === 1
    ? $localize`:@@pc.files.conflict.one:Já existe ${names[0]}:name: aqui.`
    : $localize`:@@pc.files.conflict.many:Já existem itens com esses nomes aqui.`;
}

function totalOf(files: readonly { readonly size: number }[]): string {
  const bytes = files.reduce((total, { size }) => total + size, 0);
  return $localize`:@@pc.files.confirm.text:São ${fileSize(bytes)}:size: no total.`;
}

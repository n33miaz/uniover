import {
  InstagramImportError,
  MAX_IMPORT_LINKS,
  type ExportedLink,
} from './instagram-export-import';
import { readInstagramExportFile } from './instagram-export-zip';
import type { ImportSummary } from './video-inbox.service';
import { ZipFormatError } from './zip-reader';

/** Reads every chosen part into one batch; throws when the import cannot go on. */
export async function readImportFiles(
  files: readonly File[],
): Promise<{ links: ExportedLink[]; skippedFiles: string[] }> {
  // A exportação grande vem em várias partes: todas entram num lote só.
  const links: ExportedLink[] = [];
  const skippedFiles: string[] = [];
  let firstSkip: InstagramImportError | null = null;
  for (const file of files) {
    try {
      for (const link of await readInstagramExportFile(file)) {
        if (links.length >= MAX_IMPORT_LINKS) break;
        links.push(link);
      }
    } catch (error) {
      // Uma parte sem a conversa consigo mesmo não invalida as demais.
      // Parte só de mídia (ZIP sem mensagens) também é ignorada.
      const skippable =
        error instanceof InstagramImportError &&
        (error.reason === 'no_self_conversation' || error.reason === 'no_messages');
      if (!skippable) throw error;
      // A causa mais útil: "sem conversa consigo mesmo" vale mais que "sem mensagens".
      if (firstSkip?.reason !== 'no_self_conversation') firstSkip = error;
      skippedFiles.push(file.name);
    }
  }
  if (skippedFiles.length === files.length && firstSkip) throw firstSkip;
  return { links, skippedFiles };
}

function importSummaryLabel({ added, existing, invalid }: ImportSummary): string {
  const base = $localize`:@@videos.inbox.import.summary:Importação concluída: ${added}:added: novos, ${existing}:existing: já estavam na caixa.`;
  return invalid
    ? base + ' ' + $localize`:@@videos.inbox.import.invalid:${invalid}:invalid: links recusados.`
    : base;
}

/** The notice after an import: the counts, plus the parts that were left out. */
export function importResultLabel(summary: ImportSummary, skippedFiles: readonly string[]): string {
  const label = importSummaryLabel(summary);
  const skipped = skippedFiles.join(', ');
  return skippedFiles.length
    ? label +
        ' ' +
        $localize`:@@videos.inbox.import.skipped-files:Arquivos ignorados por falta da conversa com você mesmo: ${skipped}:files:.`
    : label;
}

export function importErrorLabel(error: unknown): string {
  const reason =
    error instanceof InstagramImportError || error instanceof ZipFormatError ? error.reason : null;
  switch (reason) {
    case 'too_large':
      return $localize`:@@videos.inbox.import.too-large:O arquivo é grande demais para importar.`;
    case 'unsupported_compression':
      return $localize`:@@videos.inbox.import.unsupported-compression:O ZIP usa um método de compactação incompatível.`;
    case 'invalid_zip_entry':
      return $localize`:@@videos.inbox.import.invalid-zip-entry:O ZIP tem uma entrada inválida. Baixe a exportação novamente.`;
    case 'no_self_conversation':
      return $localize`:@@videos.inbox.import.no-self:A exportação não tem a conversa com você mesmo. Exporte as mensagens em formato JSON.`;
    case 'no_messages':
      return $localize`:@@videos.inbox.import.no-messages:O ZIP não tem mensagens. Exporte as mensagens em formato JSON.`;
    case 'not_json':
    case 'unknown_schema':
      return $localize`:@@videos.inbox.import.unknown:O arquivo não é uma lista de links da exportação do Instagram.`;
    default:
      return $localize`:@@videos.inbox.import.error:Não foi possível importar os links. Tente novamente.`;
  }
}

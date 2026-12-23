/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * Agente para API: as raízes que o PC libera, só com identificador e nome para mostrar; o caminho nunca viaja. `inbox` é a pasta dos arquivos recebidos; as outras só vêm com o gerenciador de arquivos ligado no PC. Quem muda a lista é o dono, no PC: nenhuma mensagem a altera. Responde a `pc.files.roots.query.v1` (`correlationId`).
 */
export interface PcFilesRootsV1Message {
  v: 1;
  id: string;
  type: 'pc.files.roots.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcFilesRootsV1Body;
}
export interface PcFilesRootsV1Body {
  /**
   * @maxItems 24
   */
  roots: PcFilesRootsV1BodyRootsItem[];
  at: string;
}
export interface PcFilesRootsV1BodyRootsItem {
  /**
   * Identificador de uma raiz; `inbox` é sempre a pasta dos arquivos recebidos.
   */
  id: string;
  /**
   * Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).
   */
  label: string;
}

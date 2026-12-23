/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcFilesListV1BodyItemsItemKind = 'file' | 'folder';

/**
 * Agente para API: uma página de uma pasta. Até 100 itens, ou menos quando os nomes fariam a mensagem passar de 64 KB; `cursor` só vem quando há mais. Item oculto, do sistema, atalho de pasta (link) ou de nome que o contrato não aceita não aparece. Responde a `pc.files.list.query.v1` (`correlationId`). São nomes da pessoa: a API os entrega a quem pediu e os esquece, sem registrar, auditar nem guardar.
 */
export interface PcFilesListV1Message {
  v: 1;
  id: string;
  type: 'pc.files.list.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string;
  body: PcFilesListV1Body;
}
export interface PcFilesListV1Body {
  folder: PcFilesListV1BodyFolder;
  /**
   * @maxItems 100
   */
  items: PcFilesListV1BodyItemsItem[];
  /**
   * Continuação opaca de `pc.files.list.v1`: volta como veio.
   */
  cursor?: string;
  at: string;
}
/**
 * Uma pasta do PC: o identificador de uma raiz publicada em `pc.files.roots.v1` e os nomes das pastas abaixo dela (nenhum é a própria raiz). O caminho do sistema nunca viaja.
 */
export interface PcFilesListV1BodyFolder {
  /**
   * Identificador de uma raiz; `inbox` é sempre a pasta dos arquivos recebidos.
   */
  root: string;
  /**
   * @maxItems 120
   *
   * Items: Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).
   */
  path: string[];
}
export interface PcFilesListV1BodyItemsItem {
  /**
   * Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).
   */
  name: string;
  kind: PcFilesListV1BodyItemsItemKind;
  /**
   * Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.
   */
  size: number;
  modifiedAt: string;
  /**
   * Falso quando o item só está na nuvem: aparece na lista e não pode ser buscado.
   */
  onPc: boolean;
}

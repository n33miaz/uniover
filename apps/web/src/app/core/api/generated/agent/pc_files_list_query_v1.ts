/* GERADO por `npm --prefix contracts run generate` — não editar. */

export type PcFilesListQueryV1BodyOrder = 'name' | 'recent';

/**
 * API para agente: pede uma página de uma pasta. `order`: `name` (padrão, pastas primeiro) ou `recent` (o mais novo primeiro). `cursor` é o da página anterior. O agente manda `pc.files.list.v1` e só depois responde `command.result.v1`. A API só a manda ao agente que declarou a capacidade `pc.files.v1`.
 */
export interface PcFilesListQueryV1Message {
  v: 1;
  id: string;
  type: 'pc.files.list.query.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando (`X-Operation-Id`), um por toque. Liga o registro da API ao do agente, e um agente que declara `command.once.v1` faz uma vez só dois comandos com o mesmo identificador e responde aos dois (o navegador repete um pedido sozinho quando a conexão acaba sem resposta). Nos comandos `pc.*` que não são o movimento do mouse só vai a um agente que declarou `pc.op.v1`; nos da TV e na rolagem do mouse, só a um que declarou `command.once.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). O movimento puro nunca o leva. Nunca leva texto, teclas nem coordenadas: é só um código.
   */
  operationId?: string;
  /**
   * O aparelho do app que originou o comando do PC (opcional): um código estável da sessão (a família da sessão do app). Vem junto com `deviceName`, o nome para mostrar ao dono na pergunta "Permitir que <nome> controle este PC?". Só vai a um agente que declarou a capacidade `pc.device.v1` (a aprovação de aparelho novo no PC) e vale também para a oferta do canal direto: o canal herda o aparelho da oferta.
   */
  deviceId?: string;
  /**
   * O nome do aparelho para a pergunta de aprovação no PC (ver `deviceId`): até 60 caracteres, sem texto de controle.
   */
  deviceName?: string;
  body: PcFilesListQueryV1Body;
}
export interface PcFilesListQueryV1Body {
  folder: PcFilesListQueryV1BodyFolder;
  order?: PcFilesListQueryV1BodyOrder;
  /**
   * Continuação opaca de `pc.files.list.v1`: volta como veio.
   */
  cursor?: string;
}
/**
 * Uma pasta do PC: o identificador de uma raiz publicada em `pc.files.roots.v1` e os nomes das pastas abaixo dela (nenhum é a própria raiz). O caminho do sistema nunca viaja.
 */
export interface PcFilesListQueryV1BodyFolder {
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

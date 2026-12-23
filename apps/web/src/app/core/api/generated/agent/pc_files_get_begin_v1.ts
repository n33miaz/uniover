/* GERADO por `npm --prefix contracts run generate` — não editar. */

/**
 * API para agente: começa ou retoma a busca de um arquivo de `folder` para o celular. `offset` é quanto o app já tem conferido (0 no começo). O agente manda `pc.files.get.ready.v1` e só depois responde `command.result.v1`; os bytes vão pelo canal `files`, nunca pela API. A API só a manda ao agente que declarou a capacidade `pc.files.v1`.
 */
export interface PcFilesGetBeginV1Message {
  v: 1;
  id: string;
  type: 'pc.files.get.begin.v1';
  source: string;
  target: string;
  ts: string;
  correlationId: string | null;
  /**
   * Identificador da operação (opcional): o mesmo do pedido HTTP que originou o comando do PC (`X-Operation-Id`), para ligar o registro da API ao do agente. Só aparece em comandos `pc.*` que NÃO são o movimento do mouse e só vai a um agente que declarou a capacidade `pc.op.v1` (o esquema de um agente anterior é fechado e recusaria a mensagem inteira). Nunca leva texto, teclas nem coordenadas: é só um código.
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
  body: PcFilesGetBeginV1Body;
}
export interface PcFilesGetBeginV1Body {
  transferId: string;
  folder: PcFilesGetBeginV1BodyFolder;
  /**
   * Um nome de arquivo ou pasta do PC, nunca um caminho: sem `\ / : * ? " < > |`, sem caractere de controle, sem ponto ou espaço no fim (o que exclui `.` e `..`) e sem nome reservado do Windows (CON, PRN, AUX, NUL, COM0-9, LPT0-9, com ou sem extensão). O agente ainda exige a forma NFC, 255 unidades UTF-16 no nome e 240 no caminho inteiro (`core/pc/files/paths.py`).
   */
  name: string;
  /**
   * Quantidade de bytes. O teto do esquema é o maior inteiro exato em JavaScript; o limite de verdade é o ajuste do agente.
   */
  offset: number;
}
/**
 * Uma pasta do PC: o identificador de uma raiz publicada em `pc.files.roots.v1` e os nomes das pastas abaixo dela (nenhum é a própria raiz). O caminho do sistema nunca viaja.
 */
export interface PcFilesGetBeginV1BodyFolder {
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

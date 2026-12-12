/**
 * Leitor mínimo de .zip no aparelho: lê só o diretório central e as entradas pedidas, com `Blob.slice`,
 * para que uma exportação de vários GB nunca seja carregada inteira. Aceita ZIP64, "stored" e "deflate".
 */

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localHeaderOffset: number;
}

export class ZipFormatError extends Error {
  constructor(
    message: string,
    readonly reason:
      'invalid_zip_entry' | 'too_large' | 'unsupported_compression' = 'invalid_zip_entry',
  ) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_EOCD_SEARCH = 22 + 0xffff;
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;
/** Tetos do diretório central, lido inteiro na memória: exportações reais ficam bem abaixo. */
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 500_000;

async function bytesAt(file: Blob, start: number, end: number): Promise<DataView> {
  if (start < 0 || end > file.size || start > end) throw new ZipFormatError('fora do arquivo');
  return new DataView(await file.slice(start, end).arrayBuffer());
}

function u64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipFormatError('tamanho inválido');
  return Number(value);
}

interface Directory {
  readonly offset: number;
  readonly size: number;
  readonly count: number;
}

async function findDirectory(file: Blob): Promise<Directory> {
  const tailStart = Math.max(0, file.size - MAX_EOCD_SEARCH);
  const tail = await bytesAt(file, tailStart, file.size);
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    // O comentário declarado tem de terminar exatamente no fim do arquivo.
    if (
      tail.getUint32(i, true) === EOCD &&
      i + 22 + tail.getUint16(i + 20, true) === tail.byteLength
    ) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new ZipFormatError('não é um .zip');
  let count = tail.getUint16(at + 10, true);
  let size = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  if (count === U16_MAX || size === U32_MAX || offset === U32_MAX) {
    const locatorAt = tailStart + at - 20;
    const locator = await bytesAt(file, locatorAt, locatorAt + 20);
    if (locator.getUint32(0, true) !== ZIP64_LOCATOR)
      throw new ZipFormatError('ZIP64 sem localizador');
    const recordAt = u64(locator, 8);
    const record = await bytesAt(file, recordAt, recordAt + 56);
    if (record.getUint32(0, true) !== ZIP64_EOCD) throw new ZipFormatError('ZIP64 inválido');
    count = u64(record, 32);
    size = u64(record, 40);
    offset = u64(record, 48);
  }
  if (size > MAX_DIRECTORY_BYTES || count > MAX_ENTRIES)
    throw new ZipFormatError('diretório grande demais');
  return { offset, size, count };
}

/** Lista as entradas (arquivos e pastas) do diretório central. */
export async function listZipEntries(file: Blob): Promise<ZipEntry[]> {
  const dir = await findDirectory(file);
  const view = await bytesAt(file, dir.offset, dir.offset + dir.size);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < dir.count; n++) {
    if (p + 46 > view.byteLength || view.getUint32(p, true) !== CENTRAL) {
      throw new ZipFormatError('diretório central inválido');
    }
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    let compressedSize = view.getUint32(p + 20, true);
    let size = view.getUint32(p + 24, true);
    let localHeaderOffset = view.getUint32(p + 42, true);
    if (p + 46 + nameLength + extraLength + commentLength > view.byteLength) {
      throw new ZipFormatError('diretório central inválido');
    }
    const nameStart = view.byteOffset + p + 46;
    const name = decoder.decode(new Uint8Array(view.buffer, nameStart, nameLength));
    // Campo extra ZIP64 (0x0001): só traz os valores que estouraram 32 bits, nesta ordem.
    let e = p + 46 + nameLength;
    const extraEnd = e + extraLength;
    while (e + 4 <= extraEnd) {
      const id = view.getUint16(e, true);
      const length = view.getUint16(e + 2, true);
      const fieldEnd = e + 4 + length;
      if (fieldEnd > extraEnd) throw new ZipFormatError('campo extra truncado');
      if (id === 0x0001) {
        let q = e + 4;
        const next = (): number => {
          if (q + 8 > fieldEnd) throw new ZipFormatError('campo ZIP64 curto');
          const value = u64(view, q);
          q += 8;
          return value;
        };
        if (size === U32_MAX) size = next();
        if (compressedSize === U32_MAX) compressedSize = next();
        if (localHeaderOffset === U32_MAX) localHeaderOffset = next();
      }
      e = fieldEnd;
    }
    entries.push({
      name,
      method: view.getUint16(p + 10, true),
      compressedSize,
      size,
      localHeaderOffset,
    });
    p = extraEnd + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array<ArrayBuffer>, maxBytes: number): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ZipFormatError('entrada grande demais', 'too_large');
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** Lê e descompacta uma entrada, recusando a que passa de `maxBytes` (declarado ou real). */
export async function readZipEntry(
  file: Blob,
  entry: ZipEntry,
  maxBytes: number,
): Promise<Uint8Array> {
  // Deflate de dado incompressível passa do original em ~0,03%: 1% de folga cobre isso.
  const maxStored = Math.ceil(maxBytes * 1.01) + 1024;
  if (entry.size > maxBytes || entry.compressedSize > maxStored)
    throw new ZipFormatError('entrada grande demais', 'too_large');
  const header = await bytesAt(file, entry.localHeaderOffset, entry.localHeaderOffset + 30);
  if (header.getUint32(0, true) !== LOCAL) throw new ZipFormatError('cabeçalho local inválido');
  const start =
    entry.localHeaderOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const raw = new Uint8Array(await file.slice(start, start + entry.compressedSize).arrayBuffer());
  if (raw.byteLength !== entry.compressedSize) throw new ZipFormatError('entrada truncada');
  if (entry.method === 0) {
    if (raw.byteLength !== entry.size) throw new ZipFormatError('tamanho divergente');
    return raw;
  }
  if (entry.method === 8) return inflateRaw(raw, maxBytes);
  throw new ZipFormatError('compressão não suportada', 'unsupported_compression');
}

/** Monta um .zip em memória para teste (sem CRC: o leitor não confere). */
export interface ZipSource {
  readonly name: string;
  readonly content: string | Uint8Array;
  readonly deflate?: boolean;
}

async function deflateRaw(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  }).pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

class Writer {
  readonly bytes: number[] = [];
  u16(v: number): this {
    this.bytes.push(v & 0xff, (v >>> 8) & 0xff);
    return this;
  }
  u32(v: number): this {
    return this.u16(v & 0xffff).u16(Math.floor(v / 0x10000) & 0xffff);
  }
  u64(v: number): this {
    return this.u32(v % 0x100000000).u32(Math.floor(v / 0x100000000));
  }
  raw(data: Uint8Array): this {
    for (const b of data) this.bytes.push(b);
    return this;
  }
  get length(): number {
    return this.bytes.length;
  }
}

export async function buildZip(
  files: readonly ZipSource[],
  { zip64 = false }: { zip64?: boolean } = {},
): Promise<Blob> {
  const encoder = new TextEncoder();
  const out = new Writer();
  const central = new Writer();
  for (const file of files) {
    const name = encoder.encode(file.name);
    const plain =
      typeof file.content === 'string'
        ? encoder.encode(file.content)
        : new Uint8Array(file.content);
    const data = file.deflate ? await deflateRaw(plain) : plain;
    const offset = out.length;
    const method = file.deflate ? 8 : 0;
    out.u32(0x04034b50).u16(20).u16(0x0800).u16(method).u32(0).u32(0);
    out.u32(data.length).u32(plain.length).u16(name.length).u16(0).raw(name).raw(data);
    const big = (v: number) => (zip64 ? 0xffffffff : v);
    central.u32(0x02014b50).u16(45).u16(45).u16(0x0800).u16(method).u32(0).u32(0);
    central
      .u32(big(data.length))
      .u32(big(plain.length))
      .u16(name.length)
      .u16(zip64 ? 28 : 0);
    central.u16(0).u16(0).u16(0).u32(0).u32(big(offset)).raw(name);
    if (zip64) central.u16(1).u16(24).u64(plain.length).u64(data.length).u64(offset);
  }
  const dirOffset = out.length;
  out.raw(Uint8Array.from(central.bytes));
  if (zip64) {
    const recordAt = out.length;
    out.u32(0x06064b50).u64(44).u16(45).u16(45).u32(0).u32(0);
    out.u64(files.length).u64(files.length).u64(central.length).u64(dirOffset);
    out.u32(0x07064b50).u32(0).u64(recordAt).u32(1);
  }
  out.u32(0x06054b50).u16(0).u16(0);
  out.u16(zip64 ? 0xffff : files.length).u16(zip64 ? 0xffff : files.length);
  out
    .u32(zip64 ? 0xffffffff : central.length)
    .u32(zip64 ? 0xffffffff : dirOffset)
    .u16(0);
  return new Blob([Uint8Array.from(out.bytes)]);
}

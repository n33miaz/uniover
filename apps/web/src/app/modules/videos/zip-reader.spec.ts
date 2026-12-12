import { describe, expect, it, vi } from 'vitest';
import { buildZip } from './testing/zip-builder';
import { listZipEntries, readZipEntry, ZipFormatError } from './zip-reader';

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('zip reader', () => {
  it.each([false, true])(
    'lists and reads stored and deflated entries (zip64: %s)',
    async (zip64) => {
      const long = 'ação '.repeat(500);
      const zip = await buildZip(
        [
          { name: 'pasta/', content: '' },
          { name: 'a/stored.txt', content: 'olá' },
          { name: 'b/deflated.json', content: long, deflate: true },
        ],
        { zip64 },
      );
      const entries = await listZipEntries(zip);
      expect(entries.map((e) => [e.name, e.method])).toEqual([
        ['pasta/', 0],
        ['a/stored.txt', 0],
        ['b/deflated.json', 8],
      ]);
      expect(decode(await readZipEntry(zip, entries[1], 1024))).toBe('olá');
      expect(decode(await readZipEntry(zip, entries[2], 1_000_000))).toBe(long);
    },
  );

  it('refuses entries over the limit, declared or inflated', async () => {
    const zip = await buildZip([{ name: 'big.txt', content: 'x'.repeat(5000), deflate: true }]);
    const [entry] = await listZipEntries(zip);
    await expect(readZipEntry(zip, entry, 4999)).rejects.toBeInstanceOf(ZipFormatError);
    // Tamanho declarado falso: o limite vale também durante a descompressão.
    await expect(readZipEntry(zip, { ...entry, size: 10 }, 100)).rejects.toBeInstanceOf(
      ZipFormatError,
    );
  });

  it('refuses a declared compressed size over the limit before reading it', async () => {
    const zip = await buildZip([{ name: 'a.txt', content: 'hi' }]);
    const [entry] = await listZipEntries(zip);
    const huge = { ...entry, compressedSize: 10_000_000 };
    const slice = vi.spyOn(zip, 'slice');
    await expect(readZipEntry(zip, huge, 1000)).rejects.toBeInstanceOf(ZipFormatError);
    expect(slice).not.toHaveBeenCalled();
  });

  it('refuses a truncated entry body', async () => {
    const zip = await buildZip([{ name: 'a.txt', content: 'hello world' }]);
    const [entry] = await listZipEntries(zip);
    const past = { ...entry, compressedSize: entry.compressedSize + 100_000 };
    await expect(readZipEntry(zip, past, 1_000_000)).rejects.toBeInstanceOf(ZipFormatError);
  });

  it('refuses a central directory with an absurd entry count or size', async () => {
    const bytes = new Uint8Array(
      await (await buildZip([{ name: 'a', content: 'x' }])).arrayBuffer(),
    );
    const view = new DataView(bytes.buffer);
    const eocd = bytes.byteLength - 22;
    const forgedCount = new Uint8Array(bytes);
    new DataView(forgedCount.buffer).setUint16(eocd + 10, 60_000, true);
    await expect(listZipEntries(new Blob([forgedCount]))).rejects.toBeInstanceOf(ZipFormatError);
    const forgedSize = new Uint8Array(bytes);
    new DataView(forgedSize.buffer).setUint32(eocd + 12, 0xfffffff0, true);
    await expect(listZipEntries(new Blob([forgedSize]))).rejects.toBeInstanceOf(ZipFormatError);
    expect(view.getUint32(eocd, true)).toBe(0x06054b50);
  });

  it('turns an entry whose name overruns the directory into a format error', async () => {
    const bytes = new Uint8Array(
      await (await buildZip([{ name: 'a', content: 'x' }])).arrayBuffer(),
    );
    const dirOffset = new DataView(bytes.buffer).getUint32(bytes.byteLength - 22 + 16, true);
    new DataView(bytes.buffer).setUint16(dirOffset + 28, 60_000, true);
    await expect(listZipEntries(new Blob([bytes]))).rejects.toBeInstanceOf(ZipFormatError);
  });

  it('rejects data that is not a zip', async () => {
    await expect(listZipEntries(new Blob(['{"schema":"x"}']))).rejects.toBeInstanceOf(
      ZipFormatError,
    );
  });

  it('refuses a stored entry whose real length differs from the declared size', async () => {
    const zip = await buildZip([{ name: 'a.txt', content: 'hello world' }]);
    const [entry] = await listZipEntries(zip);
    await expect(readZipEntry(zip, { ...entry, size: 3 }, 100)).rejects.toBeInstanceOf(
      ZipFormatError,
    );
  });

  it('refuses a ZIP64 entry count above the limit', async () => {
    const bytes = new Uint8Array(
      await (await buildZip([{ name: 'a', content: 'x' }], { zip64: true })).arrayBuffer(),
    );
    const view = new DataView(bytes.buffer);
    const locator = bytes.byteLength - 22 - 20;
    const record = Number(view.getBigUint64(locator + 8, true));
    view.setBigUint64(record + 32, 600_000n, true);
    await expect(listZipEntries(new Blob([bytes]))).rejects.toThrow('diretório grande demais');
  });

  it('turns a truncated ZIP64 extra field into a format error', async () => {
    const bytes = new Uint8Array(
      await (await buildZip([{ name: 'a', content: 'x' }], { zip64: true })).arrayBuffer(),
    );
    const view = new DataView(bytes.buffer);
    const record = Number(view.getBigUint64(bytes.byteLength - 22 - 20 + 8, true));
    const dirOffset = Number(view.getBigUint64(record + 48, true));
    // Campo ZIP64 declarado com 0 bytes enquanto os tamanhos pedem o valor.
    view.setUint16(dirOffset + 46 + 1 + 2, 0, true);
    await expect(listZipEntries(new Blob([bytes]))).rejects.toBeInstanceOf(ZipFormatError);
  });

  it('rejects a ZIP64 extra field that overruns the declared extra area', async () => {
    const zip = await buildZip([{ name: 'a', content: 'x' }], { zip64: true });
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const record = Number(view.getBigUint64(bytes.byteLength - 22 - 20 + 8, true));
    const dirOffset = Number(view.getBigUint64(record + 48, true));
    view.setUint32(dirOffset + 20, 1, true);
    view.setUint32(dirOffset + 24, 1, true);
    view.setUint32(dirOffset + 42, 0, true);
    view.setUint16(dirOffset + 46 + 1 + 2, 0xffff, true);
    await expect(listZipEntries(new Blob([bytes]))).rejects.toBeInstanceOf(ZipFormatError);
  });

  it('finds the real end record when the comment holds the signature', async () => {
    const bytes = new Uint8Array(
      await (await buildZip([{ name: 'a', content: 'x' }])).arrayBuffer(),
    );
    const comment = new Uint8Array(22);
    comment.set([0x50, 0x4b, 0x05, 0x06]);
    comment[20] = 5;
    const out = new Uint8Array(bytes.byteLength + comment.byteLength);
    out.set(bytes);
    out.set(comment, bytes.byteLength);
    new DataView(out.buffer).setUint16(bytes.byteLength - 2, comment.byteLength, true);
    const entries = await listZipEntries(new Blob([out]));
    expect(entries.map((e) => e.name)).toEqual(['a']);
  });
});

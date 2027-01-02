import type { ScreenViewRequest } from './screen-viewer';

export const VIEW: ScreenViewRequest = { monitor: 1, width: 1280 };
// SOI, APP0, SOF0 de 640 × 360 com um componente e EOI.
export const JPEG = [
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 1, 104, 2, 128, 1, 1, 0x11, 0, 0xff,
  0xd9,
];

/** Um quadro no formato do PC: `>4sBBHHHI` (marca, versão, reservado, largura, altura, sequência, tamanho). */
export function frameBytes(
  sequence: number,
  jpeg: number[],
  header: Record<string, number> = {},
): ArrayBuffer {
  const h = {
    magic: 0x554f5346,
    version: 1,
    flags: 0,
    width: 640,
    height: 360,
    size: jpeg.length,
    ...header,
  };
  const bytes = new Uint8Array(16 + jpeg.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, h['magic']);
  view.setUint8(4, h['version']);
  view.setUint8(5, h['flags']);
  view.setUint16(6, h['width']);
  view.setUint16(8, h['height']);
  view.setUint16(10, sequence);
  view.setUint32(12, h['size']);
  bytes.set(jpeg, 16);
  return bytes.buffer;
}

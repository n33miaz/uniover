const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);

/** Bytes que a checagem lê: cobre a assinatura mais longa (WebP e HEIC terminam no byte 12). */
const SIGNATURE_BYTES = 12;

/** Anexar e importar usam esta mesma regra: o que entra na avaliação sempre volta de uma exportação. */
export function isAssessmentImage(bytes: Uint8Array, mediaType: string): boolean {
  const text = String.fromCharCode(...bytes.subarray(0, SIGNATURE_BYTES));
  switch (mediaType.toLowerCase()) {
    case 'image/jpeg':
      return text.startsWith('\xff\xd8\xff');
    case 'image/png':
      return text.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/webp':
      return text.startsWith('RIFF') && text.slice(8) === 'WEBP';
    case 'image/heic':
    case 'image/heif':
      return text.slice(4, 8) === 'ftyp' && HEIF_BRANDS.has(text.slice(8));
    default:
      return false;
  }
}

/** Lê só o começo do arquivo. */
export async function isAssessmentImageFile(file: Blob): Promise<boolean> {
  const start = await file.slice(0, SIGNATURE_BYTES).arrayBuffer();
  return isAssessmentImage(new Uint8Array(start), file.type);
}

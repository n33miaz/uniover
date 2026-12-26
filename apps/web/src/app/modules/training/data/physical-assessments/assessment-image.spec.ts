import { isAssessmentImage, isAssessmentImageFile } from './assessment-image';

/** Each character becomes one byte. */
function bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

const JPEG = '\xff\xd8\xff';
const PNG = '\x89PNG\r\n\x1a\n';
const WEBP = 'RIFF\x10\x20\x30\x40WEBP';
const HEIC = '\x00\x00\x00\x18ftypheic';

describe('isAssessmentImage', () => {
  it.each([
    ['image/jpeg', JPEG],
    ['image/png', PNG],
    ['image/webp', WEBP],
    ['image/heic', HEIC],
    ['image/heif', HEIC],
  ])('accepts %s with its signature, with or without content after it', (mediaType, signature) => {
    expect(isAssessmentImage(bytes(signature), mediaType)).toBe(true);
    expect(isAssessmentImage(bytes(`${signature}content`), mediaType)).toBe(true);
  });

  it.each(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'])(
    'accepts the HEIF brand %s',
    (brand) => {
      expect(isAssessmentImage(bytes(`\x00\x00\x00\x18ftyp${brand}`), 'image/heif')).toBe(true);
    },
  );

  it.each(['avif', 'isom', 'mp42', 'HEIC'])('rejects the container brand %s', (brand) => {
    expect(isAssessmentImage(bytes(`\x00\x00\x00\x18ftyp${brand}`), 'image/heic')).toBe(false);
  });

  it.each([
    ['image/jpeg', JPEG],
    ['image/png', PNG],
    ['image/webp', WEBP],
    ['image/heic', HEIC],
  ])('rejects %s when the signature is one byte short', (mediaType, signature) => {
    expect(isAssessmentImage(bytes(signature.slice(0, -1)), mediaType)).toBe(false);
  });

  it.each([
    ['image/jpeg', PNG],
    ['image/png', JPEG],
    ['image/webp', HEIC],
    ['image/heic', WEBP],
  ])('rejects %s holding the bytes of another format', (mediaType, signature) => {
    expect(isAssessmentImage(bytes(signature), mediaType)).toBe(false);
  });

  it('requires both WebP markers', () => {
    expect(isAssessmentImage(bytes('RIFF\x10\x20\x30\x40WAVE'), 'image/webp')).toBe(false);
    expect(isAssessmentImage(bytes('JUNK\x10\x20\x30\x40WEBP'), 'image/webp')).toBe(false);
  });

  it('requires the HEIF box type', () => {
    expect(isAssessmentImage(bytes('\x00\x00\x00\x18freeheic'), 'image/heic')).toBe(false);
  });

  it('rejects a signature that does not start the file', () => {
    expect(isAssessmentImage(bytes(`\x00${JPEG}`), 'image/jpeg')).toBe(false);
  });

  it.each(['', 'image/gif', 'image/svg+xml', 'image/jpg', 'application/pdf'])(
    'rejects the media type "%s" even over accepted bytes',
    (mediaType) => {
      expect(isAssessmentImage(bytes(JPEG), mediaType)).toBe(false);
    },
  );

  it('ignores the case of the media type', () => {
    expect(isAssessmentImage(bytes(PNG), 'IMAGE/PNG')).toBe(true);
  });

  it('rejects empty content', () => {
    expect(isAssessmentImage(new Uint8Array(), 'image/jpeg')).toBe(false);
  });

  it('reads from the start of a view into a larger buffer', () => {
    const view = bytes(`junk${PNG}`).subarray(4);

    expect(isAssessmentImage(view, 'image/png')).toBe(true);
  });
});

describe('isAssessmentImageFile', () => {
  it.each([
    ['image/jpeg', JPEG],
    ['image/webp', WEBP],
    ['image/heic', HEIC],
  ])('accepts a %s file by its first bytes and declared type', async (type, signature) => {
    const file = new Blob([bytes(`${signature}content`)], { type });

    await expect(isAssessmentImageFile(file)).resolves.toBe(true);
  });

  it('rejects a file whose content does not match its type', async () => {
    const file = new Blob([bytes(PNG)], { type: 'image/jpeg' });

    await expect(isAssessmentImageFile(file)).resolves.toBe(false);
  });

  it('rejects a file without a type', async () => {
    await expect(isAssessmentImageFile(new Blob([bytes(JPEG)]))).resolves.toBe(false);
  });

  it('rejects an empty file', async () => {
    const file = new Blob([], { type: 'image/png' });

    await expect(isAssessmentImageFile(file)).resolves.toBe(false);
  });
});

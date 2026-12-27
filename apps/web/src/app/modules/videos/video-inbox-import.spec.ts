import { describe, expect, it } from 'vitest';
import { InstagramImportError } from './instagram-export-import';
import { instagramLinksFixture, POST_B, REEL_A } from './testing/instagram-links.fixture';
import { importErrorLabel, importResultLabel, readImportFiles } from './video-inbox-import';
import { ZipFormatError } from './zip-reader';

describe('video inbox import', () => {
  it('reads every chosen part into one batch', async () => {
    const { links, skippedFiles } = await readImportFiles([
      new File([instagramLinksFixture([REEL_A])], 'part-1.json'),
      new File([instagramLinksFixture([POST_B])], 'part-2.json'),
    ]);

    expect(links.map((link) => link.url)).toEqual([REEL_A.url, POST_B.url]);
    expect(skippedFiles).toEqual([]);
  });

  it('stops at a part that cannot be read', async () => {
    const files = [
      new File([instagramLinksFixture([REEL_A])], 'part-1.json'),
      new File(['{"schema":"other"}'], 'part-2.json'),
    ];

    await expect(readImportFiles(files)).rejects.toMatchObject({ reason: 'unknown_schema' });
  });

  it('tells the refused links and the skipped files only when there are any', () => {
    const plain = importResultLabel({ added: 2, existing: 1, invalid: 0 }, []);
    const full = importResultLabel({ added: 2, existing: 1, invalid: 3 }, ['a.zip', 'b.zip']);

    expect(plain).toContain('2 novos, 1 já estavam na caixa.');
    expect(plain).not.toContain('recusados');
    expect(plain).not.toContain('ignorados');
    expect(full).toContain('3 links recusados.');
    expect(full).toContain('conversa com você mesmo: a.zip, b.zip.');
  });

  it('names the reason of a failure and falls back to a generic message', () => {
    expect(importErrorLabel(new InstagramImportError('too_large'))).toContain('grande demais');
    expect(importErrorLabel(new ZipFormatError('invalid_zip_entry'))).toContain('entrada inválida');
    expect(importErrorLabel(new Error('boom'))).toContain('Não foi possível importar');
  });
});

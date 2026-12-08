import { describe, expect, it } from 'vitest';
import {
  fixMojibake,
  readInstagramExportFile,
  readInstagramExportZip,
} from './instagram-export-zip';
import { exportZip, mojibake } from './testing/instagram-export.fixture';
import { instagramLinksFixture, REEL_A } from './testing/instagram-links.fixture';
import { buildZip } from './testing/zip-builder';

describe('fixMojibake', () => {
  it.each([
    [mojibake('ação 👍'), 'ação 👍'],
    ['já certo', 'já certo'],
    ['ascii', 'ascii'],
    ['Ã sozinho', 'Ã sozinho'],
  ])('turns %j into %j', (input, output) => {
    expect(fixMojibake(input)).toBe(output);
  });
});

describe('readInstagramExportZip', () => {
  it('returns only the links of the conversation with oneself, in every part', async () => {
    const links = await readInstagramExportZip(await exportZip());
    expect(links).toEqual([
      {
        url: 'https://www.instagram.com/reel/AbC123xYz/?igsh=MTIz',
        captured_at: new Date(1763650000000).toISOString(),
        title: 'Treino é top 👍',
        author: 'perfil.inventado',
      },
      {
        url: 'https://www.instagram.com/reels/AbC123xYz/',
        captured_at: new Date(1763640000000).toISOString(),
        title: null,
        author: null,
      },
      {
        url: 'https://youtu.be/dQw4w9WgXcQ?si=abc',
        captured_at: new Date(1763630000000).toISOString(),
        title: 'Ver depois: https://youtu.be/dQw4w9WgXcQ?si=abc e o pão.',
        author: null,
      },
    ]);
  });

  it('finds the single-participant conversation without the personal information file', async () => {
    const links = await readInstagramExportZip(await exportZip({ withOwnerFile: false }));
    expect(links).toHaveLength(3);
  });

  it('explains when there is no conversation with oneself', async () => {
    const zip = await buildZip([
      {
        name: 'messages/inbox/x_1/message_1.json',
        content: JSON.stringify({ participants: [{ name: 'A' }, { name: 'B' }], messages: [] }),
      },
    ]);
    await expect(readInstagramExportZip(zip)).rejects.toMatchObject({
      reason: 'no_self_conversation',
    });
  });

  it('rejects a zip without messages', async () => {
    const zip = await buildZip([{ name: 'outro.txt', content: 'x' }]);
    await expect(readInstagramExportZip(zip)).rejects.toMatchObject({ reason: 'unknown_schema' });
  });
});

describe('readInstagramExportFile', () => {
  it('reads either the zip or the links list', async () => {
    expect(await readInstagramExportFile(await exportZip())).toHaveLength(3);
    const list = new Blob([instagramLinksFixture([REEL_A])]);
    expect((await readInstagramExportFile(list)).map((l) => l.url)).toEqual([REEL_A.url]);
  });
});

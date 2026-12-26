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

  it.each([
    '../../personal_information.json',
    'unrelated/personal_information.json',
    'not_personal_information.json',
  ])('ignores an owner file at an unexpected path (%s)', async (name) => {
    const zip = await buildZip([
      {
        name,
        content: JSON.stringify({
          profile_user: [{ string_map_data: { Name: { value: 'Other' } } }],
        }),
      },
      {
        name: 'messages/inbox/self/message_1.json',
        content: JSON.stringify({
          participants: [{ name: 'Owner' }],
          messages: [{ timestamp_ms: 1763650000000, content: REEL_A.url }],
        }),
      },
    ]);
    expect((await readInstagramExportZip(zip)).map(({ url }) => url)).toEqual([REEL_A.url]);
  });

  it.each([true, false])(
    'ignores a one-to-one chat whose other person has the owner name (owner file: %s)',
    async (withOwnerFile) => {
      const owner = 'Dono Exemplo';
      const zip = await buildZip([
        ...(withOwnerFile
          ? [
              {
                name: 'personal_information.json',
                content: JSON.stringify({
                  profile_user: [{ string_map_data: { Name: { value: owner } } }],
                }),
              },
            ]
          : []),
        {
          name: 'messages/inbox/homonimo_1/message_1.json',
          content: JSON.stringify({
            participants: [{ name: owner }, { name: owner }],
            messages: [{ timestamp_ms: 1763650000000, content: REEL_A.url }],
          }),
        },
      ]);
      await expect(readInstagramExportZip(zip)).rejects.toMatchObject({
        reason: 'no_self_conversation',
      });
    },
  );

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
    await expect(readInstagramExportZip(zip)).rejects.toMatchObject({ reason: 'no_messages' });
  });

  it('keeps the zip format error for a corrupt archive', async () => {
    const bytes = new Uint8Array(200).fill(7);
    bytes[0] = 0x50;
    bytes[1] = 0x4b;
    await expect(readInstagramExportZip(new Blob([bytes]))).rejects.toMatchObject({
      name: 'ZipFormatError',
    });
  });
});

describe('readInstagramExportZip hardening', () => {
  const selfDoc = (messages: unknown[]) =>
    JSON.stringify({ participants: [{ name: 'Eu' }], messages });
  const part = (n: number, content: string) => ({
    name: `messages/inbox/eu_1/message_${n}.json`,
    content,
  });

  it('preserves the diagnostic for an invalid local header', async () => {
    const zip = await buildZip([part(1, selfDoc([]))]);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    // Corrompe a assinatura do cabeçalho local da única entrada.
    bytes[0] = 0;
    await expect(readInstagramExportZip(new Blob([bytes]))).rejects.toMatchObject({
      name: 'ZipFormatError',
      message: 'cabeçalho local inválido',
    });
  });

  it('rejects a later part with malformed json', async () => {
    const zip = await buildZip([part(1, selfDoc([])), part(2, '{oops')]);
    await expect(readInstagramExportZip(zip)).rejects.toMatchObject({ reason: 'unknown_schema' });
  });

  it('skips a message with an out-of-range timestamp and keeps the valid ones', async () => {
    const zip = await buildZip([
      part(
        1,
        selfDoc([
          { timestamp_ms: 8640000000000001, content: 'https://youtu.be/aaaaaaaaaaa' },
          { timestamp_ms: 1763650000000, content: 'https://youtu.be/bbbbbbbbbbb' },
        ]),
      ),
    ]);
    const links = await readInstagramExportZip(zip);
    expect(links.map((l) => l.url)).toEqual(['https://youtu.be/bbbbbbbbbbb']);
  });

  it('skips timestamps that would be coerced to the Unix epoch', async () => {
    const zip = await buildZip([
      part(
        1,
        selfDoc([
          { timestamp_ms: false, content: 'https://youtu.be/aaaaaaaaaaa' },
          { timestamp_ms: '  ', content: 'https://youtu.be/bbbbbbbbbbb' },
          { timestamp: null, content: 'https://youtu.be/ccccccccccc' },
          { timestamp_ms: [], content: 'https://youtu.be/ddddddddddd' },
          { timestamp_ms: true, content: 'https://youtu.be/ggggggggggg' },
          { timestamp_ms: '17636abc', content: 'https://youtu.be/hhhhhhhhhhh' },
          { timestamp_ms: 'Infinity', content: 'https://youtu.be/iiiiiiiiiii' },
          { timestamp_ms: '8640000000000001', content: 'https://youtu.be/jjjjjjjjjjj' },
          { timestamp_ms: 0, content: 'https://youtu.be/eeeeeeeeeee' },
          { timestamp_ms: '1763650000000', content: 'https://youtu.be/fffffffffff' },
        ]),
      ),
    ]);

    const links = await readInstagramExportZip(zip);
    expect(links.map(({ url, captured_at }) => [url, captured_at])).toEqual([
      ['https://youtu.be/eeeeeeeeeee', new Date(0).toISOString()],
      ['https://youtu.be/fffffffffff', new Date(1763650000000).toISOString()],
    ]);
  });

  it('trims a long punctuation run quickly and drops oversized urls', async () => {
    const zip = await buildZip([
      part(
        1,
        selfDoc([
          {
            timestamp_ms: 1763650000000,
            content: 'https://a.com/' + '.'.repeat(80_000) + 'x https://youtu.be/ccccccccccc...',
          },
          {
            timestamp_ms: 1763650000000,
            share: { link: 'https://example.com/' + 'a'.repeat(5000) },
          },
        ]),
      ),
    ]);
    const started = performance.now();
    const links = await readInstagramExportZip(zip);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(links.map((l) => l.url)).toEqual(['https://youtu.be/ccccccccccc']);
  });

  it.each(['«»', '»«', '‹›', '「」', '『』', '《》', '〈〉'])(
    'ends a link at the quotation marks %s',
    async (marks) => {
      const [open, close] = [...marks];
      const content = `${open}https://youtu.be/aaaaaaaaaaa.${close}texto https://youtu.be/bbbbbbbbbbb${open}texto`;
      const zip = await buildZip([part(1, selfDoc([{ timestamp_ms: 1763650000000, content }]))]);
      const links = await readInstagramExportZip(zip);
      expect(links.map((l) => l.url)).toEqual([
        'https://youtu.be/aaaaaaaaaaa',
        'https://youtu.be/bbbbbbbbbbb',
      ]);
    },
  );

  it('caps the links of a message-heavy export at the import limit', async () => {
    const content = Array.from({ length: 12_000 }, (_, i) => `https://youtu.be/v${i}`).join(' ');
    const zip = await buildZip([part(1, selfDoc([{ timestamp_ms: 1763650000000, content }]))]);
    expect(await readInstagramExportZip(zip)).toHaveLength(10_000);
  });
});

describe('readInstagramExportFile', () => {
  it('reads either the zip or the links list', async () => {
    expect(await readInstagramExportFile(await exportZip())).toHaveLength(3);
    const list = new Blob([instagramLinksFixture([REEL_A])]);
    expect((await readInstagramExportFile(list)).map((l) => l.url)).toEqual([REEL_A.url]);
  });
});

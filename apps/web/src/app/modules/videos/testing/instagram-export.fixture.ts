import { buildZip } from './zip-builder';

/** Grava o texto como a Meta grava: bytes UTF-8 lidos como Latin-1. */
export function mojibake(value: string): string {
  return String.fromCharCode(...new TextEncoder().encode(value));
}

const OWNER = mojibake('Dono Exemplo Ação');
const BASE = 'your_instagram_activity/messages';

/** Exportação inventada: conversa consigo mesmo em duas partes, uma conversa com outra pessoa e um pedido. */
export function exportZip({ withOwnerFile = true } = {}): Promise<Blob> {
  const self = (messages: unknown[]) =>
    JSON.stringify({ participants: [{ name: OWNER }], title: OWNER, messages });
  return buildZip([
    ...(withOwnerFile
      ? [
          {
            name: 'personal_information/personal_information/personal_information.json',
            content: JSON.stringify({
              profile_user: [
                { string_map_data: { Name: { value: OWNER }, Username: { value: 'donoexemplo' } } },
              ],
            }),
          },
        ]
      : []),
    {
      name: `${BASE}/inbox/donoexemplo_111/message_1.json`,
      deflate: true,
      content: self([
        {
          sender_name: OWNER,
          timestamp_ms: 1763650000000,
          share: {
            link: 'https://www.instagram.com/reel/AbC123xYz/?igsh=MTIz',
            share_text: mojibake('Treino é top 👍'),
            original_content_owner: 'perfil.inventado',
          },
        },
        { sender_name: OWNER, timestamp_ms: 1763620000000, share: { share_text: 'apagado' } },
      ]),
    },
    {
      name: `${BASE}/inbox/donoexemplo_111/message_2.json`,
      content: self([
        {
          sender_name: OWNER,
          timestamp_ms: 1763640000000,
          share: { link: 'https://www.instagram.com/reels/AbC123xYz/', share_text: '' },
        },
        {
          sender_name: OWNER,
          timestamp_ms: 1763630000000,
          content: mojibake('Ver depois: https://youtu.be/dQw4w9WgXcQ?si=abc e o pão.'),
        },
      ]),
    },
    {
      name: `${BASE}/inbox/pessoainventada_222/message_1.json`,
      content: JSON.stringify({
        participants: [{ name: OWNER }, { name: 'Pessoa Inventada' }],
        messages: [
          { timestamp_ms: 1, share: { link: 'https://www.instagram.com/reel/Outra12345/' } },
        ],
      }),
    },
    {
      name: `${BASE}/message_requests/spam_333/message_1.json`,
      content: JSON.stringify({
        participants: [{ name: 'Spam' }],
        messages: [
          { timestamp_ms: 1, share: { link: 'https://www.instagram.com/reel/Spam123456/' } },
        ],
      }),
    },
  ]);
}

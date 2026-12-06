import { INSTAGRAM_LINKS_SCHEMA } from '../instagram-export-import';

/** `links.json` inventado (códigos, perfis e legendas fictícios) no formato da exportação. */
export function instagramLinksFixture(itens: readonly unknown[]): string {
  return JSON.stringify({
    schema: INSTAGRAM_LINKS_SCHEMA,
    captured_via: 'instagram_export',
    total: itens.length,
    itens,
  });
}

export const REEL_A = {
  data: '2026-01-02T09:00:00.000000-03:00',
  data_utc: '2026-01-02T12:00:00.000000Z',
  url: 'https://www.instagram.com/reel/AbCdE12345x/',
  tipo: 'reel',
  texto: 'Receita de pão inventada',
  autor_original: 'perfil.ficticio',
};

export const POST_B = {
  data: '2026-02-03T10:00:00.000000-03:00',
  data_utc: '2026-02-03T13:00:00.000000Z',
  url: 'https://www.instagram.com/p/ZyXwV98765q/',
  tipo: 'post',
  texto: '',
  autor_original: '',
};

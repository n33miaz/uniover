// Imagens da prévia dos links (1200x630), uma por módulo: o símbolo e o nome do módulo, com a marca do UniOver, sobre o
// verde de design/icons. Os PNGs são versionados e levam o hash do conteúdo no nome: uma imagem nova é um endereço novo.
// O servidor (LinkPreviews.cs) lê a pasta para achar o nome atual.
// A extensão é `.PNG`, em maiúsculas, de propósito: o build-sw.mjs guarda `**/*.png` na primeira carga do app, e estas
// imagens só interessam a quem mostra o link. O tipo servido é o mesmo (image/png).
// Uso: node scripts/link-previews.mjs  (grava)   |   checkLinkPreviews(webRoot)  (só confere, sem o sharp)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconVersion } from './app-icons.mjs';

const WIDTH = 1200;
const HEIGHT = 630;
const MAX_BYTES = 60 * 1024;
const FOLDER = join('public', 'previews');
/** De que desenho saiu cada imagem: é o que denuncia um símbolo trocado sem gerar as imagens de novo. */
export const SNAPSHOT = join('scripts', 'link-previews.snapshot.json');

// Os Vídeos não têm arquivo em design/icons: é o mesmo desenho de `src/app/modules/home/module-app-icon.ts`.
const VIDEO = `<g fill="none" stroke="#FFFFFF" stroke-width="26" stroke-linecap="round" stroke-linejoin="round">
  <rect x="104" y="144" width="304" height="224" rx="40"/>
  <path d="M234 214L302 256L234 298Z" fill="#FFFFFF" stroke-width="20"/>
</g>`;

const CARDS = [
  { key: 'home', title: 'UniOver', mark: 'core' },
  { key: 'tv', title: 'TV', mark: 'tv' },
  { key: 'pc', title: 'PC', mark: 'pc' },
  { key: 'treino', title: 'Treino', mark: 'treino' },
  { key: 'compras', title: 'Compras', mark: 'compras' },
  { key: 'videos', title: 'Vídeos' },
];

/** O miolo de um símbolo de design/icons e a cor do fundo dele. */
function readMark(webRoot, name) {
  const svg = readFileSync(join(webRoot, 'design', 'icons', `${name}.svg`), 'utf8');
  const background = /<rect width="512" height="512" fill="(#[0-9A-Fa-f]{6})"\/>/.exec(svg);
  if (!background) throw new Error(`${name}.svg: sem o fundo de 512x512`);
  const start = background.index + background[0].length;
  return { color: background[1], drawing: svg.slice(start, svg.lastIndexOf('</svg>')).trim() };
}

function cardSvg(webRoot, { title, mark }) {
  const brand = readMark(webRoot, 'core');
  const { color, drawing } = mark ? readMark(webRoot, mark) : { ...brand, drawing: VIDEO };
  const text = (x, y, size, content) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="700" fill="#FFFFFF" font-family="Inter, 'Segoe UI', Roboto, sans-serif">${content}</text>`;
  const name =
    mark === 'core'
      ? text(540, 360, 124, title)
      : `${text(540, 326, 124, title)}
<g transform="translate(532 392) scale(0.1875)">${brand.drawing}</g>
${text(644, 459, 56, 'UniOver')}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}">
<rect width="${WIDTH}" height="${HEIGHT}" fill="${color}"/>
<g transform="translate(40 75) scale(0.9375)">${drawing}</g>
${name}
</svg>`;
}

const sourceOf = (svg) => createHash('sha256').update(svg).digest('hex').slice(0, 16);
const fileName = (key, png) => `${key}-${iconVersion(png)}.PNG`;

/** Só confere: uma linha por imagem velha, fora do tamanho, com o nome errado ou sobrando na pasta. */
export function checkLinkPreviews(webRoot) {
  const folder = join(webRoot, FOLDER);
  const snapshot = JSON.parse(readFileSync(join(webRoot, SNAPSHOT), 'utf8'));
  const problems = [];
  const known = new Set();
  for (const card of CARDS) {
    const { source, file } = snapshot[card.key] ?? {};
    known.add(file);
    if (source !== sourceOf(cardSvg(webRoot, card))) {
      problems.push(`${card.key}: o desenho mudou (rode: node scripts/link-previews.mjs)`);
    }
    if (!file || !existsSync(join(folder, file))) {
      problems.push(`${card.key}: a imagem não existe`);
      continue;
    }
    const png = readFileSync(join(folder, file));
    if (file !== fileName(card.key, png)) problems.push(`${card.key}: o nome não é o do conteúdo`);
    if (png.length > MAX_BYTES)
      problems.push(`${card.key}: ${png.length} bytes (até ${MAX_BYTES})`);
    // Largura e altura ficam no primeiro bloco do PNG.
    if (png.length < 24 || png.readUInt32BE(16) !== WIDTH || png.readUInt32BE(20) !== HEIGHT) {
      problems.push(`${card.key}: a imagem não tem ${WIDTH}x${HEIGHT}`);
    }
  }
  for (const file of readdirSync(folder)) {
    if (!known.has(file)) problems.push(`${file}: sobra na pasta`);
  }
  return problems;
}

async function writeLinkPreviews(webRoot) {
  const { default: sharp } = await import('sharp');
  const folder = join(webRoot, FOLDER);
  mkdirSync(folder, { recursive: true });
  const snapshot = {};
  for (const card of CARDS) {
    const svg = cardSvg(webRoot, card);
    const png = await sharp(Buffer.from(svg))
      .png({ compressionLevel: 9, palette: true, colours: 32 })
      .toBuffer();
    const file = fileName(card.key, png);
    for (const old of readdirSync(folder)) {
      if (old.startsWith(`${card.key}-`) && old !== file) rmSync(join(folder, old));
    }
    writeFileSync(join(folder, file), png);
    snapshot[card.key] = { source: sourceOf(svg), file };
    console.log(`[link-previews] ${file} ${png.length} bytes`);
  }
  writeFileSync(join(webRoot, SNAPSHOT), JSON.stringify(snapshot, null, 2) + '\n');
}

// Execução direta: node scripts/link-previews.mjs
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const webRoot = fileURLToPath(new URL('..', import.meta.url));
  await writeLinkPreviews(webRoot);
  const problems = checkLinkPreviews(webRoot);
  for (const problem of problems) console.error(`[link-previews] ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
}

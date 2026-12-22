// Gera os .ico da bandeja do Windows a partir dos SVGs de apps/agent/assets/tray (sharp, o mesmo do app web).
// Os .ico são versionados: o agente instalado não depende de Node, e rodar este script de novo sem mexer nos SVGs não
// altera nenhum arquivo. Uso: node apps/agent/tools/build_tray_icons.mjs [pasta-de-previas-png]
//
// Estados do ícone: `connected` (verde) e `error` (vermelho). Enquanto o agente verifica ou aplica uma atualização, o selo
// verde ganha um recorte circular no canto inferior direito, aberto até a borda (o fundo da barra aparece por ele), com
// duas setas iguais e simétricas que giram: `updating-00` a `updating-17` são as posições (10 graus cada; como as duas
// setas são iguais, meia volta basta) e `updating-fade-1` a `-3` são o recorte abrindo (o agente toca na ordem inversa
// para fechar). Todos os quadros saem do mesmo desenho parametrizado (`geometry`, `arrow`, `overlay`). Cada .ico leva as oito resoluções que o Windows pede nas escalas
// de 100% a 400% (16, 20, 24, 32, 40, 48, 64 e 256 px). 16, 20 e 24 têm desenho próprio na grade do pixel e entram sem
// reamostrar; as demais saem do desenho mestre de 64. Os .ico são versionados: o agente instalado não depende de Node, e
// rodar este script de novo sem mexer nos SVGs não altera nenhum arquivo.
// Uso: node apps/agent/tools/build_tray_icons.mjs [pasta-de-previas-png]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The cutout center is at 64 + OVERSHOOT - radius. A radius above 34 reaches past the top and left edges.
// Arrow geometry can further narrow the accepted range to 17 through 34.
const BADGE_RADIUS = 25;
const BADGE_MIN = 6;
const BADGE_MAX = 34;
function badgeRadius(raw) {
  if (raw === undefined) return BADGE_RADIUS;
  const radius = raw.trim() === '' ? Number.NaN : Number(raw);
  if (!Number.isFinite(radius) || radius < BADGE_MIN || radius > BADGE_MAX) {
    throw new Error(`UNIOVER_BADGE must be a number from ${BADGE_MIN} to ${BADGE_MAX}, got "${raw}"`);
  }
  return radius;
}
const BADGE = badgeRadius(process.env.UNIOVER_BADGE);

const assets = fileURLToPath(new URL('../assets/tray/', import.meta.url));
const SIZES = [16, 20, 24, 32, 40, 48, 64, 256];
const GRID = new Map([
  [16, 'tray-16.svg'],
  [20, 'tray-20.svg'],
  [24, 'tray-24.svg'],
]);
const MASTER = 'tray-64.svg';
// A cor com que os SVGs vêm desenhados (estado "conectado"); cada estado troca só o fundo.
const BASE_DISC = '#1F8A4C';
const STATES = { connected: '#1F8A4C', error: '#B71C1C' };
// O recorte e as setas, em unidades do desenho mestre de 64. O raio do recorte é um parâmetro (`UNIOVER_BADGE`, padrão
// `BADGE_RADIUS`, 25); o centro acompanha o raio para o recorte sempre passar `OVERSHOOT` unidades da borda e abrir até o
// fim do ícone, no canto inferior direito. Este desenho é só da bandeja: o selo do app web (`brand-state.ts`) tem
// geometria própria e menor, de propósito, e não acompanha este raio.
const OVERSHOOT = 5;
// Traço das setas por tamanho: nos desenhos de 16, 20 e 24 px o traço é mais grosso (em unidades de 64) para valer 1,6 a
// 1,9 px na grade; do 32 em diante vale o do mestre. `sweep`: graus de cada arco; a ponta é proporcional ao traço.
const ARROW_STROKE = new Map([
  [16, 6.6],
  [20, 5.8],
  [24, 5.2],
]);
const ARROW_STROKE_MASTER = 3.8;
const ARROW_REACH = 0.58; // raio do arco / raio do recorte
const ARROW_SWEEP = 130;
// A ponta e as quinas da seta nunca passam de `EDGE_MARGIN` unidades antes da borda do desenho (64): as setas giram, então
// em algum quadro a quina externa da ponta aponta para a borda direita ou inferior e seria cortada.
const EDGE_MARGIN = 0.75;

function geometry(size, radius = BADGE) {
  const centre = 64 + OVERSHOOT - radius;
  const stroke = ARROW_STROKE.get(size) ?? ARROW_STROKE_MASTER;
  // O alcance da quina externa da ponta é o raio do arco mais a meia base; se passar do que cabe até a borda, o arco e a
  // ponta encolhem juntos, metade do excesso cada um (só o arco encolhendo deixaria a quina interna cobrir o centro).
  const reach = radius * ARROW_REACH;
  const headNatural = stroke * 1.05;
  const excess = Math.max(0, reach + headNatural - (64 - EDGE_MARGIN - centre));
  const headScale = (headNatural - excess / 2) / headNatural;
  const headHalf = headNatural * headScale;
  return {
    cutout: { x: centre, y: centre, radius },
    arrows: {
      radius: Math.max(reach - excess / 2, stroke),
      stroke,
      sweep: ARROW_SWEEP,
      headLength: stroke * 1.4 * headScale,
      headHalf,
    },
  };
}

// Quanto cada seta alcança a partir do centro do recorte, contorno incluído: o arco (raio mais meio traço), a base da ponta
// (raio mais a meia base) e a ponta (hipotenusa). As setas giram, então em algum quadro esse alcance aponta para cada borda.
function reachOf({ arrows }) {
  const outline = (arrows.stroke * 0.25) / 2;
  return Math.max(
    arrows.radius + arrows.stroke / 2,
    arrows.radius + arrows.headHalf + outline,
    Math.hypot(arrows.radius, arrows.headLength) + outline,
  );
}
// O contorno da ponta passa até 0,1 unidade (0,02 px a 16 px) do `EDGE_MARGIN`; além disso o desenho é cortado.
const EDGE_TOLERANCE = 0.1;
// Check arrow clearance and the top and left cutout edges before loading sharp.
function assertArrowsFit(radius) {
  for (const size of [...ARROW_STROKE.keys(), 0]) {
    const geo = geometry(size, radius);
    const reach = reachOf(geo);
    const { x, y, radius: r } = geo.cutout;
    if (x + reach > 64 + EDGE_TOLERANCE || x - reach < -EDGE_TOLERANCE) {
      throw new Error(`UNIOVER_BADGE ${radius} puts the arrows outside the icon at ${size || 'master'} px (reach ${reach.toFixed(2)} from ${x})`);
    }
    // The cutout extends OVERSHOOT past the right and bottom edges by design.
    if (x - r < -EDGE_TOLERANCE || y - r < -EDGE_TOLERANCE) {
      throw new Error(`UNIOVER_BADGE ${radius} puts the cutout outside the icon at ${size || 'master'} px (cutout left/top at ${(x - r).toFixed(2)})`);
    }
  }
}
assertArrowsFit(BADGE);

const require = createRequire(process.env.UNIOVER_SHARP_FROM ?? new URL('../../web/package.json', import.meta.url));
const sharp = require('sharp');

const SPIN_FRAMES = 18;
// Quanto do recorte já está aberto em cada quadro de abertura (do mais fechado ao mais aberto).
const FADE_STEPS = [0.3, 0.62, 0.86];

function polar(CUTOUT, angle, radius) {
  const rad = (angle * Math.PI) / 180;
  return [CUTOUT.x + radius * Math.cos(rad), CUTOUT.y + radius * Math.sin(rad)];
}

// Uma seta no sentido horário: arco de traço redondo e ponta triangular com a base no fim do arco.
function arrow({ cutout: CUTOUT, arrows: ARROWS }, start) {
  const end = start + ARROWS.sweep;
  const [x0, y0] = polar(CUTOUT, start, ARROWS.radius);
  const [x1, y1] = polar(CUTOUT, end, ARROWS.radius);
  const rad = (end * Math.PI) / 180;
  const tangent = [-Math.sin(rad), Math.cos(rad)];
  const normal = [Math.cos(rad), Math.sin(rad)];
  const tip = [x1 + tangent[0] * ARROWS.headLength, y1 + tangent[1] * ARROWS.headLength];
  const side = (k) => [x1 + normal[0] * k * ARROWS.headHalf, y1 + normal[1] * k * ARROWS.headHalf];
  const [bx0, by0] = side(-1);
  const [bx1, by1] = side(1);
  const f = (n) => n.toFixed(2);
  return (
    `<path d="M${f(x0)} ${f(y0)}A${ARROWS.radius} ${ARROWS.radius} 0 0 1 ${f(x1)} ${f(y1)}" fill="none" ` +
    `stroke-width="${ARROWS.stroke}" stroke-linecap="round"/>` +
    `<path d="M${f(tip[0])} ${f(tip[1])}L${f(bx0)} ${f(by0)}L${f(bx1)} ${f(by1)}Z" stroke-width="${(ARROWS.stroke * 0.25).toFixed(2)}" stroke-linejoin="round"/>`
  );
}

// O recorte (máscara de apagar) e as setas na cor do estado, já na escala `open` (0 a 1) e girando `angle` graus.
function overlay(size, color, open, angle) {
  const geo = geometry(size);
  const CUTOUT = geo.cutout;
  const r = (CUTOUT.radius * open).toFixed(3);
  const hole = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}"><circle cx="${CUTOUT.x}" cy="${CUTOUT.y}" r="${r}"/></svg>`;
  const arrows =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}">` +
    `<g fill="${color}" stroke="${color}" opacity="${open}" transform="translate(${CUTOUT.x} ${CUTOUT.y}) scale(${open}) ` +
    `rotate(${angle}) translate(${-CUTOUT.x} ${-CUTOUT.y})">${arrow(geo, 0)}${arrow(geo, 180)}</g></svg>`;
  return { hole, arrows };
}

function variant(svg, color) {
  return svg.replaceAll(BASE_DISC, color);
}

async function frame(svg, size) {
  // Grade: uma unidade = um pixel (densidade 72); mestre: densidade proporcional ao tamanho pedido.
  const density = GRID.has(size) ? 72 : (72 * size) / 64;
  const png = await sharp(Buffer.from(svg), { density }).ensureAlpha().png({ compressionLevel: 9 }).toBuffer();
  const { width, height } = await sharp(png).metadata();
  if (width !== size || height !== size) {
    throw new Error(`o desenho de ${size} px saiu com ${width}x${height}`);
  }
  return png;
}

function pack(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach(({ size, png }, index) => {
    const at = 6 + 16 * index;
    header.writeUInt8(size === 256 ? 0 : size, at);
    header.writeUInt8(size === 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...frames.map(({ png }) => png)]);
}

const sources = new Map();
for (const file of [MASTER, ...GRID.values()]) {
  sources.set(file, await readFile(join(assets, file), 'utf8'));
}
const previews = process.argv[2];
if (previews) await mkdir(previews, { recursive: true });

async function render(name, color, size, { open = 0, angle = 0 } = {}) {
  let png = await frame(variant(sources.get(GRID.get(size) ?? MASTER), color), size);
  if (open > 0) {
    const { hole, arrows } = overlay(size, color, open, angle);
    const layer = (svg) => sharp(Buffer.from(svg), { density: 72 }).ensureAlpha().png().toBuffer();
    png = await sharp(png)
      .composite([
        { input: await layer(hole), blend: 'dest-out' },
        { input: await layer(arrows), blend: 'over' },
      ])
      .png({ compressionLevel: 9 })
      .toBuffer();
  }
  if (previews) await writeFile(join(previews, `${name}-${size}.png`), png);
  return { size, png };
}

async function write(name, color, options) {
  const frames = [];
  for (const size of SIZES) frames.push(await render(name, color, size, options));
  await writeFile(join(assets, `${name}.ico`), pack(frames));
  console.log(`[tray] ${name}.ico`);
}

for (const [state, color] of Object.entries(STATES)) await write(state, color);
// O recorte e as setas só existem sobre o verde: atualizar com o agente fora do ar não é um estado da bandeja.
const pad = (n) => String(n).padStart(2, '0');
for (let step = 0; step < SPIN_FRAMES; step++) {
  await write(`updating-${pad(step)}`, STATES.connected, { open: 1, angle: (180 / SPIN_FRAMES) * step });
}
for (const [index, open] of FADE_STEPS.entries()) {
  await write(`updating-fade-${index + 1}`, STATES.connected, { open, angle: 0 });
}

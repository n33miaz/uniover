// Grava no index.html do build o commit que o gerou (RENDER_GIT_COMMIT), para a linha de versão do app. Roda antes do
// build-sw.mjs: a revisão das páginas no precache vem deste HTML. Sem commit (build local) não muda nada.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const META = /<meta name="uniover-commit" content="[^"]*">/;

export function stampHtml(html, commit) {
  const sha = (commit ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return html;
  const meta = `<meta name="uniover-commit" content="${sha.slice(0, 7)}">`;
  if (META.test(html)) return html.replace(META, meta);
  if (!html.includes('</head>')) throw new Error('[commit] </head> not found in index.html');
  return html.replace('</head>', `${meta}</head>`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = fileURLToPath(new URL('../dist/web/browser/index.html', import.meta.url));
  const html = await readFile(file, 'utf8');
  const out = stampHtml(html, process.env.RENDER_GIT_COMMIT);
  if (out !== html) await writeFile(file, out);
  console.log(out === html ? '[commit] nothing to stamp' : '[commit] index.html stamped');
}

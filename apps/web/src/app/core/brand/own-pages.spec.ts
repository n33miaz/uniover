/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/** O que pode citar o GitHub: a atribuição de obras de terceiros e os arquivos que a imagem ou o Windows lê, não a pessoa. */
const ALLOWED = [
  'src/app/modules/training/credits/credits.data.ts',
  'src/app/modules/training/illustrations/illustration-map.ts',
  'src/app/modules/training/illustrations/open-art-illustrations.ts',
  'public/conectar/instalador.json',
  'public/conectar/conectar-uniover.cmd',
  'public/instalar/app.json',
];

const files = ['src', 'public'].flatMap((root) =>
  readdirSync(resolve(process.cwd(), root), { recursive: true, encoding: 'utf8' })
    .map((path) => `${root}/${path.replaceAll('\\', '/')}`)
    .filter((path) => /\.(ts|html|css|js|json|webmanifest|svg|txt|cmd)$/.test(path))
    .filter((path) => !path.endsWith('.spec.ts')),
);
const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

/** Sem os comentários; o `//` de um endereço fica. */
const withoutComments = (text: string) =>
  text.replace(/<!--[\s\S]*?-->|^\s*\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, '');

const manifest = (folder: string) => JSON.parse(read(`public/${folder}manifest.webmanifest`));

describe('what a person sees of the product', () => {
  it('stays on our own pages: no text, link or address names GitHub', () => {
    const found = files.filter((path) => /github/i.test(withoutComments(read(path))));
    expect(found.filter((path) => !ALLOWED.includes(path))).toEqual([]);
  });

  it('still tells a comment from an address', () => {
    expect(withoutComments("// github\n  /* github */\nconst a = 'https://github.com/x';")).toBe(
      "\n\nconst a = 'https://github.com/x';",
    );
  });

  it('has one name and one icon in every installable app', () => {
    const { icons } = manifest('');
    const manifests = files.filter((path) => path.endsWith('.webmanifest'));
    expect(manifests).toHaveLength(4);
    for (const path of manifests) {
      const app = JSON.parse(read(path));
      expect([app.name, app.short_name], path).toEqual(['UniOver', 'UniOver']);
      expect(app.icons, path).toEqual(icons);
    }
    const touch = (folder: string) =>
      readFileSync(resolve(process.cwd(), `public/${folder}apple-touch-icon.png`));
    for (const folder of ['pc/', 'tv/', 'treino/']) {
      expect(touch(folder).equals(touch('')), folder).toBe(true);
    }
    expect(read('src/index.html')).toMatch(
      /<meta name="apple-mobile-web-app-title" content="UniOver" \/>/,
    );
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '../fixtures';

// Teste do gravador de versões dos ícones (sem navegador): uma pasta public/ de mentira com dois apps.

interface AppIcons {
  iconVersion(buffer: Buffer): string;
  stampAppIcons(publicDir: string): string[];
  checkAppIcons(publicDir: string): string[];
}
type AuditAll = (options: { publicDir: string; snapshotFile: string }) => string[];

const scripts = join(__dirname, '..', '..', 'scripts');
let icons: AppIcons;
let auditAll: AuditAll;
test.beforeAll(async () => {
  icons = (await import(pathToFileURL(join(scripts, 'app-icons.mjs')).href)) as AppIcons;
  auditAll = (
    (await import(pathToFileURL(join(scripts, 'audit-manifests.mjs')).href)) as {
      auditAll: AuditAll;
    }
  ).auditAll;
});

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG só com cabeçalho; `extra` muda o conteúdo sem mudar a dimensão (outro desenho do mesmo tamanho). */
function png(size: number, extra = ''): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(13, 0);
  return Buffer.concat([
    SIGNATURE,
    length,
    Buffer.from('IHDR'),
    header,
    Buffer.alloc(4),
    Buffer.from(extra),
  ]);
}

function write(path: string, content: Buffer | string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const ICONS = [
  ['icon-192.png', 192, 'any'],
  ['icon-512.png', 512, 'any'],
  ['maskable-192.png', 192, 'maskable'],
  ['maskable-512.png', 512, 'maskable'],
  ['monochrome-512.png', 512, 'monochrome'],
] as const;

// Texto escrito à mão (não JSON.stringify): o gravador só pode trocar os `src`, o resto do arquivo fica igual.
function manifestText(id: string, prefix: string, name: string): string {
  const icons = ICONS.map(
    ([file, size, purpose]) =>
      `    { "src": "${prefix}/icons/${file}", "sizes": "${size}x${size}", "type": "image/png", "purpose": "${purpose}" }`,
  ).join(',\n');
  return (
    `{\n  "id": "${id}",\n  "name": "${name}",\n  "short_name": "${name}",\n  "description": "Descrição",\n` +
    `  "start_url": "${id}",\n  "scope": "/",\n  "display": "standalone",\n  "display_override": ["standalone"],\n` +
    `  "orientation": "any",\n  "lang": "pt-BR",\n  "dir": "ltr",\n  "background_color": "#F2F5F1",\n  "icons": [\n${icons}\n  ]\n}\n`
  );
}

function writeApp(publicDir: string, folder: string, name: string): void {
  const base = join(publicDir, folder);
  write(
    join(base, 'manifest.webmanifest'),
    manifestText(folder ? `/${folder}/` : '/', folder ? `/${folder}` : '', name),
  );
  write(join(base, 'apple-touch-icon.png'), png(180, folder));
  for (const [file, size] of ICONS) write(join(base, 'icons', file), png(size, folder));
}

interface Identity {
  manifest: string;
  appleTouchIcon: string;
  identity: string;
}

test.describe('versão dos ícones dos apps', () => {
  let root: string;
  let publicDir: string;
  let snapshotFile: string;
  test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'uniover-icons-'));
    publicDir = join(root, 'public');
    writeApp(publicDir, '', 'App');
    writeApp(publicDir, 'tv', 'App TV');
    snapshotFile = join(root, 'snapshot.json');
    write(
      snapshotFile,
      JSON.stringify({
        '/manifest.webmanifest': { id: '/', scope: '/' },
        '/tv/manifest.webmanifest': { id: '/tv/', scope: '/' },
      }),
    );
  });
  test.afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const read = (path: string) => readFileSync(join(publicDir, path), 'utf8');
  const identities = () => JSON.parse(read('app-identity.json')) as Record<string, Identity>;

  test('grava o hash do conteúdo em cada URL de ícone e só toca nos src', () => {
    const before = read('tv/manifest.webmanifest');
    expect(icons.stampAppIcons(publicDir).sort()).toEqual([
      'app-identity.json',
      'manifest.webmanifest',
      'tv/manifest.webmanifest',
    ]);
    const version = icons.iconVersion(png(192, 'tv'));
    expect(version).toMatch(/^[0-9a-f]{10}$/);
    const after = read('tv/manifest.webmanifest');
    expect(after).toContain(`"src": "/tv/icons/icon-192.png?v=${version}"`);
    // Fora os src, o texto é o mesmo (formatação preservada).
    expect(after.replace(/\?v=[0-9a-f]+/g, '')).toBe(before);
    expect(identities()['tv'].appleTouchIcon).toBe(
      `/tv/apple-touch-icon.png?v=${icons.iconVersion(png(180, 'tv'))}`,
    );
    expect(identities()['root'].manifest).toBe('/manifest.webmanifest');
    // Rodar de novo sem mudar nada não altera arquivo nenhum.
    expect(icons.stampAppIcons(publicDir)).toEqual([]);
    expect(icons.checkAppIcons(publicDir)).toEqual([]);
    expect(auditAll({ publicDir, snapshotFile })).toEqual([]);
  });

  test('a auditoria falha quando um ícone muda e a URL dele não', () => {
    icons.stampAppIcons(publicDir);
    write(join(publicDir, 'tv', 'icons', 'icon-512.png'), png(512, 'novo desenho'));
    const out = auditAll({ publicDir, snapshotFile }).join('\n');
    expect(out).toContain(
      '/tv/manifest.webmanifest: ícone /tv/icons/icon-512.png mudou e a URL não',
    );
    expect(out).toContain('/app-identity.json desatualizado');
    expect(icons.stampAppIcons(publicDir).sort()).toEqual([
      'app-identity.json',
      'tv/manifest.webmanifest',
    ]);
    expect(auditAll({ publicDir, snapshotFile })).toEqual([]);
  });

  test('a auditoria falha quando só o apple-touch-icon muda', () => {
    icons.stampAppIcons(publicDir);
    write(join(publicDir, 'apple-touch-icon.png'), png(180, 'novo'));
    expect(auditAll({ publicDir, snapshotFile }).join('\n')).toContain(
      '/app-identity.json desatualizado',
    );
  });

  test('a identidade muda com nome ou ícone, não com a descrição', () => {
    icons.stampAppIcons(publicDir);
    const first = identities()['tv'].identity;
    const path = join(publicDir, 'tv', 'manifest.webmanifest');
    write(path, read('tv/manifest.webmanifest').replace('Descrição', 'Outra descrição'));
    icons.stampAppIcons(publicDir);
    expect(identities()['tv'].identity).toBe(first);

    write(path, read('tv/manifest.webmanifest').replace('"name": "App TV"', '"name": "App TV 2"'));
    icons.stampAppIcons(publicDir);
    const renamed = identities()['tv'].identity;
    expect(renamed).not.toBe(first);

    write(join(publicDir, 'tv', 'icons', 'maskable-512.png'), png(512, 'outro'));
    icons.stampAppIcons(publicDir);
    expect(identities()['tv'].identity).not.toBe(renamed);
    expect(identities()['root'].identity).toMatch(/^[0-9a-f]{10}$/);
  });
});

test('os manifests e o app-identity.json do repositório estão em dia com os ícones', () => {
  const publicDir = join(__dirname, '..', '..', 'public');
  expect(icons.checkAppIcons(publicDir)).toEqual([]);
  const identity = JSON.parse(readFileSync(join(publicDir, 'app-identity.json'), 'utf8')) as Record<
    string,
    Identity
  >;
  expect(Object.keys(identity).sort()).toEqual(['pc', 'root', 'treino', 'tv']);
});

test('o app da raiz se instala como uniover e os módulos mantêm o próprio nome', () => {
  const publicDir = join(__dirname, '..', '..', 'public');
  const namesOf = (folder: string) => {
    const { id, name, short_name } = JSON.parse(
      readFileSync(join(publicDir, folder, 'manifest.webmanifest'), 'utf8'),
    ) as { id: string; name: string; short_name: string };
    return { id, name, short_name };
  };
  expect(namesOf('')).toEqual({ id: '/', name: 'uniover', short_name: 'uniover' });
  expect(namesOf('pc').name).toBe('UniOver PC');
  expect(namesOf('tv').name).toBe('UniOver TV');
  expect(namesOf('treino').name).toBe('UniOver Treino');
});

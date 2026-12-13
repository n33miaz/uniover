/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BRAND_MARK } from './brand-mark';

/** Todo arquivo que desenha a marca por extenso: os SVGs de desenho e o favicon que o navegador baixa. */
const MARK_FILES = [
  'design/icons/core.svg',
  'design/icons/core-maskable.svg',
  'design/icons/core-mono.svg',
  'design/icons/core-small.svg',
  'public/favicon.svg',
];

/** O desenho antigo, de duas ondas por lado: aposentado, não pode aparecer em lugar nenhum. */
const RETIRED_WAVES = [
  'M335.2 176.8A112 112 0 0 1 335.2 335.2',
  'M176.8 176.8A112 112 0 0 0 176.8 335.2',
  'M381.9 130.1A178 178 0 0 1 381.9 381.9',
  'M130.1 130.1A178 178 0 0 0 130.1 381.9',
];

const read = (file: string): string => readFileSync(resolve(process.cwd(), file), 'utf8');

describe('the official brand mark (one dot and one wave per side, in every file)', () => {
  for (const file of MARK_FILES) {
    it(`draws the official waves in ${file}`, () => {
      const text = read(file);
      expect(text).toContain(BRAND_MARK.rightWave);
      expect(text).toContain(BRAND_MARK.leftWave);
    });

    it(`no longer carries the retired four-wave symbol in ${file}`, () => {
      const text = read(file);
      for (const wave of RETIRED_WAVES) expect(text).not.toContain(wave);
    });
  }

  it('keeps the rounded corner of the badge the login screen shows', () => {
    expect(read('public/favicon.svg')).toContain(`rx="${BRAND_MARK.corner}"`);
    expect(read('src/app/core/auth/auth-layout.html')).toContain('[attr.rx]="mark.corner"');
  });

  it('generates the app icons from the same family of SVGs (the installer icon comes from icon-192)', () => {
    const script = read('scripts/build-icons.mjs');
    // O conjunto da raiz: os PNGs do manifest e do instalador saem de core.svg, core-maskable.svg e core-mono.svg.
    expect(script).toContain("{ svg: 'core', dir: '' }");
    expect(script).toContain('`${svg}-maskable.svg`');
    expect(script).toContain('`${svg}-mono.svg`');
    // E o favicon, da versão de tamanhos pequenos.
    expect(script).toContain("render('core-small.svg', 32");
  });
});

import { TestBed } from '@angular/core/testing';
import { QrCode } from './qr-code';
import { qrDrawing } from './qr-path';

describe('QrCode', () => {
  const link = 'https://uniover.exemplo.app/entrar/qr?codigo=AbC_123-xyz45678';

  async function setup(value = link) {
    const fixture = TestBed.createComponent(QrCode);
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('label', 'QR para entrar pelo celular');
    await fixture.whenStable();
    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg')!;
    return { fixture, svg };
  }

  const numbers = (el: Element, ...names: string[]) =>
    names.map((name) => Number(el.getAttribute(name)));

  it.each([
    ['short', 'a'],
    ['link', link],
  ])('keeps four white modules around the %s code on every side', async (_, value) => {
    const { svg } = await setup(value);
    const side = qrDrawing(value).size + 8;

    expect(svg.getAttribute('viewBox')).toBe(`-4 -4 ${side} ${side}`);
    const background = svg.querySelector('rect')!;
    expect(numbers(background, 'x', 'y', 'width', 'height')).toEqual([-4, -4, side, side]);
  });

  it('draws black modules over the white square, with fixed colors in any theme', async () => {
    const { svg } = await setup();
    const [background, modules] = Array.from(svg.children);

    expect(background.getAttribute('fill')).toBe('#ffffff');
    expect(modules.getAttribute('fill')).toBe('#000000');
    expect(modules.getAttribute('d')).toBe(qrDrawing(link).path);
  });

  it('is one image to a screen reader, named by the label', async () => {
    const { fixture, svg } = await setup();
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('QR para entrar pelo celular');

    fixture.componentRef.setInput('label', 'QR do autenticador');
    await fixture.whenStable();
    expect(svg.getAttribute('aria-label')).toBe('QR do autenticador');
  });

  it('redraws and resizes when the value changes', async () => {
    const { fixture, svg } = await setup('a');
    const before = svg.getAttribute('viewBox');

    fixture.componentRef.setInput('value', link);
    await fixture.whenStable();

    expect(svg.querySelector('path')?.getAttribute('d')).toBe(qrDrawing(link).path);
    expect(svg.getAttribute('viewBox')).not.toBe(before);
  });
});

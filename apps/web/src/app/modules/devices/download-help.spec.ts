import { TestBed } from '@angular/core/testing';
import { DownloadHelp } from './download-help';
import type { InstallerKind } from './installer-offer';
import type { BrowserName } from './windows-pc';

describe('DownloadHelp', () => {
  function render(browser: BrowserName, kind: InstallerKind = 'exe') {
    const fixture = TestBed.createComponent(DownloadHelp);
    fixture.componentRef.setInput('browser', browser);
    fixture.componentRef.setInput('kind', kind);
    fixture.componentRef.setInput(
      'file',
      kind === 'exe' ? 'UniOver-Instalador.exe' : 'conectar-uniover.cmd',
    );
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const texts = (el: HTMLElement, selector: string) =>
    Array.from(el.querySelectorAll(selector)).map((n) =>
      n.textContent?.replace(/\s+/g, ' ').trim(),
    );

  it('says the download started and which file to open', () => {
    const el = render('edge');
    expect(el.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'Download iniciado. Quando terminar, abra o arquivo UniOver-Instalador.exe.',
    );
  });

  it('shows the steps of the browser in use and then the Windows warning', () => {
    const el = render('edge');
    expect(texts(el, 'h2')).toEqual(['Se o Edge Avisar', 'Se o Windows Avisar']);
    expect(texts(el, 'ol.browser .text').join(' ')).toContain('Manter');
    expect(texts(el, 'ol.windows .text')).toEqual([
      'Se aparecer “O Windows protegeu o computador”, clique em Mais informações.',
      'Confira o nome do arquivo e clique em Executar assim mesmo.',
    ]);
    expect(texts(render('chrome'), 'h2')[0]).toBe('Se o Chrome Avisar');
    expect(texts(render('firefox'), 'h2')[0]).toBe('Se o Firefox Avisar');
  });

  it('adds the permission prompt only for the connector script', () => {
    expect(texts(render('chrome', 'cmd'), 'ol.windows .text').at(-1)).toBe(
      'No pedido de permissão do Windows, clique em Sim.',
    );
    expect(texts(render('chrome', 'exe'), 'ol.windows .text').join(' ')).not.toContain(
      'clique em Sim',
    );
  });

  it('shows the real Edge screens that match the file', () => {
    const images = (el: HTMLElement) =>
      Array.from(el.querySelectorAll<HTMLImageElement>('ol.browser img')).map((i) => [
        i.getAttribute('src'),
        i.getAttribute('width'),
        i.getAttribute('height'),
      ]);
    const exe = render('edge', 'exe');
    expect(images(exe)).toEqual([
      ['/conectar/ajuda/edge-exe-1.webp', '500', '306'],
      ['/conectar/ajuda/edge-exe-2.webp', '360', '526'],
    ]);
    expect(texts(exe, 'ol.browser .text')).toEqual([
      'Na lista de downloads, passe o mouse no arquivo, clique em ••• e depois em Manter.',
      'Clique na seta ao lado de Excluir e depois em Manter mesmo assim.',
    ]);
    const cmd = render('edge', 'cmd');
    expect(images(cmd)).toEqual([['/conectar/ajuda/edge-cmd-1.webp', '360', '146']]);
    expect(texts(cmd, 'ol.browser .text')).toEqual([
      'Na lista de downloads, clique em Manter, abaixo do nome do arquivo.',
    ]);
  });

  it('shows no picture where there is no real capture', () => {
    expect(render('chrome').querySelectorAll('img')).toHaveLength(0);
    expect(render('edge').querySelectorAll('ol.windows img')).toHaveLength(0);
  });

  it('keeps a plain text step, without pictures, for another browser', () => {
    const el = render('other');
    expect(texts(el, 'h2')[0]).toBe('Se o Navegador Avisar');
    expect(texts(el, 'ol.browser .text')).toEqual([
      'Se o navegador perguntar, escolha manter o arquivo.',
    ]);
    expect(el.querySelectorAll('ol.browser img')).toHaveLength(0);
  });
});

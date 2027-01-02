import { TestBed } from '@angular/core/testing';
import { DownloadHelp } from './download-help';
import type { InstallerKind } from './installer-offer';
import type { BrowserName } from './windows-pc';

describe('DownloadHelp', () => {
  function render(
    browser: BrowserName,
    kind: InstallerKind = 'exe',
    from: 'browser' | 'windows' = 'browser',
  ) {
    const fixture = TestBed.createComponent(DownloadHelp);
    fixture.componentRef.setInput('browser', browser);
    fixture.componentRef.setInput('kind', kind);
    fixture.componentRef.setInput('from', from);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  const texts = (el: HTMLElement, selector: string) =>
    Array.from(el.querySelectorAll(selector)).map((n) =>
      n.textContent?.replace(/\s+/g, ' ').trim(),
    );

  it('stays folded under a question about the warning of this step', () => {
    const el = render('edge');
    expect(el.querySelector('details')?.open).toBe(false);
    expect(texts(el, 'summary')).toEqual(['O Edge Avisou?']);
    expect(texts(render('chrome'), 'summary')).toEqual(['O Chrome Avisou?']);
    expect(texts(render('firefox'), 'summary')).toEqual(['O Firefox Avisou?']);
  });

  it('teaches only the Windows warning when asked for it', () => {
    const el = render('edge', 'exe', 'windows');
    expect(texts(el, 'summary')).toEqual(['O Windows Avisou?']);
    expect(texts(el, 'ol .text')).toEqual([
      'Se aparecer “O Windows protegeu o computador”, clique em Mais informações.',
      'Confira o nome do arquivo e clique em Executar assim mesmo.',
    ]);
    expect(el.querySelectorAll('img')).toHaveLength(0);
  });

  it('draws the Edge warning with the name of the file the page offers', () => {
    const exe = render('edge', 'exe');
    expect(exe.querySelectorAll('img')).toHaveLength(0);
    expect(texts(exe, 'ol .drawing .name')).toEqual(['uniover.exe', 'uniover.exe']);
    expect(texts(exe, 'ol .drawing .pick')).toEqual(['Manter', 'Manter mesmo assim']);
    expect(
      Array.from(exe.querySelectorAll('ol .drawing')).map((d) => d.getAttribute('aria-hidden')),
    ).toEqual(['true', 'true']);
    expect(texts(exe, 'ol .text')).toEqual([
      'Na lista de downloads, passe o mouse no arquivo, clique em ••• e depois em Manter.',
      'Clique na seta ao lado de Excluir e depois em Manter mesmo assim.',
    ]);
  });

  it('draws the Edge warning of the script with the name it is saved with', () => {
    const cmd = render('edge', 'cmd');
    expect(cmd.querySelectorAll('img')).toHaveLength(0);
    expect(texts(cmd, 'ol .drawing .name')).toEqual(['uniover.cmd']);
    expect(texts(cmd, 'ol .drawing .menu span')).toEqual(['Manter', 'Excluir']);
    expect(texts(cmd, 'ol .drawing .pick')).toEqual(['Manter']);
    expect(texts(cmd, 'ol .text')).toEqual([
      'Na lista de downloads, clique em Manter, abaixo do nome do arquivo.',
    ]);
  });

  it('draws nothing where the text is enough', () => {
    expect(render('chrome').querySelectorAll('.drawing')).toHaveLength(0);
  });

  it('keeps a plain text step, without pictures, for another browser', () => {
    const el = render('other');
    expect(texts(el, 'summary')).toEqual(['O Navegador Avisou?']);
    expect(texts(el, 'ol .text')).toEqual(['Se o navegador perguntar, escolha manter o arquivo.']);
    expect(el.querySelectorAll('ol img')).toHaveLength(0);
  });
});

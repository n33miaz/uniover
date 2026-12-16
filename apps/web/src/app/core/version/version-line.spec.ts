import { TestBed } from '@angular/core/testing';
import { version } from '../../../../package.json';
import { VersionLine } from './version-line';

describe('VersionLine', () => {
  afterEach(() => {
    document.querySelectorAll('meta[name="uniover-commit"]').forEach((meta) => meta.remove());
  });

  async function text(): Promise<string> {
    const fixture = TestBed.createComponent(VersionLine);
    await fixture.whenStable();
    return (fixture.nativeElement as HTMLElement).textContent!.trim();
  }

  it('shows only the version when the build carries no commit', async () => {
    expect(await text()).toBe(`Versão ${version}`);
  });

  it('shows the version and the commit stamped in the page', async () => {
    const meta = document.createElement('meta');
    meta.name = 'uniover-commit';
    meta.content = '63addf8';
    document.head.append(meta);
    expect(await text()).toBe(`Versão ${version} (63addf8)`);
  });
});

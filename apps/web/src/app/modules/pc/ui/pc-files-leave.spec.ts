import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, RouterOutlet, provideRouter } from '@angular/router';
import { PcFiles } from '../data/pc-files';
import { createFakePcFiles } from '../data/pc-files-test-kit';
import { PcFilesLeave } from './pc-files-leave';

@Component({ template: '<router-outlet />', imports: [RouterOutlet] })
class Shell {}
@Component({ template: '' })
class Page {}

const MOVING = { name: 'a', percent: 0, position: 1, total: 1, cut: false };

async function setup() {
  const files = createFakePcFiles();
  files.cancel.mockImplementation(() => files.progress.set(null));
  TestBed.configureTestingModule({
    providers: [
      { provide: PcFiles, useValue: files },
      provideRouter([
        {
          path: 'pc',
          children: [{ path: '', component: Shell, children: [{ path: '**', component: Page }] }],
        },
        { path: '**', component: Page },
      ]),
    ],
  });
  const fixture = TestBed.createComponent(Shell);
  const router = TestBed.inject(Router);
  await router.navigateByUrl('/pc/mouse');
  TestBed.inject(PcFilesLeave);
  files.progress.set(MOVING);
  await fixture.whenStable();
  return { files, router, fixture };
}
const sheets = () => [...document.querySelectorAll('app-pc-confirm-sheet')];
const press = async (label: string) => {
  await vi.waitFor(() => expect(sheets()).toHaveLength(1));
  const buttons = [...sheets()[0].querySelectorAll('button')];
  buttons.find((button) => button.textContent?.trim() === label)!.click();
};

describe('PcFilesLeave', () => {
  it('asks before leaving with a transfer on the way: staying keeps it, leaving stops it', async () => {
    const { files, router } = await setup();
    const staying = router.navigateByUrl('/inicio');
    await press('Cancelar');
    expect(await staying).toBe(false);
    expect(router.url).toBe('/pc/mouse');
    expect(files.cancel).not.toHaveBeenCalled();

    const leaving = router.navigateByUrl('/inicio');
    await press('Sair');
    expect(await leaving).toBe(true);
    expect(router.url).toBe('/inicio');
    expect(files.cancel).toHaveBeenCalledOnce();
    expect(sheets()).toEqual([]);
  });

  it('says nothing between the screens of the PC control', async () => {
    const { router } = await setup();
    expect(await router.navigateByUrl('/pc/energia')).toBe(true);
    expect(sheets()).toEqual([]);
  });

  it('says nothing once the transfer ended', async () => {
    const { files, router, fixture } = await setup();
    files.progress.set(null);
    await fixture.whenStable();
    expect(await router.navigateByUrl('/inicio')).toBe(true);
    expect(sheets()).toEqual([]);
  });
});

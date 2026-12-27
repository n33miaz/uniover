import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ShellBuild } from './shell-build';
import { ShellUpdateBanner } from './shell-update-banner';
import { ShellUpdate } from './shell-update.service';

const URL = 'https://example.com/app.apk';
const ADDRESS = 'uniover.onrender.com/instalar';

describe('ShellUpdateBanner as its sources change', () => {
  async function mount(told: number | null | undefined, address: string | null = URL) {
    const installed = signal(told);
    const notice = signal(address === null ? null : { url: address });
    TestBed.configureTestingModule({
      providers: [
        { provide: ShellUpdate, useValue: { notice } },
        {
          provide: ShellBuild,
          useValue: { installed, downloads: computed(() => typeof installed() === 'number') },
        },
      ],
    });
    const fixture = TestBed.createComponent(ShellUpdateBanner);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, installed, notice, el, link: () => el.querySelector('a') };
  }

  it('tells only that there is a new version until the app says what it can do', async () => {
    const { fixture, installed, el, link } = await mount(undefined);
    expect(el.textContent).toContain('Nova versão do app disponível');
    expect(el.textContent).not.toContain(ADDRESS);
    expect(link()).toBeNull();

    installed.set(null);
    await fixture.whenStable();
    expect(el.textContent).toContain(ADDRESS);
    expect(link()).toBeNull();
  });

  it('opens the download outside the app, without the address to type', async () => {
    const { el, link } = await mount(17);
    expect(link()?.getAttribute('href')).toBe(URL);
    expect(link()?.target).toBe('_blank');
    expect(link()?.textContent?.trim()).toBe('Baixar');
    expect(el.textContent).not.toContain(ADDRESS);
  });

  it('announces a late notice in a region already on the page and clears it when it ends', async () => {
    const { fixture, notice, el, link } = await mount(17, null);
    const region = el.querySelector('[role="status"]');
    expect(region).not.toBeNull();
    expect(region?.textContent?.trim()).toBe('');

    notice.set({ url: URL });
    await fixture.whenStable();
    expect(region?.contains(link())).toBe(true);

    notice.set(null);
    await fixture.whenStable();
    await vi.waitFor(() => expect(region?.textContent?.trim()).toBe(''));
    expect(el.querySelector('[role="status"]')).toBe(region);
  });
});

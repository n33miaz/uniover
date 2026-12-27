import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PhotoStore } from '../data/photos/photo-store';
import { BodyPhotoPanel } from './photo-panel';

describe('BodyPhotoPanel', () => {
  it('tells when a photo was not saved and drops the earlier success text', async () => {
    const shareFile = vi.fn().mockResolvedValueOnce('downloaded').mockResolvedValue('not-saved');
    const photo = { id: 'p1', takenOn: '2026-01-12' };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PhotoStore,
          useValue: {
            revision: () => 0,
            list: async () => [photo],
            usage: async () => ({ photoBytes: 0, usageBytes: null, quotaBytes: null }),
            thumbUrl: async () => 'data:image/jpeg;base64,/9j/',
            shareFile,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(BodyPhotoPanel);
    const el = fixture.nativeElement as HTMLElement;
    const more = () => el.querySelector<HTMLButtonElement>('.photo-more') ?? undefined;
    const save = () => {
      more()!.click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>('[aria-label^="Salvar foto"]')!.click();
    };
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(more()).toBeDefined();
    });

    save();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.textContent).toContain('Uma cópia da foto foi salva.');
    });
    save();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(el.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível salvar a foto',
      );
    });
    expect(el.textContent).not.toContain('Uma cópia da foto foi salva.');
  });
});

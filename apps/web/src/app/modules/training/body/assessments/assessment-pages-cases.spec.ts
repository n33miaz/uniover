import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { PhysicalAssessmentExport } from '../../data/physical-assessments/physical-assessment-export';
import { eventually, setupScreen } from '../../shell/screen-test-kit';
import { TRAINING_ROUTES } from '../../training.routes';

describe('physical assessment screens', () => {
  async function open(url: string) {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const harness = await kit.harness();
    await harness.navigateByUrl(url);
    return { harness, kit };
  }

  const MEASURE = { type: 'waist', reportedValue: 81, unit: 'cm', kind: 'measured' } as const;

  async function chooseExport(
    harness: Awaited<ReturnType<typeof open>>['harness'],
    json: unknown,
  ): Promise<HTMLElement> {
    const page = harness.routeNativeElement as HTMLElement;
    const file = new File([JSON.stringify(json)], 'avaliacao-sintetica.json', {
      type: 'application/json',
    });
    const input = page.querySelector<HTMLInputElement>('#assessment-file')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(page.querySelector('.status')).not.toBeNull(),
    );
    return page;
  }

  it('imports back an exported assessment with a 5 MB image', async () => {
    const { harness } = await open('/treino/corpo/avaliacoes/importar');
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const source = await repository.save({ assessedOn: '2026-03-04', measurements: [MEASURE] });
    const image = new Uint8Array(5 * 1024 * 1024);
    for (let index = 0; index < image.length; index++) image[index] = index * 31 + (index >> 8);
    image.set([0xff, 0xd8, 0xff]);
    const added = await repository.addDocument(
      source.id,
      new Blob([image], { type: 'image/jpeg' }),
      'relatorio.jpg',
    );
    expect(added.status).toBe('saved');
    const exported = await TestBed.inject(PhysicalAssessmentExport).build(source.id);

    const page = await chooseExport(harness, exported);

    expect(page.textContent).toContain('Prévia carregada');
    expect(page.textContent).not.toContain('ficou de fora');
    page.querySelector<HTMLInputElement>('#document-0')!.click();
    harness.detectChanges();
    page.querySelector<HTMLButtonElement>('button.primary')!.click();
    const copy = await vi.waitFor(
      async () => {
        const row = (await repository.list()).find((candidate) => candidate.id !== source.id);
        const documents = row ? await repository.documents(row.id) : [];
        expect(documents).toHaveLength(1);
        return documents[0];
      },
      { timeout: 5000 },
    );
    const saved = new Uint8Array((await repository.documentData(copy.id))!);
    expect(saved.length).toBe(image.length);
    expect(saved.every((byte, index) => byte === image[index])).toBe(true);
  });

  it('keeps the measures when one attached image has another format than its name', async () => {
    const { harness } = await open('/treino/corpo/avaliacoes/importar');
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

    const page = await chooseExport(harness, {
      exportType: 'physical-assessment',
      assessment: {
        assessedOn: '2026-03-04',
        measurements: [MEASURE],
        documents: [
          {
            name: 'outro-formato.jpg',
            mediaType: 'image/jpeg',
            dataBase64: btoa(String.fromCharCode(...png)),
          },
          { name: 'relatorio.jpg', mediaType: 'image/jpeg', dataBase64: '/9j/' },
        ],
      },
    });

    expect(page.textContent).toContain('Prévia carregada');
    expect(page.textContent).toContain('Uma imagem não pôde ser lida e ficou de fora.');
    expect(page.textContent).toContain('relatorio.jpg');
    expect(page.textContent).not.toContain('outro-formato.jpg');
    page
      .querySelector('#type-measurement-0')!
      .closest('.candidate')!
      .querySelector<HTMLInputElement>('.confirm-field input')!
      .click();
    harness.detectChanges();
    page.querySelector<HTMLButtonElement>('button.primary')!.click();
    await vi.waitFor(async () => {
      const rows = await repository.list();
      expect(rows).toHaveLength(1);
      expect(rows[0].measurements).toMatchObject([{ type: 'waist', reportedValue: '81' }]);
    });
  });

  it('leaves malformed image data out and saves nothing before confirmation', async () => {
    const { harness } = await open('/treino/corpo/avaliacoes/importar');
    const json = {
      app: 'uniover',
      module: 'training',
      exportType: 'physical-assessment',
      exportVersion: 1,
      assessment: {
        assessedOn: '2026-03-04',
        measurements: [],
        documents: [
          {
            name: 'imagem-sintetica.jpg',
            mediaType: 'image/jpeg',
            dataBase64: 'not-base64',
          },
        ],
      },
    };
    const file = new File([JSON.stringify(json)], 'avaliacao-sintetica.json', {
      type: 'application/json',
    });
    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#assessment-file')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await harness.fixture.whenStable();
    harness.detectChanges();

    const page = harness.routeNativeElement as HTMLElement;
    expect(page.textContent).toContain('Prévia carregada');
    expect(page.textContent).toContain('Uma imagem não pôde ser lida e ficou de fora.');
    expect(page.querySelector('#document-0')).toBeNull();
    expect(await TestBed.inject(PhysicalAssessmentRepository).list()).toHaveLength(0);
  });
});

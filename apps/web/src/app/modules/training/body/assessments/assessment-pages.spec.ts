import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { BrowserFileDownload } from '../../../../core/download/browser-file-download';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { PhysicalAssessmentExport } from '../../data/physical-assessments/physical-assessment-export';
import { BodyRepository } from '../../data/body/body-repository';
import { TRAINING_DB } from '../../data/training-db';
import { eventually, setupScreen } from '../../shell/screen-test-kit';
import { TrainingHeaderActions } from '../../shell/training-header-actions';
import { TRAINING_ROUTES } from '../../training.routes';
import { PhysicalAssessmentsPage } from './assessments.page';

describe('physical assessment screens', () => {
  async function open(url: string) {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const harness = await kit.harness();
    await harness.navigateByUrl(url);
    return { harness, kit };
  }

  it('shows the private history and keeps measurement provenance distinct', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const row = await repository.save({
      assessedOn: '2026-01-12',
      origin: 'Clínica sintética',
      professional: 'Profissional de teste',
      measurements: [
        {
          type: 'calf',
          reportedValue: '00',
          unit: 'cm',
          kind: 'measured',
          side: 'left',
          method: 'fita',
          source: 'relatório de teste',
        },
        {
          type: 'pollock-3-body-fat',
          reportedValue: 14.2,
          unit: '%',
          kind: 'calculated',
          method: 'Pollock 3',
        },
        { type: 'waist', reportedValue: 81, unit: 'cm', kind: 'reference' },
      ],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl('/treino/corpo/avaliacoes');
    const el = harness.routeNativeElement as HTMLElement;
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(el.textContent).toContain('Somente Neste Aparelho');
      expect(el.textContent).toContain('Clínica sintética');
    });
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}`);
    const detail = harness.routeNativeElement as HTMLElement;
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(detail.textContent).toContain('00 cm');
      expect(detail.textContent).toContain('Medido');
      expect(detail.textContent).toContain('Calculado pela origem');
      expect(detail.textContent).toContain('Referência sugerida');
      expect(detail.textContent).toContain('Pollock 3');
    });
  });

  it('says the history could not be read, never that it is empty, and reads it again on request', async () => {
    await setupScreen();
    const list = vi
      .spyOn(TestBed.inject(PhysicalAssessmentRepository), 'list')
      .mockRejectedValueOnce(new Error('database unavailable'));
    const fixture = TestBed.createComponent(PhysicalAssessmentsPage);
    const el = fixture.nativeElement as HTMLElement;
    await eventually(fixture, () =>
      expect(el.querySelector('[role="alert"]')?.textContent).toContain('Não foi possível ler'),
    );
    expect(el.textContent).not.toContain('Seu Histórico Começa Aqui');

    Array.from(el.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Tentar de Novo')!
      .click();
    await eventually(fixture, () => expect(el.textContent).toContain('Seu Histórico Começa Aqui'));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('previews an export and saves only individually confirmed fields', async () => {
    const { harness } = await open('/treino/corpo/avaliacoes/importar');
    const json = {
      app: 'uniover',
      module: 'training',
      exportType: 'physical-assessment',
      exportVersion: 1,
      assessment: {
        id: 'synthetic-source',
        assessedOn: '2026-03-04',
        origin: 'Origem sintética',
        professional: 'Profissional sintético',
        reportedAgeYears: 42,
        statedGoal: null,
        activityStatus: null,
        plannedFrequencyPerWeek: null,
        notes: null,
        measurements: [
          {
            type: 'chest',
            reportedValue: 101,
            unit: 'cm',
            kind: 'measured',
            method: 'fita',
            source: 'relatório sintético',
          },
          {
            type: 'calf',
            reportedValue: '00',
            unit: 'cm',
            kind: 'measured',
            side: 'right',
            method: 'fita',
          },
        ],
        documents: [
          {
            name: 'relatorio-sintetico.jpg',
            mediaType: 'image/jpeg',
            dataBase64: '/9j/',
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
    expect((harness.routeNativeElement as HTMLElement).textContent).toContain('Prévia carregada');
    const previewCount = (harness.routeNativeElement as HTMLElement)
      .querySelector('.preview-count')
      ?.textContent?.replace(/\s+/g, ' ')
      .trim();
    expect(previewCount).toContain('6 dados reconhecidos');
    expect(previewCount).toContain('5 para revisar');

    const measureCandidate = Array.from(
      harness.routeNativeElement!.querySelectorAll<HTMLElement>('.candidate'),
    ).find((candidate) => candidate.textContent?.includes('Resultado 1'));
    expect(measureCandidate).toBeDefined();
    const editType =
      harness.routeNativeElement!.querySelector<HTMLInputElement>('#type-measurement-0')!;
    editType.value = 'Tórax ajustado';
    editType.dispatchEvent(new Event('input'));
    const editValue =
      harness.routeNativeElement!.querySelector<HTMLInputElement>('#value-measurement-0')!;
    editValue.value = '102';
    editValue.dispatchEvent(new Event('input'));
    measureCandidate!.querySelector<HTMLInputElement>('.confirm-field input')!.click();
    expect((harness.routeNativeElement as HTMLElement).textContent).toContain(
      'Confirme as imagens',
    );
    const documentChoice =
      harness.routeNativeElement!.querySelector<HTMLInputElement>('#document-0')!;
    documentChoice.checked = true;
    documentChoice.dispatchEvent(new Event('change', { bubbles: true }));
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(
      harness.routeNativeElement!.querySelector<HTMLInputElement>('#document-0')!.checked,
    ).toBe(true);
    harness.routeNativeElement!.querySelector<HTMLButtonElement>('button.primary')!.click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    const rows = await TestBed.inject(PhysicalAssessmentRepository).list();
    expect(rows).toHaveLength(1);
    expect(rows[0].assessedOn).toBe('2026-03-04');
    expect(rows[0].origin).toBeNull();
    expect(rows[0].reportedAgeYears).toBeNull();
    expect(rows[0].measurements).toEqual([
      {
        type: 'Tórax ajustado',
        reportedValue: '102',
        unit: 'cm',
        kind: 'measured',
        side: null,
        method: 'fita',
        source: 'relatório sintético',
      },
    ]);
    const documents = await vi.waitFor(async () => {
      const saved = await TestBed.inject(PhysicalAssessmentRepository).documents(rows[0].id);
      expect(saved).toHaveLength(1);
      return saved;
    });
    expect(documents.map((document) => document.name)).toEqual(['relatorio-sintetico.jpg']);
  });

  it('tells when the export could not be saved, without the success message', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const row = await TestBed.inject(PhysicalAssessmentRepository).save({
      assessedOn: '2026-01-12',
      measurements: [{ type: 'waist', reportedValue: 81, unit: 'cm', kind: 'measured' }],
    });
    const save = vi.spyOn(TestBed.inject(BrowserFileDownload), 'save').mockImplementation(() => {
      throw new RangeError('too large');
    });
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}`);
    const detail = harness.routeNativeElement as HTMLElement;
    const view = { detectChanges: () => harness.detectChanges() };
    const action = () =>
      TestBed.inject(TrainingHeaderActions)
        .actions()
        .find((item) => item.label === 'Exportar Avaliação');
    await eventually(view, () => expect(action()).toBeDefined());

    action()!.run();

    await eventually(view, () => {
      expect(detail.querySelector('[role="alert"]')?.textContent).toContain(
        'Não foi possível salvar o arquivo',
      );
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(detail.textContent).not.toContain('foram exportados');
  });

  it('holds automatic reloads while an imported assessment is under review, until it is saved', async () => {
    const { harness } = await open('/treino/corpo/avaliacoes/importar');
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.needsConfirmation()).toBe(false);
    const json = {
      exportType: 'physical-assessment',
      assessment: { assessedOn: '2026-03-04', origin: 'Origem sintética', measurements: [] },
    };
    const file = new File([JSON.stringify(json)], 'avaliacao-sintetica.json', {
      type: 'application/json',
    });
    const input = harness.routeNativeElement!.querySelector<HTMLInputElement>('#assessment-file')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect((harness.routeNativeElement as HTMLElement).textContent).toContain('Prévia carregada');
    // The choices live only in memory (the file picker was already emptied): a reload would undo the review.
    expect(unsaved.needsConfirmation()).toBe(true);

    harness.routeNativeElement!.querySelector<HTMLButtonElement>('button.primary')!.click();
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(unsaved.needsConfirmation()).toBe(false),
    );
  });

  it('counts one measure in the singular in the list', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    await TestBed.inject(PhysicalAssessmentRepository).save({
      assessedOn: '2025-03-04',
      measurements: [{ type: 'waist', reportedValue: 86, unit: 'cm', kind: 'measured' }],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl('/treino/corpo/avaliacoes');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(
        (harness.routeNativeElement as HTMLElement).querySelector('.record .ui-row-sub')
          ?.textContent,
      ).toMatch(/· 1\smedida$/),
    );
  });

  it('transfers only explicitly selected supported fields, preserves provenance and date, and deduplicates re-imports', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const assessments = TestBed.inject(PhysicalAssessmentRepository);
    const row = await assessments.save({
      assessedOn: '2025-03-04',
      origin: 'Clínica sintética',
      professional: 'Profissional sintético',
      measurements: [
        {
          type: 'weight',
          reportedValue: 82.4,
          unit: 'kg',
          kind: 'measured',
          method: 'balança',
          source: 'relatório sintético',
        },
        { type: 'waist', reportedValue: 86, unit: 'cm', kind: 'measured', method: 'fita' },
        { type: 'calf', reportedValue: 39, unit: 'cm', kind: 'measured', side: 'right' },
        { type: 'body-fat', reportedValue: '00', unit: '%', kind: 'measured' },
      ],
    });
    await assessments.addDocument(
      row.id,
      new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
      'imagem-sintetica.jpg',
    );

    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}`);
    const page = harness.routeNativeElement as HTMLElement;
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(page.textContent).toContain('Medidas e Resultados');
    });
    const transferButton = Array.from(page.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Levar Medidas ao Corpo'),
    )!;
    transferButton.click();
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(page.textContent).toContain('Escolher Medidas para o Corpo');
      // Peso, cintura e a panturrilha direita (a medida com lado agora tem campo próprio no Corpo).
      expect(page.querySelectorAll('.transfer-option')).toHaveLength(3);
    });

    const choices = Array.from(page.querySelectorAll<HTMLInputElement>('.transfer-option input'));
    expect(choices).toHaveLength(3);
    expect(choices.every((choice) => !choice.checked)).toBe(true);
    choices[0].click();
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(page.textContent).toContain('Anotação que será registrada no Corpo');
    });
    expect(choices[0].checked).toBe(true);
    page.querySelector<HTMLButtonElement>('.transfer-actions .primary')!.click();
    await harness.fixture.whenStable();
    harness.detectChanges();

    const body = TestBed.inject(BodyRepository);
    await vi.waitFor(async () => expect(await body.entries()).toHaveLength(1));
    const entries = await body.entries();
    expect(entries[0]).toMatchObject({
      measuredOn: '2025-03-04',
      weightKg: 82.4,
      waistCm: null,
    });
    expect(entries[0].note).toContain('balança');
    expect(entries[0].note).not.toContain('Clínica sintética');
    expect(entries[0].note).not.toContain('relatório sintético');
    expect(entries[0].note).toContain('[assessment:');
    expect(await TestBed.inject(TRAINING_DB).photos.count()).toBe(0);
    expect(await assessments.documents(row.id)).toHaveLength(1);
    expect(await kit.db.outbox.count()).toBe(1);
    expect(await kit.db.outbox.toArray()).toMatchObject([
      { method: 'PUT', url: expect.stringContaining('/training/body/entries/') },
    ]);

    await assessments.save({
      assessedOn: row.assessedOn,
      origin: row.origin,
      professional: row.professional,
      measurements: row.measurements,
    });
    const reimport = (await assessments.list()).find((candidate) => candidate.id !== row.id)!;
    await harness.navigateByUrl('/treino/corpo/avaliacoes');
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${reimport.id}`);
    const reimportPage = harness.routeNativeElement as HTMLElement;
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(reimportPage.textContent).toContain('Medidas e Resultados');
    });
    Array.from(reimportPage.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Levar Medidas ao Corpo'))!
      .click();
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(reimportPage.textContent).toContain('Este campo já foi registrado');
    });
    const reimportChoices = Array.from(
      reimportPage.querySelectorAll<HTMLInputElement>('.transfer-option input'),
    );
    expect(reimportChoices.filter((choice) => choice.disabled)).toHaveLength(1);
    const remaining = reimportChoices.find((choice) => !choice.disabled)!;
    remaining.click();
    await eventually({ detectChanges: () => harness.detectChanges() }, () => {
      expect(reimportPage.textContent).toContain('Anotação que será registrada no Corpo');
    });
    reimportPage.querySelector<HTMLButtonElement>('.transfer-actions .primary')!.click();
    await vi.waitFor(async () => expect(await body.entries()).toHaveLength(2));
    const allEntries = await body.entries();
    expect(allEntries.map((entry) => [entry.weightKg, entry.waistCm])).toContainEqual([82.4, null]);
    expect(allEntries.map((entry) => [entry.weightKg, entry.waistCm])).toContainEqual([null, 86]);
    expect(await kit.db.outbox.count()).toBe(2);
    expect(await TestBed.inject(TRAINING_DB).photos.count()).toBe(0);
  });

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

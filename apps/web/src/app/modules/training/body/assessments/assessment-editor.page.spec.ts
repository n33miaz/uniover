import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { UnsavedWork } from '../../../../core/pwa/unsaved-work';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { eventually, setupScreen } from '../../shell/screen-test-kit';
import { TRAINING_ROUTES } from '../../training.routes';

describe('PhysicalAssessmentEditorPage', () => {
  async function open(url: string) {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const harness = await kit.harness();
    await harness.navigateByUrl(url);
    const el = harness.routeNativeElement as HTMLElement;
    return { harness, el };
  }

  const saveButton = (el: HTMLElement) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === 'Salvar Avaliação',
    )!;

  function type(el: HTMLElement, selector: string, value: string) {
    const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('keeps Save in the fixed bar, off until something changes', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    expect(el.querySelector('.ui-action-bar')?.contains(saveButton(el))).toBe(true);
    expect(el.querySelector('form')?.classList.contains('ui-has-action-bar')).toBe(true);
    expect(saveButton(el).disabled).toBe(true);

    type(el, '#origin', 'Clínica sintética');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);

    // Voltar ao que estava desfaz a mudança.
    type(el, '#origin', '');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(true);
  });

  it('turns Save off when the date is cleared', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    type(el, '#origin', 'Clínica sintética');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);

    type(el, '#assessedOn', '');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(true);
  });

  it('counts a measurement row and a staged file as changes', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    const add = Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((node) =>
      node.textContent?.includes('Adicionar Medida'),
    )!;
    add.click();
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);
  });

  it('stages only images whose first bytes match their type', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    const view = { detectChanges: () => harness.detectChanges() };
    await eventually(view, () => expect(saveButton(el)).toBeDefined());
    const choose = (file: File) => {
      const input = el.querySelector<HTMLInputElement>('#documents')!;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new Event('change'));
    };

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    choose(new File([png], 'relatorio.jpg', { type: 'image/jpeg' }));
    await eventually(view, () =>
      expect(el.textContent).toContain('Esse formato de imagem não é aceito.'),
    );
    expect(saveButton(el).disabled).toBe(true);

    choose(new File([png], 'relatorio.png', { type: 'image/png' }));
    await eventually(view, () => expect(el.textContent).toContain('Imagens selecionadas.'));
    expect(saveButton(el).disabled).toBe(false);
  });

  it('is no longer unsaved work once saved, before navigating, even if the navigation then fails', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(saveButton(el)).toBeDefined(),
    );
    const unsaved = TestBed.inject(UnsavedWork);
    type(el, '#origin', 'Clínica sintética');
    harness.detectChanges();
    expect(unsaved.needsConfirmation()).toBe(true);

    let dirtyWhileNavigating: boolean | undefined;
    vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockImplementation(async () => {
      dirtyWhileNavigating = unsaved.needsConfirmation();
      // O pedaço de código da ficha sumiu com a versão nova: a navegação não acontece.
      return false;
    });
    saveButton(el).click();
    await vi.waitFor(() => expect(dirtyWhileNavigating).toBeDefined(), { timeout: 3000 });

    expect(dirtyWhileNavigating).toBe(false);
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('opens an existing assessment with Save off, and on after an edit', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const row = await TestBed.inject(PhysicalAssessmentRepository).save({
      assessedOn: '2026-01-12',
      origin: 'Clínica sintética',
      measurements: [],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}/editar`);
    const el = harness.routeNativeElement as HTMLElement;
    await eventually({ detectChanges: () => harness.detectChanges() }, () =>
      expect(el.querySelector<HTMLInputElement>('#origin')?.value).toBe('Clínica sintética'),
    );
    expect(saveButton(el).disabled).toBe(true);

    type(el, '#notes', 'Observação nova');
    harness.detectChanges();
    expect(saveButton(el).disabled).toBe(false);
  });

  it('shows and accepts the measure by its name, and keeps the stored code', async () => {
    const kit = await setupScreen([
      { path: 'treino', data: { title: 'Treino' }, children: TRAINING_ROUTES },
    ]);
    const repository = TestBed.inject(PhysicalAssessmentRepository);
    const row = await repository.save({
      assessedOn: '2026-01-12',
      measurements: [
        { type: 'calf', reportedValue: '39', unit: 'cm', kind: 'measured' },
        { type: 'wrist', reportedValue: '17', unit: 'cm', kind: 'measured' },
      ],
    });
    const harness = await kit.harness();
    await harness.navigateByUrl(`/treino/corpo/avaliacoes/${row.id}/editar`);
    const el = harness.routeNativeElement as HTMLElement;
    const view = { detectChanges: () => harness.detectChanges() };
    const value = (selector: string) => el.querySelector<HTMLInputElement>(selector)?.value;
    await eventually(view, () => expect(value('#type-0')).toBe('Panturrilha'));
    expect(value('#type-1')).toBe('wrist');
    expect(saveButton(el).disabled).toBe(true);
    expect(el.querySelector('#measure-types option')?.getAttribute('value')).toBe('Peso');

    type(el, '#type-0', ' antebraço ');
    harness.detectChanges();
    saveButton(el).click();

    await vi.waitFor(async () =>
      expect((await repository.get(row.id))?.measurements?.map((measure) => measure.type)).toEqual([
        'forearm',
        'wrist',
      ]),
    );
  });

  it('moves to the new row when a measure is added', async () => {
    const { harness, el } = await open('/treino/corpo/avaliacoes/nova');
    document.body.append(harness.fixture.nativeElement);
    Array.from(el.querySelectorAll<HTMLButtonElement>('button'))
      .find((node) => node.textContent?.includes('Adicionar Medida'))!
      .click();
    await harness.fixture.whenStable();
    expect(document.activeElement?.id).toBe('type-0');
  });
});

import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { vi } from 'vitest';
import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import { PhysicalAssessmentRepository } from '../../data/physical-assessments/physical-assessment-repository';
import { PhysicalAssessmentsPage } from './assessments.page';

describe('PhysicalAssessmentsPage', () => {
  const list = vi.fn<() => Promise<LocalPhysicalAssessment[]>>();

  beforeEach(() => {
    list.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'avaliacoes', component: PhysicalAssessmentsPage }]),
        { provide: PhysicalAssessmentRepository, useValue: { list } },
      ],
    });
  });

  async function open() {
    const harness = await RouterTestingHarness.create('/avaliacoes');
    const el = harness.routeNativeElement as HTMLElement;
    const settle = async () => {
      await harness.fixture.whenStable();
      harness.detectChanges();
    };
    return { el, settle };
  }

  function assessment(
    id: string,
    assessedOn: string,
    extra: Partial<LocalPhysicalAssessment> = {},
  ): LocalPhysicalAssessment {
    return { id, assessedOn, createdAt: 0, updatedAt: 0, ...extra };
  }

  const waist = { type: 'waist', reportedValue: 81, unit: 'cm', kind: 'measured' } as const;

  const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim();

  it('shows the skeleton while the history is being read', async () => {
    let resolve!: (rows: LocalPhysicalAssessment[]) => void;
    list.mockReturnValue(new Promise((done) => (resolve = done)));
    const { el, settle } = await open();

    expect(el.querySelector('app-assessments-list-skeleton')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('.empty')).toBeNull();
    expect(el.querySelector('.record')).toBeNull();

    resolve([]);
    await settle();

    expect(el.querySelector('app-assessments-list-skeleton')).toBeNull();
  });

  it('reports a failed read and loads again when retried', async () => {
    list
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValueOnce([assessment('a', '2026-01-12')]);
    const { el, settle } = await open();
    await settle();

    expect(text(el.querySelector('[role="alert"] p'))).toBe(
      'Não foi possível ler as avaliações deste aparelho.',
    );
    expect(el.querySelector('.empty')).toBeNull();
    expect(el.querySelector('app-assessments-list-skeleton')).toBeNull();

    el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await settle();

    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelectorAll('.record')).toHaveLength(1);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('shows the empty state and the actions when there are no assessments', async () => {
    list.mockResolvedValue([]);
    const { el, settle } = await open();
    await settle();

    expect(text(el.querySelector('.empty h3'))).toBe('Seu Histórico Começa Aqui');
    expect(el.querySelector('.record')).toBeNull();
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('a.primary')?.getAttribute('href')).toBe('/avaliacoes/nova');
    expect(el.querySelector('a.secondary')?.getAttribute('href')).toBe('/avaliacoes/importar');
  });

  it('lists the assessments in reverse repository order with title, source, count and link', async () => {
    list.mockResolvedValue([
      assessment('unknown', '2025-03-04'),
      assessment('professional', '2025-08-09', {
        origin: '',
        professional: 'Profissional de teste',
        measurements: [waist],
      }),
      assessment('origin', '2026-01-12', {
        origin: 'Clínica sintética',
        professional: 'Outro profissional',
        measurements: [waist, waist],
      }),
    ]);
    const { el, settle } = await open();
    await settle();

    const rows = Array.from(el.querySelectorAll('.record'), (row) => ({
      title: text(row.querySelector('.ui-row-title')),
      sub: text(row.querySelector('.ui-row-sub')),
      href: row.getAttribute('href'),
    }));

    expect(rows).toEqual([
      {
        title: '12 de janeiro de 2026',
        sub: 'Clínica sintética · 2 medidas',
        href: '/avaliacoes/origin',
      },
      {
        title: '09 de agosto de 2025',
        sub: 'Profissional de teste · 1 medida',
        href: '/avaliacoes/professional',
      },
      {
        title: '04 de março de 2025',
        sub: 'Origem não informada · 0 medidas',
        href: '/avaliacoes/unknown',
      },
    ]);
    expect(el.querySelector('section.ui-group')?.getAttribute('aria-label')).toBe(
      'Histórico de avaliações',
    );
    expect(el.querySelector('.empty')).toBeNull();
  });
});

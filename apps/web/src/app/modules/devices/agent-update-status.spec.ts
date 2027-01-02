import { TestBed } from '@angular/core/testing';
import { AgentUpdateStatus } from './agent-update-status';
import type { DeviceAgent } from './devices-api';

type Update = NonNullable<DeviceAgent['update']>;

const AT = '2026-10-24T13:40:00Z';
const WHEN = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' }).format(
  new Date(AT),
);
/** An update that told nothing besides its state. */
const BARE: Update = {
  state: 'current',
  installedSha: null,
  installedAt: null,
  latestSha: null,
  checkedAt: null,
  nextCheckAt: null,
  reason: null,
  blockedSha: null,
  previousSha: null,
  rolledBack: false,
};

describe('AgentUpdateStatus edge cases', () => {
  function render(update: Partial<Update> | null, agentVersion: string | null = '0.1.0') {
    const fixture = TestBed.createComponent(AgentUpdateStatus);
    fixture.componentRef.setInput('agent', {
      agentVersion,
      update: update && { ...BARE, ...update },
    } as DeviceAgent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const text = (selector: string) => el.querySelector(selector)?.textContent?.trim() ?? null;
    const tones = () =>
      ['ok', 'warn', 'bad'].filter((tone) =>
        el.querySelector('.update-state')?.classList.contains(tone),
      );
    return { el, text, tones };
  }

  it('shows nothing for an empty version that told nothing', () => {
    expect(render(null, '').el.querySelector('.update')).toBeNull();
  });

  it('shows nothing for a state it does not know', () => {
    const { el } = render({ state: 'paused' as Update['state'], checkedAt: AT });
    expect(el.querySelector('.update')).toBeNull();
  });

  it('shows only the state when nothing else was told', () => {
    const { el, text } = render({});
    expect(text('.update-state')).toBe('Atualizado');
    expect(el.querySelectorAll('.meta')).toHaveLength(0);
  });

  it('says a pending update without a next check', () => {
    expect(render({ state: 'pending' }).text('.update-state')).toBe('Atualização pronta');
  });

  it('says why a ready update did not enter yet, and only then', () => {
    const reason = 'a versão nova espera o intervalo; entra sozinha a partir de 24/10 15:40';
    expect(render({ state: 'pending', reason }).text('.update-reason')).toBe(
      'A versão nova espera o intervalo; entra sozinha a partir de 24/10 15:40',
    );
    expect(render({ state: 'pending' }).text('.update-reason')).toBeNull();
    expect(render({ state: 'current', reason }).text('.update-reason')).toBeNull();
  });

  it('says a failure without a reason or a time', () => {
    const { text, tones } = render({ state: 'failed' });
    expect(text('.update-state')).toBe('Falhou: sem detalhe');
    expect(tones()).toEqual(['bad']);
    expect(text('.update-check')).toBeNull();
  });

  it('warns about a return to the previous version', () => {
    const { text, tones } = render({ state: 'rolled_back', checkedAt: AT, rolledBack: true });
    expect(text('.update-state')).toBe('Voltou para a versão anterior');
    expect(tones()).toEqual(['warn']);
    expect(text('.update-check')).toBe(`Voltou à versão anterior em ${WHEN}`);
    expect(text('.update-rollback')).toBe('Houve volta à versão anterior.');
  });

  it.each([
    ['blocked', `Última checagem: ${WHEN}, versão bloqueada`, ['bad']],
    ['pending', `Última checagem: ${WHEN}, há versão nova`, ['warn']],
    ['unchecked', `Última checagem: ${WHEN}`, []],
  ] as const)('tells the last check of the state %s', (state, check, tone) => {
    const { text, tones } = render({ state, checkedAt: AT });
    expect(text('.update-check')).toBe(check);
    expect(tones()).toEqual(tone);
  });

  it('says it was installed when the time is unknown', () => {
    expect(render({ installedSha: 'aaa' }).text('.update-installed')).toBe('Instalada');
  });

  it('ignores an installation time without an installed version', () => {
    expect(render({ installedAt: AT }).text('.update-installed')).toBeNull();
  });

  it('offers a newer version even when the installed one is unknown', () => {
    expect(render({ latestSha: 'bbb' }).text('.update-newest')).toBe(
      'Há uma versão nova disponível',
    );
  });
});

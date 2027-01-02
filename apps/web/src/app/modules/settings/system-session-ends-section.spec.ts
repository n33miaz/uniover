import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import type { SessionEnds } from './session-ends';
import { SystemApi } from './system-api';
import { SystemSessionEndsSection } from './system-session-ends-section';

const IPHONE = { browser: 'safari', platform: 'iphone', installed: 'yes', count: 3 };
const READ: SessionEnds = {
  retentionDays: 90,
  windows: [
    {
      days: 7,
      total: 4,
      reasons: [
        { reason: 'no-proof', count: 3, top: IPHONE },
        { reason: 'expired', count: 1, top: { ...IPHONE, count: 1 } },
      ],
      noCookie: 1200,
      signOuts: 2,
      repeated: 5,
    },
    {
      days: 30,
      total: 10,
      reasons: [{ reason: 'expired', count: 10, top: { ...IPHONE, count: 10 } }],
      noCookie: 3000,
      signOuts: 8,
      repeated: 6,
    },
  ],
};

describe('SystemSessionEndsSection', () => {
  const system = { sessionEnds: vi.fn() };

  beforeEach(() => {
    localStorage.clear();
    system.sessionEnds.mockReset().mockResolvedValue(READ);
    TestBed.configureTestingModule({ providers: [{ provide: SystemApi, useValue: system }] });
  });

  afterEach(() => localStorage.clear());

  async function render(role: 'owner' | 'guest' = 'owner') {
    const session = TestBed.inject(SessionState);
    session.setToken('t', 600);
    session.setUser({ id: '1', email: 'a@b.c', displayName: 'Conta', role });
    const fixture = TestBed.createComponent(SystemSessionEndsSection);
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const press = async (name: string) => {
      Array.from(page.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === name)!
        .click();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const rows = () =>
      Array.from(page.querySelectorAll('ol li')).map((row) =>
        row.textContent!.replace(/\s+/g, ' ').trim(),
      );
    return { page, press, rows };
  }

  it('ranks the reasons of the last 7 days, each with its part and the most common device', async () => {
    const { rows } = await render();
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toContain('O aparelho não provou que era ele');
    expect(rows()[0]).toContain('iPhone · Safari · app instalado');
    expect(rows()[0]).toContain('no-proof');
    expect(rows()[0]).toContain('3 (75%)');
    expect(rows()[1]).toContain('1 (25%)');
  });

  it('shows visitors, sign-outs and repeats apart, never in the ranking', async () => {
    const { page, rows } = await render();
    const apart = page.querySelector('dl')!.textContent!.replace(/\s+/g, ' ');
    expect(apart).toContain('1.200');
    expect(apart).toContain('inclui quem nunca entrou');
    expect(apart).toMatch(/Saídas pedidas pela pessoa\s*2/);
    expect(rows().join()).not.toContain('1.200');
  });

  it('changes to 30 days without asking the server again', async () => {
    const { page, press, rows } = await render();
    await press('30 Dias');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain('10 (100%)');
    expect(page.querySelector('[aria-pressed="true"]')?.textContent?.trim()).toBe('30 Dias');
    expect(system.sessionEnds).toHaveBeenCalledTimes(1);
  });

  it('says so when nothing ended in the period, and keeps what is apart', async () => {
    system.sessionEnds.mockResolvedValue({
      ...READ,
      windows: [{ ...READ.windows[0], total: 0, reasons: [] }, READ.windows[1]],
    });
    const { page } = await render();
    expect(page.querySelector('ol')).toBeNull();
    expect(page.textContent).toContain('Nenhum motivo contado nos últimos 7 dias.');
    expect(page.querySelector('dl')).not.toBeNull();
  });

  it('offers to try again after a failure', async () => {
    system.sessionEnds.mockRejectedValueOnce(new Error('rede'));
    const { page, press, rows } = await render();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain(
      'Não foi possível carregar os motivos agora.',
    );
    await press('Tentar de Novo');
    expect(rows()).toHaveLength(2);
  });

  it('reads it again from the refresh button', async () => {
    const { press } = await render();
    await press('Atualizar');
    expect(system.sessionEnds).toHaveBeenCalledTimes(2);
  });

  it('asks for nothing when the account is not the administrator', async () => {
    await render('guest');
    expect(system.sessionEnds).not.toHaveBeenCalled();
  });
});

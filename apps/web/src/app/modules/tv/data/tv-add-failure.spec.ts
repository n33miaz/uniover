import { HttpErrorResponse } from '@angular/common/http';
import { AddFailure, addFailureText, addScanText, createFailureOf } from './tv-add-failure';

const refusal = (status: number, body: Record<string, unknown> = {}) =>
  createFailureOf(new HttpErrorResponse({ status, error: body }));

describe('tv-add-failure', () => {
  describe('createFailureOf', () => {
    it('recognizes a passkey that was not confirmed, by type or by code', () => {
      expect(refusal(403, { type: 'https://uniover.dev/problems/step-up-required' })).toBe(
        'stepup',
      );
      expect(refusal(403, { code: 'step_up_required' })).toBe('stepup');
    });

    it('recognizes a PC that already has a TV', () => {
      expect(refusal(409)).toBe('taken');
    });

    it('treats anything else as a plain failure', () => {
      expect(refusal(403, { type: 'https://uniover.dev/problems/forbidden' })).toBe('failed');
      expect(refusal(500)).toBe('failed');
      expect(refusal(0)).toBe('failed');
      expect(createFailureOf(new Error('boom'))).toBe('failed');
      expect(createFailureOf(undefined)).toBe('failed');
    });
  });

  describe('addFailureText', () => {
    const texts: Readonly<Record<AddFailure, readonly [title: string, how: string]>> = {
      taken: ['Não deu para conectar', 'Este PC já controla uma TV.'],
      unreachable: ['A TV não respondeu', 'Veja se ela está ligada e no mesmo Wi-Fi.'],
      standby: ['A TV está desligada', 'Ligue a TV e tente de novo.'],
      unsupported: ['O PC precisa de atualização', 'Atualize o UniOver nele e tente de novo.'],
      code: ['O código não serviu', 'Ele pode ter vencido. Peça outro.'],
      wait: ['Espere um pouco', 'Tente de novo em alguns segundos.'],
      stepup: ['Nada foi conectado', 'A passkey não foi confirmada.'],
      timeout: ['A TV demorou para responder', 'Veja se ela está ligada e no mesmo Wi-Fi.'],
      offline: ['O PC não respondeu', 'Veja se ele está ligado e com internet.'],
      gone: ['A TV sumiu da rede', 'Ligue a TV e procure de novo.'],
      switch: ['O PC não trocou de TV', 'Veja se o PC e a TV estão ligados.'],
      permission: ['Sua conta não conecta TVs', 'Peça a quem cuida da casa.'],
      failed: ['Não deu para conectar', 'Tente de novo.'],
    };

    it.each(Object.entries(texts) as [AddFailure, (typeof texts)[AddFailure]][])(
      'says in a title and one sentence what to do on %s',
      (why, [title, how]) => {
        expect(addFailureText(why)).toEqual({ title, how });
      },
    );
  });

  it.each([
    ['offline', false, 'O PC não respondeu'],
    ['timeout', false, 'O PC não respondeu'],
    ['unsupported', false, 'O PC precisa de atualização'],
    ['busy', false, 'O PC já está procurando'],
    ['failed', false, 'A procura falhou'],
    ['timeout', true, 'A procura falhou'],
  ] as const)('says why a search ended: %s, by the phone %s', (status, byPhone, title) => {
    const text = addScanText(status, byPhone);
    expect(text.title).toBe(title);
    if (byPhone) expect(text.how).not.toContain('PC');
  });
});

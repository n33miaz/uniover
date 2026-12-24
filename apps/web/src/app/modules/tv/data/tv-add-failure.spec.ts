import { HttpErrorResponse } from '@angular/common/http';
import { AddFailure, addFailureText, addPermissionText, createFailureOf } from './tv-add-failure';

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
    const texts: Readonly<Record<AddFailure, string>> = {
      taken: 'Este PC já tem uma TV. Escolha outro PC.',
      unreachable: 'A TV não respondeu ao PC. Confira se ela está ligada e na mesma rede.',
      unsupported: 'O conector deste PC é antigo. Atualize-o e tente de novo.',
      code: 'O código não serviu ou venceu. Peça outro.',
      wait: 'Espere alguns segundos e tente de novo.',
      stepup: 'A passkey não foi confirmada. Nada foi conectado.',
      timeout:
        'A TV não respondeu a tempo. Confira se a TV e o PC estão ligados e na mesma rede, e tente de novo.',
      offline: 'O PC ficou sem conexão. Confira se ele está ligado e tente de novo.',
      gone: 'A TV não apareceu mais na rede do PC. Ligue a TV e procure de novo.',
      switch:
        'O PC não confirmou a troca de TV. Confira se o PC e a TV estão ligados e tente de novo.',
      permission:
        'Sua conta não pode controlar a TV, e esta TV precisa disso para aceitar o UniOver. Peça a quem administra o app para liberar o controle.',
      failed: 'Não deu para conectar agora. Tente de novo.',
    };

    const cases = Object.entries(texts) as [AddFailure, string][];

    it.each(cases)('says what to do on %s', (why, text) => {
      expect(addFailureText(why)).toBe(text);
    });

    it('uses the same permission text before and after the attempt', () => {
      expect(addFailureText('permission')).toBe(addPermissionText());
    });
  });
});

import {
  TAIL,
  calls,
  failure,
  finish,
  sentTexts,
  sync,
  type,
  useLiveTextSync,
  wait,
} from './live-text-test-kit';

describe('LiveTextSync', () => {
  useLiveTextSync();

  describe('first change goes right away, then the tail gathers the rest', () => {
    it('sends the first change of a burst at once, with no pause', () => {
      type('b');
      expect(sentTexts()).toEqual(['b']);
      expect(sync.status()).toBe('sending');
    });

    it('sends the first change at once even after a long idle time', async () => {
      type('b');
      await finish();
      await wait(60_000);
      type('ba');
      expect(sentTexts()).toEqual(['b', 'ba']);
    });

    it('gathers what is typed during the tail into one send with the newest text', async () => {
      type('b');
      await finish();
      await wait(10);
      type('ba');
      await wait(30);
      type('bat');
      await wait(30);
      type('batm');
      // Ainda dentro da cauda (100 ms desde o início do primeiro envio): nada novo.
      expect(sentTexts()).toEqual(['b']);
      await wait(TAIL);
      expect(sentTexts()).toEqual(['b', 'batm']);
    });

    it('never starts two sends closer than the tail', async () => {
      type('a');
      await finish();
      type('ab');
      await wait(TAIL - 1);
      expect(sentTexts()).toEqual(['a']);
      await wait(1);
      expect(sentTexts()).toEqual(['a', 'ab']);
    });

    it('does not push the tail back while typing goes on', async () => {
      type('a');
      await finish();
      // Uma letra a cada 40 ms: a cauda é um relógio só, não uma pausa que se renova.
      for (const text of ['ab', 'abc', 'abcd']) {
        await wait(30);
        type(text);
      }
      await wait(TAIL);
      expect(sentTexts()).toEqual(['a', 'abcd']);
    });
  });

  describe('one request in flight', () => {
    it('has only one request in flight and sends just the latest text afterwards', async () => {
      type('a');
      expect(sentTexts()).toEqual(['a']);

      // Muda três vezes enquanto o primeiro ainda não voltou: nenhum envio novo.
      type('ab');
      await wait(TAIL);
      type('abc');
      await wait(TAIL);
      type('abcd');
      await wait(TAIL * 5);
      expect(sentTexts()).toEqual(['a']);

      await finish();
      // Só o valor mais recente vai, sem passar por 'ab' nem 'abc', e já (a cauda passou durante o envio).
      expect(sentTexts()).toEqual(['a', 'abcd']);
      expect(sync.status()).toBe('sending');
      await finish();
      expect(sync.status()).toBe('sent');
      expect(calls).toHaveLength(2);
    });

    it('waits for the rest of the tail when the answer comes back fast', async () => {
      type('a');
      type('ab');
      await wait(20);
      await finish();
      expect(sentTexts()).toEqual(['a']);
      await wait(TAIL - 21);
      expect(sentTexts()).toEqual(['a']);
      await wait(1);
      expect(sentTexts()).toEqual(['a', 'ab']);
    });

    it('does not resend what the TV already has', async () => {
      type('batman');
      await finish();
      // Dentro da cauda: o campo vai e volta para o que a TV já tem, então nada sai.
      type('batmanx');
      type('batman');
      await wait(TAIL * 3);
      expect(sentTexts()).toEqual(['batman']);
    });

    it('accepts exactly 200 characters, counting an emoji as one', () => {
      type('😀'.repeat(200));
      expect(calls).toHaveLength(1);
    });
  });

  describe('batching while a send is slow (one follow-up carries what was typed meanwhile)', () => {
    const WORD = 'matrix reloaded';

    it('sends the first letter in the same instant, then one batch with everything typed meanwhile', async () => {
      const started = Date.now();
      type(WORD[0]);
      // Dentro dos 150 ms de meta: o primeiro caractere sai na mesma hora, sem esperar pausa.
      expect(calls[0].at - started).toBe(0);
      // O resto é digitado a 40 ms por letra enquanto a TV (ADB lento) ainda trabalha na primeira.
      for (let end = 2; end <= WORD.length; end++) {
        await wait(40);
        type(WORD.slice(0, end));
      }
      expect(sentTexts()).toEqual([WORD[0]]);
      await wait(1_000);
      await finish();
      // Um envio só para o lote inteiro, com o texto completo mais recente.
      expect(sentTexts()).toEqual([WORD[0], WORD]);
    });

    it('never sends a text that is not what the field held, so nothing is lost or reordered', async () => {
      const typed: string[] = [];
      let field = '';
      const press = (char: string) => {
        field = char === '\b' ? field.slice(0, -1) : field + char;
        typed.push(field);
        type(field);
      };
      press('o');
      await wait(30);
      for (const char of 'la mundo') {
        press(char);
        await wait(35);
      }
      press('\b');
      press('\b');
      press('o');
      await wait(2_000);
      await finish();
      await wait(2_000);
      await finish();
      // Cada texto enviado existiu de verdade no campo, e a ordem é a de digitação.
      let at = -1;
      for (const sent of sentTexts()) {
        const index = typed.indexOf(sent, at + 1);
        expect(index).toBeGreaterThan(at);
        at = index;
      }
      expect(sentTexts().at(-1)).toBe(field);
    });

    it('resends the full latest text after a failed batch, so the agent only diffs what is missing', async () => {
      type('c');
      await finish();
      await wait(TAIL);
      type('caf');
      await wait(TAIL);
      await finish(failure('command-failed'));
      // A próxima mudança leva o texto inteiro, nunca só o pedaço novo.
      type('café');
      await wait(TAIL);
      expect(sentTexts()).toEqual(['c', 'caf', 'café']);
    });
  });
});

import {
  CODE_MAX,
  ROUTE_MAX,
  codeWithPlace,
  errorName,
  errorPlace,
  normalizeApiPath,
  normalizeRoute,
  placeFrom,
  safeCode,
  safeTrace,
  safeVersion,
} from './telemetry-sanitize';

describe('normalizeRoute', () => {
  it('drops query string and fragment', () => {
    expect(normalizeRoute('/tv?token=abc&q=senha#topo')).toBe('/tv');
    expect(normalizeRoute('/treino/sessao#x')).toBe('/treino/sessao');
  });

  it('gives back a model of the allowed list: where the model has a parameter the value becomes :id', () => {
    expect(normalizeRoute('/treino/rotinas/0192f1e4-7a3b-7c11-8f2e-5d6a7b8c9d0e')).toBe(
      '/treino/rotinas/:id',
    );
    expect(normalizeRoute('/treino/corpo/avaliacoes/abc/editar')).toBe(
      '/treino/corpo/avaliacoes/:id/editar',
    );
    expect(normalizeRoute('/ajustes/tv/sala/historico')).toBe('/ajustes/tv/:id/historico');
  });

  it('never decides by the shape of the text: a short safe-looking word where the model has no parameter is unknown', () => {
    // Apelido, data, texto digitado: curtos e de letras seguras, mas nenhum modelo tem parâmetro ali.
    expect(normalizeRoute('/tv/minha-senha')).toBe('/tv/:x');
    expect(normalizeRoute('/treino/sessao/2026-11-10')).toBe('/treino/sessao/:x');
    expect(normalizeRoute('/treino/apelido-do-joao')).toBe('/treino/:x');
  });

  it('a parameter slot also swallows free text as :id, never the text itself', () => {
    expect(normalizeRoute('/treino/rotinas/minha-rotina-secreta')).toBe('/treino/rotinas/:id');
  });

  it('an unknown segment becomes the fixed marker and the rest of the path is dropped', () => {
    expect(normalizeRoute('/segredo/outro/mais')).toBe('/:x');
    expect(normalizeRoute('/treino/rotinas/abc/oculto/mais')).toBe('/treino/rotinas/:id/:x');
  });

  it('keeps only the path of an absolute address', () => {
    expect(normalizeRoute('https://uniover.onrender.com/treino/progresso?x=1')).toBe(
      '/treino/progresso',
    );
  });

  it('gives / for empty or unreadable input and respects the length cap', () => {
    expect(normalizeRoute(null)).toBe('/');
    expect(normalizeRoute('')).toBe('/');
    expect(normalizeRoute('/')).toBe('/');
    expect(normalizeRoute('/' + 'a'.repeat(500)).length).toBeLessThanOrEqual(ROUTE_MAX);
  });

  it('gives / for undefined input', () => {
    expect(normalizeRoute(undefined)).toBe('/');
  });

  it('collapses repeated slashes', () => {
    expect(normalizeRoute('///tv///')).toBe('/tv');
  });

  it('strips the origin when the scheme is uppercase', () => {
    expect(normalizeRoute('HTTPS://uniover.onrender.com/tv')).toBe('/tv');
  });
});

describe('normalizeApiPath', () => {
  it('maps an API call to its model, with the id slots as :id', () => {
    expect(
      normalizeApiPath('/api/v1/tv/shortcuts/0192f1e4-7a3b-7c11-8f2e-5d6a7b8c9d0e/launch?x=1'),
    ).toBe('/api/v1/tv/shortcuts/:id/launch');
    expect(normalizeApiPath('/api/v1/training/sessions/abc/sets/def')).toBe(
      '/api/v1/training/sessions/:id/sets/:id',
    );
    expect(normalizeApiPath('/api/v1/pc/click')).toBe('/api/v1/pc/click');
  });

  it('a path the contract does not know becomes :x, and never carries the text', () => {
    expect(normalizeApiPath('/api/v1/pc/text/minha-senha')).toBe('/api/v1/pc/text/:x');
    expect(normalizeApiPath('/api/v2/qualquer')).toBe('/api/:x');
  });
});

describe('safe values', () => {
  it('accepts short codes and refuses anything else', () => {
    expect(safeCode('TypeError')).toBe('TypeError');
    expect(safeCode('http_503')).toBe('http_503');
    expect(safeCode('rate-limited')).toBe('rate-limited');
    expect(safeCode('has space')).toBeNull();
    expect(safeCode('a'.repeat(49))).toBeNull();
    expect(safeCode('<script>')).toBeNull();
    expect(safeCode(42)).toBeNull();
    expect(safeCode(undefined)).toBeNull();
  });

  it('accepts a trace id with the shape of an identifier only', () => {
    expect(safeTrace('4bf92f3577b34da6a3ce929d0e0e4736')).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(safeTrace('curto')).toBeNull();
    expect(safeTrace('com espaço no meio do rastro')).toBeNull();
    expect(safeTrace(null)).toBeNull();
  });

  it('accepts a version only', () => {
    expect(safeVersion('0.54.0')).toBe('0.54.0');
    expect(safeVersion('1.0.0-rc.1')).toBe('1.0.0-rc.1');
    expect(safeVersion('não é versão')).toBeNull();
  });

  it('accepts a code of 48 characters and refuses 49', () => {
    expect(safeCode('a'.repeat(48))).toBe('a'.repeat(48));
    expect(safeCode('a'.repeat(49))).toBeNull();
  });

  it('refuses a code that starts with punctuation', () => {
    expect(safeCode('-err')).toBeNull();
    expect(safeCode('_err')).toBeNull();
    expect(safeCode('.err')).toBeNull();
  });

  it('accepts a trace id of 8 to 64 characters only', () => {
    expect(safeTrace('a'.repeat(7))).toBeNull();
    expect(safeTrace('a'.repeat(8))).toBe('a'.repeat(8));
    expect(safeTrace('a'.repeat(64))).toBe('a'.repeat(64));
    expect(safeTrace('a'.repeat(65))).toBeNull();
  });

  it('accepts a version of 40 characters and refuses 41', () => {
    expect(safeVersion('1'.repeat(40))).toBe('1'.repeat(40));
    expect(safeVersion('1'.repeat(41))).toBeNull();
  });

  it('refuses a version that starts with punctuation or is not a string', () => {
    expect(safeVersion('.1.0')).toBeNull();
    expect(safeVersion('-1.0')).toBeNull();
    expect(safeVersion(null)).toBeNull();
    expect(safeVersion(123)).toBeNull();
  });

  it('takes only the class name of an error, never the message', () => {
    expect(errorName(new TypeError('a senha 1234 do usuário'))).toBe('TypeError');
    expect(errorName('texto solto com dado')).toBe('unknown');
    expect(errorName(null)).toBe('unknown');
    class Estranho extends Error {
      constructor() {
        super('x');
        this.name = 'nome com espaço e dado';
      }
    }
    expect(errorName(new Estranho())).toBe('Error');
  });
});

describe('the place of an error', () => {
  const ORIGIN = 'https://app.exemplo';
  const PLACE = 'chunk-AB12CD34.js:1:20345';

  function thrown(stack: string | undefined, message = 'falhou', name = 'TypeError'): Error {
    const error = new Error(message);
    error.name = name;
    Object.defineProperty(error, 'stack', { value: stack, configurable: true });
    return error;
  }
  const placeOf = (stack: string | undefined, message?: string) =>
    errorPlace(thrown(stack, message), ORIGIN);

  it.each([
    [
      'Chromium',
      `TypeError: falhou\n    at t.abrir (${ORIGIN}/${PLACE})\n    at ${ORIGIN}/main-ZZ99YY88.js:2:7`,
    ],
    ['Chromium, no function name', `TypeError: falhou\n    at ${ORIGIN}/${PLACE}`],
    ['Chromium, async', `TypeError: falhou\n    at async t.abrir (${ORIGIN}/${PLACE})`],
    ['Firefox', `abrir@${ORIGIN}/${PLACE}\n@${ORIGIN}/main-ZZ99YY88.js:2:7\n`],
    ['Firefox, nested function', `abrir/<@${ORIGIN}/${PLACE}\n`],
    ['WebKit', `abrir@${ORIGIN}/${PLACE}\nglobal code@${ORIGIN}/main-ZZ99YY88.js:2:7`],
    ['WebKit, no function name', `${ORIGIN}/${PLACE}\n${ORIGIN}/main-ZZ99YY88.js:2:7`],
  ])('reads the first frame of %s', (_browser, stack) => {
    expect(placeOf(stack)).toBe(PLACE);
  });

  it('skips the frames that belong to the browser itself', () => {
    expect(
      placeOf(
        `SyntaxError: falhou\n    at JSON.parse (<anonymous>)\n    at ler (${ORIGIN}/${PLACE})`,
      ),
    ).toBe(PLACE);
    expect(placeOf(`parse@[native code]\nler@${ORIGIN}/${PLACE}`)).toBe(PLACE);
  });

  it('gives no place when the first file is from another origin or from an extension', () => {
    const own = `\n    at ler (${ORIGIN}/${PLACE})`;
    expect(
      placeOf(`TypeError: falhou\n    at x (https://outro.exemplo/a.js:1:2)${own}`),
    ).toBeNull();
    expect(
      placeOf(`TypeError: falhou\n    at x (chrome-extension://abc/a.js:1:2)${own}`),
    ).toBeNull();
    expect(placeOf(`x@moz-extension://abc/a.js:1:2\nler@${ORIGIN}/${PLACE}`)).toBeNull();
    expect(placeOf(`x@safari-web-extension://abc/a.js:1:2\nler@${ORIGIN}/${PLACE}`)).toBeNull();
    expect(placeOf(`x@blob:${ORIGIN}/a.js:1:2`)).toBeNull();
  });

  it('never takes a page address nor the message for a file', () => {
    expect(placeOf(`x@${ORIGIN}/convite/codigo-secreto:1:2`)).toBeNull();
    expect(placeOf(`x@${ORIGIN}/convite/codigo-secreto.js:1:2`)).toBeNull();
    const message = `oi\n    at x (${ORIGIN}/segredo.js:1:2)`;
    expect(placeOf(`TypeError: ${message}\n    at ler (${ORIGIN}/${PLACE})`, message)).toBe(PLACE);
    expect(placeOf(`TypeError: ${message}`, message)).toBeNull();
    // Uma mensagem que também aparece no endereço não esconde a primeira linha.
    const stack = `x@${ORIGIN}/${PLACE}\ny@${ORIGIN}/main-ZZ99YY88.js:2:7`;
    expect(placeOf(stack, 'chunk')).toBe(PLACE);
  });

  it('gives no place without a readable stack', () => {
    expect(placeOf(undefined)).toBeNull();
    expect(placeOf('')).toBeNull();
    expect(placeOf('qualquer coisa')).toBeNull();
    expect(errorPlace('texto', ORIGIN)).toBeNull();
    expect(errorPlace(null, ORIGIN)).toBeNull();
    expect(errorPlace(thrown(`x@${ORIGIN}/${PLACE}`), undefined)).toBeNull();
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'stack', {
      get: () => {
        throw new Error('sem acesso');
      },
    });
    expect(errorPlace(hostile, ORIGIN)).toBeNull();
  });

  it('uses the place the browser gave when it reported the error without the thrown value', () => {
    const cause = new ErrorEvent('error', {
      filename: `${ORIGIN}/chunk-AB12CD34.js`,
      lineno: 1,
      colno: 20345,
    });
    const wrapped = new Error('sem valor', { cause });
    wrapped.stack = `Error: sem valor\n    at ouvinte (${ORIGIN}/main-ZZ99YY88.js:2:7)`;
    expect(errorPlace(wrapped, ORIGIN)).toBe(PLACE);
  });

  it('drops the query of the file and refuses a position that is not a number', () => {
    expect(placeFrom(`${ORIGIN}/main.js?t=segredo`, 3, 4, ORIGIN)).toBe('main.js:3:4');
    expect(placeFrom(`${ORIGIN}/main.js`, 0, 0, ORIGIN)).toBeNull();
    expect(placeFrom(`${ORIGIN}/main.js`, 'x', 1, ORIGIN)).toBeNull();
    expect(placeFrom('não é endereço', 1, 1, ORIGIN)).toBeNull();
    expect(placeFrom(null, 1, 1, ORIGIN)).toBeNull();
    expect(placeFrom('', 1, 1, ORIGIN)).toBeNull();
  });

  it('cuts the start of a long file name so that name and position fit in the code', () => {
    const code = codeWithPlace('TypeError', `${'pedaco-'.repeat(10)}AB12CD34.js:12:34567`);
    expect(code).toHaveLength(CODE_MAX);
    expect(code).toMatch(/^TypeError:.*-AB12CD34\.js:12:34567$/);
    expect(safeCode(code)).toBe(code);
  });

  it('sends only the name when there is no place or no room for one', () => {
    expect(codeWithPlace('TypeError', null)).toBe('TypeError');
    const long = 'E'.repeat(40);
    expect(codeWithPlace(long, PLACE)).toBe(long);
  });
});

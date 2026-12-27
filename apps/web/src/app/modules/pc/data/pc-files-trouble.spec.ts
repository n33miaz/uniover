import { HttpErrorResponse } from '@angular/common/http';
import { FilesChannelClosed } from '../../../core/direct/files-channel';
import { BadFilesFrame } from '../../../core/direct/files-frames';
import { FilesCut, FilesRefused } from '../../../core/direct/files-transfer';
import { channelTrouble, fileSize, folderTroubleOf, troubleOf } from './pc-files-trouble';

const http = (status: number, kind: string, extra: object = {}) =>
  new HttpErrorResponse({ status, error: { type: `/problems/${kind}`, ...extra } });

describe('troubleOf', () => {
  it.each<[string, unknown, string]>([
    ['a cut', new FilesCut(), 'again'],
    ['a broken protocol', new BadFilesFrame('order'), 'again'],
    ['another transfer on the PC', new FilesRefused('busy'), 'again'],
    ['no network', new HttpErrorResponse({ status: 0 }), 'again'],
    ['a silent PC', http(504, 'agent-timeout'), 'again'],
    ['too many requests', http(429, 'rate-limited'), 'again'],
    ['a file that changed on the PC', new FilesRefused('changed'), 'restart'],
    ['files off on the PC', new FilesRefused('unsupported'), 'person'],
    ['a name the API refuses', http(400, 'validation'), 'file'],
    ['a code this app does not know', new FilesRefused('later'), 'file'],
    ['a file the phone lost', new DOMException('', 'NotReadableError'), 'file'],
  ])('%s', (_, error, kind) => {
    expect(troubleOf(error).kind).toBe(kind);
  });

  it('a refused offer says what the API said, not that the PC is far', () => {
    const pending = new FilesChannelClosed('device-pending', http(403, 'pc-device-pending'));
    expect(troubleOf(pending).text).toBe('Aceite no PC para continuar.');
    const unavailable = new FilesChannelClosed('offer-failed', http(409, 'pc-direct-unavailable'));
    expect(troubleOf(unavailable).text).toContain('mesma rede do PC');
  });

  it.each(['no_space', 'too_big', 'name', 'cloud', 'missing', 'corrupt', 'denied'])(
    'never shows the code of the PC: %s',
    (reason) => {
      expect(troubleOf(new FilesRefused(reason)).text).not.toContain(reason);
    },
  );
});

describe('channelTrouble', () => {
  it.each([
    ['device-denied', 'closed', 'Alguém respondeu Não no PC.'],
    ['forbidden', 'closed', ''],
    ['device-unknown', 'again', 'ainda está se preparando'],
  ] as const)('%s', (cause, kind, text) => {
    const trouble = channelTrouble(cause);
    expect(trouble.kind).toBe(kind);
    expect(trouble.text).toContain(text);
  });
});

describe('folderTroubleOf', () => {
  const refused = (reason: string) => http(409, 'pc-files-refused', { reason });

  it.each<[string, unknown, string, string | null]>([
    ['a failure that is not from the API', new Error('broken'), 'person', null],
    ['another transfer on the PC', refused('busy'), 'again', 'busy'],
    ['files off on the PC', refused('unsupported'), 'person', 'unsupported'],
    ['a name the API refuses', http(400, 'validation'), 'refused', 'name'],
    ['files turned off', http(403, 'pc-files-disabled'), 'closed', null],
    ['an answer the PC did not complete', http(502, 'agent-error'), 'person', null],
  ])('%s', (_, error, kind, reason) => {
    expect(folderTroubleOf(error)).toMatchObject({ kind, reason });
  });

  it.each([
    ['changed', 'O arquivo está mudando no PC. Feche-o e tente de novo.'],
    ['later', 'O PC não concluiu o pedido.'],
  ])('a refusal for %s is told in one line', (reason, text) => {
    expect(folderTroubleOf(refused(reason))).toEqual({ kind: 'refused', reason, text });
  });

  it('does not blame the connection when the PC could not finish', () => {
    expect(folderTroubleOf(http(502, 'agent-error')).text).toBe('O PC não concluiu o pedido.');
  });
});

describe('fileSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1.023 B'],
    [1024, '1 KB'],
    [3.4 * 1024 ** 2, '3,4 MB'],
    [200 * 1024 ** 2, '200 MB'],
    [1.5 * 1024 ** 3, '1,5 GB'],
  ])('%d is %s', (bytes, text) => {
    expect(fileSize(bytes)).toBe(text);
  });
});

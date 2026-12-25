import { HttpErrorResponse } from '@angular/common/http';
import { FilesChannelClosed } from '../../../core/direct/files-channel';
import { BadFilesFrame } from '../../../core/direct/files-frames';
import { FilesCut, FilesRefused } from '../../../core/direct/files-transfer';
import { fileSize, troubleOf } from './pc-files-trouble';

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

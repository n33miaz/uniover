/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseViewerMessage } from './screen-viewer';

describe('parseViewerMessage', () => {
  it('reads the monitor list sent first by the PC', () => {
    const text =
      '{"k":"s.mon","monitors":[{"id":1,"width":1920,"height":1080,"primary":true},' +
      '{"id":2,"width":1280,"height":1024,"primary":false}]}';
    expect(parseViewerMessage(text)).toEqual({
      k: 's.mon',
      monitors: [
        { id: 1, width: 1920, height: 1080, primary: true },
        { id: 2, width: 1280, height: 1024, primary: false },
      ],
      layout: null,
    });
  });

  it('reads monitor origins (x and y) when present, including negative coordinates', () => {
    const text =
      '{"k":"s.mon","monitors":[' +
      '{"id":1,"width":1920,"height":1080,"primary":true,"x":0,"y":0},' +
      '{"id":2,"width":1280,"height":1024,"primary":false,"x":-1280,"y":-200}' +
      ']}';
    expect(parseViewerMessage(text)).toEqual({
      k: 's.mon',
      monitors: [
        { id: 1, width: 1920, height: 1080, primary: true, x: 0, y: 0 },
        { id: 2, width: 1280, height: 1024, primary: false, x: -1280, y: -200 },
      ],
      layout: null,
    });
  });

  it('accepts left and top as fallback for x and y in monitor origins', () => {
    const text =
      '{"k":"s.mon","monitors":[' +
      '{"id":1,"width":1920,"height":1080,"primary":true,"left":1920,"top":0}' +
      ']}';
    expect(parseViewerMessage(text)).toEqual({
      k: 's.mon',
      monitors: [{ id: 1, width: 1920, height: 1080, primary: true, x: 1920, y: 0 }],
      layout: null,
    });
  });

  it('rejects invalid left or top even when x or y are present', () => {
    for (const monitor of [
      '{"id":1,"width":1920,"height":1080,"primary":true,"x":0,"left":100001}',
      '{"id":1,"width":1920,"height":1080,"primary":true,"y":0,"top":1.5}',
    ]) {
      expect(() => parseViewerMessage(`{"k":"s.mon","monitors":[${monitor}]}`)).toThrow();
    }
  });

  it('reads the layout print the tap sends back, and an older PC without it', () => {
    const monitors = '[{"id":0,"width":1920,"height":1080,"primary":true}]';
    expect(parseViewerMessage(`{"k":"s.mon","monitors":${monitors},"layout":4294967295}`)).toEqual({
      k: 's.mon',
      monitors: [{ id: 0, width: 1920, height: 1080, primary: true }],
      layout: 4294967295,
    });
    expect(parseViewerMessage(`{"k":"s.mon","monitors":${monitors},"layout":null}`)).toMatchObject({
      layout: null,
    });
    for (const bad of ['-1', '4294967296', '1.5', '"7"']) {
      expect(() =>
        parseViewerMessage(`{"k":"s.mon","monitors":${monitors},"layout":${bad}}`),
      ).toThrow();
    }
  });

  it('reads cursor, same and state messages', () => {
    expect(parseViewerMessage('{"k":"s.cur","x":10,"y":20}')).toEqual({
      k: 's.cur',
      cursor: { x: 10, y: 20 },
    });
    expect(parseViewerMessage('{"k":"s.same","crc":4294967295}')).toEqual({
      k: 's.same',
      crc: 4294967295,
    });
    expect(parseViewerMessage('{"k":"s.state","state":"locked"}')).toEqual({
      k: 's.state',
      state: 'locked',
    });
    expect(parseViewerMessage('{"k":"s.state","state":"stopped"}')).toEqual({
      k: 's.state',
      state: 'stopped',
    });
  });

  it.each([
    '{"k":"s.same","crc":1,"extra":1}',
    '{"k":"s.cur","x":1,"y":2,"extra":1}',
    '{"k":"s.state","state":"ok","extra":1}',
    '{"k":"s.stat","bytes":1,"cpu":null,"privateMB":1,"extra":1}',
  ])('rejects unknown keys: %s', (text) => {
    expect(() => parseViewerMessage(text)).toThrow();
  });

  it('reads s.stat, with a null cpu too', () => {
    expect(parseViewerMessage('{"k":"s.stat","bytes":65536,"cpu":12.5,"privateMB":42}')).toEqual({
      k: 's.stat',
      bytes: 65536,
      cpu: 12.5,
      privateMB: 42,
    });
    expect(parseViewerMessage('{"k":"s.stat","bytes":0,"cpu":null,"privateMB":0}')).toMatchObject({
      cpu: null,
    });
  });

  it.each([
    '{"k":"s.stat","bytes":1.5,"cpu":1,"privateMB":1}',
    '{"k":"s.stat","bytes":1,"cpu":-1,"privateMB":1}',
    '{"k":"s.stat","bytes":1,"cpu":"a","privateMB":1}',
    '{"k":"s.stat","bytes":1,"cpu":1,"privateMB":-1}',
    '{"k":"s.stat","bytes":1,"cpu":1}',
  ])('rejects invalid s.stat %s', (text) => {
    expect(() => parseViewerMessage(text)).toThrow();
  });

  it.each(['null', '"a"', 'true', '[]'])(
    'rejects left or top of invalid type even when x and y are present: %s',
    (bad) => {
      const base = '"id":1,"width":10,"height":10,"primary":true';
      for (const monitor of [`{${base},"x":0,"left":${bad}}`, `{${base},"y":0,"top":${bad}}`]) {
        expect(() => parseViewerMessage(`{"k":"s.mon","monitors":[${monitor}]}`)).toThrow();
      }
    },
  );

  describe('contract examples', () => {
    const root = resolve(process.cwd(), '../../contracts/agent/screen/examples');
    // `s.get` goes from the app to the PC: the viewer never parses it.
    const names = (dir: string) =>
      readdirSync(resolve(root, dir))
        .filter((name) => name.endsWith('.json') && !/\.get\.|-get-/.test(name))
        .sort();
    const read = (dir: string, name: string) => readFileSync(resolve(root, dir, name), 'utf8');

    it('finds the examples', () => {
      expect(names('valid').length).toBeGreaterThanOrEqual(5);
      expect(names('invalid').length).toBeGreaterThanOrEqual(8);
    });

    it.each(names('valid'))('accepts valid/%s', (name) => {
      expect(() => parseViewerMessage(read('valid', name))).not.toThrow();
    });

    it.each(names('invalid'))('rejects invalid/%s', (name) => {
      expect(() => parseViewerMessage(read('invalid', name))).toThrow();
    });
  });

  it.each([
    '{"k":"s.mon"}',
    '{"k":"s.mon","width":1920,"height":1080}',
    '{"k":"s.mon","monitors":[]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":0,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":"a","primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":"a","width":10,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true},{"id":1,"width":10,"height":10,"primary":false}]}',
    '{"k":"s.mon","monitors":[null]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true}],"extra":1}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"extra":1}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"x":null}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"top":null}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true}],"layout":[]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true}],"layout":false}',
    '{"k":"s.mon","monitors":[{"id":-1,"width":10,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":2147483648,"width":10,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"x":"a"}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"y":1.5}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"x":100001}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"left":"b"}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"top":1.5}]}',
    '{"k":"s.cur","x":"a","y":2}',
    '{"k":"s.cur","x":1}',
    '{"k":"s.state","state":"x"}',
    '{"k":"s.same"}',
    '{"k":"s.same","crc":-1}',
    '{"k":"s.same","crc":4294967296}',
    '{"k":"outra"}',
    'null',
  ])('rejects %s', (text) => {
    expect(() => parseViewerMessage(text)).toThrow();
  });
});

import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import {
  LivrePhoneStore,
  base64ToBlob,
  blobToBase64,
  phoneLivreFailure,
  phoneNotice,
} from './livre-phone';
import { LocalFailure } from './livre-store-types';
import { DEFAULT_LIVRE_CONFIG } from './livre-types';

describe('LivrePhoneStore', () => {
  let store: LivrePhoneStore;

  const signIn = (id: string) =>
    TestBed.inject(SessionState).setUser({ id, email: `${id}@example.com`, displayName: id });

  beforeEach(() => {
    localStorage.clear();
    signIn('1');
    store = TestBed.inject(LivrePhoneStore);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const expectNothingKept = (tvId: string) => {
    expect(store.config(tvId)).toEqual(DEFAULT_LIVRE_CONFIG);
    expect(store.photo(tvId)).toBeNull();
    expect(store.changed(tvId)).toBe(false);
  };

  it('starts with the default settings, no photo and nothing changed', () => {
    expectNothingKept('sala');
  });

  it('changes only the fields it is given, and erases the undefined ones', () => {
    const config = { ...DEFAULT_LIVRE_CONFIG, sleep: { maxMinutes: 45 } };
    store.keep('sala', { config, photo: 'AQID' });
    store.keep('sala', { changed: true });
    expect(store.config('sala')).toEqual(config);
    expect(store.photo('sala')).toBe('AQID');
    expect(store.changed('sala')).toBe(true);

    store.keep('sala', { photo: undefined });
    expect(store.photo('sala')).toBeNull();
    expect(store.config('sala')).toEqual(config);
    expect(store.changed('sala')).toBe(true);
  });

  it('keeps each TV and each account apart', () => {
    store.keep('sala', { photo: 'AQID' });
    expectNothingKept('quarto');

    signIn('2');
    expectNothingKept('sala');

    signIn('1');
    expect(store.photo('sala')).toBe('AQID');
  });

  it.each(['{broken', 'null', '"text"'])('starts over when the device has %s', (kept) => {
    store.keep('sala', { photo: 'AQID', changed: true });
    localStorage.setItem(
      Object.keys(localStorage).find((key) => localStorage.getItem(key)!.includes('AQID'))!,
      kept,
    );
    expectNothingKept('sala');

    store.keep('sala', { changed: true });
    expect(store.changed('sala')).toBe(true);
  });

  it('says that the device has no room, and leaves what was kept as it was', () => {
    store.keep('sala', { photo: 'AQID' });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const keep = () => store.keep('sala', { photo: 'BAUG' });
    expect(keep).toThrow(LocalFailure);
    expect(keep).toThrow('Não deu para guardar neste celular.');
    expect(store.photo('sala')).toBe('AQID');
  });

  describe('joining two records of one TV', () => {
    const CONFIG = { ...DEFAULT_LIVRE_CONFIG, sleep: { maxMinutes: 45 } };
    /** Writes to the record of `tvId` fail while `full` says so. */
    const noRoomFor = (tvId: string, full: () => boolean) => {
      const write = Storage.prototype.setItem;
      return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key.endsWith(`.${tvId}`) && full())
          throw new DOMException('full', 'QuotaExceededError');
        write.call(this, key, value);
      });
    };

    it('takes everything along, and has nothing to do for a record with nothing', () => {
      store.keep('celular', { config: CONFIG, photo: 'AQID', changed: true });
      expect(store.join('celular', 'pc')).toBe(true);
      expect([store.config('pc'), store.photo('pc'), store.changed('pc')]).toEqual([
        CONFIG,
        'AQID',
        true,
      ]);
      expectNothingKept('celular');
      expect(store.join('celular', 'pc')).toBe(true);
      expect(store.photo('pc')).toBe('AQID');
    });

    it('frees the source only when the photo does not fit twice', () => {
      store.keep('celular', { photo: 'AQID', changed: true });
      noRoomFor('pc', () => store.photo('celular') !== null);
      expect(store.join('celular', 'pc')).toBe(true);
      expect([store.photo('pc'), store.changed('pc')]).toEqual(['AQID', true]);
      expectNothingKept('celular');
    });

    it('keeps the source whole when there is no room at all, and joins it later', () => {
      store.keep('celular', { config: CONFIG, photo: 'AQID', changed: true });
      store.keep('pc', { photo: 'BAUG' });
      let full = true;
      noRoomFor('pc', () => full);
      expect(store.join('celular', 'pc')).toBe(false);
      expect([store.config('celular'), store.photo('celular'), store.changed('celular')]).toEqual([
        CONFIG,
        'AQID',
        true,
      ]);
      expect([store.photo('pc'), store.changed('pc')]).toEqual(['BAUG', false]);

      full = false;
      expect(store.join('celular', 'pc')).toBe(true);
      expect([store.config('pc'), store.photo('pc'), store.changed('pc')]).toEqual([
        CONFIG,
        'BAUG',
        true,
      ]);
      expectNothingKept('celular');
    });
  });
});

describe('phoneLivreFailure', () => {
  it('leaves a code that is not of TV Livre to the failures of the TV', () => {
    expect(phoneLivreFailure('rate_limited').status).toBe(429);
    expect(phoneLivreFailure('something_new').error).toEqual({ agentError: 'failed' });
  });
});

describe('phoneNotice', () => {
  it('warns that the TV may not turn off when the app of the TCL is still missing', () => {
    expect(phoneNotice('tcl_missing')).toContain('pode não desligar pelo controle');
  });

  it.each([null, undefined, 'another'])('has nothing to say about %s', (code) => {
    expect(phoneNotice(code)).toBeNull();
  });
});

describe('the photo in base 64', () => {
  it('comes back as a JPEG with every byte it had', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    const back = base64ToBlob(await blobToBase64(new Blob([bytes])));
    expect(back.type).toBe('image/jpeg');
    expect([...new Uint8Array(await back.arrayBuffer())]).toEqual([...bytes]);
  });

  it('is empty for an empty photo', async () => {
    expect(await blobToBase64(new Blob([]))).toBe('');
    expect(base64ToBlob('').size).toBe(0);
  });
});

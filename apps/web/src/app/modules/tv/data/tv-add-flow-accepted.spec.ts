import { makeTv } from '../tv-test-kit';
import type { PhoneTvAccount } from './transport/phone-tv-account';
import type { PhoneTvs } from './transport/phone-tvs';
import { phoneTvId } from './transport/phone-tvs';
import type { TvLinkQuestion } from './transport/tv-link-question';
import { TvAddAccepted } from './tv-add-flow-accepted';
import type { TvSummary } from './tv-types';

describe('tv add accepted', () => {
  const TV = { id: 'f1', family: 'androidtv', name: 'Sala' } as const;
  const OWN = phoneTvId(TV.id);

  function setup(tvs: TvSummary[] | null, known: string[] = [OWN]) {
    const phones = {
      find: vi.fn((id: string) => (known.includes(id) ? {} : null)),
      linkedTo: vi.fn((): string | null => null),
      accountHash: vi.fn((): Promise<string | null> => Promise.resolve(null)),
      keep: vi.fn(() => Promise.resolve()),
    };
    const releases: ReturnType<typeof vi.fn<() => void>>[] = [];
    const hold = vi.fn(() => {
      const release = vi.fn<() => void>();
      releases.push(release);
      return release;
    });
    const ask = vi.fn<TvLinkQuestion>().mockResolvedValue(null);
    const accepted = new TvAddAccepted(
      phones as unknown as PhoneTvs,
      { hold } as unknown as PhoneTvAccount,
      ask,
      () => tvs,
    );
    return { accepted, phones, hold, releases, ask };
  }

  it('keeps the TV on the phone and out of the account until it is released', async () => {
    const { accepted, phones, hold, releases } = setup([]);
    expect(accepted.tv).toBeNull();
    accepted.release();

    await accepted.keep(TV);
    expect(accepted.tv).toBe(TV);
    expect(hold).toHaveBeenCalledWith('f1');
    expect(phones.keep).toHaveBeenCalledWith(TV, null);
    expect(releases[0]).not.toHaveBeenCalled();

    accepted.release();
    expect(releases[0]).toHaveBeenCalledTimes(1);
    expect(accepted.tv).toBe(TV);
  });

  it('releases the TV before when another one accepts', async () => {
    const { accepted, releases } = setup([]);
    await accepted.keep(TV);
    await accepted.keep({ ...TV, id: 'f2' });
    expect(releases[0]).toHaveBeenCalledTimes(1);
    expect(releases[1]).not.toHaveBeenCalled();
    expect(accepted.tv?.id).toBe('f2');
  });

  it('stays the TV of the account it already was, with no question', async () => {
    const { accepted, phones, ask } = setup([makeTv('casa')], []);
    phones.linkedTo.mockReturnValue('casa');
    await expect(accepted.link(TV, 'android')).resolves.toBe('casa');
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks only about the TVs it can be and links the chosen one', async () => {
    const tvs = [
      makeTv('casa', { kind: 'android' }),
      makeTv('unknown', { kind: null }),
      makeTv('roku', { kind: 'roku' }),
      makeTv('here', { kind: 'android' }),
      makeTv(phoneTvId('f9'), { kind: 'android' }),
    ];
    const { accepted, phones, ask } = setup(tvs, [OWN, 'here']);
    ask.mockResolvedValue('casa');

    await expect(accepted.link(TV, 'android')).resolves.toBe('casa');
    expect(ask.mock.calls[0][0].map((tv) => tv.id)).toEqual(['casa', 'unknown']);
    expect(phones.keep).toHaveBeenCalledWith(TV, 'casa', expect.any(Function));
  });

  it('leaves out the TVs the server tells by their hash', async () => {
    const own = makeTv('own', { kind: 'android', appOnly: true, isOwner: true });
    const { accepted, phones, ask } = setup([own]);
    phones.accountHash.mockResolvedValue('hash');
    await expect(accepted.link(TV, 'android')).resolves.toBe(OWN);
    expect(ask).not.toHaveBeenCalled();
  });

  it('is a TV of this phone when it is none of them or the list was not read', async () => {
    const none = setup([makeTv('casa', { kind: 'android' })]);
    await expect(none.accepted.link(TV, 'android')).resolves.toBe(OWN);
    expect(none.ask).toHaveBeenCalledTimes(1);
    expect(none.phones.keep).not.toHaveBeenCalled();

    const unread = setup(null);
    await expect(unread.accepted.link(TV, 'android')).resolves.toBe(OWN);
    expect(unread.ask).not.toHaveBeenCalled();
  });
});

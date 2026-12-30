import type { UniOverTvPlugin, UniOverTvRef } from '../../../core/native/native-plugins';
import { phonePairFailure } from './transport/phone-errors';
import { finishWithCode } from './tv-add-flow-code';

describe('finishWithCode', () => {
  const tv: UniOverTvRef = { id: 'paired-tv', family: 'android', name: 'Sala' };
  const makePlugin = () =>
    ({ pairFinish: vi.fn<(...args: never[]) => Promise<{ tv: UniOverTvRef }>>() }) as unknown as UniOverTvPlugin;

  it('throws unsupported when the plugin is unavailable', async () => {
    await expect(finishWithCode(null, 'pending-tv', 'A3F09C')).rejects.toEqual(phonePairFailure('unsupported'));
  });

  it('finishes pairing with a retry and returns the paired TV', async () => {
    const plugin = makePlugin();
    vi.mocked(plugin.pairFinish).mockResolvedValue({ tv });

    await expect(finishWithCode(plugin, 'pending-tv', 'A3F09C')).resolves.toBe(tv);
    expect(plugin.pairFinish).toHaveBeenCalledExactlyOnceWith({ id: 'pending-tv', code: 'A3F09C', retry: true });
  });

  it('returns null when the code does not match', async () => {
    const plugin = makePlugin();
    vi.mocked(plugin.pairFinish).mockRejectedValue(Object.assign(new Error('code_mismatch'), { code: 'code_mismatch' }));

    await expect(finishWithCode(plugin, 'pending-tv', 'A3F09C')).resolves.toBeNull();
  });

  it.each(['busy', 'something_new'])('maps a %s failure to a phone pairing failure', async (code) => {
    const plugin = makePlugin();
    vi.mocked(plugin.pairFinish).mockRejectedValue(Object.assign(new Error(code), { code }));

    await expect(finishWithCode(plugin, 'pending-tv', 'A3F09C')).rejects.toEqual(phonePairFailure(code));
  });

  it('maps an error without a code to a failed phone pairing failure', async () => {
    const plugin = makePlugin();
    vi.mocked(plugin.pairFinish).mockRejectedValue(new Error('unexpected'));

    await expect(finishWithCode(plugin, 'pending-tv', 'A3F09C')).rejects.toEqual(phonePairFailure('failed'));
  });
});

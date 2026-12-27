import type { UniOverTvPlugin, UniOverTvRef } from '../../../core/native/native-plugins';
import { phoneErrorCode, phonePairFailure } from './transport/phone-errors';

/**
 * Gives the code of the TV to the app. `null`: the phone noticed that it was mistyped, and the TV still waits for the
 * right one. An older app ignores `retry` and ends the pairing. Fails as `PhonePairing.finish`.
 */
export async function finishWithCode(
  plugin: UniOverTvPlugin | null,
  id: string,
  code: string,
): Promise<UniOverTvRef | null> {
  if (!plugin) throw phonePairFailure('unsupported');
  const options = { id, code, retry: true };
  try {
    return (await plugin.pairFinish(options)).tv;
  } catch (error) {
    const why = phoneErrorCode(error);
    if (why === 'code_mismatch') return null;
    throw phonePairFailure(why);
  }
}

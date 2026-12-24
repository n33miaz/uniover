import type { TvKey, TvPowerOffOutcome, TvSettingsScreen } from '../tv-types';

/** What the remote may ask of the TV, whoever carries it. */
export type TvCommand =
  | { readonly kind: 'key'; readonly key: TvKey }
  | { readonly kind: 'text'; readonly text: string }
  /** `package` is only known where the list of apps is. */
  | { readonly kind: 'launch'; readonly id: string; readonly package?: string }
  | { readonly kind: 'settings'; readonly screen: TvSettingsScreen }
  | { readonly kind: 'power-off'; readonly safe: boolean };

export type TvCommandKind = TvCommand['kind'];

/** A way to the TV. `send` fails in the shape of the API answers; a turning off tells what happened. */
export interface TvCarrier {
  carries(kind: TvCommandKind, tvId: string | null): boolean;
  send(command: TvCommand, tvId: string | null): Promise<TvPowerOffOutcome | null>;
}

/** Nothing left this device: another carrier may take the command. */
export class TvNotSent extends Error {
  constructor(readonly failure: Error) {
    super('not sent');
  }
}

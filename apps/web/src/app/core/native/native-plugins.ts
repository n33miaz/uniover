/** The plugins the Android app adds to its WebView. The web does not bundle Capacitor: it only reads the global. */
export interface UniOverFilesPlugin {
  save(options: { name: string; mimeType: string; base64: string }): Promise<unknown>;
}

/** One press of a volume button of the phone; `repeat` marks the ones a held button makes. */
export interface UniOverVolumeEvent {
  readonly key: 'up' | 'down';
  readonly repeat: boolean;
}

/** The phone's volume buttons, which reach the page only while it asks for them. */
export interface UniOverVolumePlugin {
  setEnabled(options: { enabled: boolean; repeatMs?: number }): Promise<unknown>;
  addListener(
    eventName: 'volumeKey',
    listener: (event: UniOverVolumeEvent) => void,
  ): { remove(): unknown };
}

/** What the app knows of a paired TV now. Never an address or a key. */
export interface UniOverTvStatus {
  readonly reachable: boolean;
  /** The TV did not accept this phone, or another device answers in its place. */
  readonly needsPairing: boolean;
  /** Android asks the person before an app may talk to the devices of the network. */
  readonly needsPermission: boolean;
  readonly power: 'on' | 'off' | 'unknown';
  readonly app?: string | null;
  readonly volume?: number | null;
  /** What the TV lets this phone do by its debugging port; absent when the app or the TV has nothing to ask. */
  readonly adb?: 'granted' | 'missing' | 'pending' | null;
}

/** A TV this phone found or paired; `id` is opaque, and the one of a search expires in minutes. */
export interface UniOverTvRef {
  readonly id: string;
  readonly family: string;
  readonly name?: string | null;
}

export type UniOverTvListed = UniOverTvRef & UniOverTvStatus;

/** How a pairing without a code ended. `id` is the one of the search. */
export interface UniOverTvPairing {
  readonly id: string;
  readonly phase: 'done' | 'failed';
  readonly tv?: UniOverTvRef;
  readonly error?: string;
}

/** The app controls TVs of the current network. Every method rejects with a closed `code`. */
export interface UniOverTvPlugin {
  info(): Promise<{
    readonly version: number;
    readonly needsPermission: boolean;
    readonly families: readonly { readonly id: string; readonly features: readonly string[] }[];
  }>;
  list(): Promise<{ readonly tvs: readonly UniOverTvListed[] }>;
  discover(options: { family?: string }): Promise<{ readonly tvs: readonly UniOverTvRef[] }>;
  pairStart(options: { id: string }): Promise<{ readonly method: 'code' | 'allow' | 'none' }>;
  pairFinish(options: { id: string; code: string }): Promise<{ readonly tv: UniOverTvRef }>;
  pairCancel(options: { id: string }): Promise<unknown>;
  /** `power`: the person asked to turn the TV on, and not only to open the remote. */
  wake(options: { id: string; power?: boolean }): Promise<UniOverTvStatus>;
  key(options: { id: string; key: string; direction?: string }): Promise<unknown>;
  text(options: { id: string; text: string }): Promise<unknown>;
  launch(options: { id: string; link?: string; app?: string }): Promise<unknown>;
  apps(options: { id: string }): Promise<{
    readonly apps: readonly { readonly id: string; readonly name: string }[];
  }>;
  openSettings(options: { id: string; screen: string }): Promise<unknown>;
  /** The person asks the TV to accept this phone; ends with the answer. An older app does not have it. */
  allowAdb?(options: { id: string }): Promise<unknown>;
  /** The person left the page that asked. */
  cancelAdb?(options: { id: string }): Promise<unknown>;
  powerOff(options: { id: string }): Promise<{ readonly outcome: string }>;
  forget(options: { id: string }): Promise<unknown>;
  addListener(
    eventName: 'tvState',
    listener: (event: UniOverTvStatus & { readonly id: string }) => void,
  ): unknown;
  addListener(eventName: 'tvPairing', listener: (event: UniOverTvPairing) => void): unknown;
}

export interface UniOverWakeInfo {
  readonly version: number;
  /** This phone remembers the PC and can turn it on. */
  readonly known: boolean;
  /** The phone is on Wi-Fi or cable now; whether it is the network of the PC, only the person knows. */
  readonly localNetwork: boolean;
  /** Android asks the person before an app may talk to the devices of the network. */
  readonly needsPermission: boolean;
}

/** The app turns a PC of the current network on. Every method rejects with a closed `code`. */
export interface UniOverWakePlugin {
  info(options: { id: string }): Promise<UniOverWakeInfo>;
  /** Kept encrypted in the app, which never gives the address back. */
  remember(options: { id: string; mac: string }): Promise<unknown>;
  /** Resolves when the packets left, which does not mean that the PC woke up. */
  wake(options: { id: string }): Promise<unknown>;
}

interface CapacitorGlobal {
  readonly Plugins?: {
    readonly UniOverWake?: UniOverWakePlugin;
    readonly UniOverTv?: UniOverTvPlugin;
    readonly UniOverFiles?: UniOverFilesPlugin;
    readonly UniOverVolume?: UniOverVolumePlugin;
  };
}

function plugins(win: Window): CapacitorGlobal['Plugins'] {
  return (win as Window & { Capacitor?: CapacitorGlobal }).Capacitor?.Plugins;
}

/** `null` in a browser and in an app version that does not have the plugin. */
export function readUniOverFiles(win: Window): UniOverFilesPlugin | null {
  return plugins(win)?.UniOverFiles ?? null;
}

/** `null` in a browser and in an app version that does not hand over the volume buttons. */
export function readUniOverVolume(win: Window): UniOverVolumePlugin | null {
  const plugin = plugins(win)?.UniOverVolume;
  return typeof plugin?.setEnabled === 'function' ? plugin : null;
}

/** `null` in a browser and in an app version that does not control TVs. */
export function readUniOverTv(win: Window): UniOverTvPlugin | null {
  const plugin = plugins(win)?.UniOverTv;
  return typeof plugin?.info === 'function' ? plugin : null;
}

/** `null` in a browser and in an app version that does not turn PCs on. */
export function readUniOverWake(win: Window): UniOverWakePlugin | null {
  const plugin = plugins(win)?.UniOverWake;
  return typeof plugin?.wake === 'function' ? plugin : null;
}

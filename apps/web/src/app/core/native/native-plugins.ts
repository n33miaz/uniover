/** The plugins the Android app adds to its WebView. The web does not bundle Capacitor: it only reads the global. */
export interface UniOverFilesPlugin {
  save(options: { name: string; mimeType: string; base64: string }): Promise<unknown>;
  /**
   * Saves a file of any type in pieces, one save at a time; `size` is exact. An older app does not have these four. They
   * reject with a closed `code` (`full` when the phone has no room), and then nothing of the file stays in the phone.
   */
  begin?(options: {
    name: string;
    mimeType: string;
    size: number;
  }): Promise<{ readonly id: string }>;
  /** `index` counts the pieces from 0. */
  append?(options: { id: string; index: number; base64: string }): Promise<unknown>;
  /** Resolves when the file is whole and in its place. */
  finish?(options: { id: string }): Promise<unknown>;
  cancel?(options: { id: string }): Promise<unknown>;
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
  /** `standby`: the TV said its screen is off. `off`: inferred from its silence. Absent in older versions of the app. */
  readonly mode?: 'standby' | 'off' | null;
  readonly app?: string | null;
  readonly volume?: number | null;
  /** What the TV lets this phone do by its debugging port; absent when the app or the TV has nothing to ask. */
  readonly adb?: 'granted' | 'missing' | 'pending' | null;
  /** What the TV itself said after a request to turn it on; absent in any other answer, and in older versions of the app. */
  readonly turnOn?: 'on' | 'still_off' | 'unknown' | null;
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

export interface UniOverTvAcceptNotice {
  readonly id: string;
  readonly phase: 'waiting' | 'accepted' | 'refused' | 'no_answer';
}

/** What a cleanup did, as the agent reports it. */
export interface UniOverTvCleanup {
  readonly closedApps: number;
  readonly closedPackages: readonly string[];
  readonly memoryBeforeMb?: number | null;
  readonly memoryAfterMb?: number | null;
  readonly freedMb?: number | null;
  readonly failedSteps: readonly string[];
}

/** What the page may ask of TV Livre: an action of the list and the settings model, never a command. */
export type UniOverTvLivreRequest =
  | { readonly action: 'status' | 'install' }
  | { readonly action: 'set-home'; readonly disableFactory: boolean }
  | { readonly action: 'restore'; readonly uninstall: boolean }
  | {
      readonly action: 'apply';
      readonly config: object;
      /** The last one the page knows: the app sends a higher one. */
      readonly revision: number;
      /** A JPEG in base 64. */
      readonly photo?: string;
    }
  /** `install`: the app may put TV Livre on the TV first. */
  | { readonly action: 'sleep'; readonly minutes?: number; readonly install: boolean };

/** TV Livre on the TV after the request. */
export interface UniOverTvLivreState {
  readonly supported: boolean;
  readonly sdk: number;
  readonly installed: boolean;
  readonly version?: string | null;
  readonly publishedVersion?: string | null;
  readonly isHome: boolean;
  /** The home screen this phone knows how to give back. */
  readonly factoryLauncher?: string | null;
  readonly disabledPackages: readonly string[];
  readonly apps: readonly {
    readonly package: string;
    readonly factory: boolean;
    readonly disabled: boolean;
  }[];
  readonly launcherLevel?: number | null;
  readonly applyDeferred: boolean;
  readonly notice?: string | null;
}

/** One delivery of the permission of a TV to a PC: `id` is the one of `list`, the rest goes exactly as the PC offered it. */
export interface UniOverTvPermission {
  readonly id: string;
  readonly agentId: string;
  readonly tvId: string;
  readonly transferId: string;
  readonly publicKey: string;
}

/** The app controls TVs of the current network. Every method rejects with a closed `code`. */
export interface UniOverTvPlugin {
  info(): Promise<{
    readonly version: number;
    /** The build (`versionCode`) of the app. An older app does not tell it. */
    readonly build?: number;
    readonly needsPermission: boolean;
    readonly families: readonly { readonly id: string; readonly features: readonly string[] }[];
  }>;
  list(): Promise<{ readonly tvs: readonly UniOverTvListed[] }>;
  /**
   * Which TV of `account` this is: a hash that is the same on every phone of the account, and all the app tells about the
   * device. Rejects with `no_identity` when the TV did not tell it, or not yet. An older app does not have it.
   */
  accountHash?(options: { id: string; account: string }): Promise<{ readonly hash: string }>;
  discover(options: { family?: string }): Promise<{ readonly tvs: readonly UniOverTvRef[] }>;
  /**
   * `of`: the paired TV whose pairing is renewed. Rejects with `another_tv`, before any question on the screen, when the TV
   * found says it is another one. An older app ignores it.
   */
  pairStart(options: {
    id: string;
    of?: string;
  }): Promise<{ readonly method: 'code' | 'allow' | 'none' }>;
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
  /** The inputs the TV says it has. An older app does not have it. */
  inputs?(options: { id: string }): Promise<{
    readonly inputs: readonly {
      readonly id: string;
      readonly kind: string;
      readonly number?: number;
      readonly name?: string;
    }[];
    readonly current?: string;
  }>;
  /** `input`: an id of that list. */
  selectInput?(options: { id: string; input: string }): Promise<unknown>;
  /** The person asks the TV to accept this phone; ends with the answer. An older app does not have it. */
  allowAdb?(options: { id: string }): Promise<unknown>;
  /** The person left the page that asked. */
  cancelAdb?(options: { id: string }): Promise<unknown>;
  /** The long tasks of a TV that accepted this phone by its debugging port. An older app does not have them. */
  cleanup?(options: { id: string; closeApps?: boolean }): Promise<UniOverTvCleanup>;
  /**
   * Asks the open apps but `front` for memory back when less than `belowMb` (64 to 512) is free. Without a memory after, it
   * asked none. An older app does not have it.
   */
  cleanupLight?(options: { id: string; belowMb: number; front: string }): Promise<UniOverTvCleanup>;
  livre?(options: { id: string } & UniOverTvLivreRequest): Promise<UniOverTvLivreState>;
  powerOff(options: { id: string }): Promise<{ readonly outcome: string }>;
  /**
   * Seals for one PC the "Allow" that a Samsung TV gave to this phone, after the person types the code of the PC in a window
   * of the app. The page gets neither the permission nor the code. From version 3 on.
   */
  givePermission?(options: UniOverTvPermission): Promise<{ readonly sealed: string }>;
  forget(options: { id: string }): Promise<unknown>;
  addListener(
    eventName: 'tvState',
    listener: (event: UniOverTvStatus & { readonly id: string }) => void,
  ): unknown;
  addListener(eventName: 'tvPairing', listener: (event: UniOverTvPairing) => void): unknown;
  addListener(eventName: 'tvAccept', listener: (event: UniOverTvAcceptNotice) => void): unknown;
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

/** A file on its way to the share sheet. */
export interface UniOverPhoneFile {
  readonly name: string;
  readonly mimeType: string;
  readonly base64: string;
}

/** Functions of the phone that a WebView does not give. Every method rejects with a closed `code`. */
export interface UniOverPhonePlugin {
  /** Resolves when the person chose where to send it; `cancelled` when they closed the sheet. */
  share(options: {
    title?: string;
    text?: string;
    url?: string;
    files: readonly UniOverPhoneFile[];
  }): Promise<unknown>;
  /** The app also ends it when another page loads and when it leaves the screen. */
  keepScreenOn(options: { enabled: boolean }): Promise<unknown>;
  /** Once per tap, right after it. */
  readText(): Promise<{ readonly value: string }>;
}

/** A timer of the phone: one that waits, or how the last one ended. */
export interface UniOverScheduleTimer {
  /** Milliseconds since 1970. */
  readonly dueAt: number;
  readonly state: 'pending' | 'sending' | 'off' | 'already_off' | 'uncertain' | 'missed' | 'failed';
}

/**
 * The phone turns off a TV it paired, at a chosen time and with the app closed. `id` is the one of `UniOverTv`. Every
 * method rejects with a closed `code`: those of `UniOverTv`, or `no_alarm` when Android does not let the app set one.
 */
export interface UniOverSchedulePlugin {
  get(options: {
    id: string;
  }): Promise<{ readonly active?: UniOverScheduleTimer; readonly last?: UniOverScheduleTimer }>;
  /** One timer per TV, at most 24 h ahead: a new one takes the place of the one it had. */
  set(options: { id: string; dueAt: number }): Promise<unknown>;
  cancel(options: { id: string }): Promise<unknown>;
}

/**
 * The phone tells the end of the rest between two sets with the screen locked: one reminder at a time, at most 30 min
 * ahead. With the app on the screen it tells nothing. Both methods reject with a closed `code`.
 */
export interface UniOverRestPlugin {
  /** `at` in milliseconds since 1970. Takes the place of the one before. */
  set(options: { at: number }): Promise<unknown>;
  cancel(): Promise<unknown>;
}

/** A robot vacuum this phone connected; `id` is opaque. */
export interface UniOverVacuumRef {
  readonly id: string;
  readonly family: string;
  readonly name?: string | null;
}

/** What a search saw, which may be another device of the same platform. Its `id` expires in minutes. */
export type UniOverVacuumFound = UniOverVacuumRef & {
  /** The version of the protocol the device speaks. */
  readonly version?: string | null;
  /** The app can control it. */
  readonly known: boolean;
};

/** One function of a robot, as the app describes it. `value` is `null` when the robot does not tell it. */
export interface UniOverVacuumControl {
  readonly id: string;
  /** `switch`, `choice`, `info` (only read) or `action` (only done, without a value). */
  readonly kind: string;
  readonly place: string;
  readonly label: string;
  readonly value?: boolean | string | number | null;
  readonly options?: readonly { readonly id: string; readonly label: string }[];
  readonly unit?: string;
}

/** Where the project of the person is, in the words of the app. */
export type UniOverVacuumRegion = 'us' | 'us-e' | 'eu' | 'eu-w' | 'cn' | 'in' | 'sg';

/** The app controls the robot vacuums of the current network. Every method rejects with a closed `code`. */
export interface UniOverVacuumPlugin {
  info(): Promise<{ readonly version: number; readonly needsPermission: boolean }>;
  list(): Promise<{ readonly units: readonly UniOverVacuumRef[] }>;
  /** Listens for 20 seconds and answers once, at the end. */
  discover(): Promise<{ readonly units: readonly UniOverVacuumFound[] }>;
  /** `key`: the local key of the robot. The app keeps it, and never gives it back. */
  connect(options: { id: string; key: string }): Promise<{ readonly unit: UniOverVacuumRef }>;
  /** The app fetches the key by the project of the person and forgets the access. An older app does not have it. */
  connectByProject?(options: {
    id: string;
    accessId: string;
    accessSecret: string;
    region: UniOverVacuumRegion;
  }): Promise<{ readonly unit: UniOverVacuumRef }>;
  state(options: { id: string }): Promise<{ readonly controls: readonly UniOverVacuumControl[] }>;
  /** Sent once; answers with what the robot says after it. */
  command(options: {
    id: string;
    control: string;
    value?: boolean | string;
  }): Promise<{ readonly controls: readonly UniOverVacuumControl[] }>;
  /** Which robot of `account` this is: a hash that is the same on every phone of it. An older app does not have it. */
  accountHash?(options: { id: string; account: string }): Promise<{ readonly hash: string }>;
  /**
   * Seals the key of the robot to one PC, after the person types its code in a window of the app. `robotId`: the one of the API.
   * Since `version` 3.
   */
  giveKey?(options: {
    id: string;
    robotId: string;
    agentId: string;
    transferId: string;
    publicKey: string;
  }): Promise<{ readonly sealed: string }>;
  forget(options: { id: string }): Promise<unknown>;
}

interface CapacitorGlobal {
  readonly Plugins?: {
    readonly UniOverVacuum?: UniOverVacuumPlugin;
    readonly UniOverRest?: UniOverRestPlugin;
    readonly UniOverPhone?: UniOverPhonePlugin;
    readonly UniOverSchedule?: UniOverSchedulePlugin;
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

/** Whether this version of the app saves a file of any type, in pieces. */
export function savesInPieces(files: UniOverFilesPlugin): files is Required<UniOverFilesPlugin> {
  return [files.begin, files.append, files.finish, files.cancel].every(
    (method) => typeof method === 'function',
  );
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

/** Whether this version of the app gives to a PC the permission of a Samsung TV. */
export function givesTvPermission(tv: UniOverTvPlugin, version: number): boolean {
  return version >= 3 && typeof tv.givePermission === 'function';
}

/** `null` in a browser and in an app version that does not turn PCs on. */
export function readUniOverWake(win: Window): UniOverWakePlugin | null {
  const plugin = plugins(win)?.UniOverWake;
  return typeof plugin?.wake === 'function' ? plugin : null;
}

/** `null` in a browser and in an app version that does not complete the functions of the phone. */
export function readUniOverPhone(win: Window): UniOverPhonePlugin | null {
  const plugin = plugins(win)?.UniOverPhone;
  return typeof plugin?.share === 'function' ? plugin : null;
}

/** `null` in a browser and in an app version that does not turn a TV off by itself. */
export function readUniOverSchedule(win: Window): UniOverSchedulePlugin | null {
  const plugin = plugins(win)?.UniOverSchedule;
  return typeof plugin?.set === 'function' ? plugin : null;
}

/** `null` in a browser and in an app version that does not tell the end of a rest. */
export function readUniOverRest(win: Window): UniOverRestPlugin | null {
  const plugin = plugins(win)?.UniOverRest;
  return typeof plugin?.set === 'function' ? plugin : null;
}

/** Whether this version of the app gives the key of a robot to a PC. */
export function givesVacuumKey(
  plugin: UniOverVacuumPlugin,
  version: number,
): plugin is UniOverVacuumPlugin & Required<Pick<UniOverVacuumPlugin, 'giveKey' | 'accountHash'>> {
  return [plugin.giveKey, plugin.accountHash].every((m) => typeof m === 'function') && version >= 3;
}

/** `null` in a browser and in an app version that does not control robot vacuums. */
export function readUniOverVacuum(win: Window): UniOverVacuumPlugin | null {
  const plugin = plugins(win)?.UniOverVacuum;
  return typeof plugin?.command === 'function' ? plugin : null;
}

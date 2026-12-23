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

interface CapacitorGlobal {
  readonly Plugins?: {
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

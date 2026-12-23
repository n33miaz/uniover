/** The plugins the Android app adds to its WebView. The web does not bundle Capacitor: it only reads the global. */
export interface UniOverFilesPlugin {
  save(options: { name: string; mimeType: string; base64: string }): Promise<unknown>;
}

interface CapacitorGlobal {
  readonly Plugins?: { readonly UniOverFiles?: UniOverFilesPlugin };
}

/** `null` in a browser and in an app version that does not have the plugin. */
export function readUniOverFiles(win: Window): UniOverFilesPlugin | null {
  return (win as Window & { Capacitor?: CapacitorGlobal }).Capacitor?.Plugins?.UniOverFiles ?? null;
}

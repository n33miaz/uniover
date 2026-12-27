/** Android TV apps that open by their own link. The schemes stay within `TvRules.LINK_SCHEMES` of the phone app. */
const APP_LINKS: ReadonlyMap<string, string> = new Map([
  ['com.google.android.youtube.tv', 'https://www.youtube.com'],
  ['com.amazon.amazonvideo.livingroom', 'https://app.primevideo.com'],
  ['com.disney.disneyplus', 'https://www.disneyplus.com'],
]);

/** The link that opens an app of an Android TV without its debugging port. */
export function androidAppLink(app: string): string {
  return APP_LINKS.get(app) ?? storeLink(app);
}

/** The link that asks the store of the TV to open the app. */
export function storeLink(app: string): string {
  return `market://launch?id=${encodeURIComponent(app)}`;
}

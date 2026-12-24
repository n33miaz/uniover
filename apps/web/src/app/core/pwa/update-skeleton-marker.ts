/** Subpáginas da TV que não são o controle publicam o próprio marcador (a "tv" é só do controle e do TV Livre). */
const TV_SUBPAGE_MARKERS: Record<string, string> = {
  internet: 'tv-offline-guide',
  configurar: 'tv-setup-guide',
};

export function tvScreenMarker(pathname: string): string {
  const sub = pathname.replace(/\/+$/, '').split('/')[2] ?? '';
  return TV_SUBPAGE_MARKERS[sub] ?? 'tv';
}

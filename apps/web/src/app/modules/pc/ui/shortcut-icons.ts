import type { PcShortcut, ShortcutGroup } from '../data/pc-shortcuts';
import { remoteButtonIcon } from './remote-icons';

/** O desenho do grupo (traço em 24×24): o de quem não tem um próprio. */
const GROUP_ICON: Readonly<Record<ShortcutGroup, string>> = {
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  window: 'M4 5h16v14H4zM4 9.5h16',
  system: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
  browser:
    'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  video: 'M3.5 6h17v12h-17zM10 9.2v5.6l4.8-2.8z',
  slides: 'M3.5 4.5h17M5 4.5v10.5h14V4.5M12 15v3M8.5 20.5 12 18l3.5 2.5',
};

const ICONS: Readonly<Record<string, string>> = {
  copy: 'M9 4h10v12H9zM5 8v12h10',
  paste: 'M9 5H6v15h12V5h-3M9 3.5h6v3.5H9zM9 11h6M9 15h6',
  undo: 'M8 5 4 9l4 4M4 9h9a5.5 5.5 0 0 1 0 11H8',
  redo: 'M16 5l4 4-4 4M20 9h-9a5.5 5.5 0 0 0 0 11h5',
  save: 'M5 4h11l3 3v13H5zM8.5 4v5h6V4M8.5 20v-6h7v6',
  find: 'M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5 20 20',
  search: 'M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5 20 20',
  'close-window': 'M4 5h16v14H4zM9.5 9.5l5 5M14.5 9.5l-5 5',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  explorer: 'M3 6h6l2 2.5h10V19H3z',
  screenshot: 'M4 7.5h4L9.5 5h5L16 7.5h4V19H4zM8.75 13a3.25 3.25 0 1 0 6.5 0a3.25 3.25 0 1 0-6.5 0',
  'play-pause': 'M8 5.5v13L18.5 12z',
};

/** O desenho de um atalho fixado: o próprio, o que os Controles já usam para a mesma ação ou o do grupo. */
export function shortcutIcon(shortcut: PcShortcut): string {
  return ICONS[shortcut.id] ?? remoteButtonIcon(shortcut.id) ?? GROUP_ICON[shortcut.group];
}

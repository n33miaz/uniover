import type { PcShortcut, ShortcutGroup } from '../data/pc-shortcuts';
import { remoteButtonIcon } from './remote-icons';

/** O desenho de cada grupo (traço em 24×24). */
export const GROUP_ICON: Readonly<Record<ShortcutGroup, string>> = {
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  window: 'M4 5h16v14H4zM4 9.5h16',
  system: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
  browser:
    'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18',
  video: 'M3.5 6h17v12h-17zM10 9.2v5.6l4.8-2.8z',
  slides: 'M3.5 4.5h17M5 4.5v10.5h14V4.5M12 15v3M8.5 20.5 12 18l3.5 2.5',
};

const WINDOW = 'M4 5h16v14H4z';
const SPEAKER = 'M4 10v4h3.5L12 18V6L7.5 10z';
const FULLSCREEN = 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5';

const ICONS: Readonly<Record<string, string>> = {
  copy: 'M9 4h10v12H9zM5 8v12h10',
  paste: 'M9 5H6v15h12V5h-3M9 3.5h6v3.5H9zM9 11h6M9 15h6',
  cut: 'M3.5 7a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M3.5 17a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M8 8.5 20 17M8 15.5 20 7',
  undo: 'M8 5 4 9l4 4M4 9h9a5.5 5.5 0 0 1 0 11H8',
  redo: 'M16 5l4 4-4 4M20 9h-9a5.5 5.5 0 0 0 0 11h5',
  'select-all': 'M4 7V4h3M17 4h3v3M20 17v3h-3M7 20H4v-3M8 8h8v8H8z',
  save: 'M5 4h11l3 3v13H5zM8.5 4v5h6V4M8.5 20v-6h7v6',
  find: 'M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5 20 20',
  search: 'M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5 20 20',

  'switch-window': 'M3 5h12v9H3zM9 17v2h12v-9h-3',
  'close-window': `${WINDOW}M9.5 9.5l5 5M14.5 9.5l-5 5`,
  'show-desktop': GROUP_ICON.system,
  'task-view': 'M3 5h8v6H3zM13 5h8v6h-8zM3 13h8v6H3zM13 13h8v6h-8z',
  'snap-left': `${WINDOW}M12 5v14M6.5 12h3`,
  'snap-right': `${WINDOW}M12 5v14M14.5 12h3`,
  maximize: 'M5 5h14v14H5zM5 8.5h14',
  minimize: 'M6 17h12',
  'minimize-all': 'M6 19h12M12 4v10M8 10.5l4 4 4-4',

  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  explorer: 'M3 6h6l2 2.5h10V19H3z',
  screenshot: 'M4 7.5h4L9.5 5h5L16 7.5h4V19H4zM8.75 13a3.25 3.25 0 1 0 6.5 0a3.25 3.25 0 1 0-6.5 0',
  run: `${WINDOW}M7.5 10l2.5 2-2.5 2M12 14.5h4`,
  'task-manager': `${WINDOW}M7 14l3-4 3 3 4-5`,
  'clipboard-history': 'M9 4h6v3H9zM7 5.5H5.5v15h13v-15H17M12 10v4l2.5 1.5',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  project: 'M3 5h13v9H3zM9 17v2h12v-9h-2',
  'quick-menu': 'M5 7h14M5 12h14M5 17h9',
  'print-screen': 'M5 9V4h14v5M5 15H3V9h18v6h-2M7 13h10v7H7z',
  'context-menu': 'M5 4h14v16H5zM8 8h8M8 12h8M8 16h5',

  'reopen-tab': 'M3 7h8l1.5 2H21v10H3zM9 14a3 3 0 1 0 1-2.2M9 10.5v2h2',
  address: 'M3 8h18v8H3zM6.5 12h6',
  'new-window': `${WINDOW}M12 9v6M9 12h6`,
  'zoom-reset': 'M4 10.5a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5 20 20M10.5 8v5',

  'play-pause': 'M8 5.5v13L18.5 12z',
  'video-fullscreen': FULLSCREEN,
  'video-back-5': 'M11 7l-5 5 5 5M18 7l-5 5 5 5',
  'video-forward-5': 'M6 7l5 5-5 5M13 7l5 5-5 5',
  'video-back-10': 'M6.7 7.2A7.5 7.5 0 1 0 12 5M14.5 2.5 12 5l2.5 2.5',
  'video-forward-10': 'M17.3 7.2A7.5 7.5 0 1 1 12 5M9.5 2.5 12 5 9.5 7.5',
  'video-volume-up': `${SPEAKER}M16 12h5M18.5 9.5v5`,
  'video-volume-down': `${SPEAKER}M16 12h5`,
  'video-mute': `${SPEAKER}M16 9.5l5 5M21 9.5l-5 5`,
  'video-subtitles': 'M3 6h18v12H3zM6.5 11h4M12.5 11h5M6.5 14.5h7M15.5 14.5h2',

  'slides-start': 'M8 5.5v13L18.5 12z',
  'slides-here': GROUP_ICON.slides,
  'slides-next': 'M9 5l7 7-7 7',
  'slides-previous': 'M15 5l-7 7 7 7',
  'slides-black': `${GROUP_ICON.system}M7 13l5-5M12 13l5-5`,
  'slides-white': GROUP_ICON.system,
  'slides-end': 'M6 6l12 12M18 6 6 18',
  'slides-goto': 'M5 12h14M13 6l6 6-6 6',
};

/** O desenho de um atalho: o próprio, o que os Controles já usam para a mesma ação ou o do grupo. */
export function shortcutIcon(shortcut: PcShortcut): string {
  return ICONS[shortcut.id] ?? remoteButtonIcon(shortcut.id) ?? GROUP_ICON[shortcut.group];
}

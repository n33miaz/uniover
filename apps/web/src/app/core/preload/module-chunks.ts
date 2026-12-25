type ChunkLoader = () => Promise<unknown>;

interface ScreenChunks {
  /** The routes of the module: any address in it needs them. */
  readonly routes: ChunkLoader;
  /** The screen the module opens on. */
  readonly page: ChunkLoader;
}

/** The code each area opens with, by the first part of its address (Início has none). */
export type ModuleChunks = Readonly<Record<string, ScreenChunks>>;

/**
 * The same files `app.routes.ts` and the routes of each module load, one after the other: asked for here together, the
 * router finds them on the way (the browser never loads a module twice). Only what the first screen of the area needs.
 */
export const MODULE_CHUNKS: ModuleChunks = {
  '': {
    routes: () => import('../../modules/home/home.routes'),
    page: () => import('../../modules/home/home-page'),
  },
  tv: {
    routes: () => import('../../modules/tv/tv.routes'),
    page: () => import('../../modules/tv/tv-page'),
  },
  pc: {
    routes: () => import('../../modules/pc/pc.routes'),
    page: () => import('../../modules/pc/pages/mouse.page'),
  },
  treino: {
    routes: () => import('../../modules/training/training.routes'),
    page: () => import('../../modules/training/today/today.page'),
  },
  compras: {
    routes: () => import('../../modules/shopping/shopping.routes'),
    page: () => import('../../modules/shopping/shopping-hub.page'),
  },
  videos: {
    routes: () => import('../../modules/videos/videos.routes'),
    page: () => import('../../modules/videos/video-inbox.page'),
  },
  ajustes: {
    routes: () => import('../../settings.routes'),
    page: () => import('../../modules/settings/settings.page'),
  },
};

/** The parts of an address, without the query: `/tv/?x=1` is `['tv']`, the root is `[]`. */
export function addressParts(address: string): readonly string[] {
  return address
    .split(/[?#]/, 1)[0]
    .split('/')
    .filter((part) => part !== '');
}

/** What the screen of an address loads: the opening screen of its area only when the address is the area itself. */
export function chunksOf(address: string, chunks: ModuleChunks): readonly ChunkLoader[] {
  const [area = '', ...rest] = addressParts(address);
  if (!Object.hasOwn(chunks, area)) return [];
  const { routes, page } = chunks[area];
  return rest.length === 0 ? [routes, page] : [routes];
}

/** A file that did not come is no error here: opening the screen asks for it again and has its own recovery. */
export async function loadTogether(loaders: readonly ChunkLoader[]): Promise<boolean> {
  const results = await Promise.allSettled(loaders.map((load) => load()));
  return results.every(({ status }) => status === 'fulfilled');
}

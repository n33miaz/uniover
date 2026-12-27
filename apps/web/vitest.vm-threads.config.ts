import { defineConfig } from 'vitest/config';

// Used only by scripts/unit-pools.mjs, which also lists the files that stay out of this pool.
export default defineConfig({
  test: {
    pool: 'vmThreads',
    // A worker above this heap is replaced after its file: four of them fit in the 16 GB of the hosted runner.
    vmMemoryLimit: '2GB',
    setupFiles: ['vitest.vm-threads.setup.ts'],
  },
});

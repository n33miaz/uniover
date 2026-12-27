import { randomUUID, webcrypto } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { BroadcastChannel } from 'node:worker_threads';

// Runs again for each test file. Node delivers a channel to every worker of the process: the prefix keeps it in the file.
const scope = randomUUID();
class FileBroadcastChannel extends BroadcastChannel {
  constructor(name: string) {
    super(`${scope}:${name}`);
  }
}

// The context of `vmThreads` has the versions of jsdom, which lack `crypto.subtle` and the timeline of `performance`.
for (const [name, value] of Object.entries({
  crypto: webcrypto,
  performance,
  BroadcastChannel: FileBroadcastChannel,
})) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

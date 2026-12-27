/// <reference types="node" />
import { BroadcastChannel as ProcessChannel } from 'node:worker_threads';

// The channel of Node reaches every worker of the process, where other test files run at the same time.
it('keeps the messages of a BroadcastChannel inside the test file', async () => {
  const outside = new ProcessChannel('isolationProbe');
  const sender = new BroadcastChannel('isolationProbe');
  const receiver = new BroadcastChannel('isolationProbe');
  const heardOutside: unknown[] = [];
  outside.onmessage = (event) => heardOutside.push(event.data);

  // Two round trips: the outside channel is older, so it would have heard the first one by then.
  for (const message of ['first', 'second']) {
    const heard = new Promise((resolve) => (receiver.onmessage = ({ data }) => resolve(data)));
    sender.postMessage(message);
    expect(await heard).toBe(message);
  }
  for (const channel of [outside, sender, receiver]) channel.close();
  expect(heardOutside).toEqual([]);
});

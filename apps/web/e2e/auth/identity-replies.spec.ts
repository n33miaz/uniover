import { expect, Route, test } from '@playwright/test';
import { json, problem } from './identity-replies';

function recordingRoute() {
  const replies: unknown[] = [];
  const route = {
    fulfill: async (reply: unknown) => void replies.push(reply),
  } as unknown as Route;
  return { route, replies };
}

test('json replies are never cached', async () => {
  const { route, replies } = recordingRoute();

  await json(route, 200, { enabled: true }, { 'x-extra': '1' });

  expect(replies).toEqual([
    {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-extra': '1' },
      body: '{"enabled":true}',
    },
  ]);
});

test('problem replies use the problem details format', async () => {
  const { route, replies } = recordingRoute();

  await problem(route, 429, 'rate-limited', 'Slow down.', { code: 'c' }, { 'retry-after': '3' });

  expect(replies).toEqual([
    {
      status: 429,
      headers: { 'content-type': 'application/problem+json', 'retry-after': '3' },
      body: '{"type":"https://uniover.app/problems/rate-limited","title":"Slow down.","status":429,"code":"c"}',
    },
  ]);
});

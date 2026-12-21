import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cacheKey, viaEdge } from './edge.ts';

function fakeEdge() {
  const map = new Map<string, Response>();
  return { map, match: async (r: Request) => map.get(r.url)?.clone(), put: async (r: Request, res: Response) => void map.set(r.url, res) };
}
const waits: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
const req = (path = '/x', method = 'GET') => new Request(`https://site.example${path}`, { method });

test('cacheKey is the origin and path', () => {
  assert.equal(cacheKey(req('/api/news?a=1#b')).url, 'https://site.example/api/news');
});

test('a successful GET is stored, an error response or null is passed on and not stored', async () => {
  const edge = fakeEdge();
  assert.equal((await viaEdge(req('/ok'), ctx, edge, async () => new Response('fine')))!.status, 200);
  assert.equal((await viaEdge(req('/bad'), ctx, edge, async () => new Response('no', { status: 500 })))!.status, 500);
  assert.equal((await viaEdge(req('/nothing'), ctx, edge, async () => null)), null);
  await Promise.all(waits);
  assert.deepEqual([...edge.map.keys()], ['https://site.example/ok']);
});

test('a stored copy is served without building, and a POST neither reads nor writes the copy', async () => {
  const edge = fakeEdge();
  await viaEdge(req('/ok'), ctx, edge, async () => new Response('first'));
  await Promise.all(waits);
  let built = 0;
  const build = async () => (built++, new Response('second'));
  assert.equal(await (await viaEdge(req('/ok?x=1'), ctx, edge, build))!.text(), 'first');
  assert.equal(await (await viaEdge(req('/ok', 'HEAD'), ctx, edge, build))!.text(), 'first');
  assert.equal(built, 0);
  assert.equal(await (await viaEdge(req('/ok', 'POST'), ctx, edge, build))!.text(), 'second');
  assert.equal(built, 1);
});

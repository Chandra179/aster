import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyMethod } from './http.ts';

test('readOnlyMethod lets GET and HEAD through and turns every other method away with 405', async () => {
  for (const method of ['GET', 'HEAD']) assert.equal(readOnlyMethod(new Request('https://site.example/api/news', { method })), null);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = readOnlyMethod(new Request('https://site.example/api/news', { method }));
    assert.equal(res?.status, 405, method);
    assert.equal(res?.headers.get('allow'), 'GET, HEAD');
    assert.deepEqual(await res?.json(), { error: 'Method not allowed' });
  }
});

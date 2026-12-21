import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyMethod, readTextUpTo } from './http.ts';
import { endlessUpload } from '../test-support/test-upload.ts';

test('readOnlyMethod lets GET and HEAD through and turns every other method away with 405', async () => {
  for (const method of ['GET', 'HEAD']) assert.equal(readOnlyMethod(new Request('https://site.example/api/news', { method })), null);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const res = readOnlyMethod(new Request('https://site.example/api/news', { method }));
    assert.equal(res?.status, 405, method);
    assert.equal(res?.headers.get('allow'), 'GET, HEAD');
    assert.deepEqual(await res?.json(), { error: 'Method not allowed' });
  }
});

// ---- readTextUpTo ----

const upload = (body: BodyInit | null, headers: Record<string, string> = {}) => new Request('https://site.example/api/x', { method: 'POST', body, headers });

const endless = () => endlessUpload('https://site.example/api/x');

test('readTextUpTo returns the text of a body that fits, and an empty string for no body', async () => {
  assert.equal(await readTextUpTo(upload('{"a":1}'), 100), '{"a":1}');
  assert.equal(await readTextUpTo(upload(null), 100), '');
  assert.equal(await readTextUpTo(upload(''), 100), '');
});

test('readTextUpTo counts bytes, not characters', async () => {
  const text = '€'.repeat(10);
  assert.equal(text.length, 10);
  assert.equal(await readTextUpTo(upload(text), 30), text, 'exactly the limit still fits');
  assert.equal(await readTextUpTo(upload(text), 29), null, 'one byte over does not');
});

test('readTextUpTo refuses on the declared Content-Length without reading the body', async () => {
  const { seen, request } = endless();
  const declared = new Request(request, { headers: { 'content-length': '100000' } });
  assert.equal(await readTextUpTo(declared, 4096), null);
  assert.equal(declared.bodyUsed, false, 'the body was never read');
  assert.ok(seen.pulled <= 1, 'only the one piece a stream prepares by itself');
});

test('readTextUpTo stops reading a body with no (or a false) Content-Length as soon as it is over the limit', async () => {
  const { seen, request } = endless();
  assert.equal(await readTextUpTo(request, 4096), null);
  assert.ok(seen.pulled <= 8, `read ${seen.pulled} pieces of an endless body`);
  assert.equal(seen.cancelled, true, 'the upload was cancelled');

  const lying = endless();
  const request2 = new Request(lying.request, { headers: { 'content-length': '10' } });
  assert.equal(await readTextUpTo(request2, 4096), null);
  assert.equal(lying.seen.cancelled, true);
});

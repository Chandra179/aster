import { fetchMe, type Me } from './sync.ts';

// One /api/me request per page, shared by the header and the page script.
let me: Promise<Me> | undefined;
export const getMe = (): Promise<Me> => (me ??= fetchMe());

// A different tab can replace the shared session cookie between loading /api/me
// and sending any later batch. Let the Worker check the expected owner atomically.
export function forAccount(id: string, changed: () => void, request: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('x-aster-account', encodeURIComponent(id));
    const res = await request(input, { ...init, headers });
    if (res.status === 401) changed();
    return res;
  };
}

import { fetchMe, type Me } from './sync.ts';

// One /api/me request per page, shared by the header and the page script.
let me: Promise<Me> | undefined;
export const getMe = (): Promise<Me> => (me ??= fetchMe());

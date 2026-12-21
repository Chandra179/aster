// A request whose body never ends, for tests of the handlers that must refuse to read a body of any size. `seen` notes how
// many 1 KB pieces were asked for and whether the reader gave up on it. (A stream prepares its first piece by itself.)
export function endlessUpload(url: string, headers: Record<string, string> = {}) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      seen.pulled += 1;
      controller.enqueue(new Uint8Array(1024).fill(97));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { seen, request: new Request(url, { method: 'POST', headers, body, duplex: 'half' } as RequestInit) };
}

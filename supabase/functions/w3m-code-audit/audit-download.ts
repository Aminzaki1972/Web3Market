export async function readResponseBytesLimited(response: Response, maxBytes: number): Promise<{ bytes: Uint8Array | null; tooLarge: boolean }> {
  const limit = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : 0;
  const declared = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > limit) {
    try { await response.body?.cancel("Response exceeds configured byte limit"); } catch { /* best effort */ }
    return { bytes: null, tooLarge: true };
  }
  const reader = response.body?.getReader();
  if (!reader) return { bytes: null, tooLarge: false };
  let bytes = new Uint8Array(Math.min(limit, 64 * 1024));
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const nextTotal = total + value.byteLength;
      if (nextTotal > limit) {
        try { await reader.cancel("Response exceeds configured byte limit"); } catch { /* best effort */ }
        return { bytes: null, tooLarge: true };
      }
      if (nextTotal > bytes.byteLength) {
        const capacity = Math.min(limit, Math.max(nextTotal, bytes.byteLength * 2, 1));
        const grown = new Uint8Array(capacity);
        grown.set(bytes.subarray(0, total));
        bytes = grown;
      }
      bytes.set(value, total);
      total = nextTotal;
    }
  } catch (error) {
    try { await reader.cancel("Response read failed"); } catch { /* best effort */ }
    throw error;
  } finally {
    try { reader.releaseLock(); } catch { /* stream may already be released */ }
  }
  return { bytes: bytes.slice(0, total), tooLarge: false };
}

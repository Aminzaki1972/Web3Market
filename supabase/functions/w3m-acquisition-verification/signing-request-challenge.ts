// W3M Protocol V1 — server-only nonce commitment for canonical report signing.
// The nonce is generated only to create a one-use commitment inside reportHash.
// The device signs reportHash itself; no second challenge digest is derived.
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Generate a fresh 32-byte nonce, return only SHA-256(nonce), and clear the
 * working buffers. JavaScript runtimes cannot guarantee physical memory
 * zeroization; this is a best-effort lifetime reduction, not a hardware boundary.
 */
export async function createW3MSigningNonceCommitment(
  randomBytes: (target: Uint8Array) => Uint8Array = (target) => crypto.getRandomValues(target),
): Promise<string> {
  const target = new Uint8Array(32);
  let nonce: Uint8Array;
  try {
    nonce = randomBytes(target);
  } catch {
    target.fill(0);
    throw new Error("W3M_SIGNING_NONCE_RANDOMNESS_INVALID");
  }
  if (nonce !== target || nonce.length !== 32 || nonce.every((byte) => byte === 0)) {
    target.fill(0);
    if (nonce instanceof Uint8Array) nonce.fill(0);
    throw new Error("W3M_SIGNING_NONCE_RANDOMNESS_INVALID");
  }
  try {
    const copy = new Uint8Array(nonce);
    try {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer as ArrayBuffer));
      return toHex(digest);
    } finally {
      copy.fill(0);
    }
  } finally {
    nonce.fill(0);
  }
}

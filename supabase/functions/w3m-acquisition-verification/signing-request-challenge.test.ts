import { createW3MSigningNonceCommitment } from "./signing-request-challenge.ts";

Deno.test("nonce commitment returns only SHA-256 and zeroes the generated nonce", async () => {
  const captured: Uint8Array[] = [];
  const nonceHash = await createW3MSigningNonceCommitment((target) => {
    target.fill(9);
    captured.push(target);
    return target;
  });
  if (!/^[0-9a-f]{64}$/.test(nonceHash) || nonceHash === "0".repeat(64)) {
    throw new Error("Nonce commitment must be a non-zero SHA-256 hash.");
  }
  if (captured.length !== 1 || captured[0].some((byte) => byte !== 0)) {
    throw new Error("Generated nonce buffer must be zeroed before returning.");
  }
});

Deno.test("nonce commitment helper rejects invalid randomness", async () => {
  for (const random of [
    (target: Uint8Array) => { target.fill(0); return target; },
    (target: Uint8Array) => new Uint8Array(32).fill(1),
  ]) {
    let rejected = false;
    try { await createW3MSigningNonceCommitment(random); }
    catch { rejected = true; }
    if (!rejected) throw new Error("Invalid nonce randomness must be rejected.");
  }
});


Deno.test("nonce commitment clears its target when secure randomness throws", async () => {
  const captured: Uint8Array[] = [];
  let rejected = false;
  try {
    await createW3MSigningNonceCommitment((target) => {
      captured.push(target);
      throw new Error("randomness unavailable");
    });
  } catch {
    rejected = true;
  }
  if (!rejected || captured.length !== 1 || captured[0].some((byte) => byte !== 0)) {
    throw new Error("Randomness failure must clear the target and fail closed.");
  }
});

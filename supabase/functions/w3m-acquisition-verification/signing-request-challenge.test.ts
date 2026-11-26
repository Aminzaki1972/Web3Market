import { createW3MSigningChallenge, createW3MSigningNonceCommitment } from "./signing-request-challenge.ts";

const bindings = {
  dealId: "11111111-1111-4111-8111-111111111111",
  reportId: "22222222-2222-4222-8222-222222222222",
  reportHash: "a".repeat(64),
  evidenceRoot: "b".repeat(64),
  signerKeyId: "w3m-hardware-key-01",
};

Deno.test("challenge is deterministic for fixed nonce and bound to report and signer", async () => {
  const fixed = new Uint8Array(32).fill(7);
  const result = await createW3MSigningChallenge(bindings, (target) => {
    target.set(fixed);
    return target;
  });
  if (!/^[0-9a-f]{64}$/.test(result.nonceHash) ||
      !/^[0-9a-f]{64}$/.test(result.challengeDigest) ||
      result.algorithm !== "ECDSA_SECP256K1_KECCAK256_RAW_DIGEST") {
    throw new Error("Challenge output format invalid.");
  }
  const second = await createW3MSigningChallenge(bindings, (target) => {
    target.set(fixed);
    return target;
  });
  if (result.nonceHash !== second.nonceHash || result.challengeDigest !== second.challengeDigest) {
    throw new Error("Fixed nonce must produce deterministic challenge.");
  }
});

Deno.test("different nonces and report bindings produce different challenges", async () => {
  const a = await createW3MSigningChallenge(bindings, (target) => {
    target.fill(1);
    return target;
  });
  const b = await createW3MSigningChallenge(bindings, (target) => {
    target.fill(2);
    return target;
  });
  const changed = await createW3MSigningChallenge({ ...bindings, reportHash: "c".repeat(64) }, (target) => {
    target.fill(1);
    return target;
  });
  if (a.challengeDigest === b.challengeDigest || a.challengeDigest === changed.challengeDigest) {
    throw new Error("Challenge is not uniquely bound to nonce and report.");
  }
});

Deno.test("rejects invalid binding and broken randomness", async () => {
  const bad = [
    { ...bindings, dealId: "bad" },
    { ...bindings, reportId: "bad" },
    { ...bindings, reportHash: "bad" },
    { ...bindings, evidenceRoot: "bad" },
    { ...bindings, signerKeyId: "!" },
  ];
  for (const value of bad) {
    let rejected = false;
    try { await createW3MSigningChallenge(value, (target) => target.fill(1)); }
    catch { rejected = true; }
    if (!rejected) throw new Error("Invalid challenge binding accepted.");
  }
  for (const random of [
    () => new Uint8Array(31),
    (target: Uint8Array) => { target.fill(0); return target; },
  ]) {
    let rejected = false;
    try { await createW3MSigningChallenge(bindings, random); }
    catch { rejected = true; }
    if (!rejected) throw new Error("Invalid nonce randomness accepted.");
  }
});


Deno.test("nonce commitment helper returns only SHA-256 and zeroes the generated nonce", async () => {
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

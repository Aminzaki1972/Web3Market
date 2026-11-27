import {
  consumeW3MSigningRequest,
  createW3MSigningRequestLifecycle,
  declineW3MSigningRequest,
  expireW3MSigningRequest,
  markW3MSigningRequestVerified,
  type W3MSigningRequestLifecycle,
  type W3MVerifiedSignatureEvidence,
} from "./signing-request-lifecycle.ts";

const NOW = "2026-11-26T20:00:00.000Z";
const BEFORE_EXPIRY = "2026-11-26T20:04:00.000Z";
const AFTER_EXPIRY = "2026-11-26T20:05:00.000Z";
const UUID_REQUEST = "11111111-1111-4111-8111-111111111111";
const UUID_DEAL = "22222222-2222-4222-8222-222222222222";
const UUID_REPORT = "33333333-3333-4333-8333-333333333333";
const HASH = "a".repeat(64);
const ADDRESS = "0x1111111111111111111111111111111111111111";

function create(): W3MSigningRequestLifecycle {
  return createW3MSigningRequestLifecycle({
    requestId: UUID_REQUEST,
    dealId: UUID_DEAL,
    reportId: UUID_REPORT,
    reportHash: HASH,
    evidenceRoot: "b".repeat(64),
    signerKeyId: "w3m-report-key-v1",
    nonceHash: "c".repeat(64),
    createdAt: NOW,
    expiresAt: AFTER_EXPIRY,
  });
}

function verifiedEvidence(overrides: Partial<W3MVerifiedSignatureEvidence> = {}): W3MVerifiedSignatureEvidence {
  return {
    signatureHash: "d".repeat(64),
    signerKeyId: "w3m-report-key-v1",
    recoveredAddress: ADDRESS,
    expectedSignerAddress: ADDRESS,
    verifiedAt: BEFORE_EXPIRY,
    ...overrides,
  };
}

function mustAccept<T extends { accepted: boolean }>(result: T): asserts result is T & { accepted: true } {
  if (!result.accepted) throw new Error("Expected accepted transition: " + JSON.stringify(result));
}

Deno.test("signing request starts pending with no signature or consumption metadata", () => {
  const request = create();
  if (request.status !== "PENDING" || request.signatureHash !== null ||
      request.consumedAt !== null || request.consumedReportId !== null) {
    throw new Error("New signing request must be pending and unsigned.");
  }
});

Deno.test("request lifetime is bounded to five minutes", () => {
  let rejected = false;
  try {
    createW3MSigningRequestLifecycle({
      requestId: UUID_REQUEST, dealId: UUID_DEAL, reportId: UUID_REPORT,
      reportHash: HASH, evidenceRoot: HASH, signerKeyId: "w3m-report-key-v1",
      nonceHash: HASH, createdAt: NOW, expiresAt: "2026-11-26T20:05:01.000Z",
    });
  } catch { rejected = true; }
  if (!rejected) throw new Error("A signing request longer than five minutes must be rejected.");
});

Deno.test("signature acceptance requires matching key and recovered trusted address", () => {
  const mismatch = markW3MSigningRequestVerified(
    create(), verifiedEvidence({ recoveredAddress: "0x2222222222222222222222222222222222222222" }),
    BEFORE_EXPIRY,
  );
  if (mismatch.accepted || mismatch.code !== "RECOVERED_SIGNER_MISMATCH") {
    throw new Error("A different recovered signer must be rejected.");
  }
  const keyMismatch = markW3MSigningRequestVerified(
    create(), verifiedEvidence({ signerKeyId: "another-key" }), BEFORE_EXPIRY,
  );
  if (keyMismatch.accepted || keyMismatch.code !== "SIGNER_KEY_ID_MISMATCH") {
    throw new Error("A different signer key must be rejected.");
  }
});

Deno.test("expired signature response cannot advance the request", () => {
  const result = markW3MSigningRequestVerified(create(), verifiedEvidence(), AFTER_EXPIRY);
  if (result.accepted || result.code !== "SIGNING_REQUEST_EXPIRED_OR_INVALID_TIME") {
    throw new Error("An expired request must not accept a signature.");
  }
});

Deno.test("signature verification and report consumption are separate transitions", () => {
  const verified = markW3MSigningRequestVerified(create(), verifiedEvidence(), BEFORE_EXPIRY);
  mustAccept(verified);
  if (verified.request.status !== "SIGNATURE_VERIFIED") throw new Error("Expected verified signature state.");
  const consumed = consumeW3MSigningRequest(verified.request, UUID_REPORT, BEFORE_EXPIRY);
  mustAccept(consumed);
  if (consumed.request.status !== "CONSUMED" || consumed.request.consumedReportId !== UUID_REPORT) {
    throw new Error("Expected request consumption bound to the exact report.");
  }
});

Deno.test("consumption is idempotent only for the same report and rejects replay conflicts", () => {
  const verified = markW3MSigningRequestVerified(create(), verifiedEvidence(), BEFORE_EXPIRY);
  mustAccept(verified);
  const first = consumeW3MSigningRequest(verified.request, UUID_REPORT, BEFORE_EXPIRY);
  mustAccept(first);
  const replay = consumeW3MSigningRequest(first.request, UUID_REPORT, BEFORE_EXPIRY);
  mustAccept(replay);
  if (!replay.idempotent) throw new Error("Same-report retry should be idempotent.");
  const conflict = consumeW3MSigningRequest(
    first.request, "44444444-4444-4444-8444-444444444444", BEFORE_EXPIRY,
  );
  if (conflict.accepted || conflict.code !== "SIGNING_REQUEST_REPLAY_CONFLICT") {
    throw new Error("A consumed request must not authorize another report.");
  }
});

Deno.test("request cannot be consumed before server signature verification", () => {
  const result = consumeW3MSigningRequest(create(), UUID_REPORT, BEFORE_EXPIRY);
  if (result.accepted || result.code !== "SIGNING_REQUEST_SIGNATURE_NOT_VERIFIED") {
    throw new Error("Unsigned request must not be consumed.");
  }
});

Deno.test("declined request is terminal and cannot later be verified", () => {
  const declined = declineW3MSigningRequest(create(), BEFORE_EXPIRY);
  mustAccept(declined);
  if (declined.request.status !== "DECLINED") throw new Error("Expected declined state.");
  const verified = markW3MSigningRequestVerified(declined.request, verifiedEvidence(), BEFORE_EXPIRY);
  if (verified.accepted) throw new Error("Declined request must not later become verified.");
});

Deno.test("pending and verified requests expire at the deadline", () => {
  const pendingExpired = expireW3MSigningRequest(create(), AFTER_EXPIRY);
  mustAccept(pendingExpired);
  if (pendingExpired.request.status !== "EXPIRED") throw new Error("Pending request should expire.");

  const verified = markW3MSigningRequestVerified(create(), verifiedEvidence(), BEFORE_EXPIRY);
  mustAccept(verified);
  const verifiedExpired = expireW3MSigningRequest(verified.request, AFTER_EXPIRY);
  mustAccept(verifiedExpired);
  if (verifiedExpired.request.status !== "EXPIRED") throw new Error("Unconsumed verified request should expire.");
});

Deno.test("request cannot be consumed after its expiry deadline", () => {
  const verified = markW3MSigningRequestVerified(create(), verifiedEvidence(), BEFORE_EXPIRY);
  mustAccept(verified);
  const expired = consumeW3MSigningRequest(verified.request, UUID_REPORT, AFTER_EXPIRY);
  if (expired.accepted || expired.code !== "SIGNING_REQUEST_EXPIRED_BEFORE_CONSUMPTION") {
    throw new Error("Late persistence must not consume an expired request.");
  }
});

// W3M Protocol V1 — signed domain-asset reference and registrar policy boundary.
// This module validates the signed inventory reference only. It does not query RDAP,
// authenticate to a registrar, prove registrant identity, or verify a transfer.

import {
  getRegistrarIntegrationProfile,
  resolveRegistrarPolicyScope,
  resolveRegistrarProvider,
  type RegistrarPolicyScope,
  type RegistrarProviderId,
} from "./registrar-capability-registry.ts";

const ASCII_FQDN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:\\d{1,3}\\.){3}\\d{1,3}$/;

/**
 * Domain providerAssetRef is the exact FQDN, not a URL, nameserver, hosting
 * account, or user-entered dashboard link. Internationalized names must already
 * be represented as their canonical IDNA A-label (punycode) form.
 */
export function canonicalizeDomainAssetReference(
  provider: string,
  reference: string,
): string {
  if (provider !== provider.toLowerCase() ||
      !["nicenic", "godaddy", "namecheap", "cloudflare", "porkbun", "dynadot", "namecom"].includes(provider)) {
    throw new Error("DOMAIN asset provider must be a canonical supported registrar identifier.");
  }
  if (reference !== reference.toLowerCase() ||
      reference.endsWith(".") ||
      !ASCII_FQDN.test(reference) ||
      IPV4.test(reference) ||
      reference.split(".").some((label) => label.startsWith("xn--") && label.length < 5)) {
    throw new Error("DOMAIN asset reference must be one exact lowercase ASCII FQDN in canonical IDNA form.");
  }
  return reference;
}

export interface DomainRegistrarPolicyInput {
  expectedProviderId: RegistrarProviderId;
  registrarName: string;
  registrarIanaId?: string | null;
  identitySource: "AUTHORITATIVE_REGISTRY" | "SELLER_DECLARATION";
  tldCategory: "GTLD" | "CCTLD" | "UNKNOWN";
  registryPolicyVerified: boolean;
}

export interface DomainRegistrarPolicyDecision {
  status: "READ_ONLY_EVIDENCE_ELIGIBLE" | "REVIEW_REQUIRED";
  providerId: RegistrarProviderId;
  integrationStatus: string;
  policyScope: RegistrarPolicyScope;
  identityProofStatus: "MISSING_TRUSTED_PROOF";
  reason: string;
}

/**
 * IMPORTANT: identitySource is caller-provided metadata, not proof of provenance.
 * The current V1 branch has no trusted RDAP/registry proof issuer. Therefore this
 * evaluator deliberately cannot return READ_ONLY_EVIDENCE_ELIGIBLE, even when a
 * caller labels a registrar name AUTHORITATIVE_REGISTRY or supplies an IANA ID.
 *
 * A future server-only lookup component must issue a validated proof bound to
 * the exact FQDN, registrar name/ID, source record fingerprint, freshness, and
 * canonical provider mapping before this gate can be opened.
 *
 * This decision is never a transfer-completion or settlement decision.
 */
export function evaluateDomainRegistrarPolicy(
  input: DomainRegistrarPolicyInput,
): DomainRegistrarPolicyDecision {
  // This is only a candidate mapping for diagnostics. It is not authenticated identity.
  const providerId = resolveRegistrarProvider({
    registrarName: input.registrarName,
    registrarIanaId: input.registrarIanaId,
    identitySource: input.identitySource,
  });
  const profile = getRegistrarIntegrationProfile(providerId);
  const policyScope = resolveRegistrarPolicyScope({
    tldCategory: input.tldCategory,
    registryPolicyVerified: input.registryPolicyVerified,
  });

  // Fail closed until a real server-issued authoritative identity proof exists.
  const trustedIdentityProofAvailable = false;
  const eligible = trustedIdentityProofAvailable &&
    providerId !== "unknown" &&
    providerId === input.expectedProviderId &&
    profile.integrationStatus === "READ_ONLY_VERIFIED" &&
    policyScope !== "UNRESOLVED";

  return {
    status: eligible ? "READ_ONLY_EVIDENCE_ELIGIBLE" : "REVIEW_REQUIRED",
    providerId,
    integrationStatus: profile.integrationStatus,
    policyScope,
    identityProofStatus: "MISSING_TRUSTED_PROOF",
    reason: eligible
      ? "Registrar identity and TLD policy are resolved for read-only evidence collection only."
      : "A caller-supplied identity label or IANA ID is not an authoritative proof; domain acquisition remains review-required until a trusted server-side lookup verifies the exact FQDN and registrar identity.",
  };
}

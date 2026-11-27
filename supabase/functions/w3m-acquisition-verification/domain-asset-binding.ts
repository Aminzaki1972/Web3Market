// W3M Protocol V1 — signed domain-asset reference and registrar policy boundary.
// This module validates the signed inventory reference only. It does not query RDAP,
// authenticate to a registrar, prove registrant identity, or verify a transfer.

import {
  getRegistrarIntegrationProfile,
  resolveRegistrarPolicyScope,
  resolveRegistrarProviderCandidate,
  type RegistrarPolicyScope,
  type RegistrarProviderId,
} from "./registrar-capability-registry.ts";

const ASCII_FQDN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export type DomainTldPolicyGuard =
  | "EG_REGISTRY_CONFIRMATION_REQUIRED"
  | "STANDARD_POLICY_LOOKUP_REQUIRED";

/**
 * .eg and every delegated namespace beneath it require the Egyptian registry's
 * own policy review. The current registry record exposes no RDAP base URL, and
 * the official terms restrict registration for later trading/renting. This
 * classifier is a hold signal only; it never authorizes or executes a transfer.
 */
export function classifyDomainTldPolicyGuard(fqdn: string): DomainTldPolicyGuard {
  const normalized = fqdn.trim().toLowerCase().replace(/\.$/, "");
  return normalized === "eg" || normalized.endsWith(".eg")
    ? "EG_REGISTRY_CONFIRMATION_REQUIRED"
    : "STANDARD_POLICY_LOOKUP_REQUIRED";
}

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
  status: "REVIEW_REQUIRED";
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
  // Candidate mapping is diagnostic only; the trusted proof gate below remains closed.
  const providerId = resolveRegistrarProviderCandidate(input.registrarName);
  const profile = getRegistrarIntegrationProfile(providerId);
  // A caller-supplied boolean is not proof that a TLD policy was verified.
  // Until a server-issued registry-policy snapshot exists, ccTLD policy stays unresolved.
  const policyScope = resolveRegistrarPolicyScope({
    tldCategory: input.tldCategory,
    registryPolicyVerified: false,
  });

  return {
    status: "REVIEW_REQUIRED",
    providerId,
    integrationStatus: profile.integrationStatus,
    policyScope,
    identityProofStatus: "MISSING_TRUSTED_PROOF",
    reason: "Registrar identity and TLD policy have no trusted server-issued proof; caller labels, IANA IDs, and booleans are ignored. Domain acquisition remains review-required.",
  };
}

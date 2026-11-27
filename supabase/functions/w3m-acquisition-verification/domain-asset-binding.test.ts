import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { canonicalizeDomainAssetReference, evaluateDomainRegistrarPolicy } from "./domain-asset-binding.ts";

Deno.test("canonical domain references require an exact lowercase IDNA FQDN", () => {
  assertEquals(canonicalizeDomainAssetReference("nicenic", "example.com"), "example.com");
  assertEquals(canonicalizeDomainAssetReference("namecheap", "xn--bcher-kva.example"), "xn--bcher-kva.example");
  for (const value of ["https://example.com", "Example.com", "example.com.", "*.example.com", "example..com", "bücher.example"]) {
    assertThrows(() => canonicalizeDomainAssetReference("nicenic", value));
  }
  assertThrows(() => canonicalizeDomainAssetReference("unknown", "example.com"));
});

Deno.test("caller-supplied authoritative labels and IANA IDs never create registrar proof", () => {
  const labelledAuthoritative = evaluateDomainRegistrarPolicy({
    expectedProviderId: "nicenic",
    registrarName: "NiceNIC",
    registrarIanaId: "12345",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "GTLD",
    registryPolicyVerified: false,
  });
  assertEquals(labelledAuthoritative.providerId, "nicenic");
  assertEquals(labelledAuthoritative.status, "REVIEW_REQUIRED");
  assertEquals(labelledAuthoritative.identityProofStatus, "MISSING_TRUSTED_PROOF");
  assertEquals(labelledAuthoritative.policyScope, "ICANN_GTLDS");

  const sellerClaim = evaluateDomainRegistrarPolicy({
    expectedProviderId: "nicenic",
    registrarName: "NiceNIC",
    registrarIanaId: "12345",
    identitySource: "SELLER_DECLARATION",
    tldCategory: "GTLD",
    registryPolicyVerified: false,
  });
  assertEquals(sellerClaim.status, "REVIEW_REQUIRED");

  const unresolvedCcTld = evaluateDomainRegistrarPolicy({
    expectedProviderId: "nicenic",
    registrarName: "NiceNIC",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "CCTLD",
    registryPolicyVerified: false,
  });
  assertEquals(unresolvedCcTld.status, "REVIEW_REQUIRED");
  assertEquals(unresolvedCcTld.policyScope, "UNRESOLVED");

  const plannedRegistrar = evaluateDomainRegistrarPolicy({
    expectedProviderId: "godaddy",
    registrarName: "GoDaddy",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "GTLD",
    registryPolicyVerified: false,
  });
  assertEquals(plannedRegistrar.status, "REVIEW_REQUIRED");
});

import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import { canonicalizeDomainAssetReference, classifyDomainTldPolicyGuard, evaluateDomainRegistrarPolicy } from "./domain-asset-binding.ts";

Deno.test("canonical domain references require an exact lowercase IDNA FQDN", () => {
  assertEquals(canonicalizeDomainAssetReference("nicenic", "example.com"), "example.com");
  assertEquals(canonicalizeDomainAssetReference("namecheap", "xn--bcher-kva.example"), "xn--bcher-kva.example");
  for (const value of ["https://example.com", "Example.com", "example.com.", "*.example.com", "example..com", "bücher.example"]) {
    assertThrows(() => canonicalizeDomainAssetReference("nicenic", value));
  }
  assertThrows(() => canonicalizeDomainAssetReference("unknown", "example.com"));
});


Deno.test(".eg namespaces require Egyptian registry-specific review", () => {
  for (const domain of ["example.eg", "example.com.eg", "example.edu.eg", "xn--mgbh0fb.eg"]) {
    assertEquals(classifyDomainTldPolicyGuard(domain), "EG_REGISTRY_CONFIRMATION_REQUIRED");
  }
  assertEquals(classifyDomainTldPolicyGuard("example.com"), "STANDARD_POLICY_LOOKUP_REQUIRED");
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

  const forgedCcTldPolicyFlag = evaluateDomainRegistrarPolicy({
    expectedProviderId: "nicenic",
    registrarName: "NiceNIC",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "CCTLD",
    registryPolicyVerified: true,
  });
  assertEquals(forgedCcTldPolicyFlag.status, "REVIEW_REQUIRED");
  assertEquals(forgedCcTldPolicyFlag.policyScope, "UNRESOLVED");

  const mismatchedRegistrar = evaluateDomainRegistrarPolicy({
    expectedProviderId: "nicenic",
    registrarName: "GoDaddy",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "GTLD",
    registryPolicyVerified: true,
  });
  assertEquals(mismatchedRegistrar.providerId, "godaddy");
  assertEquals(mismatchedRegistrar.status, "REVIEW_REQUIRED");

  const unknownRegistrar = evaluateDomainRegistrarPolicy({
    expectedProviderId: "nicenic",
    registrarName: "Unknown DNS Provider",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "UNKNOWN",
    registryPolicyVerified: true,
  });
  assertEquals(unknownRegistrar.providerId, "unknown");
  assertEquals(unknownRegistrar.status, "REVIEW_REQUIRED");
  assertEquals(unknownRegistrar.policyScope, "UNRESOLVED");

  const plannedRegistrar = evaluateDomainRegistrarPolicy({
    expectedProviderId: "godaddy",
    registrarName: "GoDaddy",
    identitySource: "AUTHORITATIVE_REGISTRY",
    tldCategory: "GTLD",
    registryPolicyVerified: false,
  });
  assertEquals(plannedRegistrar.status, "REVIEW_REQUIRED");
});

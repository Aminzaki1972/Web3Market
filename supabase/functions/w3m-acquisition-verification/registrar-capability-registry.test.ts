import {
  evaluateRegistrarCapability,
  getRegistrarIntegrationProfile,
  resolveRegistrarPolicyScope,
  resolveRegistrarProvider,
  resolveRegistrarProviderCandidate,
} from "./registrar-capability-registry.ts";

Deno.test("registrar labels are candidates only; no caller metadata establishes authority", () => {
  if (resolveRegistrarProviderCandidate("GoDaddy") !== "godaddy" ||
      resolveRegistrarProviderCandidate("Cloudflare Registrar") !== "cloudflare" ||
      resolveRegistrarProviderCandidate("Nice NIC") !== "nicenic" ||
      resolveRegistrarProviderCandidate("Unknown DNS Host") !== "unknown") {
    throw new Error("Diagnostic registrar candidate mapping is not exact and deterministic.");
  }
  for (const identitySource of ["AUTHORITATIVE_REGISTRY", "SELLER_DECLARATION"] as const) {
    if (resolveRegistrarProvider({
      registrarName: "GoDaddy",
      registrarIanaId: "999999",
      identitySource,
    }) !== "unknown") {
      throw new Error("Caller-provided name, source label, or IANA ID must never establish authoritative identity.");
    }
  }
});

Deno.test("NiceNIC exposes only currently implemented read-only capabilities", () => {
  const profile = getRegistrarIntegrationProfile("nicenic");
  if (profile.integrationStatus !== "READ_ONLY_VERIFIED" ||
      !evaluateRegistrarCapability("nicenic", "readDomainDetails").allowed ||
      !evaluateRegistrarCapability("nicenic", "readAccountMembership").allowed ||
      evaluateRegistrarCapability("nicenic", "verifyBuyerControl").allowed ||
      evaluateRegistrarCapability("nicenic", "requestInterRegistrarTransfer").allowed ||
      evaluateRegistrarCapability("nicenic", "confirmInterRegistrarTransfer").allowed ||
      evaluateRegistrarCapability("nicenic", "changeRegistrant").allowed ||
      evaluateRegistrarCapability("nicenic", "updateNameservers").allowed) {
    throw new Error("NiceNIC capabilities overstate the current read-only adapter.");
  }
});

Deno.test("planned registrar providers fail closed until their adapters are implemented", () => {
  for (const provider of ["godaddy", "namecheap", "cloudflare", "porkbun", "dynadot", "namecom"] as const) {
    const profile = getRegistrarIntegrationProfile(provider);
    if (profile.integrationStatus !== "PLANNED_NOT_INTEGRATED" ||
        evaluateRegistrarCapability(provider, "readDomainDetails").allowed ||
        evaluateRegistrarCapability(provider, "requestInterRegistrarTransfer").allowed ||
        evaluateRegistrarCapability(provider, "verifyBuyerControl").allowed) {
      throw new Error(`Unimplemented registrar ${provider} must not expose executable capabilities.`);
    }
  }
});

Deno.test("unknown registrars cannot produce domain transfer capabilities", () => {
  const profile = getRegistrarIntegrationProfile("unknown");
  if (profile.integrationStatus !== "UNSUPPORTED" ||
      evaluateRegistrarCapability("unknown", "readDomainDetails").allowed ||
      evaluateRegistrarCapability("unknown", "requestInterRegistrarTransfer").allowed) {
    throw new Error("Unknown registrar must remain unsupported.");
  }
});

Deno.test("ICANN gTLD policy is not silently applied to ccTLD or unknown suffixes", () => {
  if (resolveRegistrarPolicyScope({ tldCategory: "GTLD", registryPolicyVerified: false }) !== "ICANN_GTLDS" ||
      resolveRegistrarPolicyScope({ tldCategory: "CCTLD", registryPolicyVerified: false }) !== "UNRESOLVED" ||
      resolveRegistrarPolicyScope({ tldCategory: "CCTLD", registryPolicyVerified: true }) !== "REGISTRY_SPECIFIC" ||
      resolveRegistrarPolicyScope({ tldCategory: "UNKNOWN", registryPolicyVerified: true }) !== "UNRESOLVED") {
    throw new Error("TLD policy scope must fail closed when registry policy is unknown.");
  }
});

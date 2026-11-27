import {
  evaluateRegistrarCapability,
  getRegistrarIntegrationProfile,
  resolveRegistrarPolicyScope,
  resolveRegistrarProvider,
} from "./registrar-capability-registry.ts";

Deno.test("exact registrar labels resolve without confusing DNS providers with registrars", () => {
  if (resolveRegistrarProvider({ registrarName: "GoDaddy" }) !== "godaddy" ||
      resolveRegistrarProvider({ registrarName: "Cloudflare Registrar" }) !== "cloudflare" ||
      resolveRegistrarProvider({ registrarName: "Nice NIC" }) !== "nicenic" ||
      resolveRegistrarProvider({ registrarName: "Unknown DNS Host" }) !== "unknown") {
    throw new Error("Registrar label resolution is not exact and deterministic.");
  }
});

Deno.test("NiceNIC exposes only currently implemented read-only capabilities", () => {
  const profile = getRegistrarIntegrationProfile("nicenic");
  if (profile.integrationStatus !== "READ_ONLY_VERIFIED" ||
      !evaluateRegistrarCapability("nicenic", "readDomainDetails").allowed ||
      !evaluateRegistrarCapability("nicenic", "readAccountMembership").allowed ||
      !evaluateRegistrarCapability("nicenic", "verifyBuyerControl").allowed ||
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

// W3M Protocol V1 — registrar interoperability capability registry.
// This is a policy/dispatch boundary only. It does not authenticate to registrars,
// reveal credentials, request authorization codes, change registrants, or transfer domains.

export const W3M_REGISTRAR_REGISTRY_VERSION = "w3m-registrar-capability-registry-1.0.0";
export const NICENIC_PROVIDER_ID = "nicenic" as const;

export type RegistrarProviderId =
  | "nicenic"
  | "godaddy"
  | "namecheap"
  | "cloudflare"
  | "porkbun"
  | "dynadot"
  | "namecom"
  | "unknown";

export type RegistrarIntegrationStatus =
  | "READ_ONLY_VERIFIED"
  | "WRITE_CAPABILITIES_VERIFIED"
  | "PLANNED_NOT_INTEGRATED"
  | "UNSUPPORTED";

export type RegistrarPolicyScope =
  | "ICANN_GTLDS"
  | "REGISTRY_SPECIFIC"
  | "UNRESOLVED";

export interface RegistrarCapabilities {
  readDomainDetails: boolean;
  readAccountMembership: boolean;
  verifyRegistrantIdentity: "INDEPENDENT_VERIFIER_REQUIRED" | "NOT_IMPLEMENTED";
  requestInterRegistrarTransfer: boolean;
  confirmInterRegistrarTransfer: boolean;
  changeRegistrant: boolean;
  verifyBuyerControl: boolean;
  updateNameservers: boolean;
}

export interface RegistrarIntegrationProfile {
  providerId: RegistrarProviderId;
  displayName: string;
  integrationStatus: RegistrarIntegrationStatus;
  capabilities: RegistrarCapabilities;
  notes: string[];
}

const NO_CAPABILITIES: RegistrarCapabilities = {
  readDomainDetails: false,
  readAccountMembership: false,
  verifyRegistrantIdentity: "NOT_IMPLEMENTED",
  requestInterRegistrarTransfer: false,
  confirmInterRegistrarTransfer: false,
  changeRegistrant: false,
  verifyBuyerControl: false,
  updateNameservers: false,
};

const PROFILES: Record<Exclude<RegistrarProviderId, "unknown">, RegistrarIntegrationProfile> = {
  nicenic: {
    providerId: "nicenic",
    displayName: "NiceNIC",
    integrationStatus: "READ_ONLY_VERIFIED",
    capabilities: {
      readDomainDetails: true,
      readAccountMembership: true,
      verifyRegistrantIdentity: "INDEPENDENT_VERIFIER_REQUIRED",
      requestInterRegistrarTransfer: false,
      confirmInterRegistrarTransfer: false,
      changeRegistrant: false,
      verifyBuyerControl: false,
      updateNameservers: false,
    },
    notes: [
      "Current adapter reads domain details and paginated account membership only.",
      "Registrant identity requires a separate trusted verifier.",
      "No registrar transfer, registrant update, DNS change, or paid action is implemented.",
    ],
  },
  godaddy: {
    providerId: "godaddy",
    displayName: "GoDaddy",
    integrationStatus: "PLANNED_NOT_INTEGRATED",
    capabilities: { ...NO_CAPABILITIES },
    notes: ["Provider-specific API and permission review is required before implementation."],
  },
  namecheap: {
    providerId: "namecheap",
    displayName: "Namecheap",
    integrationStatus: "PLANNED_NOT_INTEGRATED",
    capabilities: { ...NO_CAPABILITIES },
    notes: ["Provider-specific API and permission review is required before implementation."],
  },
  cloudflare: {
    providerId: "cloudflare",
    displayName: "Cloudflare Registrar",
    integrationStatus: "PLANNED_NOT_INTEGRATED",
    capabilities: { ...NO_CAPABILITIES },
    notes: ["Registrar API availability does not imply transfer or registrant-change support."],
  },
  porkbun: {
    providerId: "porkbun",
    displayName: "Porkbun",
    integrationStatus: "PLANNED_NOT_INTEGRATED",
    capabilities: { ...NO_CAPABILITIES },
    notes: ["Provider-specific API and permission review is required before implementation."],
  },
  dynadot: {
    providerId: "dynadot",
    displayName: "Dynadot",
    integrationStatus: "PLANNED_NOT_INTEGRATED",
    capabilities: { ...NO_CAPABILITIES },
    notes: ["Provider-specific API and permission review is required before implementation."],
  },
  namecom: {
    providerId: "namecom",
    displayName: "Name.com",
    integrationStatus: "PLANNED_NOT_INTEGRATED",
    capabilities: { ...NO_CAPABILITIES },
    notes: ["Provider-specific API and permission review is required before implementation."],
  },
};

const ALIASES: Record<string, RegistrarProviderId> = {
  nicenic: "nicenic",
  "nice nic": "nicenic",
  "godaddy": "godaddy",
  "go daddy": "godaddy",
  "namecheap": "namecheap",
  "cloudflare": "cloudflare",
  "cloudflare registrar": "cloudflare",
  "porkbun": "porkbun",
  "dynadot": "dynadot",
  "name.com": "namecom",
  "namecom": "namecom",
};

function normalizeProviderLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Map a display label to a candidate adapter for diagnostics only.
 * This function MUST NOT be used as proof of registrar identity.
 */
export function resolveRegistrarProviderCandidate(registrarName: string): RegistrarProviderId {
  const name = normalizeProviderLabel(registrarName);
  return ALIASES[name] ?? "unknown";
}

/**
 * No trusted server-side RDAP/registry proof issuer is integrated in V1 yet.
 * Therefore untrusted inputs (including identitySource labels and IANA IDs)
 * can never resolve an authoritative registrar provider.
 */
export function resolveRegistrarProvider(_input: {
  registrarName: string;
  registrarIanaId?: string | null;
  identitySource: "AUTHORITATIVE_REGISTRY" | "SELLER_DECLARATION";
}): RegistrarProviderId {
  return "unknown";
}

export function getRegistrarIntegrationProfile(
  providerId: RegistrarProviderId,
): RegistrarIntegrationProfile {
  if (providerId === "unknown") {
    return {
      providerId: "unknown",
      displayName: "Unrecognized registrar",
      integrationStatus: "UNSUPPORTED",
      capabilities: { ...NO_CAPABILITIES },
      notes: ["Registrar identity or adapter is not recognized; acquisition verification must remain blocked or review-required."],
    };
  }
  const profile = PROFILES[providerId];
  return { ...profile, capabilities: { ...profile.capabilities }, notes: [...profile.notes] };
}

export type RegistrarCapability =
  | "readDomainDetails"
  | "readAccountMembership"
  | "requestInterRegistrarTransfer"
  | "confirmInterRegistrarTransfer"
  | "changeRegistrant"
  | "verifyBuyerControl"
  | "updateNameservers";

export interface RegistrarCapabilityDecision {
  allowed: boolean;
  providerId: RegistrarProviderId;
  capability: RegistrarCapability;
  reason: string;
}

/** A capability is allowed only when explicitly implemented in this registry. */
export function evaluateRegistrarCapability(
  providerId: RegistrarProviderId,
  capability: RegistrarCapability,
): RegistrarCapabilityDecision {
  const profile = getRegistrarIntegrationProfile(providerId);
  const integrationVerified = profile.integrationStatus === "READ_ONLY_VERIFIED" ||
    profile.integrationStatus === "WRITE_CAPABILITIES_VERIFIED";
  const allowed = integrationVerified && profile.capabilities[capability] === true;
  return {
    allowed,
    providerId,
    capability,
    reason: allowed
      ? "Capability is explicitly implemented by the verified provider adapter."
      : "Capability is not implemented for this provider; no transfer or ownership claim may be inferred.",
  };
}

/**
 * ICANN transfer policy is scoped to applicable gTLDs. ccTLDs and unknown
 * suffixes require their own registry policy; never assume gTLD rules apply.
 */
export function resolveRegistrarPolicyScope(input: {
  tldCategory: "GTLD" | "CCTLD" | "UNKNOWN";
  registryPolicyVerified: boolean;
}): RegistrarPolicyScope {
  if (input.tldCategory === "GTLD") return "ICANN_GTLDS";
  if (input.tldCategory === "CCTLD" && input.registryPolicyVerified) return "REGISTRY_SPECIFIC";
  return "UNRESOLVED";
}

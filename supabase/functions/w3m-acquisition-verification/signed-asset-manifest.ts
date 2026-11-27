import { canonicalizeDomainAssetReference } from "./domain-asset-binding.ts";
import {
  applyAssetTransferEvent,
  createAssetTransferState,
  evaluateAssetPortfolio,
  type AssetPortfolioDecision,
  type AssetTransferDefinition,
  type AssetTransferEvent,
  type AssetTransferState,
} from "./asset-transfer-orchestrator.ts";

// W3M Protocol V1 — deterministic signed asset manifest contract.
// Pure validation/canonicalization only. It does not load assets, call providers,
// mutate database state, transfer assets, or assert that any ownership is verified.

export const W3M_ASSET_MANIFEST_SCHEMA_VERSION = 1 as const;

export type SignedAssetKind =
  | "GITHUB_REPOSITORY"
  | "DOMAIN"
  | "BLOCKCHAIN_WALLET"
  | "SMART_CONTRACT"
  | "HOSTING_ACCOUNT"
  | "CLOUD_RESOURCE"
  | "OTHER";

export interface SignedAssetManifestEntry {
  assetId: string;
  kind: SignedAssetKind;
  provider: string;
  providerAssetRef: string;
  sellerIdentity: string;
  buyerIdentity: string;
  mandatory: boolean;
}

export interface SignedAssetManifestInput {
  schemaVersion: 1;
  assets: SignedAssetManifestEntry[];
}

export interface CanonicalSignedAssetManifest {
  schemaVersion: 1;
  assets: SignedAssetManifestEntry[];
}

export interface SignedAssetManifestParties {
  sellerId: string;
  buyerId: string;
}

const ASSET_KINDS = new Set<SignedAssetKind>([
  "GITHUB_REPOSITORY",
  "DOMAIN",
  "BLOCKCHAIN_WALLET",
  "SMART_CONTRACT",
  "HOSTING_ACCOUNT",
  "CLOUD_RESOURCE",
  "OTHER",
]);
export const W3M_SIGNED_ASSET_PROVIDER_ALLOWLIST = new Set([
  "github", "nicenic", "cloudflare", "namecheap", "godaddy", "porkbun", "dynadot", "namecom",
  "aws", "vercel", "netlify", "bnb-chain",
]);
const ENTRY_KEYS = new Set([
  "assetId", "kind", "provider", "providerAssetRef",
  "sellerIdentity", "buyerIdentity", "mandatory",
]);

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new Error(label + " must be a non-empty string of at most " + maxLength + " characters.");
  }
  if (value !== value.trim()) throw new Error(label + " must not contain surrounding whitespace.");
  return value;
}

function providerId(value: unknown): string {
  const provider = requiredText(value, "Asset provider", 64);
  if (!/^[a-z][a-z0-9._-]*$/.test(provider) || !W3M_SIGNED_ASSET_PROVIDER_ALLOWLIST.has(provider)) {
    throw new Error("Asset provider is not in the W3M V1 provider allowlist.");
  }
  return provider;
}

function providerAssetReference(value: unknown): string {
  const ref = requiredText(value, "Provider asset reference", 512);
  if (/\s/.test(ref) || /[?#]/.test(ref) || /:\/\/[^/]*@/.test(ref) ||
      /(?:access[_-]?token|api[_-]?key|secret|password)=/i.test(ref)) {
    throw new Error("Provider asset reference must be a public, stable reference without credentials or query data.");
  }
  return ref;
}

function entry(value: unknown, parties: SignedAssetManifestParties): SignedAssetManifestEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Each asset manifest entry must be an object.");
  }
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!ENTRY_KEYS.has(key)) throw new Error("Unsupported signed asset manifest field: " + key);
  }
  for (const key of ENTRY_KEYS) {
    if (!(key in raw)) throw new Error("Missing signed asset manifest field: " + key);
  }

  const assetId = requiredText(raw.assetId, "Asset ID", 120);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(assetId)) {
    throw new Error("Asset ID contains unsupported characters.");
  }
  if (typeof raw.kind !== "string" || !ASSET_KINDS.has(raw.kind as SignedAssetKind)) {
    throw new Error("Unsupported signed asset kind.");
  }
  if (typeof raw.mandatory !== "boolean") throw new Error("Asset mandatory flag must be boolean.");

  const provider = providerId(raw.provider);
  const rawProviderAssetRef = providerAssetReference(raw.providerAssetRef);
  const canonicalProviderAssetRef = raw.kind === "DOMAIN"
    ? canonicalizeDomainAssetReference(provider, rawProviderAssetRef)
    : rawProviderAssetRef;

  const sellerIdentity = requiredText(raw.sellerIdentity, "Seller identity", 160);
  const buyerIdentity = requiredText(raw.buyerIdentity, "Buyer identity", 160);
  if (sellerIdentity !== parties.sellerId || buyerIdentity !== parties.buyerId) {
    throw new Error("Asset manifest identities must match the server-loaded deal parties.");
  }

  return {
    assetId,
    kind: raw.kind as SignedAssetKind,
    provider,
    providerAssetRef: canonicalProviderAssetRef,
    sellerIdentity,
    buyerIdentity,
    mandatory: raw.mandatory,
  };
}

/**
 * Validates and canonicalizes the exact asset inventory to be included in
 * canonical deal terms. The caller must supply server-loaded party IDs and
 * a server-authoritative draft inventory; browser input is not authoritative.
 */
export function canonicalizeSignedAssetManifest(
  input: unknown,
  parties: SignedAssetManifestParties,
): CanonicalSignedAssetManifest {
  if (!parties || typeof parties.sellerId !== "string" || !parties.sellerId ||
      typeof parties.buyerId !== "string" || !parties.buyerId ||
      parties.sellerId === parties.buyerId) {
    throw new Error("Distinct server-loaded seller and buyer identities are required.");
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Signed asset manifest must be an object.");
  }
  const raw = input as Record<string, unknown>;
  if (raw.schemaVersion !== W3M_ASSET_MANIFEST_SCHEMA_VERSION) {
    throw new Error("Unsupported signed asset manifest schema version.");
  }
  if (!Array.isArray(raw.assets) || raw.assets.length === 0 || raw.assets.length > 100) {
    throw new Error("Signed asset manifest must contain between 1 and 100 assets.");
  }
  for (const key of Object.keys(raw)) {
    if (key !== "schemaVersion" && key !== "assets") {
      throw new Error("Unsupported signed asset manifest root field: " + key);
    }
  }

  const assets = raw.assets.map((item) => entry(item, parties));
  const ids = new Set<string>();
  const providerRefs = new Set<string>();
  for (const asset of assets) {
    if (ids.has(asset.assetId)) throw new Error("Duplicate asset ID in signed manifest.");
    ids.add(asset.assetId);
    const providerRefKey = asset.provider + ":" + asset.providerAssetRef.toLowerCase();
    if (providerRefs.has(providerRefKey)) {
      throw new Error("Duplicate provider asset reference in signed manifest.");
    }
    providerRefs.add(providerRefKey);
  }
  if (!assets.some((asset) => asset.mandatory)) {
    throw new Error("Signed asset manifest must contain at least one mandatory asset.");
  }

  assets.sort((a, b) => a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0);
  return { schemaVersion: W3M_ASSET_MANIFEST_SCHEMA_VERSION, assets };
}


/** Maps already-canonical signed manifest entries into the existing per-asset state machine.
 * The caller must pass deal/project IDs from the same authoritative signed terms snapshot.
 */
export function buildAssetTransferDefinitions(
  manifest: CanonicalSignedAssetManifest,
  binding: { dealId: string; projectId: string },
): AssetTransferDefinition[] {
  if (!binding || !binding.dealId || !binding.projectId) {
    throw new Error("Authoritative deal and project IDs are required for asset transfer definitions.");
  }
  return manifest.assets.map((asset) => ({
    assetId: asset.assetId,
    dealId: binding.dealId,
    projectId: binding.projectId,
    kind: asset.kind,
    sourceProvider: asset.provider,
    sourceAssetRef: asset.providerAssetRef,
    sellerIdentity: asset.sellerIdentity,
    buyerIdentity: asset.buyerIdentity,
    mandatory: asset.mandatory,
  }));
}


export interface SignedAssetPortfolioEvaluation {
  decision: AssetPortfolioDecision;
  states: AssetTransferState[];
}

/**
 * Replays trusted, provider-adapter-produced events against every asset from
 * the immutable signed manifest. This function is pure: it does not fetch or
 * authenticate provider evidence. Callers must only pass server-verified events.
 */
export function evaluateSignedAssetManifestPortfolio(input: {
  manifest: CanonicalSignedAssetManifest;
  dealId: string;
  projectId: string;
  events: AssetTransferEvent[];
  now: string;
}): SignedAssetPortfolioEvaluation {
  if (!input.dealId || !input.projectId || !Number.isFinite(Date.parse(input.now))) {
    throw new Error("Valid authoritative deal, project and evaluation time are required.");
  }
  const definitions = buildAssetTransferDefinitions(input.manifest, {
    dealId: input.dealId,
    projectId: input.projectId,
  });
  const byId = new Map(definitions.map((definition) => [
    definition.assetId,
    createAssetTransferState(definition),
  ]));
  const events = [...input.events].sort((a, b) =>
    Date.parse(a.observedAt) - Date.parse(b.observedAt) ||
    (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0)
  );
  for (const event of events) {
    const state = byId.get(event.assetId);
    if (!state) throw new Error("Provider event references an asset outside the signed manifest.");
    const transition = applyAssetTransferEvent(state, event, input.now);
    if (!transition.accepted) {
      throw new Error("Signed asset transfer event rejected: " + transition.issues.map((item) => item.code).join(","));
    }
    byId.set(event.assetId, transition.state);
  }
  const states = definitions.map((definition) => byId.get(definition.assetId)!);
  const decision = evaluateAssetPortfolio(states);

  // Schema v1 binds the exact FQDN and registrar provider, but does not yet
  // bind the agreed transfer route (registrant change vs inter-registrar move)
  // or the registry-specific policy snapshot. A DOMAIN asset therefore stays
  // REVIEW_REQUIRED even if generic transfer events appear complete.
  const domainRouteNotSigned = input.manifest.assets
    .filter((asset) => asset.kind === "DOMAIN" && asset.mandatory)
    .map((asset) => asset.assetId);
  if (domainRouteNotSigned.length > 0) {
    decision.status = "REVIEW_REQUIRED";
    decision.reviewAssetIds = [...new Set([...decision.reviewAssetIds, ...domainRouteNotSigned])];
    decision.pendingAssetIds = decision.pendingAssetIds.filter((assetId) => !domainRouteNotSigned.includes(assetId));
  }
  return { decision, states };
}

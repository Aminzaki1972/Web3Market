// W3M Protocol V1 — Deal Room signed Asset Manifest UI.
 // The manifest is saved through the authenticated server boundary; the browser
 // never decides party identities or asset verification outcomes.
(async function () {
  "use strict";
  const params = new URLSearchParams(location.search);
  const dealId = params.get("deal") || params.get("id");
  if (!dealId) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let supabase = null;
  for (let i = 0; i < 80; i++) {
    supabase = window.Web3MarketSupabase?.getClient?.() ||
      window.supabaseClient || window.web3marketSupabase || null;
    if (supabase) break;
    await sleep(100);
  }
  if (!supabase) return;

  const root = document.querySelector(".room");
  const grid = root?.querySelector(".grid");
  if (!root || !grid) return;

  const style = document.createElement("style");
  style.textContent = `
    #w3mAssetManifestPanel{margin-top:16px}
    #w3mAssetManifestPanel .w3m-asset-summary{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
    #w3mAssetManifestPanel .w3m-asset-stat{padding:9px 12px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;font-size:12px}
    #w3mAssetManifestPanel .w3m-asset-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin:12px 0}
    #w3mAssetManifestPanel .w3m-asset-card{min-width:0;padding:13px;border:1px solid #e2e8f0;border-radius:12px;background:#fff}
    #w3mAssetManifestPanel .w3m-asset-card h3{margin:0 0 7px;font-size:14px;overflow-wrap:anywhere}
    #w3mAssetManifestPanel .w3m-asset-meta{font-size:11px;line-height:1.6;color:#475569;overflow-wrap:anywhere}
    #w3mAssetManifestPanel .w3m-asset-status{display:inline-block;margin:7px 0;padding:4px 8px;border-radius:20px;background:#fff7ed;color:#9a3412;font-size:10px;font-weight:800}
    #w3mAssetManifestPanel .w3m-asset-status.ok{background:#f0fdf4;color:#166534}
    #w3mAssetManifestPanel .w3m-asset-evidence{margin-top:8px;padding-top:8px;border-top:1px solid #eef2f7;font-size:10px;color:#64748b;overflow-wrap:anywhere}
    #w3mAssetManifestPanel .w3m-asset-editor{margin-top:14px;padding:14px;border:1px solid #cbd5e1;border-radius:12px;background:#f8fafc}
    #w3mAssetManifestPanel .w3m-asset-row{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:10px;margin:9px 0;border:1px solid #e2e8f0;border-radius:10px;background:#fff}
    #w3mAssetManifestPanel .w3m-asset-row label{display:grid;gap:4px;font-size:11px;color:#475569}
    #w3mAssetManifestPanel .w3m-asset-row input,#w3mAssetManifestPanel .w3m-asset-row select{box-sizing:border-box;width:100%;min-width:0;padding:9px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;color:#111827;font:inherit}
    #w3mAssetManifestPanel .w3m-asset-row .w3m-asset-wide{grid-column:1/-1}
    #w3mAssetManifestPanel .w3m-asset-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
    #w3mAssetManifestPanel .w3m-asset-actions button{padding:9px 12px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;color:#334155;font-weight:700}
    #w3mAssetManifestPanel .w3m-asset-actions button.primary{border-color:#7c3aed;background:#7c3aed;color:#fff}
    #w3mAssetManifestPanel button:disabled{opacity:.6;cursor:not-allowed}
    @media(max-width:520px){#w3mAssetManifestPanel .w3m-asset-row{grid-template-columns:1fr}}
  `;
  document.head.appendChild(style);

  const panel = document.createElement("section");
  panel.id = "w3mAssetManifestPanel";
  panel.className = "card";
  panel.setAttribute("aria-labelledby", "w3mAssetManifestTitle");
  const heading = document.createElement("h2");
  heading.id = "w3mAssetManifestTitle";
  heading.textContent = "W3M Asset Manifest";
  heading.style.cssText = "margin:0;font-size:17px";
  const intro = document.createElement("p");
  intro.className = "info";
  intro.textContent = "The exact list of digital assets included in this deal. Mandatory assets become part of the signed EIP-712 agreement; changing the list requires a new terms version and fresh signatures from both parties.";
  const status = document.createElement("p");
  status.className = "info";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const summary = document.createElement("div");
  summary.className = "w3m-asset-summary";
  const list = document.createElement("div");
  list.className = "w3m-asset-list";
  const controls = document.createElement("div");
  panel.append(heading, intro, status, summary, list, controls);
  grid.after(panel);

  const kinds = [
    ["GITHUB_REPOSITORY", "GitHub repository"],
    ["DOMAIN", "Domain"],
    ["BLOCKCHAIN_WALLET", "Blockchain wallet"],
    ["SMART_CONTRACT", "Smart contract"],
    ["HOSTING_ACCOUNT", "Hosting account"],
    ["CLOUD_RESOURCE", "Cloud resource"],
    ["OTHER", "Other digital asset"],
  ];
  const providers = [
    ["github", "GitHub"], ["nicenic", "NiceNIC"], ["cloudflare", "Cloudflare"],
    ["namecheap", "Namecheap"], ["godaddy", "GoDaddy"], ["porkbun", "Porkbun"],
    ["dynadot", "Dynadot"], ["namecom", "Name.com"],
    ["aws", "AWS"], ["vercel", "Vercel"], ["netlify", "Netlify"], ["bnb-chain", "BNB Chain"],
  ];

  let deal = null;
  let role = null;
  let manifest = null;
  let readResult = null;

  function button(label, primary, handler) {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    if (primary) element.className = "primary";
    element.addEventListener("click", handler);
    return element;
  }
  function addStat(label, value) {
    const stat = document.createElement("div");
    stat.className = "w3m-asset-stat";
    const strong = document.createElement("strong");
    strong.textContent = value;
    stat.append(strong, document.createTextNode(" " + label));
    summary.append(stat);
  }
  function evidenceFor(assetId, type) {
    return (readResult?.evidence || []).find((item) =>
      item.assetId === assetId && item.evidenceType === type
    ) || null;
  }
  function isLatestUnexpiredPassReport() {
    const report = readResult?.report;
    return report?.status === "PASS" &&
      typeof report.expiresAt === "string" &&
      Date.parse(report.expiresAt) > Date.now();
  }
  function assetVerification(asset) {
    const ownership = evidenceFor(asset.assetId, "OWNERSHIP_CONTROL");
    const transfer = evidenceFor(asset.assetId, "ASSET_TRANSFER");
    const evidenceCurrent = (item) => typeof item?.validUntil === "string" &&
      Date.parse(item.validUntil) > Date.now();
    const verified = isLatestUnexpiredPassReport() &&
      ownership?.result === "PASS" && ownership.sellerControlVerified === true &&
      transfer?.result === "PASS" && transfer.buyerControlVerified === true &&
      evidenceCurrent(ownership) && evidenceCurrent(transfer) &&
      ownership.provider === asset.provider && transfer.provider === asset.provider &&
      ownership.providerAssetRef === asset.providerAssetRef &&
      transfer.providerAssetRef === asset.providerAssetRef &&
      ownership.sellerIdentity === asset.sellerIdentity &&
      transfer.sellerIdentity === asset.sellerIdentity &&
      transfer.buyerIdentity === asset.buyerIdentity &&
      transfer.transferSequenceHash === transfer.evidenceHash;
    return { ownership, transfer, verified };
  }
  function evidenceLine(label, item) {
    const line = document.createElement("div");
    if (!item) {
      line.textContent = label + ": not recorded";
      return line;
    }
    const date = item.observedAt ? new Date(item.observedAt).toLocaleString() : "time unavailable";
    const hash = typeof item.evidenceHash === "string" ? item.evidenceHash.slice(0, 12) + "…" : "hash unavailable";
    line.textContent = label + ": " + item.result + " · " + date + " · " + hash;
    return line;
  }
  function renderCards() {
    list.replaceChildren();
    summary.replaceChildren();
    const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
    if (!assets.length) {
      const empty = document.createElement("p");
      empty.className = "info";
      empty.textContent = role === "seller"
        ? "No asset list has been saved. Add every project asset that is included in this deal."
        : "The seller has not saved the asset inventory yet. Agreement signing must wait for the complete list.";
      list.append(empty);
      return;
    }
    const mandatory = assets.filter((asset) => asset.mandatory);
    const verifiedMandatory = mandatory.filter((asset) => assetVerification(asset).verified);
    addStat("assets", String(assets.length));
    addStat("mandatory", String(mandatory.length));
    addStat("mandatory assets with PASS evidence", verifiedMandatory.length + " / " + mandatory.length);
    const report = readResult?.report;
    const reportText = report
      ? "Latest acquisition report: " + report.status + " · version " + report.reportVersion +
        (isLatestUnexpiredPassReport() ? " · current" : " · not current")
      : "No acquisition report has been issued for this asset inventory yet.";
    const reportNote = document.createElement("div");
    reportNote.className = "info";
    reportNote.textContent = reportText;
    summary.append(reportNote);

    for (const asset of assets) {
      const verification = assetVerification(asset);
      const card = document.createElement("article");
      card.className = "w3m-asset-card";
      const title = document.createElement("h3");
      title.textContent = asset.assetId + (asset.mandatory ? " · Mandatory" : " · Optional");
      const meta = document.createElement("div");
      meta.className = "w3m-asset-meta";
      meta.textContent = kinds.find((item) => item[0] === asset.kind)?.[1] + " · " +
        asset.provider + "\n" + asset.providerAssetRef +
        "\nSeller identity: " + asset.sellerIdentity +
        "\nBuyer identity: " + asset.buyerIdentity;
      const state = document.createElement("div");
      state.className = "w3m-asset-status" + (verification.verified ? " ok" : "");
      state.textContent = verification.verified
        ? "Verified in latest unexpired PASS report"
        : "Not yet fully verified";
      const evidence = document.createElement("div");
      evidence.className = "w3m-asset-evidence";
      evidence.append(
        evidenceLine("Seller control", verification.ownership),
        evidenceLine("Buyer transfer", verification.transfer),
      );
      card.append(title, meta, state, evidence);
      list.append(card);
    }
  }

  function renderBuyerReceiptControl() {
    if (role !== "buyer") return;
    controls.replaceChildren();
    const receipt = readResult?.deliveryReceipt;
    if (receipt?.acceptedAt && readResult?.receiptMatchesCurrentAgreement === true) {
      const done = document.createElement("div");
      done.className = "w3m-asset-editor";
      const heading = document.createElement("strong");
      heading.textContent = "Buyer receipt recorded";
      const detail = document.createElement("p");
      detail.className = "info";
      detail.textContent = "You acknowledged receipt of the complete asset list shown above on " +
        new Date(receipt.acceptedAt).toLocaleString() +
        ". This single receipt is bound to APA version " + receipt.termsVersion +
        " and acquisition report " + receipt.reportVersion + ".";
      const hashes = document.createElement("p");
      hashes.className = "info";
      hashes.textContent = "Signed asset manifest hash: " + receipt.assetManifestHash;
      done.append(heading, detail, hashes);
      controls.append(done);
      return;
    }
    if (readResult?.deliveryAccepted) {
      const legacy = document.createElement("p");
      legacy.className = "info";
      legacy.textContent = "Delivery is marked accepted, but this deal does not yet have a matching immutable W3M asset receipt. Settlement must remain blocked pending review.";
      controls.append(legacy);
      return;
    }
    const report = readResult?.report;
    const currentPass = report?.status === "PASS" &&
      readResult?.reportMatchesCurrentAgreement === true &&
      typeof report?.expiresAt === "string" && Date.parse(report.expiresAt) > Date.now();
    const funded = readResult?.paymentStatus === "confirmed" && Boolean(readResult?.paymentTxHash);
    const noDispute = readResult?.disputeStatus === "none";
    if (!manifest?.assets?.length || !funded || !currentPass || !noDispute) {
      const note = document.createElement("p");
      note.className = "info";
      note.textContent = !manifest?.assets?.length
        ? "The complete signed asset list is not available yet."
        : !funded
          ? "The buyer receipt becomes available after Safe funding is confirmed."
          : !noDispute
            ? "Buyer receipt is paused while a deal dispute exists."
            : "A current unexpired PASS acquisition report matching the signed agreement is required before receipt can be acknowledged.";
      controls.append(note);
      return;
    }
    const panel = document.createElement("div");
    panel.className = "w3m-asset-editor";
    const heading = document.createElement("strong");
    heading.textContent = "Confirm receipt of all deal assets";
    const note = document.createElement("p");
    note.className = "info";
    note.textContent = "Review every asset card above. One confirmation covers the entire list — all mandatory and optional assets — and is permanently linked to this deal, the exact signed agreement, the asset manifest and the latest PASS report.";
    const acknowledge = button("I have received all listed assets", true, async () => {
      const assetNames = manifest.assets.map((asset) => asset.assetId).join(", ");
      const accepted = window.confirm(
        "Please confirm that you have received and can access every asset in this deal:\n\n" +
        assetNames +
        "\n\nThis is one acknowledgement for the complete asset list and will be recorded permanently."
      );
      if (!accepted) return;
      acknowledge.disabled = true;
      status.textContent = "Recording your single buyer receipt against the signed agreement and verified asset report…";
      try {
        const response = await supabase.functions.invoke("w3m-protocol-v1-asset-manifest", {
          body: { mode: "accept_delivery", deal_id: dealId },
        });
        if (response.error || response.data?.ok !== true || response.data?.result?.accepted !== true) {
          throw new Error(response.data?.error || response.error?.message || "Buyer receipt was blocked.");
        }
        status.textContent = "Your receipt for the complete asset list has been recorded.";
        await loadAndRender();
      } catch (error) {
        status.textContent = "Receipt not recorded: " + String(error?.message || error).slice(0, 220);
        acknowledge.disabled = false;
      }
    });
    panel.append(heading, note, acknowledge);
    controls.append(panel);
  }

  function renderEditor(initialAssets) {
    controls.replaceChildren();
    if (role !== "seller") return;
    const editor = document.createElement("div");
    editor.className = "w3m-asset-editor";
    const title = document.createElement("strong");
    title.textContent = manifest?.assets?.length ? "Edit asset inventory" : "Create asset inventory";
    const note = document.createElement("p");
    note.className = "info";
    note.textContent = "Add each repository, domain, wallet, contract, hosting account or cloud resource included in the sale. At least one asset must be mandatory. The server validates all fields and the seller/buyer identities.";
    const rows = document.createElement("div");
    const actions = document.createElement("div");
    actions.className = "w3m-asset-actions";
    editor.append(title, note, rows, actions);

    function addRow(value = {}) {
      const row = document.createElement("div");
      row.className = "w3m-asset-row";
      const id = document.createElement("input");
      id.maxLength = 120; id.placeholder = "e.g. repo-main"; id.value = value.assetId || "";
      const kind = document.createElement("select");
      for (const [key, label] of kinds) {
        const option = document.createElement("option"); option.value = key; option.textContent = label; kind.append(option);
      }
      kind.value = value.kind || "GITHUB_REPOSITORY";
      const provider = document.createElement("select");
      const ref = document.createElement("input");
      ref.maxLength = 512;
      ref.value = value.providerAssetRef || "";
      const initialProvider = value.provider || (kind.value === "DOMAIN" ? "nicenic" : "github");
      function updateProviderOptions() {
        const currentProvider = provider.value || initialProvider;
        const options = kind.value === "DOMAIN"
          ? providers.filter(([key]) => ["nicenic", "godaddy", "namecheap", "cloudflare", "porkbun", "dynadot", "namecom"].includes(key))
          : providers;
        provider.replaceChildren();
        for (const [key, label] of options) {
          const option = document.createElement("option");
          option.value = key; option.textContent = label; provider.append(option);
        }
        provider.value = options.some(([key]) => key === currentProvider) ? currentProvider : options[0][0];
        ref.placeholder = kind.value === "DOMAIN"
          ? "example.com — exact domain only; no URL or nameserver"
          : "Public stable provider reference (no query or credentials)";
      }
      updateProviderOptions();
      kind.addEventListener("change", updateProviderOptions);
      const mandatoryLabel = document.createElement("div");
      const mandatory = document.createElement("input");
      mandatory.type = "checkbox"; mandatory.checked = value.mandatory !== false;
      mandatoryLabel.style.cssText = "display:flex;align-items:center;gap:8px";
      mandatoryLabel.append(mandatory, document.createTextNode("Mandatory asset"));
      const remove = button("Remove asset", false, () => row.remove());
      function field(labelText, input, wide = false) {
        const label = document.createElement("label");
        label.textContent = labelText;
        if (wide) label.classList.add("w3m-asset-wide");
        label.append(input);
        return label;
      }
      row.append(field("Asset ID", id), field("Asset type", kind),
        field("Provider", provider), field("Provider asset reference", ref, true),
        field("Requirement", mandatoryLabel), field(" ", remove));
      rows.append(row);
      row.dataset.assetRow = "1";
    }
    for (const asset of (initialAssets || [])) addRow(asset);
    if (!rows.children.length) addRow();

    const add = button("Add another asset", false, () => addRow());
    const save = button("Save signed asset inventory", true, async () => {
      const entries = [...rows.querySelectorAll("[data-asset-row]")].map((row) => {
        const fields = row.querySelectorAll("input,select");
        return {
          assetId: fields[0].value.trim(),
          kind: fields[1].value,
          provider: fields[2].value,
          providerAssetRef: fields[3].value.trim(),
          sellerIdentity: deal.seller_id,
          buyerIdentity: deal.buyer_id,
          mandatory: fields[4].checked,
        };
      });
      if (!entries.length || entries.some((asset) => !asset.assetId || !asset.providerAssetRef) ||
          !entries.some((asset) => asset.mandatory)) {
        status.textContent = "Enter an ID and provider reference for every asset, and mark at least one asset mandatory.";
        return;
      }
      save.disabled = true; add.disabled = true;
      status.textContent = "Saving the asset inventory through the authenticated seller boundary…";
      try {
        const response = await supabase.functions.invoke("w3m-protocol-v1-asset-manifest", {
          body: { mode: "save", deal_id: dealId, manifest: { schemaVersion: 1, assets: entries } },
        });
        if (response.error || response.data?.ok !== true) {
          throw new Error(response.data?.error || response.error?.message || "Asset inventory save was blocked.");
        }
        status.textContent = "Asset inventory saved. The next EIP-712 agreement preparation will bind this exact list into a new terms version. Any previous report is rechecked against the latest signed terms before settlement.";
        await loadAndRender();
      } catch (error) {
        status.textContent = "Asset inventory was not saved: " + String(error?.message || error).slice(0, 220);
        save.disabled = false; add.disabled = false;
      }
    });
    actions.append(add, save);
    controls.append(editor);
  }

  async function fetchServerManifest() {
    status.textContent = "Loading the server-held asset inventory and its latest evidence…";
    const response = await supabase.functions.invoke("w3m-protocol-v1-asset-manifest", {
      body: { mode: "read", deal_id: dealId },
    });
    if (response.error || response.data?.ok !== true) {
      throw new Error(response.data?.error || response.error?.message || "Asset inventory could not be loaded.");
    }
    readResult = response.data.result || {};
    manifest = readResult.manifest || null;
    return readResult;
  }

  async function loadAndRender() {
    await fetchServerManifest();
    renderCards();
    controls.replaceChildren();
    if (role === "seller") {
      controls.append(button(manifest?.assets?.length ? "Edit asset inventory" : "Create asset inventory", true,
        () => renderEditor(manifest?.assets || [])));
      if (!manifest?.assets?.length) renderEditor([]);
    } else if (role === "buyer") {
      renderBuyerReceiptControl();
    }
    status.textContent = manifest?.assets?.length
      ? "Server-held manifest loaded. This list is included in the canonical agreement when prepared and signed. The settlement gate rechecks report freshness against the signed terms."
      : role === "seller"
        ? "The seller must save the complete asset inventory before either party signs the agreement."
        : "Waiting for the seller to save the complete asset inventory.";
  }

  try {
    const auth = await supabase.auth.getUser();
    if (auth.error || !auth.data?.user) return;
    await fetchServerManifest();
    role = ["seller", "buyer", "platform"].includes(readResult.actorRole)
      ? readResult.actorRole : null;
    if (!role) return;
    deal = { seller_id: readResult.sellerId, buyer_id: readResult.buyerId };
    renderCards();
    controls.replaceChildren();
    if (role === "seller") {
      controls.append(button(manifest?.assets?.length ? "Edit asset inventory" : "Create asset inventory", true,
        () => renderEditor(manifest?.assets || [])));
      if (!manifest?.assets?.length) renderEditor([]);
    } else if (role === "buyer") {
      renderBuyerReceiptControl();
    }
    status.textContent = manifest?.assets?.length
      ? "Server-held manifest loaded. This list is included in the canonical agreement when prepared and signed. The settlement gate rechecks report freshness against the signed terms."
      : role === "seller"
        ? "The seller must save the complete asset inventory before either party signs the agreement."
        : "Waiting for the seller to save the complete asset inventory.";
  } catch (error) {
    status.textContent = "Asset manifest unavailable: " + String(error?.message || error).slice(0, 180);
  }
})();

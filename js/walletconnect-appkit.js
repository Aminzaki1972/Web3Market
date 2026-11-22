/* Web3Market Reown AppKit bridge.
 * Wallet connection and message signing only; transaction methods are not requested.
 */
import { createAppKit } from "https://esm.sh/@reown/appkit@1.8.24?bundle";
import { EthersAdapter } from "https://esm.sh/@reown/appkit-adapter-ethers@1.8.24?bundle";
import { bsc } from "https://esm.sh/@reown/appkit@1.8.24/networks?bundle";

(function () {
  "use strict";
  const PROJECT_ID = "36930e3bbd0c6deefc553eab8b9262ee";
  const NETWORK = bsc;
  const callbacks = new Set();
  let pending = null;
  let processing = false;

  const metadata = {
    name: "Web3Market",
    description: "Connect a wallet and prove wallet ownership",
    url: window.location.origin,
    icons: [new URL("/favicon.ico", window.location.origin).href]
  };

  const modal = createAppKit({
    adapters: [new EthersAdapter()],
    networks: [NETWORK],
    defaultNetwork: NETWORK,
    projectId: PROJECT_ID,
    metadata,
    allWallets: "SHOW",
    enableWalletGuide: false,
    enableNetworkSwitch: false,
    enableMobileFullScreen: true,
    universalProviderConfigOverride: {
      methods: {
        eip155: [
          "eth_chainId",
          "eth_accounts",
          "eth_requestAccounts",
          "wallet_switchEthereumChain",
          "wallet_addEthereumChain",
          "personal_sign"
        ]
      },
      chains: { eip155: ["56"] },
      events: { eip155: ["chainChanged", "accountsChanged"] },
      defaultChain: "eip155:56"
    },
    features: {
      analytics: false,
      email: false,
      socials: [],
      swaps: false,
      onramp: false
    }
  });

  const providerSet = new WeakSet();
  modal.subscribeProvider((state) => {
    if (!pending || processing || !state || !state.isConnected || !state.provider) return;
    const task = pending;
    pending = null;
    processing = true;
    try { providerSet.add(state.provider); } catch (_) {}
    const info = modal.getWalletInfo ? modal.getWalletInfo() : null;
    const walletName = info && info.name
      ? info.name
      : (modal.getWalletProviderType && modal.getWalletProviderType()) || "WalletConnect";
    Promise.resolve()
      .then(() => task.onConnect(state.provider, walletName))
      .catch((error) => {
        if (typeof task.onError === "function") task.onError(error);
      })
      .finally(() => { processing = false; });
  });

  window.Web3MarketReown = Object.freeze({
    openConnect(onConnect, onError) {
      if (typeof onConnect !== "function") throw new TypeError("A wallet connection callback is required.");
      pending = { onConnect, onError };
      modal.open({ view: "Connect", namespace: "eip155" });
    },
    isProvider(provider) {
      try { return !!provider && providerSet.has(provider); } catch (_) { return false; }
    },
    getModal() { return modal; },
    version: "1.8.24"
  });
})();

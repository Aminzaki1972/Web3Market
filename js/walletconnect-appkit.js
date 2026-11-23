/* Web3Market Reown AppKit bridge.
 * Wallet connection and message signing only; transaction methods are not requested.
 */
import { createAppKit } from "https://esm.sh/@reown/appkit@1.8.24?bundle";
import { EthersAdapter } from "https://esm.sh/@reown/appkit-adapter-ethers@1.8.24?bundle&deps=ethers@6.13.2";
import { bsc } from "https://esm.sh/@reown/appkit@1.8.24/networks?bundle";

(function () {
  "use strict";
  const PROJECT_ID = "36930e3bbd0c6deefc553eab8b9262ee";
  const NETWORK = bsc;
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
  function deliver(provider, walletName, task) {
    if (!provider || !task || processing) return;
    processing = true;
    try { providerSet.add(provider); } catch (_) {}
    Promise.resolve()
      .then(() => task.onConnect(provider, walletName || "WalletConnect"))
      .catch((error) => {
        if (typeof task.onError === "function") task.onError(error);
      })
      .finally(() => { processing = false; });
  }

  // AppKit 1.8.x exposes subscribeProviders (plural), with an EIP-155
  // provider map. The singular subscribeProvider API does not exist and
  // throws during initialization before the connect modal can be exposed.
  modal.subscribeProviders((providers) => {
    const provider = providers && providers.eip155;
    if (!pending || processing || !provider) return;
    const task = pending;
    pending = null;
    const info = modal.getWalletInfo ? modal.getWalletInfo("eip155") : null;
    const walletName = info && info.name
      ? info.name
      : (modal.getWalletProviderType && modal.getWalletProviderType()) || "WalletConnect";
    deliver(provider, walletName, task);
  });

  window.Web3MarketReown = Object.freeze({
    openConnect(onConnect, onError) {
      if (typeof onConnect !== "function") throw new TypeError("A wallet connection callback is required.");
      pending = { onConnect, onError };
      if (modal.getIsConnectedState && modal.getIsConnectedState()) {
        const provider = modal.getWalletProvider && modal.getWalletProvider();
        const info = modal.getWalletInfo ? modal.getWalletInfo() : null;
        if (provider) {
          const task = pending;
          pending = null;
          deliver(provider, info && info.name, task);
          return;
        }
      }
      modal.open({ view: "Connect", namespace: "eip155" });
    },
    isProvider(provider) {
      try { return !!provider && providerSet.has(provider); } catch (_) { return false; }
    },
    getModal() { return modal; },
    version: "1.8.24"
  });
})();

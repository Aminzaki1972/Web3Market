/* Web3Market Reown AppKit bridge.
 * Wallet connection and message signing only; transaction methods are not requested.
 */
// Use Reown's official browser CDN bundle (same integration used by
// Reown's HTML/Wagmi CDN example) to avoid multi-package ESM resolution failures.
import {
  createAppKit,
  WagmiAdapter,
  networks
} from "https://cdn.jsdelivr.net/npm/@reown/appkit-cdn@1.8.24/dist/appkit.js";

(function () {
  "use strict";
  const PROJECT_ID = "36930e3bbd0c6deefc553eab8b9262ee";
  const NETWORK = networks.bsc;
  let pending = null;
  let processing = false;
  let openWaiter = null;

  const metadata = {
    name: "Web3Market",
    description: "Connect a wallet and prove wallet ownership",
    url: window.location.origin,
    icons: [new URL("/favicon.ico", window.location.origin).href]
  };

  const wagmiAdapter = new WagmiAdapter({ networks: [NETWORK], projectId: PROJECT_ID });

  const modal = createAppKit({
    adapters: [wagmiAdapter],
    networks: [NETWORK],
    defaultNetwork: NETWORK,
    projectId: PROJECT_ID,
    metadata,
    allWallets: "SHOW",
    enableWalletGuide: false,
    enableNetworkSwitch: false,
    // Keep the dashboard context visible on mobile if the wallet modal fails to paint.
    // The modal remains an overlay, but it no longer takes over the entire viewport.
    enableMobileFullScreen: false,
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
  // Wait for AppKit's public state stream before handing the screen over
  // from Web3Market's chooser. This prevents a failed modal.open() from
  // leaving the dashboard with no visible controls.
  modal.subscribeState((state) => {
    if (openWaiter && state && state.open === true) {
      const waiter = openWaiter;
      openWaiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(true);
    }
  });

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
          return Promise.resolve(true);
        }
      }
      return new Promise((resolve, reject) => {
        if (openWaiter) {
          clearTimeout(openWaiter.timer);
          openWaiter.reject(new Error("A wallet selector opening request was replaced."));
          openWaiter = null;
        }
        const timer = setTimeout(() => {
          if (openWaiter && openWaiter.resolve === resolve) {
            openWaiter = null;
            pending = null;
            reject(new Error("The universal wallet selector did not become visible. Please choose a wallet again."));
          }
        }, 4000);
        openWaiter = { resolve, reject, timer };
        try {
          modal.open({ view: "Connect", namespace: "eip155" });
        } catch (error) {
          clearTimeout(timer);
          openWaiter = null;
          reject(error);
        }
      });
    },
    isProvider(provider) {
      try { return !!provider && providerSet.has(provider); } catch (_) { return false; }
    },
    getModal() { return modal; },
    version: "1.8.24"
  });
})();

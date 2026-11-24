import { OKXUniversalProvider } from "@okxconnect/universal-provider";

const CHAIN = "eip155:56";
const BSC_HEX = "0x38";
const ALLOWED_METHODS = new Set([
  "eth_requestAccounts",
  "eth_accounts",
  "eth_chainId",
  "wallet_switchEthereumChain",
  "wallet_addEthereumChain",
  "personal_sign"
]);

let sdkInstance = null;
let initError = null;

const ready = OKXUniversalProvider.init({
  DAppMetaData: {
    name: "Web3Market",
    icon: "https://web3market.xyz/assets/web3market-app-icon.png"
  }
}).then((provider) => {
  if (!provider ||
      typeof provider.connect !== "function" ||
      typeof provider.request !== "function" ||
      typeof provider.connected !== "function") {
    throw new Error("OKX Connect returned an incomplete provider.");
  }
  sdkInstance = provider;
  return true;
}).catch((error) => {
  initError = error;
  throw error;
});

// Mark initialization failure as observed even if the buyer never opens the
// wallet chooser. The original promise remains rejectable to prepareOKXConnect.
ready.catch(() => {});

function assertBscChainRequest(method, params) {
  if (method !== "wallet_switchEthereumChain" &&
      method !== "wallet_addEthereumChain") return;

  const chain = Array.isArray(params) ? params[0] : null;
  const chainId = String(chain && chain.chainId || "").toLowerCase();
  if (chainId !== BSC_HEX && chainId !== "56" && chainId !== CHAIN) {
    throw new Error("Web3Market only permits BNB Smart Chain (Chain ID 56) for wallet verification.");
  }

  if (method === "wallet_addEthereumChain") {
    const urls = Array.isArray(chain && chain.rpcUrls) ? chain.rpcUrls : [];
    if (!chain ||
        chain.chainName !== "BNB Smart Chain" ||
        !urls.includes("https://bsc-dataseed.binance.org")) {
      throw new Error("Only the verified BNB Smart Chain network configuration is allowed.");
    }
  }
}

async function connect() {
  if (!sdkInstance) {
    if (initError) {
      throw new Error("The official OKX SDK could not initialize. Please open OKX > Web3 Wallet > DApps and visit Web3Market.");
    }
    throw new Error("The official OKX SDK is still initializing. Close the chooser and try again.");
  }

  if (!sdkInstance.connected()) {
    const session = await sdkInstance.connect({
      namespaces: {
        eip155: {
          chains: [CHAIN],
          defaultChain: "56"
        }
      }
    });
    if (!session) {
      throw new Error("OKX Wallet connection was cancelled or not completed.");
    }
  } else if (typeof sdkInstance.setDefaultChain === "function") {
    sdkInstance.setDefaultChain(CHAIN);
  }

  // Do not expose the SDK object itself. This adapter intentionally permits
  // only account reads, BNB Chain selection/addition, and personal_sign.
  return Object.freeze({
    request: async function (requestArguments) {
      const method = requestArguments && requestArguments.method;
      const params = requestArguments && requestArguments.params;

      if (!ALLOWED_METHODS.has(method)) {
        throw new Error("This OKX connection is restricted to wallet ownership verification. Unsupported method: " + String(method || "unknown"));
      }

      assertBscChainRequest(method, params);
      return sdkInstance.request({
        method,
        params: Array.isArray(params) ? params : []
      }, CHAIN);
    }
  });
}

window.Web3MarketOKXConnect = Object.freeze({ ready, connect });

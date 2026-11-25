"use strict";
(function () {
  var SUPABASE_CONFIG = window.Web3MarketSupabase && typeof window.Web3MarketSupabase.getConfig === "function"
    ? window.Web3MarketSupabase.getConfig() : {};
  var SUPABASE_URL = SUPABASE_CONFIG.url || "";
  var SUPABASE_KEY = SUPABASE_CONFIG.publishableKey || "";
  var VERIFY_FN = SUPABASE_URL ? SUPABASE_URL + "/functions/v1/verify-wallet" : "";
  var AUTH_USER = SUPABASE_URL ? SUPABASE_URL + "/auth/v1/user" : "";
  var AUTH_TOKEN = SUPABASE_URL ? SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token" : "";
  var STORAGE_KEY = "web3market-auth";
  var CHAIN_HEX = "0x38";
  var VERSION = "BUYER-TRUST-INJECTED-PROVIDER-20261124-2";
  var LINKED_PROVIDER_KEY = "web3market-linked-wallet-provider";
  var LINKED_ROUTE_PREFIX = "web3market-wallet-route:";
  var announcedProviders = [];
  var reownLoadPromise = null;

  function ensureReown() {
    if (window.Web3MarketReown) return Promise.resolve(true);
    if (!reownLoadPromise) {
      var moduleUrl = "/js/walletconnect-appkit.js?v=20261123-reown-9";
      var timeout = new Promise(function (_, reject) {
        setTimeout(function () {
          reject(new Error("Wallet selector initialization timed out while loading Reown. The external wallet service may be blocked or too slow in this browser."));
        }, 15000);
      });
      reownLoadPromise = Promise.race([
        import(moduleUrl).then(function () {
          if (!window.Web3MarketReown) throw new Error("Reown module loaded but did not expose the wallet connection service. Check the module configuration.");
          return true;
        }),
        timeout
      ]).catch(function (error) {
        reownLoadPromise = null;
        console.error("[W3M wallet] Reown module initialization failed", error);
        throw error;
      });
    }
    return reownLoadPromise;
  }

  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>\"']/g, function (m) {
      return {"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#039;"}[m];
    });
  }
  function short(a) { return a ? a.slice(0, 6) + "…" + a.slice(-4) : ""; }
  function saved() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch (e) { return null; }
  }
  function authUser(token) {
    if (!token) return Promise.resolve(null);
    return fetch(AUTH_USER, {
      headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token },
      cache: "no-store"
    }).then(function (r) {
      if (!r.ok) return null;
      return r.json();
    }).catch(function () { return null; });
  }
  async function getAuth() {
    for (var attempt = 0; attempt < 40; attempt++) {
      try {
        var unified = window.Web3MarketSupabase && (
          (typeof window.Web3MarketSupabase.getClient === "function" && window.Web3MarketSupabase.getClient()) ||
          window.Web3MarketSupabase.client ||
          window.Web3MarketSupabase.supabase
        );
        if (unified && unified.auth) {
          var current = await unified.auth.getSession();
          var session = current && current.data && current.data.session;
          if (!session) {
            try {
              if (typeof window.Web3MarketSupabaseRestoreSession === "function") {
                await window.Web3MarketSupabaseRestoreSession();
                current = await unified.auth.getSession();
                session = current && current.data && current.data.session;
              }
            } catch (restoreError) {
              console.warn("Web3Market session restore failed", restoreError);
            }
          }
          if (session && session.access_token) {
            var me = await unified.auth.getUser();
            var user = me && me.data && me.data.user;
            if (user && user.id) return {session:session,user:user};
          }
        }
      } catch (e) {
        console.warn("Web3Market unified auth session unavailable", e);
      }
      await new Promise(function(resolve){ setTimeout(resolve, 250); });
    }
    return null;
  }
  function providers() {
    var out = [];
    var eth = window.ethereum;
    // Trust Wallet's DApp browser documents its EVM provider at
    // window.trustwallet.ethereum; it may not also expose window.ethereum
    // or EIP-6963 metadata on some Android builds.
    var trustProvider = window.trustwallet && window.trustwallet.ethereum;
    if (trustProvider && typeof trustProvider.request === "function") out.push(trustProvider);
    // Binance Web3 Wallet documents this EVM provider separately.
    var binanceProvider = window.binancew3w && window.binancew3w.ethereum;
    if (binanceProvider) out.push(binanceProvider);
    // OKX documents its EVM provider as the injected `window.okxwallet` object.
    var okxProvider = window.okxwallet && typeof window.okxwallet.request === "function" ? window.okxwallet : null;
    if (okxProvider && out.indexOf(okxProvider) === -1) out.push(okxProvider);
    if (eth && out.indexOf(eth) === -1) out.push(eth);
    if (window.safepalProvider && out.indexOf(window.safepalProvider) === -1) out.push(window.safepalProvider);
    if (eth && eth.providers && eth.providers.length) {
      eth.providers.forEach(function (p) { if (p && out.indexOf(p) === -1) out.push(p); });
    }
    announcedProviders.forEach(function (p) { if (p && out.indexOf(p) === -1) out.push(p); });
    return out;
  }
  function isTrustWalletBrowser() { try { return /trustwallet|trust wallet/i.test(String(navigator.userAgent || "")) || /trustwallet|trust wallet/i.test(String(navigator.vendor || "")); } catch (_) { return false; } }
  function isSafePalWalletBrowser() { try { return /safepal/i.test(String(navigator.userAgent || "")) || /safepal/i.test(String(navigator.vendor || "")); } catch (_) { return false; } }
  function detect() {
    var p=providers();
    function matches(provider,word,flag){
      var info=providerInfo(provider),label=String(info.name||provider.name||"").toLowerCase(),rdns=String(info.rdns||"").toLowerCase();
      return !!(provider && ((flag && provider[flag]) || label.indexOf(word)!==-1 || rdns.indexOf(word)!==-1));
    }
    // In a wallet's own DApp browser, legacy injection may expose only
    // window.ethereum without EIP-6963 metadata. Prefer that injected
    // provider over unrelated globally discovered provider objects.
    var generic=(window.ethereum && typeof window.ethereum.request==="function" ? window.ethereum : null) ||
      (window.safepalProvider && typeof window.safepalProvider.request==="function" ? window.safepalProvider : null) ||
      (p.length?p[0]:null);
    var trust=(window.trustwallet && typeof window.trustwallet.ethereum?.request==="function" ? window.trustwallet.ethereum : null) ||
      p.find(function(x){return matches(x,"trust","isTrust")||!!x.isTrustWallet;})||(isTrustWalletBrowser()?generic:null);
    var safepal=window.safepalProvider||p.find(function(x){return matches(x,"safepal","isSafePal");})||(isSafePalWalletBrowser()?generic:null);
    return {
      metamask:p.find(function(x){return (matches(x,"metamask","isMetaMask"))&&!x.isBraveWallet;}),
      trust:trust,
      coinbase:p.find(function(x){return matches(x,"coinbase","isCoinbaseWallet");}),
      okx:(window.okxwallet && typeof window.okxwallet.request === "function" ? window.okxwallet : null) || p.find(function(x){return matches(x,"okx","isOkxWallet")||!!x.isOKExWallet;}),
      safepal:safepal,
      binance:(window.binancew3w && window.binancew3w.ethereum) || p.find(function(x){return matches(x,"binance","isBinance");})
    };
  }
  function findByName(name) {
    var requested=String(name||"").toLowerCase().trim();
    var d=detect();
    if(requested==="trust wallet"||requested==="trust")return d.trust;
    if(requested==="metamask"||requested==="metamask wallet")return d.metamask;
    if(requested==="binance"||requested==="binance wallet")return d.binance;
    if(requested==="okx"||requested==="okx wallet")return d.okx;
    if(requested==="safepal"||requested==="safepal wallet")return d.safepal;
    if(requested==="detected web3 wallet")return providers().find(function(provider){return provider && !providerName(provider)})||null;
    return announcedProviders.find(function(provider){return providerName(provider).toLowerCase()===requested})||null;
  }
  function listWallets() {
    var d=detect(), rows=[
      {name:"Binance Wallet",provider:d.binance,icon:"https://public.bnbstatic.com/static/images/common/favicon.ico"},
      {name:"MetaMask Wallet",provider:d.metamask,icon:"https://upload.wikimedia.org/wikipedia/commons/3/36/MetaMask_Fox.svg"},
      {name:"Trust Wallet",provider:d.trust,icon:"https://trustwallet.com/assets/images/media/assets/TWT.png"},
      {name:"OKX Wallet",provider:d.okx},
      {name:"SafePal Wallet",provider:d.safepal}
    ];
    var known=rows.map(function(x){return x.provider}).filter(Boolean);
    announcedProviders.forEach(function(provider){
      if(!provider || known.indexOf(provider)!==-1)return;
      var label=providerName(provider);
      if(!label)return;
      var lower=label.toLowerCase();
      if(/binance|metamask|trust wallet|okx|safepal/.test(lower))return;
      rows.push({name:label,provider:provider,detected:true,discovered:true});
      known.push(provider);
    });
    providers().forEach(function(provider){
      if(!provider || known.indexOf(provider)!==-1)return;
      var label=providerName(provider);
      if(label){
        if(!/binance|metamask|trust wallet|okx|safepal/i.test(label)){
          rows.push({name:label,provider:provider,detected:true,discovered:true});
          known.push(provider);
        }
        return;
      }
      // Some wallet browsers expose only a legacy injected provider without
      // EIP-6963 metadata. Offer it explicitly rather than hiding the wallet.
      if(provider===window.ethereum || (window.ethereum && window.ethereum.providers && window.ethereum.providers.indexOf(provider)!==-1)){
        if(!rows.some(function(row){return row.name==="Detected Web3 Wallet";})){
          rows.push({name:"Detected Web3 Wallet",provider:provider,detected:true,discovered:true});
          known.push(provider);
        }
      }
    });
    return rows.map(function(x){x.detected=!!x.provider;return x;});
  }
  function getDetected(name) {
    var requested=String(name||"").toLowerCase().replace(/ wallet$/,"").trim();
    var d=detect();
    var core={
      "binance":d.binance,"binance wallet":d.binance,
      "metamask":d.metamask,"metamask wallet":d.metamask,
      "trust":d.trust,"trust wallet":d.trust,
      "okx":d.okx,"okx wallet":d.okx,
      "safepal":d.safepal,"safepal wallet":d.safepal
    };
    if(core[requested])return core[requested];
    return announcedProviders.find(function(provider){
      return providerName(provider).toLowerCase()===requested;
    }) || null;
  }
  async function refreshWalletProviders() {
    var announced = [];
    function onAnnounce(event) { var detail = event && event.detail; if (detail && detail.provider && announced.indexOf(detail.provider) === -1) { try { detail.provider._web3marketEip6963Info = detail.info || detail.provider._web3marketEip6963Info || null; } catch (_) {} announced.push(detail.provider); } }
    try { window.addEventListener("eip6963:announceProvider", onAnnounce); window.dispatchEvent(new Event("eip6963:requestProvider")); await new Promise(function(resolve){ setTimeout(resolve, 350); }); }
    finally { window.removeEventListener("eip6963:announceProvider", onAnnounce); }
    announced.forEach(function(provider){ if (announcedProviders.indexOf(provider) === -1) announcedProviders.push(provider); var info = provider && provider._web3marketEip6963Info; if (info && ((info.rdns && /trust/i.test(info.rdns)) || (info.name && /trust wallet/i.test(info.name)))) provider.isTrust = true; });
    return announced;
  }
  function getLinkedWalletName() { try { return localStorage.getItem(LINKED_PROVIDER_KEY) || ""; } catch (_) { return ""; } }
  function routeKey(address) { return LINKED_ROUTE_PREFIX + String(address || "").toLowerCase(); }
  function getLinkedWalletForAddress(address) { try { return localStorage.getItem(routeKey(address)) || ""; } catch (_) { return ""; } }
  function saveWalletRoute(address, walletName) { try { if (/^0x[a-fA-F0-9]{40}$/.test(String(address || "")) && walletName) localStorage.setItem(routeKey(address), String(walletName)); } catch (_) {} }
  function isBSCChainId(value) {
    var raw = String(value == null ? "" : value).trim().toLowerCase();
    if (raw === "eip155:56") return true;
    try { return BigInt(raw) === 56n; } catch (_) { return false; }
  }
  function isUnknownChainError(error) {
    var message = String(error && error.message || "").toLowerCase();
    return !!error && (Number(error.code) === 4902 ||
      message.indexOf("unrecognized chain id") !== -1 ||
      message.indexOf("unknown chain") !== -1 ||
      message.indexOf("chain not added") !== -1 ||
      message.indexOf("chain is not configured") !== -1);
  }
  function addBSC(provider) {
    return provider.request({method:"wallet_addEthereumChain",params:[{
      chainId:CHAIN_HEX,
      chainName:"BNB Smart Chain",
      nativeCurrency:{name:"BNB",symbol:"BNB",decimals:18},
      rpcUrls:["https://bsc-dataseed.binance.org"],
      blockExplorerUrls:["https://bscscan.com"]
    }]});
  }
  async function switchBSC(provider) {
    try {
      await provider.request({method:"wallet_switchEthereumChain",params:[{chainId:CHAIN_HEX}]});
    } catch (error) {
      // Some mobile wallet providers return the standard 4902 code; others
      // surface the same condition only as "Unrecognized chain ID".
      if (!isUnknownChainError(error)) throw error;
      await addBSC(provider);
      // EIP-3085 adds the chain but does not guarantee that the wallet has
      // switched to it. Request the switch explicitly after the add succeeds.
      await provider.request({method:"wallet_switchEthereumChain",params:[{chainId:CHAIN_HEX}]});
    }
    var actualChainId = await provider.request({method:"eth_chainId"});
    if (!isBSCChainId(actualChainId)) {
      throw new Error("The selected wallet did not switch to BNB Smart Chain (Chain ID 56). Select BNB Smart Chain in your wallet, then tap Retry connection.");
    }
    return actualChainId;
  }
  function utf8Hex(text) {
    try {
      var bytes = new TextEncoder().encode(text), out = "";
      for (var i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
      return "0x" + out;
    } catch (e) { return text; }
  }
  function withTimeout(promise, ms, message) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error(message));
      }, ms);
      Promise.resolve(promise).then(function (value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      }, function (error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
    });
  }
  async function requestOwnershipSignature(provider, address, message, notice) {
    try {
      return await withTimeout(provider.request({method:"personal_sign",params:[message,address]}), 45000, "Wallet signature request timed out. Please approve the signature in your wallet and return to Web3Market.");
    } catch (firstError) {
      var code = firstError && firstError.code;
      var text = String(firstError && firstError.message || "").toLowerCase();
      var shouldRetry = code === -32602 || text.indexOf("invalid params") !== -1 || text.indexOf("invalid parameter") !== -1;
      if (!shouldRetry) throw firstError;
      notice("Preparing the wallet signature in a compatible format…");
      return await withTimeout(provider.request({method:"personal_sign",params:[utf8Hex(message),address]}), 45000, firstError && firstError.message ? firstError.message : "Wallet signature was not received.");
    }
  }
  async function connectAndVerify(provider, walletName, opts) {
    opts = opts || {};
    if (!provider) throw new Error(walletName + " wallet provider was not detected. Open its wallet browser and try again.");
    var notice = opts.setNotice || function () {};
    notice("Connecting to " + walletName + "…");
    var accounts = await withTimeout(
      provider.request({method:"eth_requestAccounts"}),
      45000,
      "The selected wallet did not respond to the connection request. Return to Web3Market and try again."
    );
    var address = accounts && accounts[0];
    if (!/^0x[a-fA-F0-9]{40}$/.test(address || "")) throw new Error("Wallet address could not be read.");
    await withTimeout(
      switchBSC(provider),
      30000,
      "The selected wallet did not finish switching to BNB Smart Chain. Reopen the wallet and retry."
    );
    var handoffCapability = String(opts.handoffCapability || "");
    var auth = handoffCapability
      ? {session:{access_token:""},user:{id:null}}
      : await getAuth();
    if (!auth) throw new Error("Your Web3Market login session is unavailable. Please sign in again.");
    function verificationHeaders() {
      var headers = {apikey:SUPABASE_KEY,"Content-Type":"application/json"};
      if (handoffCapability) headers["X-W3M-Wallet-Handoff"] = handoffCapability;
      else headers.Authorization = "Bearer " + auth.session.access_token;
      return headers;
    }

    var role = opts.role || "seller";
    var purpose = opts.purpose || "wallet_ownership";
    if ((role !== "buyer" && role !== "seller") ||
        !(
          (role === "buyer" && purpose === "buyer_wallet_ownership") ||
          (role === "seller" && purpose === "seller_wallet_ownership") ||
          purpose === "deal_room_wallet_ownership"
        )) {
      throw new Error("Invalid wallet verification purpose.");
    }

    notice("Requesting a secure one-time ownership challenge…");
    var challengeController = typeof AbortController !== "undefined" ? new AbortController() : null;
    var challengeTimer = challengeController ? setTimeout(function(){challengeController.abort();}, 20000) : null;
    var challengeResponse;
    try {
      challengeResponse = await fetch(VERIFY_FN, {
        method:"POST",
        headers:verificationHeaders(),
        body:JSON.stringify({action:"challenge",address:address,chain_id:56,role:role,purpose:purpose}),
        signal:challengeController ? challengeController.signal : undefined,
        cache:"no-store"
      });
    } finally {
      if (challengeTimer) clearTimeout(challengeTimer);
    }
    var challengeData = await challengeResponse.json().catch(function(){return null;});
    if (!challengeResponse.ok || !challengeData || !challengeData.ok ||
        !challengeData.nonce || !challengeData.message) {
      throw new Error((challengeData && challengeData.error) || ("Wallet challenge failed ("+challengeResponse.status+")."));
    }

    notice("Approve the one-time ownership signature in your wallet. No funds will move.");
    var signature = await requestOwnershipSignature(provider,address,challengeData.message,notice);
    if (!signature) throw new Error("Wallet signature was not received.");

    notice("Signature received. Consuming the one-time challenge…");
    var verifyController = typeof AbortController !== "undefined" ? new AbortController() : null;
    var verifyTimer = verifyController ? setTimeout(function(){verifyController.abort();}, 20000) : null;
    var verifyResponse;
    try {
      verifyResponse = await fetch(VERIFY_FN, {
        method:"POST",
        headers:verificationHeaders(),
        body:JSON.stringify({
          action:"verify",
          address:address,
          chain_id:56,
          nonce:challengeData.nonce,
          message:challengeData.message,
          signature:signature,
          role:role,
          purpose:purpose
        }),
        signal:verifyController ? verifyController.signal : undefined,
        cache:"no-store"
      });
    } finally {
      if (verifyTimer) clearTimeout(verifyTimer);
    }
    var data = await verifyResponse.json().catch(function(){return null;});
    if (!verifyResponse.ok || !data || !data.ok || !data.verified) {
      throw new Error((data && (data.error || data.message)) || ("Wallet verification failed ("+verifyResponse.status+")."));
    }

    notice("Wallet ownership verified and saved ✓");
    try { localStorage.setItem(LINKED_PROVIDER_KEY, String(walletName || "")); } catch (_) {}
    saveWalletRoute(address, walletName);
    if (!handoffCapability) try {
      var client = window.Web3MarketSupabase && (
        (typeof window.Web3MarketSupabase.getClient === "function" && window.Web3MarketSupabase.getClient()) ||
        window.Web3MarketSupabase.client || window.Web3MarketSupabase.supabase
      );
      if (client && client.from) {
        await client.from("profiles").update({
          wallet_provider:String(walletName || ""),
          wallet_route:String(walletName || ""),
          updated_at:new Date().toISOString()
        }).eq("id",auth.user.id).eq("wallet_address",address.toLowerCase());
      }
    } catch (persistError) {
      console.warn("Wallet provider route persistence skipped", persistError);
    }
    return {address:address,user:auth.user,walletName:walletName,verified:true,data:data};
  }
  async function createWalletHandoff(role, purpose) {
    // Auth SDK calls can hang indefinitely in some mobile in-app browsers.
    // Bound the whole session lookup so the reserved handoff tab is never left
    // on its blank preparation screen forever.
    var auth = await withTimeout(getAuth(), 8000, "Web3Market could not confirm your signed-in session in time. Return to the dashboard and sign in again.");
    if (!auth) throw new Error("Your Web3Market login session is unavailable. Please sign in again.");
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function(){controller.abort();}, 12000) : null;
    var response;
    try {
      response = await fetch(VERIFY_FN, {
        method:"POST",
        headers:{apikey:SUPABASE_KEY,Authorization:"Bearer "+auth.session.access_token,"Content-Type":"application/json"},
        body:JSON.stringify({action:"handoff-create",role:role,purpose:purpose}),
        cache:"no-store",
        signal:controller ? controller.signal : undefined
      });
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error("The secure Trust Wallet handoff service did not respond within 12 seconds. Please retry.");
      }
      throw new Error("Could not reach the secure Trust Wallet handoff service. Check your connection and retry.");
    } finally {
      if (timer) clearTimeout(timer);
    }
    var data = await response.json().catch(function(){return null;});
    if (!response.ok || !data || !data.ok || !/^[0-9a-f]{64}$/.test(String(data.ticket || ""))) {
      throw new Error((data && data.error) || "Could not prepare the secure wallet handoff.");
    }
    return {ticket:data.ticket,expires_at:data.expires_at};
  }

  function openWalletRoute(url, fallbackUrl, notice, targetWindow) {
    if (!url) return false;

    // Navigate synchronously from the wallet button's trusted click event.
    // A hidden anchor's programmatic click is blocked by some Android browsers
    // and wallet in-app browsers, making every wallet option appear unresponsive.
    var opened = false;
    var destinationWindow = targetWindow && !targetWindow.closed ? targetWindow : window;
    try {
      if (destinationWindow !== window) destinationWindow.opener = null;
    } catch (_) {}
    try {
      destinationWindow.location.assign(url);
      opened = true;
    } catch (e) {
      try {
        destinationWindow.location.href = url;
        opened = true;
      } catch (_) {}
    }

    // Custom wallet schemes (for example OKX or SafePal) may be unavailable.
    // Only use the web fallback if the browser stayed visible after the attempt.
    if (fallbackUrl && fallbackUrl !== url) {
      setTimeout(function () {
        try {
          // If an app deep link was not handled, a reserved blank tab is still
          // blank. Navigate that tab to the wallet's HTTPS universal-link route.
          if (destinationWindow !== window && !destinationWindow.closed &&
              destinationWindow.location.href === "about:blank") {
            destinationWindow.location.replace(fallbackUrl);
          } else if (destinationWindow === window && document.visibilityState === "visible") {
            destinationWindow.location.assign(fallbackUrl);
          }
        } catch (_) {
          // Cross-origin / app handoffs can make the destination unreadable;
          // do not redirect the dashboard as a fallback.
        }
      }, 1600);
    }

    if (!opened && notice) {
      notice("Could not open the wallet app. Please open its Web3 browser and visit Web3Market.");
    }
    return opened;
  }

  function launch(name, notice) {
    var requested = String(name || "").trim();
    var n = requested.toLowerCase().replace(/ wallet$/, "").trim();
    var mobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
    if (!mobile) {
      if (notice) notice("Open " + requested + " in this browser, then connect again.");
      return false;
    }

    // Restored from the exact wallet handoff used before the completed
    // September 20, 2026 $10 USDT deal. Preserve the original app routes.
    var urls = {
      "metamask": "https://metamask.app.link/dapp/" + location.host + location.pathname,
      "trust": "trust://open_url?coin_id=714&url=" + encodeURIComponent(location.href),
      "okx": "okx://wallet/dapp/details?dappUrl=" + encodeURIComponent(location.href),
      "safepal": "safepalwallet://dapp?url=" + encodeURIComponent(location.href),
      "coinbase": "https://go.cb-w.com/dapp?cb_url=" + encodeURIComponent(location.href),
      "binance": "bnc://app.binance.com/cedefi/dapp?url=" + encodeURIComponent(location.href)
    };
    var url = urls[n];
    if (!url) {
      if (notice) notice("Open " + requested + " and visit Web3Market in its DApp browser, then press Connect Wallet again.");
      return false;
    }
    if (n === "safepal" && window.safepalProvider) {
      if (notice) notice("SafePal provider detected. Connect again to continue.");
      return false;
    }
    if (notice) notice("Opening Web3Market using the original " + requested + " wallet route…");
    // The historical implementation navigated directly from the user's tap.
    // This is intentional: Android wallet apps handle their own registered links.
    window.location.href = url;
    return true;
  }

  window.Web3MarketWalletManager = {
    connectAndVerify: connectAndVerify,
    createWalletHandoff: createWalletHandoff,
    ensureReown: ensureReown,
    listWallets: listWallets,
    getDetected: getDetected,
    getLinkedWalletName: getLinkedWalletName,
    getLinkedWalletForAddress: getLinkedWalletForAddress,
    saveWalletRoute: saveWalletRoute,
    refreshWalletProviders: refreshWalletProviders,
    launch: launch,
    short: short,
    esc: esc,
    detect: detect,
    version: VERSION
  };
})();
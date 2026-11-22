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
  var VERSION = "ROLE-ACCOUNT-WALLET-20261118-DEEPLINK-1";
  var LINKED_PROVIDER_KEY = "web3market-linked-wallet-provider";
  var LINKED_ROUTE_PREFIX = "web3market-wallet-route:";
  var announcedProviders = [];
  var reownLoadPromise = null;

  function ensureReown() {
    if (window.Web3MarketReown) return Promise.resolve(true);
    if (!reownLoadPromise) {
      reownLoadPromise = new Promise(function(resolve) {
        var id = "web3market-reown-appkit-module";
        var script = document.getElementById(id);
        var settled = false;
        function finish(ok) {
          if (settled) return;
          settled = true;
          resolve(!!(ok && window.Web3MarketReown));
          if (!window.Web3MarketReown && script && script.parentNode) script.parentNode.removeChild(script);
        }
        if (!script) {
          script = document.createElement("script");
          script.id = id;
          script.type = "module";
          script.src = "/js/walletconnect-appkit.js?v=20261123-reown-2";
          script.addEventListener("load", function(){ finish(true); }, {once:true});
          script.addEventListener("error", function(){ finish(false); }, {once:true});
          document.head.appendChild(script);
        } else {
          script.addEventListener("load", function(){ finish(true); }, {once:true});
          script.addEventListener("error", function(){ finish(false); }, {once:true});
        }
        setTimeout(function(){ finish(!!window.Web3MarketReown); }, 20000);
      }).finally(function(){ if (!window.Web3MarketReown) reownLoadPromise = null; });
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
    if (eth) out.push(eth);
    if (window.safepalProvider && out.indexOf(window.safepalProvider) === -1) out.push(window.safepalProvider);
    if (eth && eth.providers && eth.providers.length) {
      eth.providers.forEach(function (p) { if (p && out.indexOf(p) === -1) out.push(p); });
    }
    announcedProviders.forEach(function (p) { if (p && out.indexOf(p) === -1) out.push(p); });
    return out;
  }
  function isTrustWalletBrowser() { try { return /trustwallet|trust wallet/i.test(String(navigator.userAgent || "")) || /trustwallet|trust wallet/i.test(String(navigator.vendor || "")); } catch (_) { return false; } }
  function detect() {
    var p = providers();
    var generic = p.length ? p[0] : null;
    var trust = p.find(function (x) { return x.isTrust || x.isTrustWallet; }) || (isTrustWalletBrowser() ? generic : null);
    return {
      metamask: p.find(function (x) { return x.isMetaMask && !x.isBraveWallet; }),
      trust: trust,
      coinbase: p.find(function (x) { return x.isCoinbaseWallet; }),
      okx: p.find(function (x) { return x.isOkxWallet || x.isOKExWallet; }),
      safepal: (window.safepalProvider || p.find(function (x) { return x.isSafePal; })),
      binance: p.find(function (x) { return x.isBinance; })
    };
  }
  function findByName(name) {
    var requested = String(name || "").toLowerCase().trim();
    if (requested === "trust wallet" && isTrustWalletBrowser()) { var trustDetected = detect().trust; if (trustDetected) return trustDetected; }
    var n = requested.split(" ")[0];
    var p = providers();
    for (var i = 0; i < p.length; i++) {
      var label = String((p[i].info && p[i].info.name) || p[i].name || "").toLowerCase();
      if (label.indexOf(n) !== -1) return p[i];
    }
    return null;
  }
  function listWallets() {
    var d = detect();
    var linked = getLinkedWalletName();
    var rows = [
      {name:"MetaMask",provider:d.metamask,icon:"https://upload.wikimedia.org/wikipedia/commons/3/36/MetaMask_Fox.svg"},
      {name:"Trust Wallet",provider:d.trust,icon:"https://trustwallet.com/assets/images/media/assets/TWT.png"},
      {name:"OKX Wallet",provider:d.okx},
      {name:"SafePal",provider:d.safepal},
      {name:"Coinbase Wallet",provider:d.coinbase},
      {name:"Binance Wallet",provider:d.binance}
    ];
    // SafePal must never be preferred merely because its provider exists.
    // Keep it in the list only when it is the wallet recorded for this account.
    if(linked && linked.toLowerCase()!=="safepal"){
      rows=rows.filter(function(x){ return String(x.name).toLowerCase()!=="safepal"; });
    } else if(!linked && d.trust){
      // If Trust Wallet is the detected provider and no provider metadata has
      // been saved yet, do not allow the legacy SafePal fallback to win.
      rows=rows.filter(function(x){ return String(x.name).toLowerCase()!=="safepal"; });
    }
    return rows.map(function (x) { x.detected = !!x.provider; return x; });
  }
  function getDetected(name) { return findByName(name); }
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
  function switchBSC(provider) {
    return provider.request({method:"wallet_switchEthereumChain",params:[{chainId:CHAIN_HEX}]}).catch(function (e) {
      if (!e || e.code !== 4902) throw e;
      return provider.request({method:"wallet_addEthereumChain",params:[{
        chainId:CHAIN_HEX,
        chainName:"BNB Smart Chain",
        nativeCurrency:{name:"BNB",symbol:"BNB",decimals:18},
        rpcUrls:["https://bsc-dataseed.binance.org"],
        blockExplorerUrls:["https://bscscan.com"]
      }]});
    });
  }
  function buildMessage(address, user, role, purpose) {
    return [
      "Web3Market Wallet Ownership Verification", "",
      "I am connecting this wallet to my authenticated Web3Market account.", "",
      "Domain: " + location.host,
      "Account: " + user.id,
      "Role: " + role,
      "Purpose: " + purpose,
      "Wallet: " + address,
      "Chain ID: 56 (BNB Smart Chain)",
      "Timestamp: " + new Date().toISOString(), "",
      "This signature does not authorize any transaction or transfer of funds.",
      "This signature is proof of wallet ownership only.",
      "It does not authorize a transaction, token approval, or transfer of funds."
    ].join("\n");
  }
  function utf8Hex(text) {
    try {
      var bytes = new TextEncoder().encode(text), out = "";
      for (var i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
      return "0x" + out;
    } catch (e) { return text; }
  }
  function withTimeout(promise, ms, message) {
    return Promise.race([promise, new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error(message)); }, ms);
    })]);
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
  function connectAndVerify(provider, walletName, opts) {
    opts = opts || {};
    if (!provider) return Promise.reject(new Error(walletName + " wallet provider was not detected. Open its wallet browser and try again."));
    var notice = opts.setNotice || function () {};
    notice("Connecting to " + walletName + "…");
    return provider.request({method:"eth_requestAccounts"}).then(function (accounts) {
      var address = accounts && accounts[0];
      if (!/^0x[a-fA-F0-9]{40}$/.test(address || "")) throw new Error("Wallet address could not be read.");
      notice("Wallet connected. Preparing free ownership signature…");
      var chainReady = switchBSC(provider);
      return chainReady.then(function () { return getAuth(); }).then(function (auth) {
        if (!auth) throw new Error("Your Web3Market login session is unavailable. Please sign in again.");
        var role = opts.role || "seller";
        var purpose = opts.purpose || "wallet_ownership";
        var msg = buildMessage(address, auth.user, role, purpose);
        notice("Approve the ownership signature in your wallet. No funds will move.");
        return requestOwnershipSignature(provider,address,msg,notice).then(function (signature) {
          if (!signature) throw new Error("Wallet signature was not received.");
          notice("Signature received. Verifying wallet ownership and saving it…");
          var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
          var verifyTimer = controller ? setTimeout(function(){controller.abort();}, 20000) : null;
          return fetch(VERIFY_FN, {
            method:"POST",
            headers:{apikey:SUPABASE_KEY,Authorization:"Bearer "+auth.session.access_token,"Content-Type":"application/json"},
            body:JSON.stringify({address:address,message:msg,signature:signature,chain_id:56,purpose:purpose,role:role}),
            signal: controller ? controller.signal : undefined,
            cache:"no-store"
          }).then(async function (r) {
            if (verifyTimer) clearTimeout(verifyTimer);
            return r.json().catch(function () { return null; }).then(async function (data) {
              if (!r.ok || !data || !data.ok || !data.verified) throw new Error((data && (data.error || data.message)) || ("Wallet verification failed (" + r.status + ")."));
              notice("Wallet ownership verified and saved ✓");
              try { localStorage.setItem(LINKED_PROVIDER_KEY, String(walletName || "")); } catch (_) {}
              saveWalletRoute(address, walletName);
              // Persist the provider/launch route against the authenticated
              // profile as well as localStorage. The address remains the
              // authoritative identity; provider is only a transport route.
              try {
                var client = window.Web3MarketSupabase && (
                  (typeof window.Web3MarketSupabase.getClient === "function" && window.Web3MarketSupabase.getClient()) ||
                  window.Web3MarketSupabase.client || window.Web3MarketSupabase.supabase
                );
                if (client && client.from) {
                  await client.from("profiles").update({
                    wallet_provider:String(walletName || ""),
                    wallet_route:String(walletName || ""),
                    updated_at:new Date().toISOString()
                  }).eq("id",auth.user.id).eq("wallet_address",address);
                }
              } catch (persistError) {
                console.warn("Wallet provider route persistence skipped", persistError);
              }
              return {address:address,user:auth.user,walletName:walletName,verified:true,data:data};
            });
          });
        });
      });
    });
  }
  function openWalletRoute(url, fallbackUrl, notice) {
    if (!url) return false;

    // Navigate synchronously from the wallet button's trusted click event.
    // A hidden anchor's programmatic click is blocked by some Android browsers
    // and wallet in-app browsers, making every wallet option appear unresponsive.
    var opened = false;
    try {
      window.location.assign(url);
      opened = true;
    } catch (e) {
      try {
        window.location.href = url;
        opened = true;
      } catch (_) {}
    }

    // Custom wallet schemes (for example OKX or SafePal) may be unavailable.
    // Only use the web fallback if the browser stayed visible after the attempt.
    if (fallbackUrl && fallbackUrl !== url) {
      setTimeout(function () {
        try {
          if (document.visibilityState === "visible") window.location.assign(fallbackUrl);
        } catch (_) {
          try { window.location.href = fallbackUrl; } catch (__) {}
        }
      }, 1800);
    }

    if (!opened && notice) {
      notice("Could not open the wallet app. Please open its Web3 browser and visit Web3Market.");
    }
    return opened;
  }

  function launch(name, notice) {
    var requested = String(name || "").trim();
    var n = requested.toLowerCase();
    var mobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
    if (!mobile) {
      if (notice) notice("Open " + requested + " in this browser, then connect again.");
      return false;
    }

    var linked = getLinkedWalletName();
    if (n === "safepal" && linked && linked.toLowerCase() !== "safepal") {
      return launch(linked, notice);
    }

    // These routes are intentionally opened directly from the user's click.
    // Mobile browsers can block a delayed/custom-scheme navigation if it is
    // triggered after an async operation.
    var target = new URL(location.href);
    target.searchParams.set("wm_wallet", requested);
    var current = target.toString();
    var routes = {
      "metamask": {
        app: "https://link.metamask.io/dapp/" + encodeURIComponent(current),
        fallback: ""
      },
      "trust wallet": {
        app: "https://link.trustwallet.com/open_url?coin_id=20000714&url=" + encodeURIComponent(current),
        fallback: "https://link.trustwallet.com/open_url?coin_id=20000714&url=" + encodeURIComponent(current)
      },
      "okx wallet": {
        app: "okx://wallet/dapp/details?dappUrl=" + encodeURIComponent(current),
        fallback: "https://web3.okx.com/discover/dapp?url=" + encodeURIComponent(current)
      },
      "safepal": {
        app: "safepalwallet://dapp?url=" + encodeURIComponent(current),
        fallback: "https://www.safepal.com/en/download"
      },
      "coinbase wallet": {
        app: "https://go.cb-w.com/dapp?cb_url=" + encodeURIComponent(current),
        fallback: "https://go.cb-w.com/dapp?cb_url=" + encodeURIComponent(current)
      },
      "binance wallet": {
        app: "bnc://app.binance.com/cedefi/dapp?url=" + encodeURIComponent(current),
        fallback: "https://www.binance.com/en/web3wallet"
      }
    };

    var route = routes[n];
    if (!route) {
      if (notice) notice("Wallet app route is not configured yet.");
      return false;
    }

    if (notice) notice("Opening " + requested + " Web3 wallet…");
    return openWalletRoute(route.app, route.fallback, notice);
  }

  window.Web3MarketWalletManager = {
    connectAndVerify: connectAndVerify,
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
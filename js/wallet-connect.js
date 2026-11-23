"use strict";
(function(){
  const status=document.getElementById("status");
  const retry=document.getElementById("retry");
  const config=window.Web3MarketSupabase?.getConfig?.()||{};
  const endpoint=(config.url||"https://hzhqlexnhtukfljcvnyd.supabase.co")+"/functions/v1/verify-wallet";
  const apiKey=config.publishableKey||"";
  const params=new URLSearchParams(location.hash.replace(/^#/,""));
  const ticket=params.get("handoff")||"";
  const walletName=new URLSearchParams(location.search).get("wm_wallet")||params.get("wallet")||"Trust Wallet";
  try{history.replaceState({}, "", location.pathname+location.search)}catch(_){}
  let capability="";
  let busy=false;

  function say(message){if(status)status.textContent=message}
  async function post(body, capabilityToken){
    const headers={"apikey":apiKey,"Content-Type":"application/json"};
    if(capabilityToken)headers["X-W3M-Wallet-Handoff"]=capabilityToken;
    const controller=typeof AbortController!=="undefined"?new AbortController():null;
    const timer=controller?setTimeout(()=>controller.abort(),15000):null;
    try{
      const response=await fetch(endpoint,{method:"POST",headers,body:JSON.stringify(body),cache:"no-store",credentials:"omit",signal:controller?controller.signal:undefined});
      const data=await response.json().catch(()=>null);
      if(!response.ok||!data||!data.ok)throw new Error(data?.error||("Wallet connection failed ("+response.status+")."));
      return data;
    }catch(error){
      if(error?.name==="AbortError")throw new Error("The secure wallet service did not respond within 15 seconds. Check your connection and tap Retry.");
      throw error;
    }finally{if(timer)clearTimeout(timer)}
  }
  async function redeem(){
    if(!/^[0-9a-f]{64}$/.test(ticket))throw new Error("The secure wallet link is missing or invalid. Return to Web3Market and start again.");
    say("Securing your one-time connection to Web3Market…");
    const result=await post({action:"handoff-redeem",ticket});
    if(result.role!=="buyer"||result.purpose!=="buyer_wallet_ownership"||!/^[0-9a-f]{64}$/.test(result.capability||"")){
      throw new Error("This link is not valid for buyer wallet verification.");
    }
    capability=result.capability;
  }
  function trustBrowserProvider(){
    if(!/trustwallet|trust wallet/i.test(String(navigator.userAgent||"")+" "+String(navigator.vendor||"")))return null;
    try{
      // Trust Wallet documents the in-app DApp browser provider at
      // window.trustwallet.ethereum; prefer it over generic injected providers.
      const trust=window.trustwallet;
      if(trust&&trust.ethereum)return trust.ethereum;
      const eth=window.ethereum;
      if(!eth)return null;
      if(eth.isTrust||eth.isTrustWallet)return eth;
      if(Array.isArray(eth.providers)){
        const match=eth.providers.find(p=>p&&(p.isTrust||p.isTrustWallet));
        if(match)return match;
      }
      // This page is reached only through the explicit Trust Wallet handoff.
      // Use the injected EIP-1193 provider only when no named Trust provider exists.
      return eth;
    }catch(error){console.warn("Trust Wallet injected provider lookup failed",error);return null}
  }
  async function waitForProvider(){
    const wm=window.Web3MarketWalletManager;
    if(!wm)throw new Error("Wallet connection tools did not load. Refresh this page.");
    say("Opening the wallet connection inside Trust Wallet…");
    for(let i=0;i<80;i++){
      if(i%4===0){try{await wm.refreshWalletProviders()}catch(_){}}
      let provider=null;
      try{provider=wm.getDetected(walletName)}catch(_){}
      if(!provider&&String(walletName).toLowerCase()==="trust wallet")provider=trustBrowserProvider();
      if(provider)return provider;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    throw new Error("Trust Wallet opened Web3Market, but its wallet provider is not visible yet. Keep this page open and retry detection.");
  }
  async function connect(){
    if(busy)return;
    busy=true;retry.disabled=true;retry.style.display="none";
    try{
      if(!capability)await redeem();
      const provider=await waitForProvider();
      say("Trust Wallet detected. Requesting your wallet connection…");
      const result=await window.Web3MarketWalletManager.connectAndVerify(provider,walletName,{
        role:"buyer",
        purpose:"buyer_wallet_ownership",
        handoffCapability:capability,
        setNotice:say
      });
      if(!result?.verified)throw new Error("Wallet ownership could not be verified.");
      say("Wallet ownership verified successfully. Your Web3Market buyer account has been updated. Return to the browser where you opened Web3Market; the wallet status will refresh automatically. No funds were moved.");
      retry.style.display="none";
    }catch(error){
      console.error("Web3Market wallet handoff:",error);
      say(error?.message||"Wallet verification failed. Return to Web3Market and try again.");
      retry.textContent="Retry connection";
      retry.style.display="block";
    }finally{
      busy=false;retry.disabled=false;
    }
  }
  retry?.addEventListener("click",connect);
  if(!apiKey){say("Wallet connection configuration is unavailable. Return to Web3Market and contact support.");}
  else connect();
})();
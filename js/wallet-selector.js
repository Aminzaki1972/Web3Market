"use strict";
(function(){
  const status=document.getElementById("status");
  const retry=document.getElementById("retry");
  const manualCopy=document.getElementById("trust-manual-copy");
  const manualHelp=document.getElementById("trust-manual-help");
  const manualUrl=document.getElementById("trust-manual-url");
  const selected=new URLSearchParams(location.search).get("wallet")||"";
  let busy=false;
  const say=value=>{if(status)status.textContent=value};
  async function waitForAuth(){
    const wm=window.Web3MarketWalletManager;
    for(let i=0;i<24;i++){
      try{
        const c=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;
        if(c?.auth){
          const s=await c.auth.getSession();
          if(s?.data?.session?.access_token){
            const u=await c.auth.getUser();
            if(u?.data?.user?.id)return true;
          }
        }
        await window.Web3MarketSupabaseRestoreSession?.();
      }catch(_){}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    return false;
  }
  async function start(){
    if(busy)return;
    busy=true;retry.disabled=true;retry.style.display="none";
    try{
      const wm=window.Web3MarketWalletManager;
      if(!wm)throw new Error("Wallet connection tools did not load. Refresh this page.");
      if(!(await waitForAuth()))throw new Error("Your Web3Market login session could not be confirmed. Return to the dashboard and sign in again.");
      say("Loading the supported wallet directory…");
      if(!(await wm.ensureReown()))throw new Error("The secure wallet selector could not be initialized.");
      const reown=window.Web3MarketReown;
      if(!reown||typeof reown.openConnect!=="function")throw new Error("The wallet selector did not initialize correctly.");
      say(selected?"Choose "+selected+" in the wallet selector.":"Choose a compatible wallet in the wallet selector.");
      await reown.openConnect(async(provider,walletName)=>{
        try{
          if(String(walletName||selected||"").toLowerCase().includes("trust wallet")){
            // Reown's Trust Wallet entry opens its own mobile/browser chooser.
            // Route it through the dedicated handoff instead, reserving a tab
            // synchronously while this wallet-selection click is still active.
            startTrustWallet();
            return;
          }
          say("Wallet selected. Requesting account access…");
          const result=await wm.connectAndVerify(provider,walletName||selected||"WalletConnect",{
            role:"buyer",purpose:"buyer_wallet_ownership",setNotice:say
          });
          if(!result?.verified)throw new Error("Wallet ownership could not be verified.");
          const detail={address:result.address,walletName:walletName||selected||"WalletConnect"};
          try{window.opener?.postMessage({type:"web3market:buyer-wallet-verified",detail},location.origin)}catch(_){}
          say("Wallet ownership verified successfully. Your dashboard has been notified. No funds were moved.");
          retry.style.display="none";
        }catch(error){
          console.error("[W3M isolated wallet selector] verification failed",error);
          say(error?.message||"Wallet verification failed. Choose Retry to try again.");
          retry.textContent="Retry wallet connection";
          retry.style.display="block";
        }
      },error=>{
        console.error("[W3M isolated wallet selector] provider error",error);
        say(error?.message||"Wallet connection failed. You can retry.");
        retry.textContent="Retry wallet selector";
        retry.style.display="block";
      });
      say("Wallet selector is open. Choose your wallet to continue.");
    }catch(error){
      console.error("[W3M isolated wallet selector] initialization failed",error);
      say(error?.message||"Could not initialize the wallet selector.");
      retry.textContent="Retry wallet selector";
      retry.style.display="block";
    }finally{busy=false;retry.disabled=false}
  }
  async function startTrustWallet(){
    if(busy)return;
    // Reserve the app-handoff tab immediately, before auth/network awaits.
    // Android browsers often block a delayed window.open after an async fetch.
    const handoffWindow=window.open("about:blank","_blank");
    if(!handoffWindow){
      say("Your browser blocked the secure Trust Wallet window. Allow pop-ups for this preview and tap Trust Wallet again.");
      retry.textContent="Retry wallet selector";
      retry.style.display="block";
      return;
    }
    busy=true;
    const trustButton=document.getElementById("trust-direct");
    if(trustButton)trustButton.disabled=true;
    retry.disabled=true;
    try{
      const wm=window.Web3MarketWalletManager;
      if(!wm)throw new Error("Wallet connection tools did not load. Refresh this page.");
      if(!(await waitForAuth()))throw new Error("Your Web3Market login session could not be confirmed. Return to the dashboard and sign in again.");
      say("Preparing a secure one-time Trust Wallet handoff…");
      const handoff=await wm.createWalletHandoff("buyer","buyer_wallet_ownership");
      if(!handoff?.ticket)throw new Error("The secure Trust Wallet link could not be created. Please retry.");
      const manualTarget=new URL("/wallet-connect.html",location.origin);
      manualTarget.searchParams.set("wm_wallet","Trust Wallet");
      manualTarget.hash="handoff="+encodeURIComponent(handoff.ticket)+"&wallet="+encodeURIComponent("Trust Wallet");
      if(manualUrl)manualUrl.value=manualTarget.toString();
      if(manualCopy)manualCopy.hidden=false;
      if(manualHelp)manualHelp.hidden=false;
      say("Opening Trust Wallet. If it opens the home screen, use the secure-link copy option below and paste it into Trust Wallet Browser. Approve only the free ownership signature; no funds will be moved.");
      const opened=wm.launch("Trust Wallet",say,handoff.ticket,handoffWindow);
      if(!opened)throw new Error("Trust Wallet could not be opened. Keep this page open and retry.");
    }catch(error){
      try{if(!handoffWindow.closed)handoffWindow.close()}catch(_){}
      console.error("[W3M isolated Trust Wallet handoff]",error);
      say(error?.message||"Could not open the secure Trust Wallet handoff.");
      retry.textContent="Retry wallet selector";
      retry.style.display="block";
    }finally{
      busy=false;
      if(trustButton)trustButton.disabled=false;
      retry.disabled=false;
    }
  }
  manualCopy?.addEventListener("click",async()=>{
    const value=manualUrl?.value||"";
    if(!value)return;
    try{
      await navigator.clipboard.writeText(value);
      say("Secure one-time link copied. Open Trust Wallet > Browser, paste it in the address bar, and continue. Never share this link.");
    }catch(_){
      if(manualUrl){
        manualUrl.hidden=false;
        manualUrl.focus();
        manualUrl.select();
      }
      say("Select and copy the secure link shown below, then paste it into Trust Wallet > Browser. Never share this link.");
    }
  });
    document.getElementById("trust-direct")?.addEventListener("click",startTrustWallet);
  retry?.addEventListener("click",start);
  start();
})();

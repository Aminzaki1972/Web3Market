"use strict";
(function(){
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  function loadManager(){
    if(window.Web3MarketWalletManager)return Promise.resolve();
    return new Promise(resolve=>{
      const id="wm-wallet-manager-loader";let s=document.getElementById(id);
      if(!s){s=document.createElement("script");s.id=id;s.src="js/wallet-manager.js?v=20261123-reown-2";s.async=false;s.onload=resolve;s.onerror=resolve;document.head.appendChild(s)}else s.addEventListener("load",resolve,{once:true});
      setTimeout(resolve,2500);
    });
  }
  function manager(){return window.Web3MarketWalletManager||null}
  function activate(button,action){
    // Use the trusted click event only. Preventing pointerup on Android Chrome
    // can suppress the subsequent click and break external wallet app handoff.
    button.disabled=false;button.removeAttribute("disabled");
    button.style.pointerEvents="auto";button.style.touchAction="manipulation";
    button.style.position="relative";button.style.zIndex="2";
    button.onclick=function(e){
      if(e){e.preventDefault();e.stopPropagation();if(e.isTrusted===false)return;}
      try{action(e)}catch(err){console.error("Buyer wallet action failed",err);const n=document.getElementById("buyerWalletNotice");if(n)n.textContent=err&&err.message?err.message:"Wallet action failed."}
      return false;
    };
  }
  function ensureModal(){
    let m=document.getElementById("buyerWalletModal");if(m)return m;
    m=document.createElement("div");m.id="buyerWalletModal";m.hidden=true;m.style.cssText="position:fixed;inset:0;z-index:2147483647;pointer-events:auto;background:rgba(3,5,15,.78);backdrop-filter:blur(7px);display:grid;place-items:center;padding:18px";
    m.innerHTML='<div style="width:min(430px,100%);max-height:85vh;overflow:auto;background:#15132a;border:1px solid #443270;border-radius:18px;padding:18px;color:#fff"><div style="display:flex;justify-content:space-between;align-items:center"><div><strong style="font-size:17px">Connect Web3 Wallet</strong><div style="font-size:10px;color:#aaa3c3;margin-top:4px">Choose your wallet to connect and verify ownership</div></div><button id="buyerWalletClose" type="button" aria-label="Close wallet list" title="Close" style="width:44px;height:44px;display:grid;place-items:center;border:1px solid #4a3b68;border-radius:12px;background:#211b35;color:#fff;font-size:28px;line-height:1;cursor:pointer;pointer-events:auto;touch-action:manipulation;-webkit-tap-highlight-color:transparent;flex:0 0 auto">×</button></div><div id="buyerWalletList"></div><div id="buyerWalletNotice" style="font-size:10px;color:#a9a2bd;margin-top:10px;line-height:1.5"></div></div>';
    document.body.appendChild(m);
    m.addEventListener("click",e=>{if(e.target===m)closeModal(m)});m.addEventListener("touchstart",e=>{if(e.target===m)closeModal(m)},{passive:true});
    const closeBtn=m.querySelector("#buyerWalletClose");
    if(closeBtn)activate(closeBtn,()=>closeModal(m));
    return m;
  }
  function closeModal(m){
    if(!m)return;
    m.hidden=true;
    m.style.display="none";
    m.setAttribute("aria-hidden","true");
  }
  function showModal(m){
    m.style.setProperty("display","grid","important");
    m.hidden=false;
    m.setAttribute("aria-hidden","false");
  }
  function installCloseGuard(){
    if(window.__wmBuyerWalletCloseGuard)return;
    window.__wmBuyerWalletCloseGuard=true;
    const guard=e=>{
      const t=e.target&&e.target.closest?e.target.closest("#buyerWalletClose"):null;
      if(!t)return;
      e.preventDefault();e.stopImmediatePropagation();
      closeModal(document.getElementById("buyerWalletModal"));
    };
    ["click","pointerup","touchend"].forEach(type=>document.addEventListener(type,guard,{capture:true,passive:false}));
  }
  async function waitForBuyerAuth(){
    for(let i=0;i<20;i++){
      try{
        const c=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;
        if(c?.auth){
          const s=await c.auth.getSession();
          if(s?.data?.session?.access_token){
            const u=await c.auth.getUser();
            if(u?.data?.user?.id)return true;
          }
        }
        try{await window.Web3MarketSupabaseRestoreSession?.()}catch(e){}
      }catch(e){}
      await sleep(250);
    }
    return false;
  }
  async function startWalletHandoff(name,m){
    const wm=manager(),notice=m.querySelector("#buyerWalletNotice");
    if(String(name||"").toLowerCase()!=="trust wallet"){
      closeModal(m);wm.launch(name,notice);return;
    }
    let handoffWindow=null;
    try{handoffWindow=window.open("about:blank","_blank");if(handoffWindow){handoffWindow.document.title="Web3Market wallet connection";handoffWindow.document.body.textContent="Preparing your secure Trust Wallet connection…";}}catch(_){}
    try{
      if(notice)notice.textContent="Preparing a secure one-time handoff to Trust Wallet…";
      const handoff=await wm.createWalletHandoff("buyer","buyer_wallet_ownership");
      if(notice)notice.textContent="Trust Wallet is opening. Your ownership signature will appear there; no code needs to be copied.";
      wm.launch(name,notice,handoff.ticket,handoffWindow);
    }catch(error){
      try{if(handoffWindow&&!handoffWindow.closed)handoffWindow.close()}catch(_){}
      if(notice)notice.textContent=error?.message||"Could not prepare the secure wallet handoff. Please retry.";
      showModal(m);
    }
  }
  async function connect(entry,name,m){
    const wm=manager(),notice=m.querySelector("#buyerWalletNotice"),card=document.querySelector(".wallet-card"),button=card?.querySelector(".btn.full");
    if(!wm){notice.textContent="Wallet connection is unavailable. Please refresh the page.";return}
    try{
      const isMobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent||"");
      if(!entry.provider)throw new Error("Wallet provider was not supplied by the selected connection method. Please choose a wallet again.")
      if(!(await waitForBuyerAuth()))throw new Error("Your Web3Market login session is unavailable. Please sign in again.");
      if(button){button.disabled=true;button.textContent="Connecting…"}
      const result=await wm.connectAndVerify(entry.provider,name,{role:"buyer",purpose:"buyer_wallet_ownership",setNotice:v=>{notice.textContent=v}});
      closeModal(m);history.replaceState({},"",location.pathname);
      if(card){const a=card.querySelector(".wallet-address"),t=card.querySelector(".wallet-text");if(a)a.textContent=wm.short(result.address);if(t)t.textContent="Connected and ownership verified."}
      if(button){button.textContent="Disconnect";button.disabled=false}
      window.dispatchEvent(new CustomEvent("web3market:buyer-wallet-connected",{detail:{address:result.address,walletName:name}}));
      await refresh();
    }catch(e){try{const u=new URL(location.href);u.searchParams.delete("wm_wallet");history.replaceState({},"",u.pathname+u.search+u.hash)}catch(_){}console.error("Web3Market buyer wallet connect:",e);notice.textContent=e?.message||"Wallet connection failed.";if(window.Web3MarketReown?.isProvider?.(entry.provider))showModal(m);if(button){button.disabled=false;button.removeAttribute("disabled");button.style.pointerEvents="auto";button.style.cursor="pointer";button.textContent="Connect Wallet"}}
  }
  function ensureBuyerWalletStyles(){
    if(document.getElementById("w3m-buyer-wallet-premium-style"))return;
    const style=document.createElement("style");style.id="w3m-buyer-wallet-premium-style";
    style.textContent=`
      #buyerWalletModal{padding:16px!important;backdrop-filter:blur(7px);-webkit-backdrop-filter:blur(7px)}
      #buyerWalletModal>div{width:min(460px,100%)!important;max-height:min(82vh,720px);overflow:auto;padding:24px!important;border:1px solid #e8eaf2!important;background:#fff!important;color:#111827!important;box-shadow:0 28px 90px rgba(10,16,35,.32)!important}
      #buyerWalletModal>div>div:first-child strong{font-size:20px!important;letter-spacing:-.45px;color:#111827}
      #buyerWalletClose{width:36px!important;height:36px!important;padding:0!important;border-radius:11px!important;background:#f3f4f6!important;border:0!important;color:#475569!important;font-size:22px!important}
      #buyerWalletList{display:grid;grid-template-columns:1fr;gap:10px;margin-top:16px}
      #buyerWalletList .w3m-wallet-option{width:100%;min-height:76px;box-sizing:border-box;display:grid;grid-template-columns:48px minmax(0,1fr) 22px;align-items:center;gap:14px;margin:0!important;padding:12px 15px!important;text-align:left;border:1px solid #e5e7eb!important;border-radius:15px!important;background:#fff!important;color:#111827!important;box-shadow:0 2px 7px rgba(15,23,42,.035);cursor:pointer!important;transition:border-color .16s ease,box-shadow .16s ease,transform .16s ease}
      #buyerWalletList .w3m-wallet-option:active{transform:scale(.985);border-color:#7c3aed!important}
      #buyerWalletList .w3m-wallet-option:hover{border-color:#a5b4fc!important;box-shadow:0 8px 22px rgba(79,70,229,.10)}
      #buyerWalletList .w3m-wallet-icon{width:48px;height:48px;display:grid;place-items:center;border-radius:13px;background:#f6f7fb;color:#4f46e5;font-size:24px;overflow:hidden}
      #buyerWalletList .w3m-wallet-icon img{width:34px;height:34px;object-fit:contain}
      #buyerWalletList strong{display:block;font-size:14px;font-weight:800;line-height:1.35;color:#111827}
      #buyerWalletList small{display:block;margin-top:4px;font-size:11px;line-height:1.35;color:#64748b}
      #buyerWalletList .w3m-wallet-arrow{font-size:25px;color:#94a3b8;text-align:center}
      @media(max-width:480px){#buyerWalletModal>div{padding:18px!important;border-radius:18px!important}#buyerWalletList .w3m-wallet-option{min-height:70px;grid-template-columns:42px minmax(0,1fr) 18px;gap:11px;padding:10px 12px!important}#buyerWalletList .w3m-wallet-icon{width:42px;height:42px}}
    `;
    document.head.appendChild(style);
  }
  function openUniversalConnect(m){
    const reown=window.Web3MarketReown,notice=m.querySelector("#buyerWalletNotice");
    if(!reown){
      if(notice)notice.textContent="Universal wallet connection is temporarily unavailable. Refresh the page and try again.";
      showModal(m);return;
    }
    closeModal(m);
    reown.openConnect((provider,walletName)=>connect({provider},walletName||"WalletConnect",m),err=>{
      if(notice)notice.textContent=err?.message||"Wallet connection failed. Choose another wallet and retry.";
      showModal(m);
    });
  }
  async function open(){
    const wm=manager();
    if(!wm)return;
    const m=ensureModal(),notice=m.querySelector("#buyerWalletNotice");
    const card=document.querySelector(".wallet-card");
    const setInlineStatus=message=>{
      if(!card)return;
      let status=card.querySelector("#buyerWalletLoadingStatus");
      if(!status){
        status=document.createElement("div");
        status.id="buyerWalletLoadingStatus";
        status.setAttribute("role","status");
        status.setAttribute("aria-live","polite");
        status.style.cssText="margin-top:10px;padding:9px 11px;border-radius:9px;background:#eef2ff;color:#3730a3;font-size:12px;line-height:1.5";
        const button=card.querySelector(".btn.full");
        if(button)button.insertAdjacentElement("afterend",status);else card.appendChild(status);
      }
      status.textContent=message||"";
      status.hidden=!message;
    };
    // Yield one paint before touching wallet-provider objects. Some mobile
    // wallet browsers expose injected providers through synchronous getters.
    setInlineStatus("Preparing wallet connection…");
    await new Promise(resolve=>requestAnimationFrame(resolve));
    let walletRows=[];
    try{
      walletRows=wm.listWallets();
      console.info("[W3M wallet diagnostic] provider discovery completed",walletRows.length);
    }catch(error){
      console.error("[W3M wallet diagnostic] provider discovery failed",error);
      setInlineStatus("Wallet detection failed. The dashboard remains available; please reload and retry.");
      return;
    }
    const hasInjectedProvider=walletRows.some(row=>!!row.provider);
    // Keep the dashboard interactive while the universal wallet module loads.
    // A full-screen overlay is shown only after the connector is ready.
    if(!window.Web3MarketReown&&!hasInjectedProvider){
      setInlineStatus("Loading universal wallet connection…");
      wm.ensureReown().then(loaded=>{
        if(loaded&&window.Web3MarketReown){
          setInlineStatus("");
          openUniversalConnect(m);
        }else{
          setInlineStatus("Universal wallet connection could not load. The dashboard is still available; please retry.");
        }
      }).catch(error=>{
        console.error("Reown AppKit load failed:",error);
        setInlineStatus("Universal wallet connection failed to initialize. The dashboard is still available; please retry.");
      });
      return;
    }
    const reown=window.Web3MarketReown;
    // Use Reown AppKit / WalletConnect for wallets that are not injected into
    // this browser, on both mobile and desktop.
    if(reown&&!hasInjectedProvider){
      setInlineStatus("Opening secure wallet selector…");
      await new Promise(resolve=>requestAnimationFrame(resolve));
      try{openUniversalConnect(m)}
      catch(error){
        console.error("[W3M wallet diagnostic] AppKit open failed",error);
        setInlineStatus("The wallet selector could not open. The dashboard remains available.");
      }
      return;
    }
    if(!reown&&!hasInjectedProvider){
      setInlineStatus("Universal wallet connection is unavailable. The dashboard is still available.");
      return;
    }
    setInlineStatus("");
    ensureBuyerWalletStyles();
    if(!wm)return;const list=m.querySelector("#buyerWalletList");list.innerHTML="";
    wm.listWallets().forEach(row=>{
      const b=document.createElement("button");b.type="button";b.className="w3m-wallet-option";b.style.cssText="touch-action:manipulation;pointer-events:auto;position:relative;z-index:2";
      b.innerHTML='<span class="w3m-wallet-icon" style="pointer-events:none">'+(row.icon?'<img src="'+wm.esc(row.icon)+'" alt="">':'◈')+'</span><span style="flex:1;pointer-events:none"><strong>'+wm.esc(row.name)+'</strong><small>'+(row.detected?"Detected on this device":"Open wallet app / browser")+'</small></span><span class="w3m-wallet-arrow" style="pointer-events:none">›</span>';
      activate(b,()=>{
        if(row.provider) connect({provider:row.provider},row.name,m);
        else{openUniversalConnect(m)}
      });
      list.appendChild(b);
    });
    showModal(m);
  }
  window.Web3MarketBuyerWalletOpen=open;
  window.Web3MarketBuyerWalletDisconnect=disconnect;
  async function makePrimaryWallet(walletId){
    const notice=document.getElementById("buyerNotice");
    try{
      const sb=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;
      const {data:{session}}=await sb.auth.getSession();
      if(!session?.access_token)throw new Error("Your Web3Market login session is unavailable. Please sign in again.");
      const config=window.Web3MarketSupabase?.getConfig?.()||{};
      if(!config.url||!config.publishableKey)throw new Error("Wallet service configuration is unavailable.");
      const endpoint=config.url+"/functions/v1/verify-wallet";
      const headers={apikey:config.publishableKey,Authorization:"Bearer "+session.access_token,"Content-Type":"application/json"};
      const response=await fetch(endpoint,{method:"POST",headers,body:JSON.stringify({action:"set-primary",wallet_id:walletId}),cache:"no-store"});
      const data=await response.json().catch(()=>null);
      if(!response.ok||!data?.ok||!data?.primary)throw new Error(data?.error||"Could not select the primary wallet.");
      if(notice)notice.textContent="Primary wallet updated.";
      await refresh();
    }catch(error){if(notice)notice.textContent=error?.message||"Could not select the primary wallet."}
  }
  function renderWalletRecords(card,rows,primaryAddress){
    let section=card.querySelector("#w3m-wallet-records");
    if(!section){section=document.createElement("div");section.id="w3m-wallet-records";section.style.cssText="margin-top:14px;padding-top:12px;border-top:1px solid #e5e7eb";card.appendChild(section)}
    const signature=JSON.stringify({primary:String(primaryAddress||"").toLowerCase(),rows:rows.map(row=>[row.id,row.address,row.chain_id,row.is_verified,row.verified_at])});
    if(section.dataset.renderSignature===signature)return;
    section.dataset.renderSignature=signature;
    section.replaceChildren();
    const heading=document.createElement("div");heading.textContent="Your connected wallets";heading.style.cssText="font-size:12px;font-weight:800;color:#334155;margin-bottom:8px";section.appendChild(heading);
    if(!rows.length){const empty=document.createElement("div");empty.textContent="No wallet records yet.";empty.style.cssText="font-size:11px;color:#64748b";section.appendChild(empty);return}
    rows.forEach(row=>{
      const line=document.createElement("div");line.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid #f1f5f9";
      const details=document.createElement("div");details.style.cssText="min-width:0;display:flex;flex-direction:column;gap:3px";
      const address=document.createElement("strong");address.textContent=manager().short(row.address);address.style.cssText="font-size:12px;color:#1e293b";
      const meta=document.createElement("small");meta.textContent=(Number(row.chain_id)===56?"BNB Smart Chain":"Chain "+row.chain_id)+" · "+(row.is_verified?"Verified":"Pending");meta.style.cssText="font-size:10px;color:#64748b";
      details.append(address,meta);line.appendChild(details);
      const isPrimary=String(row.address).toLowerCase()===String(primaryAddress||"").toLowerCase();
      const action=document.createElement("button");action.type="button";action.textContent=isPrimary?"Primary":"Make primary";action.disabled=isPrimary||row.is_verified!==true;
      action.style.cssText="flex:0 0 auto;border:1px solid #cbd5e1;border-radius:8px;padding:6px 9px;background:#fff;color:#334155;font-size:10px;font-weight:700";
      if(!action.disabled)action.addEventListener("click",()=>makePrimaryWallet(row.id));
      line.appendChild(action);section.appendChild(line);
    });
  }
  async function refresh(){
    try{
      const c=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;if(!c?.auth)return;
      const user=(await c.auth.getUser())?.data?.user;if(!user)return;
      const p=(await c.from("profiles").select("wallet_address,wallet_verified").eq("id",user.id).maybeSingle())?.data,card=document.querySelector(".wallet-card");if(!card)return;
      const walletQuery=await c.from("wallets").select("id,address,chain_id,is_verified,verified_at,created_at").eq("user_id",user.id).order("created_at",{ascending:false});
      const walletRows=walletQuery.error?[]:(walletQuery.data||[]);
      const addr=p?.wallet_address||"",verified=p?.wallet_verified===true,a=card.querySelector(".wallet-address"),t=card.querySelector(".wallet-text"),b=card.querySelector(".btn.full");
      renderWalletRecords(card,walletRows,addr);
      const stateSignature=addr.toLowerCase()+"|"+String(verified);
      if(card.dataset.walletStateSignature!==stateSignature){
        card.dataset.walletStateSignature=stateSignature;
        if(a)a.textContent=addr?manager().short(addr):"Not connected";
        if(t)t.textContent=verified?"Connected and ownership verified.":addr?"Wallet connected, but ownership is not verified. Verify the wallet to continue.":"Connect and verify a Web3 wallet for buyer activity.";
        if(b){b.textContent=verified?"Disconnect":addr?"Verify Wallet":"Connect Wallet";b.disabled=false;b.removeAttribute("disabled");b.style.pointerEvents="auto";b.style.cursor="pointer";}
      }
    }catch(e){console.warn("Web3Market wallet state:",e)}
  }
  async function disconnect(){
    const card=document.querySelector(".wallet-card"),button=card?.querySelector(".btn.full"),notice=document.getElementById("buyerNotice");
    try{
      if(button){button.disabled=true;button.textContent="Disconnecting…"}
      const c=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;
      const {data:{session}}=await c.auth.getSession();
      if(!session?.access_token)throw new Error("Your Web3Market login session is unavailable. Please sign in again.");
      const config=window.Web3MarketSupabase?.getConfig?.()||{};
      if(!config.url||!config.publishableKey)throw new Error("Wallet service configuration is unavailable.");
      const r=await fetch(config.url+"/functions/v1/verify-wallet",{method:"POST",headers:{apikey:config.publishableKey,Authorization:"Bearer "+session.access_token,"Content-Type":"application/json"},body:JSON.stringify({action:"disconnect"})});
      const data=await r.json().catch(()=>null);
      if(!r.ok||!data?.disconnected)throw new Error(data?.error||"Wallet disconnect failed.");
      await refresh();if(notice)notice.textContent="Wallet disconnected from your Buyer profile.";
    }catch(e){if(button){button.disabled=false;button.textContent="Disconnect"}if(notice)notice.textContent=e?.message||"Wallet disconnect failed."}
  }
  async function autoConnect(){
    const target=new URLSearchParams(location.search).get("wm_wallet");
    if(!target)return;
    const wm=manager(),m=ensureModal();
    if(!wm)return;
    showModal(m);
    const notice=m.querySelector("#buyerWalletNotice");
    if(notice)notice.textContent="Returning to "+target+"… detecting the wallet and preparing your free ownership signature.";
    // Wallet browsers can inject their provider after the first page scripts.
    // Refresh EIP-6963 announcements while waiting instead of switching to
    // another modal that can hide the return status and interrupt the flow.
    for(let i=0;i<80;i++){
      if(i%4===0){try{await wm.refreshWalletProviders?.()}catch(e){}}
      const provider=wm.getDetected(target);
      if(provider){
        if(notice)notice.textContent=target+" detected. Requesting wallet connection now; approve the connection and free ownership signature in your wallet.";
        await connect({provider},target,m);
        return;
      }
      await sleep(250);
    }
    const detected=wm.listWallets().filter(row=>!!row.provider).map(row=>row.name);
    if(notice)notice.textContent=target+" opened Web3Market, but its wallet provider is not visible yet."+
      (detected.length?" Detected: "+detected.join(", ")+".":" No injected wallet provider was detected.")+
      " Keep this page open and retry from inside the wallet browser.";
    let retry=m.querySelector("#buyerWalletRetry");
    if(!retry){
      retry=document.createElement("button");retry.id="buyerWalletRetry";retry.type="button";
      retry.textContent="Retry wallet detection";
      retry.style.cssText="width:100%;min-height:44px;margin-top:12px;border:1px solid #c7d2fe;border-radius:11px;background:#eef2ff;color:#3730a3;font-size:13px;font-weight:800;cursor:pointer;touch-action:manipulation;pointer-events:auto";
      retry.addEventListener("click",()=>{retry.disabled=true;retry.textContent="Checking…";autoConnect().finally(()=>{retry.disabled=false;retry.textContent="Retry wallet detection"})});
      m.querySelector("#buyerWalletNotice")?.after(retry);
    }
    retry.hidden=false;
    showModal(m);
  }
  function bind(refreshState=true){
    document.querySelectorAll("#walletBtn,.wallet-card .btn.full").forEach(b=>{
      if(b.dataset.walletModalBound)return;
      b.dataset.walletModalBound="1";b.removeAttribute("href");b.setAttribute("type","button");b.disabled=false;b.style.pointerEvents="auto";b.style.cursor="pointer";
      b.onclick=function(e){if(e){e.preventDefault();e.stopPropagation()}if(String(b.textContent||"").trim()==="Disconnect")disconnect();else open();return false};
    });
    // Only the initial dashboard bind should refresh wallet data. DOM observer
    // callbacks must never start another refresh cycle.
    if(refreshState)refresh();
  }
  window.addEventListener("focus",()=>refresh());
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")refresh()});
  function containsWalletButton(node){
    if(!node||node.nodeType!==1)return false;
    if(node.matches&&node.matches("#walletBtn,.wallet-card .btn.full"))return true;
    return !!(node.querySelector&&node.querySelector("#walletBtn,.wallet-card .btn.full"));
  }
  async function boot(){
    await loadManager();if(!manager())return;
    installCloseGuard();bind();
    manager().refreshWalletProviders?.();autoConnect();
    // The dashboard renders asynchronously. Watch only for insertion of the
    // wallet button; ignore wallet status text, modal, and other DOM updates.
    const observer=new MutationObserver(records=>{
      for(const record of records){
        for(const node of record.addedNodes){
          if(containsWalletButton(node)){bind(false);return}
        }
      }
    });
    observer.observe(document.documentElement,{childList:true,subtree:true});
    manager().ensureReown?.().catch(error=>console.warn("Reown preload failed; it will retry on click",error));
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot,{once:true});else boot();
})();
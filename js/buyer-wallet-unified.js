"use strict";
(function(){
  const SUPPORTED=[
    {name:"MetaMask",key:"metamask",icon:"🦊",hint:"Open MetaMask mobile browser"},
    {name:"Trust Wallet",key:"trust wallet",icon:"🛡️",hint:"Open Trust Wallet DApp browser"},
    {name:"SafePal",key:"safepal",icon:"🔐",hint:"Open SafePal DApp browser"},
    {name:"OKX Wallet",key:"okx wallet",icon:"⭕",hint:"Open OKX Wallet DApp browser"},
    {name:"Coinbase Wallet",key:"coinbase wallet",icon:"🔵",hint:"Open Coinbase Wallet"},
    {name:"Binance Wallet",key:"binance wallet",icon:"🟡",hint:"Open Binance Web3 Wallet"}
  ];
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const mobile=()=>/android|iphone|ipad|ipod/i.test(navigator.userAgent||"");
  function manager(){return window.Web3MarketWalletManager||null}
  function styles(){
    if(document.getElementById("w3m-unified-wallet-style"))return;
    const style=document.createElement("style");style.id="w3m-unified-wallet-style";
    style.textContent=`
      #w3mUnifiedWallet{position:fixed;inset:0;z-index:2147483647;display:none;place-items:center;padding:16px;background:rgba(9,14,30,.72);backdrop-filter:blur(7px);-webkit-backdrop-filter:blur(7px)}
      #w3mUnifiedWallet[aria-hidden="false"]{display:grid}
      #w3mUnifiedWallet .w3muw-panel{width:min(460px,100%);max-height:85vh;overflow:auto;padding:22px;border:1px solid #e5e7eb;border-radius:20px;background:#fff;color:#111827;box-shadow:0 28px 90px rgba(10,16,35,.32)}
      #w3mUnifiedWallet .w3muw-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
      #w3mUnifiedWallet .w3muw-head strong{font-size:19px}
      #w3mUnifiedWallet .w3muw-close{width:36px;height:36px;border:0;border-radius:10px;background:#f3f4f6;color:#475569;font-size:23px}
      #w3mUnifiedWallet .w3muw-list{display:grid;gap:9px;margin-top:17px}
      #w3mUnifiedWallet .w3muw-option{display:grid;grid-template-columns:44px minmax(0,1fr) 20px;align-items:center;gap:12px;width:100%;min-height:68px;padding:10px 13px;border:1px solid #e5e7eb;border-radius:14px;background:#fff;text-align:left;color:#111827}
      #w3mUnifiedWallet .w3muw-icon{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:#f3f4f6;font-size:24px}
      #w3mUnifiedWallet .w3muw-option strong{display:block;font-size:14px}
      #w3mUnifiedWallet .w3muw-option small{display:block;margin-top:3px;color:#64748b;font-size:11px}
      #w3mUnifiedWallet .w3muw-arrow{color:#94a3b8;font-size:22px}
      #w3mUnifiedWallet .w3muw-status{margin-top:13px;color:#64748b;font-size:12px;line-height:1.55}
      @media(max-width:480px){#w3mUnifiedWallet .w3muw-panel{padding:17px}#w3mUnifiedWallet .w3muw-option{min-height:64px}}
    `;
    document.head.appendChild(style);
  }
  function modal(){
    let root=document.getElementById("w3mUnifiedWallet");if(root)return root;
    styles();root=document.createElement("div");root.id="w3mUnifiedWallet";root.setAttribute("aria-hidden","true");
    root.innerHTML='<section class="w3muw-panel" role="dialog" aria-modal="true" aria-labelledby="w3muwTitle"><div class="w3muw-head"><strong id="w3muwTitle">Choose your wallet</strong><button class="w3muw-close" type="button" aria-label="Close">×</button></div><p style="margin:7px 0 0;color:#64748b;font-size:12px;line-height:1.5">Select your wallet. Web3Market will open its app browser directly on the secure connection page.</p><div class="w3muw-list"></div><div class="w3muw-status" role="status" aria-live="polite">No funds will be moved. Only a free ownership signature is requested.</div></section>';
    document.body.appendChild(root);
    root.querySelector(".w3muw-close").addEventListener("click",()=>hide(root));
    root.addEventListener("click",e=>{if(e.target===root)hide(root)});
    const list=root.querySelector(".w3muw-list");
    SUPPORTED.forEach(wallet=>{
      const button=document.createElement("button");button.type="button";button.className="w3muw-option";
      button.innerHTML='<span class="w3muw-icon" aria-hidden="true"></span><span><strong></strong><small></small></span><span class="w3muw-arrow" aria-hidden="true">›</span>';
      button.querySelector(".w3muw-icon").textContent=wallet.icon;
      button.querySelector("strong").textContent=wallet.name;
      button.querySelector("small").textContent=wallet.hint;
      button.addEventListener("click",()=>select(wallet,root));
      list.appendChild(button);
    });
    return root;
  }
  function show(root){root.style.display="grid";root.setAttribute("aria-hidden","false")}
  function hide(root){root.style.display="none";root.setAttribute("aria-hidden","true")}
  async function waitAuth(){
    for(let i=0;i<20;i++){
      try{
        const client=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;
        const session=await client?.auth?.getSession();
        if(session?.data?.session?.access_token)return true;
        await window.Web3MarketSupabaseRestoreSession?.();
      }catch(_){}
      await sleep(250);
    }
    return false;
  }
  function connectionPage(wallet,ticket){
    const page=new URL("/wallet-connect.html",location.origin);
    page.searchParams.set("wm_wallet",wallet.name);
    page.hash="handoff="+encodeURIComponent(ticket)+"&wallet="+encodeURIComponent(wallet.name);
    return page.toString();
  }
  function appRoute(wallet,target){
    const encoded=encodeURIComponent(target);
    switch(wallet.key){
      case "metamask": return "https://link.metamask.io/dapp/"+encoded;
      case "trust wallet": return "https://link.trustwallet.com/open_url?coin_id=714&url="+encoded;
      case "safepal": return "safepalwallet://dapp?url="+encoded;
      case "okx wallet": return "https://web3.okx.com/discover/dapp?url="+encoded;
      case "coinbase wallet": return "https://go.cb-w.com/dapp?cb_url="+encoded;
      case "binance wallet": return "bnc://app.binance.com/cedefi/dapp?url="+encoded;
      default: throw new Error("This wallet does not have a configured app route yet.");
    }
  }
  async function select(wallet,root){
    const status=root.querySelector(".w3muw-status");
    let destination=null;
    // Reserve the destination synchronously within the real wallet-choice tap.
    if(mobile()){
      try{destination=window.open("about:blank","_blank");}catch(_){}
      if(!destination){status.textContent="The browser blocked the wallet handoff window. Allow pop-ups for Web3Market and choose the wallet again.";return}
      try{destination.document.title="Secure Web3Market wallet connection";destination.document.body.textContent="Preparing your secure wallet connection…"}catch(_){}
    }
    root.querySelectorAll("button").forEach(button=>button.disabled=true);
    try{
      status.textContent="Preparing a secure, one-time connection for "+wallet.name+"…";
      if(!(await waitAuth()))throw new Error("Your Web3Market session could not be confirmed. Sign in again and retry.");
      const wm=manager();if(!wm)throw new Error("Wallet connection service is unavailable. Refresh and retry.");
      const handoff=await wm.createWalletHandoff("buyer","buyer_wallet_ownership");
      if(!handoff?.ticket)throw new Error("A secure wallet handoff could not be created.");
      const target=connectionPage(wallet,handoff.ticket);
      if(mobile()){
        const route=appRoute(wallet,target);
        destination.opener=null;
        destination.location.replace(route);
        status.textContent="Opening "+wallet.name+". Continue in its Web3 browser and approve only the free ownership signature.";
        hide(root);
      }else{
        // Desktop users stay in the current browser; the secure page uses the same one-time capability.
        location.assign(target);
      }
    }catch(error){
      try{if(destination&&!destination.closed)destination.close()}catch(_){}
      status.textContent=error?.message||"Could not open the selected wallet. Please retry.";
      root.querySelectorAll("button").forEach(button=>button.disabled=false);
    }
  }
  function bind(){
    const root=modal();
    const buttons=document.querySelectorAll("#walletBtn,.wallet-card .btn.full");
    buttons.forEach(button=>{
      if(button.dataset.w3mUnifiedWalletBound==="1")return;
      button.dataset.w3mUnifiedWalletBound="1";button.dataset.walletModalBound="1";
      button.removeAttribute("href");button.type="button";button.disabled=false;
      button.onclick=function(event){
        event?.preventDefault();event?.stopImmediatePropagation();
        if(event?.isTrusted===false)return false;
        const current=modal();show(current);return false;
      };
    });
    window.Web3MarketBuyerWalletOpen=()=>show(root);
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bind,{once:true});else bind();
  const observer=new MutationObserver(()=>bind());observer.observe(document.documentElement,{childList:true,subtree:true});
})();
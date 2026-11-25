"use strict";
(function(){
  const root=document.getElementById("buyerRoot"); if(!root)return;
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const esc=v=>String(v??"").replace(/[&<>\"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#039;"}[m]));
  const money=(n,c)=>`${Number(n||0).toLocaleString(undefined,{maximumFractionDigits:2})} ${c||"USD"}`;
  const statusClass=s=>{s=String(s||"pending").toLowerCase();return s.includes("complete")||s==="released"||s==="closed"?"success":s.includes("cancel")||s.includes("reject")||s.includes("dispute")?"danger":"pending"};
  let sb=null, profile=null, deals=[];
  function getClient(){try{const c=window.Web3MarketSupabase?.getClient?.();if(c?.auth)return c}catch(e){console.error("Buyer dashboard Supabase init:",e)}return null}
  function shell(){root.innerHTML=`<section class="dash-head"><div><div class="eyebrow">BUYER DASHBOARD</div><h1 id="buyerGreeting">Buyer Center ✦</h1><p>Manage purchases, payment verification and every deal in one place.</p></div></section><div class="notice" id="buyerNotice">● <b>Loading buyer account…</b><span class="secure">🔒 Account-scoped data</span></div><section class="grid"><div class="card stat"><div class="stat-top"><span class="stat-label">TOTAL SPENT</span><span class="stat-icon purple">$</span></div><div class="value" id="spentValue">0 USD</div><small>Completed purchases</small></div><div class="card stat"><div class="stat-top"><span class="stat-label">PURCHASES</span><span class="stat-icon blue">✓</span></div><div class="value" id="purchaseValue">0</div><small>Successfully completed</small></div><div class="card stat"><div class="stat-top"><span class="stat-label">ACTIVE DEALS</span><span class="stat-icon violet">↗</span></div><div class="value" id="activeValue">0</div><small>Currently in progress</small></div></section><section class="layout"><div class="main-column"><div class="panel section-panel"><div class="section-title"><div><h2>Active Deals</h2><p>Track purchases and payment verification</p></div></div><div id="activeDeals"><div class="empty"><b>Loading active deals…</b></div></div></div><div class="panel section-panel"><div class="section-title"><div><h2>Purchase History</h2><p>Your completed transactions</p></div><span class="count-pill" id="historyCount">0</span></div><div id="purchaseHistory"><div class="empty"><b>Loading purchase history…</b></div></div></div></div><aside><div class="panel profile-card"><div class="side-title"><span>BUYER IDENTITY</span></div><div class="identity"><div class="big-avatar" id="buyerAvatar">B</div><div><strong id="buyerName">Loading…</strong><div class="muted" id="buyerEmail"></div></div></div><div class="buyer-badge">✓ VERIFIED BUYER</div><a class="side-link" href="verification.html">Edit profile →</a></div><div class="panel wallet-card"><div class="side-title"><span>WALLET</span></div><div class="wallet-address" id="walletAddress">Not connected</div><div class="muted wallet-text" id="walletText">Connect a wallet when ready to transact.</div><button class="btn primary full" type="button" id="walletBtn">Connect Wallet</button></div><div class="panel"><div class="side-title"><span>TRANSACTION PROTECTION</span></div><div class="feature-row"><div class="fi">✓</div><div><strong>On-chain payment verification</strong><small>Payments are verified against the locked deal, buyer wallet, Safe and token.</small></div></div><div class="feature-row"><div class="fi">7.5%</div><div><strong>Transparent platform fee</strong><small>The fee is locked when the deal is created.</small></div></div></div></aside></section>`}
  function renderProfile(user){
    const meta=user?.user_metadata||{};
    const name=profile?.display_name||meta.full_name||meta.name||meta.display_name||(user?.email?user.email.split("@")[0]:"Web3 Buyer");
    const email=user?.email||"";
    const wallet=profile?.wallet_address||"";
    document.getElementById("buyerGreeting").textContent=`Good to see you, ${name} ✦`;
    document.getElementById("buyerName").textContent=name;
    document.getElementById("buyerEmail").textContent=email;
    document.getElementById("buyerNotice").innerHTML=profile? `● <b>Buyer account loaded</b> · ${esc(email)} <span class="secure">🔒 Account-scoped data</span>` : `● <b>Signed-in account loaded</b> · Profile details are partially unavailable <span class="secure">🔒 Account-scoped data</span>`;
    document.getElementById("buyerAvatar").textContent=((name.match(/[A-Za-z0-9]/g)||["B"]).slice(0,2).join("").toUpperCase());
    const badge=document.querySelector(".buyer-badge");
    if(badge)badge.textContent=profile&&String(profile.role||"").toLowerCase()==="buyer"?"✓ VERIFIED BUYER":"BUYER ACCOUNT";
    if(wallet){document.getElementById("walletAddress").textContent=wallet.slice(0,8)+"…"+wallet.slice(-6);document.getElementById("walletText").textContent=profile.wallet_verified?"BNB Smart Chain · Verified":"Wallet connected to your Buyer profile.";document.getElementById("walletBtn").textContent="Manage Wallet"}
  }
  function showDealLoadError(){
    document.getElementById("activeDeals").innerHTML='<div class="empty"><b>Deal data is unavailable in this test environment.</b><span>Your wallet connection and buyer sign-in are separate and remain intact.</span></div>';
    document.getElementById("purchaseHistory").innerHTML='<div class="empty"><b>Purchase history is unavailable in this test environment.</b><span>It will appear when the deal records are available.</span></div>';
    document.getElementById("spentValue").textContent="—";
    document.getElementById("purchaseValue").textContent="—";
    document.getElementById("activeValue").textContent="—";
    document.getElementById("historyCount").textContent="—";
  }
  async function loadProfile(user){
    const pr=await sb.from("profiles").select("id,role,wallet_address,wallet_verified,wallet_verified_at").eq("id",user.id).maybeSingle();
    if(pr.error)throw pr.error;
    profile=pr.data||null;
    if(profile&&String(profile.role||"").toLowerCase()!=="buyer")throw new Error("This account is not a Buyer account.");
    if(!profile){
      const wr=await sb.from("wallets").select("address,is_verified").eq("user_id",user.id).eq("is_verified",true).order("updated_at",{ascending:false}).limit(1).maybeSingle();
      if(!wr.error&&wr.data)profile={role:"buyer",wallet_address:wr.data.address,wallet_verified:true};
    }
    renderProfile(user);
  }
  async function loadDeals(user){
    const dq=await sb.from("deals").select("id,project_id,amount,currency,status,created_at,platform_fee_amount,payment_tx_hash").eq("buyer_id",user.id).order("created_at",{ascending:false});
    if(dq.error)throw dq.error;
    deals=dq.data||[];
    const ids=[...new Set(deals.map(x=>x.project_id).filter(Boolean))];
    let projects=[];
    if(ids.length){
      const pq=await sb.from("projects").select("id,title").in("id",ids);
      if(pq.error)throw pq.error;
      projects=pq.data||[];
    }
    renderDeals(new Map(projects.map(p=>[p.id,p])));
  }
  async function boot(){
    shell();
    for(let i=0;i<50&&!sb;i++){sb=getClient();if(!sb?.auth){sb=null;await sleep(100)}}
    if(!sb){document.getElementById("buyerNotice").innerHTML="Unable to connect to the database. Please reload the page.";showDealLoadError();return}
    let user=null;
    for(let i=0;i<20&&!user;i++){
      try{user=(await sb.auth.getUser())?.data?.user||null}catch(e){}
      if(!user){try{user=(await sb.auth.getSession())?.data?.session?.user||null}catch(e){}}
      if(!user){try{await window.Web3MarketSupabaseRestoreSession?.()}catch(e){}}
      if(!user)await sleep(200);
    }
    if(!user){document.getElementById("buyerNotice").innerHTML="No active session was found. Please sign in again.";showDealLoadError();return}
    const profileTask=loadProfile(user).catch(e=>{
      console.error("Buyer profile:",e);
      profile=null;
      renderProfile(user);
      document.getElementById("buyerNotice").innerHTML="● <b>Signed-in account loaded</b> · Buyer profile details could not be retrieved.";
    });
    const dealsTask=loadDeals(user).catch(e=>{
      console.error("Buyer deals:",e);
      showDealLoadError();
    });
    await Promise.allSettled([profileTask,dealsTask]);
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot,{once:true});else boot();
})();
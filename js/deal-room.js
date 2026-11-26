"use strict";
(async function(){
 const root=document.querySelector('#dealApp')||document.querySelector('.room');
 if(!root)return;
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 let sb=null,lastInitError='';
 // Use the shared client first, but also initialize directly as a fallback.
 // This prevents the Deal Room from failing when supabase.js loads before the CDN client is ready.
 for(let i=0;i<80;i++){
  sb=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase||null;
  if(!sb&&window.supabase&&typeof window.supabase.createClient==='function'){
   try{
    sb=window.supabase.createClient('https://hzhqlexnhtukfljcvnyd.supabase.co','sb_publishable_lO7uEsiM0T8oeHB75DMxkA_287VZ9eI',{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,storageKey:'web3market-auth'}});
    window.Web3MarketSupabase=window.Web3MarketSupabase||{};
    window.Web3MarketSupabase.client=sb;
    window.Web3MarketSupabase.supabase=sb;
    window.Web3MarketSupabase.getClient=()=>sb;
    window.supabaseClient=sb;
    window.web3marketSupabase=sb;
   }catch(e){lastInitError=e?.message||String(e)}
  }
  if(sb)break;
  await sleep(100);
 }
 if(!sb){
  root.innerHTML='<div class="status">Database connection unavailable. Please refresh the page.<br><small style="font-weight:400">The Supabase client could not be initialized'+(lastInitError?': '+String(lastInitError).replace(/[<>]/g,''):'')+'.</small></div>';
  console.error('Deal Room Supabase client unavailable',lastInitError);
  return;
 }
 const {data:{user},error:ue}=await sb.auth.getUser();
 if(ue||!user){location.replace('login.html?next='+encodeURIComponent(location.pathname+location.search));return}
 let profile=null;
 let canonicalWalletAddress='';
 let canonicalWalletVerified=false;
 const loadCanonicalWallet=async()=>{
  const {data,error}=await sb.from('profiles').select('role,wallet_address,wallet_verified,wallet_verified_at').eq('id',user.id).maybeSingle();
  if(error) throw error;
  profile=data||null;
  canonicalWalletAddress=String(profile?.wallet_address||'').trim();
  canonicalWalletVerified=profile?.wallet_verified===true && /^0x[a-fA-F0-9]{40}$/.test(canonicalWalletAddress);
  return profile;
 };
 try{await loadCanonicalWallet()}catch(e){console.error('canonical wallet profile load',e)}
 const isAdmin=String(profile?.role||'').toLowerCase()==='admin';
 const params=new URLSearchParams(location.search),dealId=params.get('deal')||params.get('id');
 if(!dealId){root.innerHTML='<div class="status">Deal not specified.</div>';return}
 const esc=v=>String(v??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));
 let deal=null,participant=null,channel=null,disposed=false,safeDeploymentError='',safeDeploymentBusy=false,safeDeploymentLog=[];

 const setStatus=(text,kind='')=>{const el=document.querySelector('#dealStatus');if(el){el.textContent=text;el.className='status'+(kind?' '+kind:'')}};
 const safeLogBox=()=>document.querySelector('#safeStatus');
 const addSafeLog=(message)=>{safeDeploymentLog.push(new Date().toLocaleTimeString()+' — '+String(message));const box=safeLogBox();if(box){box.innerHTML='<div class="safe-panel warn"><strong>Safe deployment diagnostic</strong><hr><pre style="white-space:pre-wrap;margin:0;font:inherit">'+esc(safeDeploymentLog.join('\n'))+'</pre><small>No payment is enabled and no USDT was moved.</small></div>'}};
 const loadDeal=async()=>{
  const {data,error}=await sb.from('deals').select('*').eq('id',dealId).maybeSingle();
  if(error||!data){console.error('deal load',error);return false}
  const nextParticipant=String(data.buyer_id)===String(user.id)?'buyer':String(data.seller_id)===String(user.id)?'seller':isAdmin?'platform':null;
  if(!nextParticipant){setStatus('You are not a participant in this deal.','warn');return false}
  deal=data;participant=nextParticipant;
  const money=v=>Number(v||0).toLocaleString(undefined,{maximumFractionDigits:2})+' '+(deal.currency||'USD');
  const meta=document.querySelector('#dealMeta');if(meta)meta.textContent=`Deal ${deal.id} · ${money(deal.amount)}`;
  setStatus(String(deal.status||'pending').replace(/[_-]+/g,' '));
  const paid=Boolean(deal.payment_tx_hash)||String(deal.payment_status||'').toLowerCase()==='confirmed'||String(deal.status||'').toLowerCase()==='payment_confirmed';
  const details=document.querySelector('#details');
  if(details)details.innerHTML=`<p>Amount: <strong>${esc(money(deal.amount))}</strong></p><p>Platform fee: <strong>${esc(money(deal.platform_fee_amount??deal.platform_fee??0))}</strong> (${Number(deal.platform_fee_percent??7.5).toFixed(2)}%)</p><p>Seller net: <strong>${esc(money(deal.seller_net_amount??Number(deal.amount||0)-Number(deal.platform_fee_amount??deal.platform_fee??0)))}</strong></p><p>Payment: <strong>${paid?'Verified on-chain':'Pending'}</strong></p><p>Role: <strong>${participant}</strong></p>${deal.payment_tx_hash?`<p>TX: <code>${esc(deal.payment_tx_hash)}</code></p>`:''}`;
  return true;
 };

 if(!await loadDeal()){if(!deal){root.innerHTML='<div class="status">Deal information is unavailable.</div>';return}}
 // NDA is a pre-room access gate. The server verifies the seller's offer acceptance and both wallet signatures.
 try{
  const ndaGate=await sb.functions.invoke('w3m-mutual-nda',{body:{action:'status',deal_id:dealId}});
  if(ndaGate.error||!ndaGate.data?.ok||ndaGate.data.unlocked!==true){
   location.replace('nda.html?deal='+encodeURIComponent(dealId));
   return;
  }
 }catch(error){
  console.error('W3M NDA access gate unavailable',error);
  root.innerHTML='<div class="status warn">NDA verification is temporarily unavailable. Deal Room access remains locked; please retry shortly.</div>';
  return;
 }
 function renderDealWalletState(){
  const status=document.querySelector('#dealWalletStatus'),btn=document.querySelector('#dealConnectWallet');
  if(!status||!btn)return;
  if(canonicalWalletVerified){
   status.innerHTML='Connected & verified ✓ <code>'+esc(canonicalWalletAddress)+'</code><br><small>Using your verified Web3Market profile wallet.</small>';
   btn.textContent='Wallet Verified ✓'; btn.disabled=true; return;
  }
  status.textContent='Not verified. Connect and verify your wallet from your Web3Market profile.';
  btn.textContent='Connect & Verify Wallet'; btn.disabled=false;
 }
 async function connectDealWallet(){
  try{await loadCanonicalWallet();}catch(e){console.error('wallet state refresh',e)}
  if(canonicalWalletVerified){renderDealWalletState();return;}
  const wm=window.Web3MarketWalletManager;
  const btn=document.querySelector('#dealConnectWallet'),status=document.querySelector('#dealWalletStatus'),notice=document.querySelector('#dealWalletNotice');
  if(!wm){if(notice)notice.textContent='Wallet connection engine unavailable. Please refresh the page.';return}
  let modal=document.querySelector('#dealWalletModal');
  if(!modal){
   modal=document.createElement('div');
   modal.id='dealWalletModal';
   modal.style.cssText='position:fixed;inset:0;background:rgba(15,23,42,.65);display:flex;align-items:center;justify-content:center;padding:20px;z-index:9999';
   modal.innerHTML='<div style="background:#fff;border-radius:16px;max-width:420px;width:100%;padding:18px"><div style="display:flex;justify-content:space-between;align-items:center"><strong>Connect Web3 Wallet</strong><button id="dealWalletClose" type="button" class="btn">×</button></div><div id="dealWalletList" style="display:grid;gap:8px;margin-top:14px"></div><div id="dealWalletModalNotice" class="info" style="margin-top:10px">Choose your wallet. Ownership verification uses a free signature only.</div></div>';
   document.body.appendChild(modal);
   modal.addEventListener('click',e=>{if(e.target===modal)modal.remove()});
   modal.querySelector('#dealWalletClose').onclick=()=>modal.remove();
  }
  const list=modal.querySelector('#dealWalletList'),mn=modal.querySelector('#dealWalletModalNotice');
  list.innerHTML='';
  wm.listWallets().forEach(row=>{
   const b=document.createElement('button');b.type='button';b.className='btn';b.style.cssText='width:100%;background:#f8fafc;color:#111827;border:1px solid #dbe4ef;text-align:left';
   b.innerHTML='<strong>'+wm.esc(row.name)+'</strong><br><small>'+ (row.detected?'Detected on this device':'Open wallet app / browser')+'</small>';
   b.onclick=async()=>{
    try{
     if(row.provider){
      modal.remove();
      if(btn){btn.disabled=true;btn.textContent='Connecting…'}
      const result=await wm.connectAndVerify(row.provider,row.name,{role:participant,purpose:'deal_room_wallet_ownership',setNotice:v=>{if(notice)notice.textContent=v}});
      if(status)status.innerHTML='Connected & verified ✓ <code>'+wm.esc(result.address)+'</code>';
      if(btn){btn.textContent='Wallet Verified ✓';btn.disabled=false}
     }else{
      mn.textContent='Opening '+row.name+'…';
      wm.launch(row.name,mn);
     }
    }catch(e){
     console.warn('Deal Room wallet verification failed',e);
     if(notice)notice.textContent=e?.message||'Wallet verification failed.';
     if(btn){btn.disabled=false;btn.textContent='Connect & Verify Wallet'}
     modal.remove();
    }
   };
   list.appendChild(b);
  });
  modal.hidden=false;
 }
 await loadCanonicalWallet().catch(e=>console.error('wallet state refresh before render',e));
 const dealWalletBtn=document.querySelector('#dealConnectWallet');
 if(dealWalletBtn)dealWalletBtn.addEventListener('click',connectDealWallet);
 const createSafeBtn=document.querySelector('#createSafeBtn');
 if(createSafeBtn)createSafeBtn.addEventListener('click',async()=>{safeDeploymentError='';safeDeploymentLog=[];await ensureSafeDeployment(true);if(deal?.safe_address)await renderSafe()});

 async function loadMessages(){
  if(!deal)return;
  const {data,error}=await sb.from('deal_messages').select('message,created_at,sender_id').eq('deal_id',deal.id).order('created_at',{ascending:true});
  if(error){console.error('messages',error);return}
  const box=document.querySelector('#messages');if(!box)return;
  box.innerHTML=(data||[]).map(m=>`<div class="msg ${String(m.sender_id)===String(user.id)?'mine':''}"><span class="translation-text">${esc(m.message)}</span><small>${new Date(m.created_at).toLocaleString()}</small></div>`).join('')||'<div class="info">No messages yet.</div>';
  box.scrollTop=box.scrollHeight;
 }
 async function ensureSafeDeployment(manual=false){
  if(safeDeploymentBusy)return false;
  safeDeploymentBusy=true;
  if(manual)safeDeploymentLog=[];
  addSafeLog('Starting Safe deployment flow.');
  const createBtn=document.querySelector('#createSafeBtn');
  if(createBtn){createBtn.disabled=true;createBtn.textContent='Creating Safe…'}
  try{
   if(!deal || String(deal.status||'').toLowerCase()!=='accepted'){addSafeLog('Stopped: deal is not in accepted status.');return false;}
   addSafeLog('Deal verified: accepted / BNB Smart Chain (56).');
   if(String(deal.safe_deployment_status||'').toLowerCase()==='deployed' && /^0x[a-fA-F0-9]{40}$/.test(String(deal.safe_address||''))){addSafeLog('Safe is already deployed: '+deal.safe_address);return true;}
   const box=document.querySelector('#safeStatus');
   addSafeLog('Preparing a dedicated 2-of-3 Safe for this deal.');
   addSafeLog('The platform wallet is intended to pay the BNB deployment gas.');
   addSafeLog('No USDT is moved during Safe creation.');
   if(canonicalWalletAddress)addSafeLog('Current verified profile wallet: '+canonicalWalletAddress);
   let session=null;
   try{
    const current=await sb.auth.getSession();
    session=current?.data?.session||null;
   }catch(e){
    console.warn('Deal Room getSession failed',e);
   }
   if(!session && typeof window.Web3MarketSupabaseRestoreSession==='function'){
    try{
     await window.Web3MarketSupabaseRestoreSession();
     const restored=await sb.auth.getSession();
     session=restored?.data?.session||null;
    }catch(e){
     console.warn('Deal Room session restore failed',e);
    }
   }
   if(!session){
    for(let i=0;i<20&&!session;i++){
     await sleep(250);
     try{
      const retry=await sb.auth.getSession();
      session=retry?.data?.session||null;
     }catch(e){
      console.warn('Deal Room session retry failed',e);
     }
    }
   }
   if(!session?.access_token){addSafeLog('Authentication session is missing or expired.');throw new Error('Session expired. Please sign in again.');}
   addSafeLog('Authenticated session ready. Calling create-safe Edge Function…');
   const invokeResult=await sb.functions.invoke('create-safe',{body:{deal_id:deal.id},headers:{Authorization:'Bearer '+session.access_token}});
   let result=invokeResult?.data||{};
   let invokeError=invokeResult?.error||null;
   addSafeLog('create-safe SDK invocation completed.');
   console.error('create-safe response',invokeError,result);
   if(invokeError || !result.success){
    const detail=[
     invokeError?.name ? 'name='+invokeError.name : '',
     invokeError?.message ? 'message='+invokeError.message : '',
     invokeError?.status ? 'status='+invokeError.status : '',
     invokeError?.context ? 'context='+String(invokeError.context) : '',
     invokeError?.cause ? 'cause='+String(invokeError.cause) : ''
    ].filter(Boolean).join(' | ');
    if(detail)addSafeLog('SDK error detail: '+detail);
    const isFetchError=String(invokeError?.name||'').toLowerCase().includes('fetch')||String(invokeError?.message||'').toLowerCase().includes('failed to send a request');
    if(isFetchError){
     addSafeLog('SDK could not expose the HTTP response. Running a direct Edge Function diagnostic…');
     try{
      const direct=await fetch('https://hzhqlexnhtukfljcvnyd.supabase.co/functions/v1/create-safe',{
       method:'POST',
       headers:{
        'Content-Type':'application/json',
        'apikey':'sb_publishable_lO7uEsiM0T8oeHB75DMxkA_287VZ9eI',
        'Authorization':'Bearer '+session.access_token
       },
       body:JSON.stringify({deal_id:deal.id})
      });
      const raw=await direct.text();
      let parsed={};
      try{parsed=raw?JSON.parse(raw):{};}catch(_){}
      addSafeLog('Direct create-safe HTTP status: '+direct.status+' '+direct.statusText);
      addSafeLog('Direct response: '+(parsed?.error||parsed?.message||raw||'(empty response)'));
      if(direct.ok && parsed?.success){
       result=parsed; invokeError=null;
      }else{
       safeDeploymentError=String(parsed?.error||parsed?.message||('HTTP '+direct.status));
       return false;
      }
     }catch(fetchError){
      safeDeploymentError='Direct Edge Function fetch failed: '+String(fetchError?.message||fetchError);
      addSafeLog('ERROR: '+safeDeploymentError);
      return false;
     }
    }else{
     safeDeploymentError=invokeError?.message||String(result.error||result.message||'create-safe returned an error');
     addSafeLog('ERROR: '+safeDeploymentError);
     return false;
    }
   }
   if(!result.success){
    safeDeploymentError=String(result.error||result.message||'create-safe returned an error');
    addSafeLog('ERROR: '+safeDeploymentError);
    return false;
   }
   const refreshed=await sb.from('deals').select('*').eq('id',deal.id).maybeSingle();
   if(refreshed.data) deal=refreshed.data;
   addSafeLog('create-safe reported success. Deal record refreshed.');
   return true;
  }catch(e){
   console.error('Safe deployment',e); safeDeploymentError='Fetch/Network error: '+String(e?.message||'Unknown error');
   addSafeLog('ERROR: '+safeDeploymentError);
   return false;
  }finally{
   safeDeploymentBusy=false;
   const createBtn=document.querySelector('#createSafeBtn');
   if(createBtn){createBtn.disabled=false;createBtn.textContent='Create / Retry Safe'}
  }
 }
 async function renderSafe(){
  if(!deal)return;
  const box=document.querySelector('#safeStatus');if(!box)return;
  const safe=String(deal.safe_address||'').trim(),chain=Number(deal.chain_id||0);
  if(!/^0x[a-fA-F0-9]{40}$/.test(safe)){
   if(safeDeploymentLog.length)return;
   if(safeDeploymentError){box.innerHTML='<div class="safe-panel warn"><strong>Safe deployment diagnostic</strong><br>'+esc(safeDeploymentError)+'<br><small>No payment is enabled and no USDT was moved.</small></div>';return}
   box.innerHTML='<div class="safe-panel warn"><strong>Safe not configured.</strong><br>Payment and release remain disabled until a verified Safe is attached.</div>';return}
  if(chain!==56){box.innerHTML=`<div class="safe-panel warn"><strong>Chain mismatch.</strong><br>Expected BNB Smart Chain (56), got ${esc(chain||'unknown')}.</div>`;return}
  try{
   if(!window.ethers?.JsonRpcProvider)throw new Error('Safe verification library unavailable');
   const rpcUrls=['https://bsc-dataseed.binance.org','https://bsc-dataseed1.binance.org','https://bsc.publicnode.com'];
   let verification=null,lastRpcError=null;
   for(const rpcUrl of rpcUrls){
    const provider=new ethers.JsonRpcProvider(rpcUrl,56,{staticNetwork:true});
    try{
     const contract=new ethers.Contract(safe,['function getOwners() view returns (address[])','function getThreshold() view returns (uint256)','function nonce() view returns (uint256)'],provider);
     const [owners,threshold,nonce,code]=await Promise.all([contract.getOwners(),contract.getThreshold(),contract.nonce(),provider.getCode(safe)]);
     verification={owners,threshold,nonce,code};break;
    }catch(error){lastRpcError=error;try{provider.destroy()}catch(_){}}
   }
   if(!verification)throw new Error('All BNB RPC verification endpoints failed: '+String(lastRpcError?.message||lastRpcError||'unknown RPC error'));
   const {owners,threshold,nonce,code}=verification,ok=code!=='0x'&&owners.length===3&&Number(threshold)===2;
   box.innerHTML=`<div class="safe-panel ${ok?'ok':'warn'}"><strong>Safe 2-of-3 verification</strong><br>${code!=='0x'?'Contract detected':'Not a contract'} · ${owners.length} owner(s) · threshold ${Number(threshold)}<br>Nonce: ${esc(nonce)}<div class="safe-note">${ok?'The Safe configuration is valid. Web3Market cannot release funds alone.':'Expected exactly 3 owners with a 2-signature threshold.'}</div>${ok?`<a class="btn primary" href="https://app.safe.global/transactions/queue?safe=bnb:${encodeURIComponent(safe)}" target="_blank" rel="noopener noreferrer">Open Safe Queue</a>`:''}</div>`;
  }catch(e){console.error('safe verification',e);box.innerHTML='<div class="safe-panel warn"><strong>Safe could not be verified.</strong><br>No release action will be enabled.</div>'}
 }
 async function showCanonicalAgreementReview(info){
  return await new Promise(resolve=>{
   const existing=document.getElementById('w3mAgreementReviewModal');if(existing)existing.remove();
   const modal=document.createElement('div');modal.id='w3mAgreementReviewModal';
   modal.style.cssText='position:fixed;inset:0;z-index:100001;background:rgba(10,15,30,.78);display:grid;place-items:center;padding:16px';
   const panel=document.createElement('section');panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-labelledby','w3mAgreementReviewTitle');
   panel.style.cssText='width:min(760px,100%);max-height:90vh;overflow:auto;background:#fff;border:1px solid #dbe4ef;border-radius:16px;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.25)';
   const heading=document.createElement('h2');heading.id='w3mAgreementReviewTitle';heading.textContent='Review Web3Market Deal Agreement';heading.style.cssText='margin:0 0 8px;font-size:19px';
   const intro=document.createElement('p');intro.textContent='Read the complete approved legal agreement and the exact structured terms before signing. Both parties must sign the same agreement document hash, terms hash, and version.';intro.style.cssText='color:#475569;font-size:13px;line-height:1.5';
   const meta=document.createElement('p');meta.style.cssText='font-size:12px;overflow-wrap:anywhere;color:#334155';meta.textContent='Deal: '+info.dealId+' · Role: '+info.partyRole+' · Version: '+info.termsVersion+' · SHA-256: '+info.termsHash;
   const legalHeading=document.createElement('h3');legalHeading.textContent='Full legal agreement · '+info.agreementDocument.version;legalHeading.style.cssText='font-size:15px;margin:16px 0 8px';
   const legalMeta=document.createElement('p');legalMeta.textContent='Document SHA-256: '+info.agreementDocument.sha256;legalMeta.style.cssText='font-size:11px;overflow-wrap:anywhere;color:#475569';
   const legalText=document.createElement('pre');legalText.textContent=info.agreementDocument.text;legalText.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:48vh;overflow:auto;background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:14px;font:13px/1.65 system-ui,sans-serif;color:#111827';
   const termsHeading=document.createElement('h3');termsHeading.textContent='Exact structured deal terms';termsHeading.style.cssText='font-size:15px;margin:16px 0 8px';
   const pre=document.createElement('pre');pre.textContent=JSON.stringify(info.canonicalTerms,null,2);pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:32vh;overflow:auto;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px;font:12px/1.5 ui-monospace,monospace';
   const label=document.createElement('label');label.style.cssText='display:flex;gap:9px;align-items:flex-start;margin:14px 0;font-size:13px;line-height:1.5;color:#111827';
   const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.style.marginTop='3px';
   const labelText=document.createElement('span');labelText.textContent='I have read the complete legal agreement and the exact structured deal terms, and I agree to sign this document version and both hashes with my connected verified wallet.';
   label.append(checkbox,labelText);
   const note=document.createElement('p');note.textContent='The agreement text is displayed exactly as served by the server and is checked against its SHA-256 digest before signing. Any document change requires a new version and fresh signatures.';note.style.cssText='font-size:12px;color:#64748b';
   const actions=document.createElement('div');actions.style.cssText='display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap';
   const cancel=document.createElement('button');cancel.type='button';cancel.className='btn';cancel.textContent='Cancel';
   const proceed=document.createElement('button');proceed.type='button';proceed.className='btn primary';proceed.textContent='Continue to wallet signature';proceed.disabled=true;
   checkbox.addEventListener('change',()=>{proceed.disabled=!checkbox.checked});
   const finish=value=>{modal.remove();resolve(value)};
   cancel.onclick=()=>finish(false);proceed.onclick=()=>finish(checkbox.checked===true);
   modal.addEventListener('click',e=>{if(e.target===modal)finish(false)});
   actions.append(cancel,proceed);panel.append(heading,intro,meta,legalHeading,legalMeta,legalText,termsHeading,pre,label,note,actions);modal.append(panel);document.body.append(modal);
   cancel.focus();
  });
 }
 async function renderTerms(){
  if(!deal)return;
  const actions=document.querySelector('#actions');if(!actions)return;
  const canSign=(participant==='buyer'||participant==='seller');
  actions.innerHTML=`<div class="notice warn"><strong>Immutable EIP-712 deal agreement</strong><br>Legacy timestamp-only consent is not accepted. Buyer and seller must sign the same server-derived canonical terms hash and version.</div>${canSign?'<button id="w3mPrepareAgreementBtn" class="btn primary">Review & Sign Deal Terms</button>':'<div class="notice">Platform moderator view — party signatures are not available.</div>'}<div id="w3mAgreementStatus" class="info" role="status" aria-live="polite">${canSign?(canonicalWalletVerified?'Your verified profile wallet is ready.':'Verify your profile wallet before signing.'):'No party signature action is available.'}</div><button id="disputeBtn" class="btn" style="background:#fff7ed;color:#9a3412">Open Dispute</button>`;
  const signBtn=document.querySelector('#w3mPrepareAgreementBtn'),status=document.querySelector('#w3mAgreementStatus');
  if(signBtn)signBtn.disabled=!canonicalWalletVerified;
  if(signBtn)signBtn.onclick=async()=>{
   if(!canonicalWalletVerified||!canonicalWalletAddress){if(status)status.textContent='A currently verified profile wallet is required.';return}
   signBtn.disabled=true;if(status)status.textContent='Loading the server-prepared canonical terms…';
   try{
    const agreementClient=await import('/js/w3m-deal-agreement-client.js');
    const sessionResult=await sb.auth.getSession();
    const accessToken=sessionResult?.data?.session?.access_token;
    if(typeof accessToken!=='string'||!accessToken)throw new Error('Your authenticated session must be refreshed before signing.');
    const result=await agreementClient.signAndSubmitW3MDealAgreement({
     dealId:deal.id,accessToken,walletAddress:canonicalWalletAddress,
     request:async(body)=>{
      const response=await sb.functions.invoke('w3m-protocol-v1-deal-agreement',{body});
      if(response.error)throw response.error;
      return response.data;
     },
     reviewTerms:showCanonicalAgreementReview,
     signTypedData:async(walletAddress,typedData)=>{
      const wm=window.Web3MarketWalletManager;
      if(!wm)throw new Error('Wallet provider manager is unavailable.');
      await wm.refreshWalletProviders();
      const linked=wm.getLinkedWalletName();
      const provider=linked?wm.getDetected(linked):null;
      if(!provider)throw new Error('Open your linked wallet in its Web3 browser and reconnect before signing.');
      if(!window.ethers?.BrowserProvider)throw new Error('EVM signing library is unavailable.');
      const browserProvider=new window.ethers.BrowserProvider(provider);
      const network=await browserProvider.getNetwork();
      if(Number(network.chainId)!==56)throw new Error('Switch your wallet to BNB Smart Chain (56) before signing.');
      const signer=await browserProvider.getSigner();
      const signerAddress=await signer.getAddress();
      if(signerAddress.toLowerCase()!==walletAddress.toLowerCase())throw new Error('Connected wallet does not match the verified Web3Market profile wallet.');
      const types={...typedData.types};delete types.EIP712Domain;
      return await signer.signTypedData(typedData.domain,types,typedData.message);
     }
    });
    if(status)status.textContent='The server accepted your EIP-712 signature for terms version '+result.termsVersion+'. Acceptance ID: '+result.acceptanceId+'. The other party must sign the same version and hash separately.';
   }catch(e){
    console.error('W3M deal agreement signing blocked',e);
    if(status)status.textContent='Signing was not completed: '+String(e?.message||e).slice(0,240);
   }finally{signBtn.disabled=!canonicalWalletVerified}
  };
  const db=document.querySelector('#disputeBtn');if(db)db.onclick=()=>openDisputeModal();
 }
 // Keep dispute input bounded and accessible; never pass unvalidated prompt text into the database.
 async function openDisputeModal(){
  let modal=document.getElementById('dealDisputeModal');
  if(modal){modal.hidden=false;modal.querySelector('textarea')?.focus();return}
  modal=document.createElement('div');modal.id='dealDisputeModal';
  modal.style.cssText='position:fixed;inset:0;z-index:100000;background:rgba(10,15,30,.72);display:grid;place-items:center;padding:18px';
  modal.innerHTML='<section role="dialog" aria-modal="true" aria-labelledby="dealDisputeTitle" style="width:min(520px,100%);background:#fff;border:1px solid #dbe4ef;border-radius:16px;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.25)"><h2 id="dealDisputeTitle" style="margin:0 0 8px;font-size:19px">Open a deal dispute</h2><p style="margin:0 0 14px;color:#64748b;font-size:13px;line-height:1.5">Describe the issue clearly. Web3Market will review the dispute; opening it does not execute or release funds.</p><form id="dealDisputeForm"><label for="dealDisputeReason" style="display:block;font-size:13px;font-weight:700;margin-bottom:7px">Dispute details</label><textarea id="dealDisputeReason" required minlength="10" maxlength="5000" rows="6" style="box-sizing:border-box;width:100%;resize:vertical;padding:11px;border:1px solid #cbd5e1;border-radius:10px;font:inherit" placeholder="Explain what happened and what resolution you are requesting…"></textarea><p id="dealDisputeStatus" role="status" aria-live="polite" style="min-height:20px;margin:8px 0;color:#64748b;font-size:12px"></p><div style="display:flex;gap:9px;justify-content:flex-end;flex-wrap:wrap"><button id="dealDisputeCancel" type="button" style="padding:10px 14px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;color:#334155">Cancel</button><button id="dealDisputeSubmit" type="submit" style="padding:10px 14px;border:0;border-radius:9px;background:#7c3aed;color:#fff;font-weight:800">Submit dispute</button></div></form></section>';
  document.body.appendChild(modal);
  const form=modal.querySelector('#dealDisputeForm'),reasonField=modal.querySelector('#dealDisputeReason'),status=modal.querySelector('#dealDisputeStatus'),submit=modal.querySelector('#dealDisputeSubmit'),cancel=modal.querySelector('#dealDisputeCancel');
  const close=()=>{if(form.dataset.submitting==='true')return;modal.remove()};
  cancel.addEventListener('click',close);
  modal.addEventListener('click',event=>{if(event.target===modal)close()});
  form.addEventListener('submit',async event=>{
   event.preventDefault();
   if(form.dataset.submitting==='true')return;
   const reason=String(reasonField.value||'').trim();
   if(reason.length<10||reason.length>5000){status.textContent='Please enter between 10 and 5,000 characters.';reasonField.focus();return}
   form.dataset.submitting='true';submit.disabled=true;cancel.disabled=true;status.textContent='Submitting dispute…';
   try{
    const {error}=await sb.rpc('open_deal_dispute',{p_deal_id:deal.id,p_reason:reason});
    if(error)throw error;
    status.textContent='Dispute submitted successfully.';
    submit.textContent='Submitted';
    setTimeout(()=>modal.remove(),700);
   }catch(error){
    status.textContent=error?.message||'Could not submit the dispute. Please try again.';
    form.dataset.submitting='false';submit.disabled=false;cancel.disabled=false;
   }
  });
  reasonField.focus();
 }
 renderDealWalletState();
 await loadMessages();await renderTerms();
 // Safe deployment is manual-only from the Deal Room button to prevent automatic rerenders from hiding diagnostics or starting repeated deployment attempts.
 if(String(deal.safe_deployment_status||'').toLowerCase()==='deployed' && deal.safe_address) await renderSafe();
 async function autoDetectPayment(){
  if(!deal || !['buyer','seller'].includes(participant))return false;
  const st=String(deal.payment_status||'').toLowerCase();
  const status=String(deal.status||'').toLowerCase();
  if(deal.payment_tx_hash||st==='confirmed'||status==='funded')return false;
  try{
   const {data:{session}}=await sb.auth.getSession();
   if(!session?.access_token)return false;
   setStatus('Checking blockchain payment automatically…');
   const response=await fetch('https://hzhqlexnhtukfljcvnyd.supabase.co/functions/v1/verify-deal-payment',{
    method:'POST',
    headers:{
     'Content-Type':'application/json',
     'apikey':'sb_publishable_lO7uEsiM0T8oeHB75DMxkA_287VZ9eI',
     'Authorization':'Bearer '+session.access_token
    },
    body:JSON.stringify({deal_id:deal.id})
   });
   const result=await response.json().catch(()=>({}));
   if(response.ok&&result.ok){
    await loadDeal();await renderTerms();
    return true;
   }
   if(result?.error){
    const msg=String(result.error);
    console.warn('Automatic payment verification:',msg,result);
    const diagnostic=result.scanned_from_block&&result.scanned_to_block
      ? msg+' (blocks '+result.scanned_from_block+' → '+result.scanned_to_block+')'
      : msg;
    setStatus(diagnostic,'warn');
   }
  }catch(e){
   console.warn('Automatic payment verification',e);
   setStatus('Automatic payment check failed. Retrying…','warn');
  }
  return false;
 }
 let paymentPollTimer=null;
 const startAutomaticPaymentMonitor=()=>{if(!['buyer','seller'].includes(participant))return;if(paymentPollTimer)return;autoDetectPayment();paymentPollTimer=setInterval(()=>{if(disposed){clearInterval(paymentPollTimer);paymentPollTimer=null;return}autoDetectPayment()},15000)};
 startAutomaticPaymentMonitor();
 const form=document.querySelector('#chatForm');
 if(form&&participant!=='platform')form.addEventListener('submit',async e=>{e.preventDefault();const input=document.querySelector('#messageInput'),message=input?.value.trim();if(!message)return;const btn=form.querySelector('button');btn.disabled=true;const {error}=await sb.from('deal_messages').insert({deal_id:deal.id,sender_id:user.id,message});btn.disabled=false;if(error){alert(error.message||'Unable to send message.');return}input.value='';await loadMessages()});
 channel=sb.channel('deal-room-'+deal.id)
  .on('postgres_changes',{event:'INSERT',schema:'public',table:'deal_messages',filter:'deal_id=eq.'+deal.id},loadMessages)
  .on('postgres_changes',{event:'UPDATE',schema:'public',table:'deals',filter:'id=eq.'+deal.id},async()=>{if(disposed)return;if(await loadDeal()){await renderTerms();if(String(deal.safe_deployment_status||'').toLowerCase()==='deployed' && deal.safe_address)await renderSafe()}})
  .subscribe();
 window.addEventListener('beforeunload',()=>{disposed=true;if(channel)sb.removeChannel(channel)});
})();
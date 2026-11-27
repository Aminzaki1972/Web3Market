"use strict";
(async function(){
 const $=id=>document.getElementById(id);
 const panel=$("ndaFlow");
 if(!panel)return;
 const params=new URLSearchParams(location.search);
 const dealId=params.get("deal");
 const hash="c4b3f35d782d04382b7d1f97cf462d1afefe97671bdcc08f5f64d3f5b77d347e";
 const version="1.0";
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const say=(message,kind="info")=>{const el=$("ndaFlowStatus");if(el){el.textContent=message;el.dataset.kind=kind}};
 const escapeText=value=>String(value??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#039;"}[m]));
 let sb=null,user=null,deal=null,profile=null,role=null,state=null;
 for(let i=0;i<50&&!sb;i++){sb=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase||null;if(!sb)await sleep(100)}
 if(!sb){say("Database connection unavailable. Please refresh the page.","error");return}
 const auth=await sb.auth.getUser();user=auth?.data?.user;
 if(!user){location.replace("login.html?next="+encodeURIComponent("nda.html?deal="+dealId));return}
 if(!dealId){say("Open this document from an accepted marketplace offer to sign it.");return}
 // Do not read public.deals before NDA completion. The authenticated Edge Function
 // returns the limited offer preview and verifies the current user is a party.
 const profileResult=await sb.from("profiles").select("display_name,wallet_address,wallet_verified").eq("id",user.id).maybeSingle();
 profile=profileResult.data||{};
 async function invoke(action,extra={}){
  const {data,error}=await sb.functions.invoke("w3m-mutual-nda",{body:{action,deal_id:dealId,...extra}});
  if(error)throw new Error(error.message||"NDA service request failed.");
  if(!data?.ok)throw new Error(data?.error||"NDA request failed.");
  return data;
 }
 function setSignatureBox(signed){
  const signer=$("ndaSigner"),check=$("ndaAgree"),btn=$("ndaSignBtn");
  if(signed){if(signer)signer.disabled=true;if(check)check.disabled=true;if(btn){btn.disabled=true;btn.textContent="NDA signed ✓"}}
 }
 function updateDocument(){
  const seller=state?.signatures?.find(x=>x.party_role==="seller")?.signer_name||state?.seller_name||"[SELLER FULL NAME]";
  const buyer=state?.signatures?.find(x=>x.party_role==="buyer")?.signer_name||state?.buyer_name||"[BUYER FULL NAME]";
  if($("sellerName")){$("sellerName").value=seller;$("sellerName").readOnly=true}
  if($("buyerName")){$("buyerName").value=buyer;$("buyerName").readOnly=true}
  if($("agreementDate")&&state?.agreement_date){$("agreementDate").value=state.agreement_date;$("agreementDate").readOnly=true}
  if($("sigSellerName"))$("sigSellerName").textContent=seller;
  if($("sigBuyerName"))$("sigBuyerName").textContent=buyer;
  if(state?.agreement_date&&$("agreementDate"))$("agreementDate").value=state.agreement_date;
  const signedAt=state?.signatures?.find(x=>x.party_role==="seller")?.signed_at;
  if(signedAt&&$("sigSellerDate"))$("sigSellerDate").textContent=new Date(signedAt).toLocaleDateString();
  const buyerSignature=state?.signatures?.find(x=>x.party_role==="buyer");
  const sellerSignature=state?.signatures?.find(x=>x.party_role==="seller");
  const buyerSigned=buyerSignature?.signed_at;
  if(buyerSigned&&$("sigBuyerDate"))$("sigBuyerDate").textContent=new Date(buyerSigned).toLocaleDateString();
  if($("sigSellerSignature"))$("sigSellerSignature").textContent=sellerSignature?"Wallet signature verified · "+sellerSignature.wallet_address:"Awaiting wallet signature";
  if($("sigBuyerSignature"))$("sigBuyerSignature").textContent=buyerSignature?"Wallet signature verified · "+buyerSignature.wallet_address:"Awaiting wallet signature";
  const jurisdiction=state?.signatures?.[0]?.jurisdiction;
  if(jurisdiction&&$("jurisdiction")){$("jurisdiction").value=jurisdiction;$("jurisdiction").readOnly=true}
 }
 async function refresh(){
  state=await invoke("status");
  role=state.party_role;
  if(!role)throw new Error("You are not a party to this offer.");
  updateDocument();
  const offerNote=$("ndaOfferNote"),offerNoteText=$("ndaOfferNoteText");
  if(offerNote&&offerNoteText){
    const note=String(state.offer_message||"").trim();
    const amount=state.offer_amount!=null?("Offer amount: "+Number(state.offer_amount).toLocaleString()+" "+String(state.offer_currency||"USD")):"";
    offerNote.hidden=!note&&!amount;
    offerNoteText.textContent=[amount,note].filter(Boolean).join("\n\n");
  }
  const accepted=state.seller_accepted===true;
  const buyerSigned=state.buyer_signed===true;
  const sellerSigned=state.seller_signed===true;
  const acceptBtn=$("ndaAcceptBtn"),signBtn=$("ndaSignBtn");
  if(role==="seller"&& !accepted){
    acceptBtn.hidden=false;acceptBtn.disabled=false;
    say("Review the offer. Accepting it moves the parties to the NDA signing step; it does not complete the sale.","info");
  }else if(!accepted){
    acceptBtn.hidden=true;
    say("Your offer is waiting for the seller to accept it. NDA signing will become available after acceptance.","info");
  }else{
    acceptBtn.hidden=true;
    if(role==="buyer"&&buyerSigned||role==="seller"&&sellerSigned){
      setSignatureBox(true);
      say("Your NDA signature is recorded. Waiting for the other party to sign.","success");
    }else{
      say("The seller accepted the offer. Review the NDA, enter your name, and sign with your verified wallet. No transaction or gas fee is required.","info");
    }
  }
  if(signBtn)signBtn.hidden=!accepted||(role==="buyer"?buyerSigned:sellerSigned);
  if(state.unlocked){
    say("Both parties signed the NDA. Deal Room access is now unlocked.","success");
    setTimeout(()=>location.replace("deal-room.html?deal="+encodeURIComponent(dealId)),900);
  }
 }
 $("ndaAcceptBtn")?.addEventListener("click",async()=>{
  const btn=$("ndaAcceptBtn");btn.disabled=true;say("Recording seller acceptance…");
  try{await invoke("accept_offer");await refresh()}
  catch(e){say(e.message||"Could not accept the offer.","error");btn.disabled=false}
 });
 $("ndaSignBtn")?.addEventListener("click",async()=>{
  const btn=$("ndaSignBtn"),name=$("ndaSigner")?.value.trim(),jurisdiction=$("jurisdiction")?.value.trim();
  if(!name||name.length<2){say("Enter your full name before signing.","error");return}
  if(!jurisdiction||jurisdiction.length<2){say("Enter the agreed state / country in the document.","error");return}
  if(!$("ndaAgree")?.checked){say("Confirm that you have read and agree to the NDA.","error");return}
  if(profile.wallet_verified!==true||!/^0x[a-fA-F0-9]{40}$/.test(String(profile.wallet_address||""))){say("Verify your wallet in your Web3Market profile before signing.","error");return}
  btn.disabled=true;say("Preparing your wallet signature…");
  try{
   const wm=window.Web3MarketWalletManager;
   if(!wm)throw new Error("Wallet manager is unavailable. Refresh the page.");
   await wm.refreshWalletProviders();
   const linked=wm.getLinkedWalletName();
   const provider=linked?wm.getDetected(linked):null;
   if(!provider)throw new Error("Open your linked wallet in its Web3 browser and reconnect before signing.");
   if(!window.ethers?.BrowserProvider)throw new Error("Wallet signing library is unavailable.");
   const browserProvider=new window.ethers.BrowserProvider(provider);
   const network=await browserProvider.getNetwork();
   if(Number(network.chainId)!==56)throw new Error("Switch your wallet to BNB Smart Chain before signing.");
   const signer=await browserProvider.getSigner();
   const walletAddress=await signer.getAddress();
   if(walletAddress.toLowerCase()!==String(profile.wallet_address).toLowerCase())throw new Error("Connected wallet does not match your verified Web3Market profile wallet.");
   const signedAt=new Date().toISOString();
   const partyRole=role;
   const message=[
    "WEB3MARKET MUTUAL NDA SIGNATURE",
    "Document: W3M-NDA",
    "Version: "+version,
    "SHA-256: "+hash,
    "Deal ID: "+dealId,
    "Party: "+partyRole,
    "Signer: "+name,
    "Jurisdiction: "+jurisdiction,
    "Signed At (UTC): "+signedAt
   ].join("\n");
   const signature=await signer.signMessage(message);
   say("Verifying your signature…");
   await invoke("sign",{signer_name:name,jurisdiction,wallet_address:walletAddress,signature,document_version:version,document_hash:hash,signed_at:signedAt});
   await refresh();
  }catch(e){console.error("W3M NDA signing",e);say(e.message||"NDA signing failed.","error");btn.disabled=false}
 });
 if($("ndaSigner")&&profile.display_name)$("ndaSigner").value=profile.display_name;
 if($("ndaSigner"))$("ndaSigner").value=profile.display_name||"";
 await refresh().catch(e=>say(e.message||"Unable to load NDA status.","error"));
 setInterval(()=>refresh().catch(e=>console.warn("NDA status refresh",e)),10000);
})();

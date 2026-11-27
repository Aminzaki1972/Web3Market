"use strict";
(function(){
 document.addEventListener('submit',async function(e){
  const form=e.target;
  if(!form||form.id!=='offerForm')return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if(form.dataset.submitting==='true')return;
  form.dataset.submitting='true';
  const out=document.getElementById('offerStatus');
  const submitBtn=form.querySelector('button[type="submit"]');
  const originalBtnText=submitBtn?.textContent||'Send Offer';
  if(submitBtn){submitBtn.disabled=true;submitBtn.textContent='Submitting offer…';}
  let created=false;
  try{
   const client=window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||window.web3marketSupabase;
   if(!client)throw new Error('Database connection unavailable.');
   const {data:{user},error:ue}=await client.auth.getUser();
   if(ue||!user)throw new Error('Please sign in before making an offer.');
   const id=new URLSearchParams(location.search).get('id');
   if(!id)throw new Error('Project not specified.');
   const {data:p,error:pe}=await client.from('projects').select('id,owner_id,currency,status').eq('id',id).single();
   if(pe||!p)throw new Error('Project not found or unavailable.');
   if(String(p.status||'').toLowerCase()==='sold')throw new Error('This project has already been sold and is no longer accepting offers.');
   if(p.owner_id===user.id)throw new Error('You cannot make an offer on your own project.');
   const {data:profile,error:profileError}=await client.from('profiles').select('role').eq('id',user.id).maybeSingle();
   if(profileError)throw profileError;
   const role=String(profile?.role||user.user_metadata?.role||'').trim().toLowerCase();
   if(role!=='buyer')throw new Error('A Buyer account is required to make an offer.');
   const amount=Number(form.elements.amount.value);
   if(!Number.isFinite(amount)||amount<=0)throw new Error('Enter a valid amount.');
   const message=String(form.elements.message.value||'').trim();
   // The preview RPC supports duplicate detection without exposing the full deals row.
   const existing=await client.rpc('w3m_nda_list_offer_previews',{p_project_id:p.id});
   if(existing.error)throw existing.error;
   const active=(Array.isArray(existing.data)?existing.data:[]).find(x=>String(x.buyer_id)===String(user.id)&&['pending','accepted','funded','in_progress','disputed'].includes(String(x.status||'').toLowerCase()));
   if(active){
    const target=active.nda_unlocked?'deal-room.html':'nda.html';
    if(out)out.innerHTML='You already have an active offer for this project. <a href="'+target+'?deal='+encodeURIComponent(active.id)+'">Continue your offer →</a>';
    return;
   }
   const {data:deal,error:de}=await client.from('deals').insert({project_id:p.id,buyer_id:user.id,seller_id:p.owner_id,amount,currency:p.currency||'USD',status:'pending',nda_required:true,offer_message:message||null}).select('id').single();
   if(de)throw de;
   created=true;
   if(out)out.innerHTML='You already have an active offer for this project. <a href="nda.html?deal='+encodeURIComponent(existing.data.id)+'">Open NDA document →</a>';
    return;
   }
   const message=String(form.elements.message.value||'').trim();
   const {data:deal,error:de}=await client.from('deals').insert({project_id:p.id,buyer_id:user.id,seller_id:p.owner_id,amount,currency:p.currency||'USD',status:'pending',offer_message:message||null}).select('id').single();
   if(de)throw de;
   created=true;
   if(out)out.innerHTML='Offer submitted successfully. <a href="nda.html?deal='+encodeURIComponent(deal.id)+'">Continue to NDA stage →</a>';
   form.reset();
  }catch(err){
   console.error('Web3Market offer:',err);
   if(out)out.textContent=err?.message||'Unable to submit offer.';
  }finally{
   form.dataset.submitting='false';
   if(submitBtn){submitBtn.disabled=created;submitBtn.textContent=created?'Offer submitted':originalBtnText;}
  }
 },true);
})();

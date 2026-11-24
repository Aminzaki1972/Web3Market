/* Web3Market authentication helpers */
"use strict";
(function(){
 const STORAGE_KEY="web3market_pending_registration";
 const RETURN_KEY="web3market_offer_return_to";
 const VALID_ROLES=new Set(["buyer","seller"]);
 try{const params=new URLSearchParams(location.search);const returnTo=String(params.get("returnTo")||"").trim();if(returnTo.startsWith("project.html?id=")&&!returnTo.includes("://"))localStorage.setItem(RETURN_KEY,returnTo);}catch(_){}
 function getSupabaseClient(){return window.Web3MarketSupabase?.client||window.Web3MarketSupabase?.supabase||window.Web3MarketSupabase?.getClient?.()||window.supabaseClient||null;}
 function normalizeEmail(email){return typeof email==="string"?email.trim().toLowerCase():"";}
 function normalizeRole(role){const value=typeof role==="string"?role.trim().toLowerCase():"";return VALID_ROLES.has(value)?value:"";}
 function normalizeWalletAddress(address){return typeof address==="string"?address.trim():"";}
 function isValidWalletAddress(address){return /^0x[a-fA-F0-9]{40}$/.test(address);}
 function savePendingRegistration(data){try{sessionStorage.setItem(STORAGE_KEY,JSON.stringify({walletAddress:data.walletAddress||"",email:data.email||"",role:normalizeRole(data.role),fullName:data.fullName||"",createdAt:Date.now()}));}catch(_){} }
 function getPendingRegistration(){try{const raw=sessionStorage.getItem(STORAGE_KEY);return raw?JSON.parse(raw):null;}catch(_){return null;}}
 function clearPendingRegistration(){try{sessionStorage.removeItem(STORAGE_KEY);}catch(_){} }
 function normalizeAuthError(error){const message=String(error?.message||error?.error_description||error?.msg||"Authentication failed.");const lower=message.toLowerCase();if(lower.includes("rate limit")||lower.includes("too many"))return new Error("Too many verification requests. Please wait and try again.");if(lower.includes("failed to fetch")||lower.includes("network"))return new Error("Unable to connect to Web3Market. Please check your connection and try again.");return new Error(message);}
 async function updateUserMetadata(client,walletAddress,role,fullName){if(!client?.auth)return null;const selectedRole=normalizeRole(role);if(!selectedRole)throw new Error("A valid Buyer or Seller role is required.");const metadata={wallet_address:normalizeWalletAddress(walletAddress),registration_method:walletAddress?"wallet":"email",role:selectedRole,web3market_account:true};if(fullName)metadata.full_name=String(fullName).trim();const {data,error}=await client.auth.updateUser({data:metadata});if(error)throw error;return data||null;}
 async function syncProfileServerSide(client){
  const {data:{session},error:sessionError}=await client.auth.getSession();
  if(sessionError||!session?.access_token)throw sessionError||new Error("Authenticated session is unavailable.");
  const config=window.Web3MarketSupabase?.getConfig?.()||{};
  let projectUrl=String(config.url||client.supabaseUrl||"");
  while(projectUrl.endsWith("/"))projectUrl=projectUrl.slice(0,-1);
  let endpoint="";
  try{
   const parsed=new URL(projectUrl);
   if(parsed.protocol!=="https:"&&parsed.hostname!=="localhost"&&parsed.hostname!=="127.0.0.1")throw new Error("Invalid Supabase project URL.");
   endpoint=projectUrl+"/functions/v1/complete-registration";
  }catch(_){throw new Error("The active Supabase project URL is unavailable. Profile synchronization was stopped to prevent cross-environment requests.");}
  const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+session.access_token},body:"{}"});
  const body=await response.json().catch(()=>({}));
  if(!response.ok||!body.success)throw new Error(body.error||"Profile synchronization failed.");
  return body;
 }
 async function persistRegistration(client,user,registration){
  const pending=registration||getPendingRegistration()||{};
  const role=normalizeRole(pending.role||user?.user_metadata?.role)||"buyer";
  const walletAddress=normalizeWalletAddress(pending.walletAddress||user?.user_metadata?.wallet_address||"");
  const email=normalizeEmail(pending.email||user?.email||"");
  const fullName=String(pending.fullName||user?.user_metadata?.full_name||"").trim();
  await updateUserMetadata(client,walletAddress,role,fullName);
  await syncProfileServerSide(client);
  clearPendingRegistration();
  return {success:true,role,user};
 }
 async function ensureProfileForAuthenticatedUser(){
  const client=getSupabaseClient();if(!client?.auth)return null;
  const {data:userData,error:userError}=await client.auth.getUser();if(userError)throw normalizeAuthError(userError);const user=userData?.user;if(!user)return null;
  const {data:existing,error:profileError}=await client.from("profiles").select("id,role,wallet_address,wallet_verified").eq("id",user.id).maybeSingle();
  if(!profileError&&existing?.role&&normalizeRole(existing.role))return existing;
  const pending=getPendingRegistration()||{};const role=normalizeRole(pending.role||user.user_metadata?.role)||"buyer";
  const walletAddress=normalizeWalletAddress(pending.walletAddress||user.user_metadata?.wallet_address||"");
  const fullName=String(pending.fullName||user.user_metadata?.full_name||"").trim();
  await updateUserMetadata(client,walletAddress,role,fullName);
  await syncProfileServerSide(client);
  return (await client.from("profiles").select("id,role,wallet_address,wallet_verified").eq("id",user.id).maybeSingle()).data||null;
 }
 async function registerWithWallet(registration){
  const client=getSupabaseClient();if(!client)throw new Error("Supabase client is not initialized.");
  const role=normalizeRole(registration?.role);if(!role)throw new Error("Please choose Buyer or Seller.");
  savePendingRegistration({role,email:normalizeEmail(registration?.email),fullName:registration?.fullName});
  const {data,error}=await client.auth.signInWithWeb3({chain:"ethereum",statement:"I accept the Web3Market Terms of Service and want to use this wallet to access my account."});
  if(error)throw normalizeAuthError(error);
  if(data?.session){const {error:sessionError}=await client.auth.setSession({access_token:data.session.access_token,refresh_token:data.session.refresh_token});if(sessionError)throw normalizeAuthError(sessionError);}
  const {data:authData,error:authError}=await client.auth.getUser();if(authError)throw normalizeAuthError(authError);const user=authData?.user;if(!user)throw new Error("Wallet authentication did not return a user session.");
  const identity=user.identities?.find(x=>String(x.provider||"").toLowerCase().includes("ethereum"));
  const walletAddress=normalizeWalletAddress(identity?.identity_data?.address||user.user_metadata?.wallet_address||"");
  if(!isValidWalletAddress(walletAddress))throw new Error("Wallet address could not be verified.");
  await persistRegistration(client,user,{walletAddress,email:normalizeEmail(registration?.email)||user.email||"",role,fullName:String(registration?.fullName||"").trim()});
  return {success:true,requiresEmailVerification:false,walletAddress,role,user,session:data.session||await getSession()};
 }
 async function completeRegistration(){const client=getSupabaseClient();if(!client)throw new Error("Supabase client is not initialized.");const {data,error}=await client.auth.getUser();if(error)throw normalizeAuthError(error);const user=data?.user;if(!user)return {success:false,authenticated:false};return persistRegistration(client,user,null);}
 async function getCurrentUser(){const client=getSupabaseClient();if(!client)return null;try{return (await client.auth.getUser()).data?.user||null;}catch(_){return null;}}
 async function getSession(){const client=getSupabaseClient();if(!client)return null;try{return (await client.auth.getSession()).data?.session||null;}catch(_){return null;}}
 async function signOut(){const client=getSupabaseClient();if(!client)return {error:new Error("Supabase client is not initialized.")};return client.auth.signOut();}
 window.Web3MarketAuth={registerWithWallet,completeRegistration,ensureProfileForAuthenticatedUser,getCurrentUser,getSession,signOut,normalizeRole};
})();

import {
  handleW3MSigningRequestCreate,
  type W3MSigningRequestBoundaryDependencies,
} from "./signing-request-request-handler.ts";
const DEAL="11111111-1111-4111-8111-111111111111";
const REQUEST="22222222-2222-4222-8222-222222222222";
function req(body: unknown, method="POST", auth="Bearer valid") {
  return new Request("https://w3m.invalid/signing-request", {
    method, headers:{authorization:auth,"content-type":"application/json"},
    body:method==="POST"?JSON.stringify(body):undefined,
  });
}
function deps(overrides: Partial<W3MSigningRequestBoundaryDependencies>={}) {
  const calls:string[]=[];
  const value:W3MSigningRequestBoundaryDependencies={
    authenticate:async()=>{calls.push("authenticate");return {userId:"admin-1",aal:"aal2"};},
    isActiveAdmin:async()=>{calls.push("admin");return true;},
    createRequest:async()=>{calls.push("create");return {requestId:REQUEST,expiresAt:"2026-11-26T20:05:00.000Z",challengeDigest:"c".repeat(64)};},
    ...overrides,
  };
  return {value,calls};
}
Deno.test("signing request requires POST",async()=>{
 const d=deps();const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL},"GET"),d.value);
 if(r.status!==405||d.calls.length)throw Error("method guard failed");
});
Deno.test("signing request requires bearer authentication",async()=>{
 const d=deps();const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL},"POST",""),d.value);
 if(r.status!==401||d.calls.length)throw Error("authentication guard failed");
});
Deno.test("signing request requires server-validated AAL2",async()=>{
 for(const aal of ["aal1",null,"unknown"]){
  const d=deps({authenticate:async()=>({userId:"admin-1",aal})});
  const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL}),d.value);
  if(r.status!==403||d.calls.includes("admin")||d.calls.includes("create"))throw Error("AAL bypass");
 }
});
Deno.test("AAL2 is not sufficient without active admin membership",async()=>{
 const d=deps({isActiveAdmin:async()=>{d.calls.push("admin");return false;}});
 const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL}),d.value);
 if(r.status!==403||d.calls.includes("create"))throw Error("non-admin created signing request");
});
Deno.test("rejects caller-supplied nonce digest signature or signer fields",async()=>{
 for(const extra of [{nonce:"x"},{digest:"x"},{signature:"x"},{signer:"0x1"}]){
  const d=deps();const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL,...extra}),d.value);
  if(r.status!==400||d.calls.includes("create"))throw Error("untrusted signing input accepted");
 }
});
Deno.test("valid active AAL2 admin creates a pending request without exposing nonce",async()=>{
 const d=deps();const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL}),d.value);const b=await r.json();
 if(r.status!==201||d.calls.join(",")!=="authenticate,admin,create")throw Error("request sequence failed");
 if(b.request_id!==REQUEST||b.status!=="PENDING"||b.challenge_digest!=="c".repeat(64)||b.nonce_returned!==false||b.signing_enabled!==false)throw Error("unsafe response envelope");
});
Deno.test("malformed server request identity fails closed",async()=>{
 const d=deps({createRequest:async()=>({requestId:"bad",expiresAt:"2026-11-26T20:05:00.000Z",challengeDigest:"c".repeat(64)})});
 const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL}),d.value);
 if(r.status!==503)throw Error("malformed request accepted");
});
Deno.test("admin membership lookup failure does not create a request",async()=>{
 const d=deps({isActiveAdmin:async()=>{throw Error("db unavailable");}});
 const r=await handleW3MSigningRequestCreate(req({deal_id:DEAL}),d.value);
 if(r.status!==409||d.calls.includes("create"))throw Error("failed closed membership lookup");
});

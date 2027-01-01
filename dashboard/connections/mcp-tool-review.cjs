'use strict';
// One short-lived private review; discovery is metadata-only until the owner
// approves the exact local process, then separately approves its tool catalog.
const {randomBytes}=require('node:crypto'),{isDeepStrictEqual}=require('node:util');
const {equal}=require('../../src/project-identity-comparison.cjs');
const {validServer}=require('../../src/config/mcp-tool-policy.cjs');
const {validateProfile}=require('../../src/config/mcp-tool-profile.cjs');
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...keys].sort().join(',');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status});};
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const toolName=value=>typeof value==='string'&&/^[A-Za-z0-9_.-]{1,128}$/.test(value);
const sameTarget=(a,b)=>!!a&&!!b&&a.owner===b.owner&&a.enrollmentId===b.enrollmentId&&
 a.profileIdentity===b.profileIdentity&&equal(a.checkout,b.checkout);
function summary(catalog){
 if(!catalog||!hash(catalog.catalogFingerprint)||!Array.isArray(catalog.tools)||catalog.tools.length>256||
  new Set(catalog.tools.map(t=>t?.name)).size!==catalog.tools.length||catalog.tools.some(t=>!toolName(t?.name)||!hash(t?.descriptorFingerprint)))
  fail('The MCP catalog could not be verified.');
 return catalog.tools.map(t=>({name:t.name,descriptorFingerprint:t.descriptorFingerprint,
  ...(typeof t.descriptor?.description==='string'?{description:t.descriptor.description.replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,300)}:{})}));
}
function createReview({readTarget,readRegistration,inspectCatalog,persist,now=Date.now}={}){
 if(![readTarget,readRegistration,inspectCatalog,persist,now].every(x=>typeof x==='function'))throw Error('Trusted MCP review dependencies are required.');
 let current=null;
 const token=()=>randomBytes(20).toString('hex');
 async function verify(review){
  if(now()>review.expires)fail('The MCP review expired. Refresh and review again.');
  const target=await readTarget(review.request);
  if(!sameTarget(target,review.target))fail('The owner, role or project checkout changed. Refresh and review again.');
  const transport=await readRegistration(review.request.server,target.checkout.path);
  if(!isDeepStrictEqual(transport,review.transport))fail('The MCP registration changed. Refresh and review again.');
 }
 return async function handle(body){
  if(body?.action==='prepare'){
   current=null;
   if(!exact(body,['action','role','revision','server'])||typeof body.role!=='string'||!/^[a-z][a-z0-9_-]{0,23}$/.test(body.role)||!hash(body.revision)||!validServer(body.server))
    fail('Choose a role, registered server and current role settings revision.',400);
   const request={role:body.role,revision:body.revision,server:body.server},target=await readTarget(request);
   const transport=await readRegistration(request.server,target.checkout.path);
   if(!sameTarget(target,await readTarget(request)))fail('The owner or project checkout changed. Refresh and review again.');
   current={request,target,transport,token:token(),expires:now()+120000,stage:'transport'};
   const {command,args,cwd,commandSha256,scriptSha256}=transport;
   return {review:current.token,stage:'transport',role:body.role,server:body.server,checkout:target.checkout.path,
    transport:{command,args:[...args],cwd,commandSha256,...(scriptSha256?{scriptSha256}:{})}};
  }
  const catalogAction=body?.action==='catalog',applyAction=body?.action==='apply';
  if(!catalogAction&&!applyAction||!exact(body,catalogAction?['action','review']:['action','review','tools'])||
     typeof body.review!=='string'||!/^[a-f0-9]{40}$/.test(body.review))
   fail('Choose a current MCP review.',400);
  if(!current||current.token!==body.review||current.stage!==(catalogAction?'transport':'catalog'))fail('The MCP review is unavailable. Refresh and review again.');
  const review=current;current=null; // one attempt, even when evidence changes
  if(applyAction&&(!Array.isArray(body.tools)||body.tools.length>32||new Set(body.tools).size!==body.tools.length||
    body.tools.some(name=>!toolName(name)||!review.catalog.tools.some(t=>t.name===name))))fail('Choose only the reviewed tool names.',400);
  await verify(review);
  const catalog=await inspectCatalog(review.transport);
  const tools=summary(catalog);
  await verify(review);
  if(catalogAction){
   current={...review,token:token(),stage:'catalog',expires:now()+120000,catalog:{catalogFingerprint:catalog.catalogFingerprint,tools}};
   return {review:current.token,stage:'catalog',role:review.request.role,server:review.request.server,
    catalogFingerprint:catalog.catalogFingerprint,tools};
  }
  if(review.catalog.catalogFingerprint!==catalog.catalogFingerprint||!isDeepStrictEqual(review.catalog.tools,tools))
   fail('The MCP tool catalog changed. Refresh and review again.');
  const selected=tools.filter(t=>body.tools.includes(t.name)).map(({name,descriptorFingerprint})=>({name,descriptorFingerprint})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const selection={schema:1,server:review.request.server,checkout:review.target.checkout,
   profile:validateProfile({schema:1,transport:review.transport,catalogFingerprint:catalog.catalogFingerprint,tools:selected})};
  return persist(review,selection);
 };
}
module.exports={createReview};

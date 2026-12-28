'use strict';
// Never query arbitrary provider metadata. Only the exact reviewed Qwen
// loopback endpoint may supersede the conservative advertised window.
const {readLocalJson}=require('./local-json.cjs');
const PROBE='http://127.0.0.1:18084/props';
const reviewed=selected=>selected?.id==='localtrial/qwen3-instruct-4b'&&selected.baseURL==='http://127.0.0.1:18084/v1';
async function contextProfile(selected,{role='reader',fetchProps=globalThis.fetch}={}){
 const advertised=Number.isSafeInteger(selected?.context)&&selected.context>=512?Math.min(4096,selected.context):4096;
 let context=advertised,source='conservative_advertised';
 if(reviewed(selected)&&typeof fetchProps==='function'){
  const metadata=await readLocalJson(PROBE,fetchProps);
  const running=metadata?.default_generation_settings?.n_ctx;
  if(Number.isSafeInteger(running)&&running>=512){context=Math.min(8192,running);source='verified_native';}
 }
 const edits=role==='engineer';
 // Unknown providers never receive a larger allowance than their conservative
 // configured budget. The verified 8192-token Engineer has 6144/2048.
 const cap=edits&&source==='verified_native'?2048:1024;
 const output=Math.max(64,Math.min(cap,Math.floor(context/(edits?4:8))));
 const input=context-output;
 const buffer=Math.max(64,Math.min(1536,Math.floor(input/5)));
 const keep=Math.max(64,Math.floor(input/4));
 return {source,limit:{context,input,output},compaction:{auto:true,background:false,buffer,keep:{tokens:keep}}};
}
module.exports={contextProfile};

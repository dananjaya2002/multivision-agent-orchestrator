'use strict';
const MAX_BYTES=128*1024;
async function readLocalJson(url,fetchImpl) {
  let reader;
  try {
    const response=await fetchImpl(url,{
      signal:AbortSignal.timeout(1800), redirect:'error',
      headers:{Accept:'application/json'}
    });
    if (!response.ok || !response.body) return null;
    reader=response.body.getReader();
    const parts=[];
    let size=0;
    for (;;) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.byteLength;
      if(size>MAX_BYTES) return null;
      parts.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch { return null; }
  finally { if(reader) await reader.cancel().catch(()=>{}); }
}
module.exports={readLocalJson};

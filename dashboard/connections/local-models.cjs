'use strict';

// Fixed localhost inventory endpoints: no redirects, authentication, or model loads.
const LOCAL = [
  { name:'Ollama', ports:[11434], route:'/api/tags', records:'models', id:row=>row?.name||row?.model },
  { name:'llama.cpp', ports:[18082,8082,8080], route:'/v1/models', records:'data', id:row=>row?.id }
];
const {readLocalJson}=require('../../src/runtimes/local-json.cjs');
const positiveInt=value=>Number.isSafeInteger(value)&&value>0 ? value : undefined;
function modelDetails(row,runtime) {
  const meta=runtime==='llama.cpp'?row.meta:{};
  const result={};
  for (const [key,value] of Object.entries({
    parameters:meta?.n_params,
    sizeBytes:runtime==='llama.cpp'?meta?.size:row.size,
    trainingContext:meta?.n_ctx_train
  })) if(positiveInt(value)) result[key]=value;
  const details=row.details;
  for(const [key,value] of Object.entries({family:details?.family,parameterSize:details?.parameter_size,quantization:details?.quantization_level})){
    if(typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,79}$/.test(value)) result[key]=value;
  }
  return result;
}
async function probeEndpoint(source,port,fetchImpl) {
  const endpoint='http://127.0.0.1:'+port;
  const rows=(await readLocalJson(endpoint+source.route,fetchImpl))?.[source.records];
  if(!Array.isArray(rows)) return null;
  const known=new Map();
  for(const row of rows) {
    const id=source.id(row);
    if(typeof id!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/:-]{0,159}$/.test(id) || /^[a-z]:\//i.test(id) || known.has(id)) continue;
    known.set(id,modelDetails(row,source.name));
  }
  const models=[...known.keys()].sort().slice(0,80);
  if(source.name==='llama.cpp' && rows.length===1 && models.length===1 && known.get(models[0]).parameters) {
    const props=await readLocalJson(endpoint+'/props',fetchImpl);
    if(props?.model_alias===models[0]) {
      const d=known.get(models[0]);
      const name=typeof props.model_path==='string'?props.model_path.split(/[\\/]/).at(-1):'';
      if(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,149}\.gguf$/i.test(name))d.name=name.slice(0,-5);
      if(positiveInt(props.default_generation_settings?.n_ctx))d.runningContext=props.default_generation_settings.n_ctx;
    }
  }
  const specs=Object.fromEntries(models.filter(id=>Object.keys(known.get(id)).length).map(id=>[id,known.get(id)]));
  return {endpoint,models,...(Object.keys(specs).length?{specs}:{})};
}
async function checkLocalModels(fetchImpl=fetch) {
  return Promise.all(LOCAL.map(async source=>{
    const servers=(await Promise.all(source.ports.map(port=>probeEndpoint(source,port,fetchImpl)))).filter(Boolean);
    return {name:source.name,servers};
  }));
}
module.exports={checkLocalModels,readLocalJson};

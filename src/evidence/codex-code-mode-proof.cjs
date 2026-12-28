'use strict';
// Recognize, never run, the harmless catalog lookup emitted before one exact
// tool call. String/regex contents are validated lexically, never compiled.
const NAME=/^[A-Za-z_][A-Za-z0-9_]{0,30}$/;
const RESERVED=new Set(['ALL_TOOLS','text','tools','eval','globalThis','process','require','constructor','prototype','Function','__proto__','import','module']);
const local=x=>NAME.test(x||'')&&!RESERVED.has(x);
const SCOPES=Object.freeze({edit:['apply_patch'],read:['mvread','read_fixture','mcp__mvread__read_fixture'],
 fixed:['mvcheck','check_ready_fixture','mcp__mvcheck__check_ready_fixture']});
function targetLiteral(value,scope){
 return typeof value==='string'&&SCOPES[scope]?.includes(value);
}
function lookup(query,scope){
 const q=/^ALL_TOOLS\.(find|filter)\(\s*([A-Za-z_][A-Za-z0-9_]{0,30})\s*=>\s*([\s\S]+?)\s*\)$/.exec(query.trim());
 if(!q||!local(q[2]))return false;
 const item=q[2],pred=q[3].trim();
 const field=(val,description)=>new RegExp('^'+item+'\\.name'+(description?'(?:\\s*\\+\\s*["\'] ["\']\\s*\\+\\s*'+item+'\\.description)?':'')+'$').test(val.trim());
 const eq=/^([\s\S]+?)\s*===\s*(["'])([A-Za-z0-9_-]{1,64})\2$/.exec(pred);
 if(eq)return field(eq[1],true)&&targetLiteral(eq[3],scope);
 const contains=/^([\s\S]+?)\.includes\(\s*(["'])([A-Za-z0-9_-]{1,64})\2\s*\)$/.exec(pred);
 if(contains)return field(contains[1],true)&&targetLiteral(contains[3],scope);
 const rx=/^\/([A-Za-z0-9_.*|^-]{1,100})\/i?\.test\(\s*([\s\S]+?)\s*\)$/.exec(pred);
 if(!rx||!field(rx[2],true))return false;
 const branches=rx[1].split('|');
 if(branches.length>6||branches.some(b=>!/^\^?[A-Za-z0-9_-]{1,64}(?:\.\*[A-Za-z0-9_-]{1,64})?$/.test(b)))return false;
 return branches.some(b=>b.replace(/^\^/,'').split('.*').some(literal=>targetLiteral(literal,scope)));
}
function passiveCatalog(item,scope){
 if(!SCOPES[scope]||item?.type!=='custom_tool_call'||item.name!=='exec'||typeof item.input!=='string'||item.input.length>650)return false;
 let input=item.input.trim();
 const header=/^\/\/[ \t]*@exec:[ \t]*\{"max_output_tokens":[ \t]*([0-9]{1,4})\}[ \t]*\r?\n/.exec(input);
 if(header){
  if(+header[1]<1||+header[1]>4000)return false;
  input=input.slice(header[0].length).trim();
 }
 const direct=/^text\(\s*(ALL_TOOLS\.[\s\S]+?)\s*\)\s*;?$/.exec(input);
 if(direct)return lookup(direct[1],scope);
 const named=/^(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]{0,30})\s*=\s*(ALL_TOOLS\.[\s\S]+?)\s*;\s*text\(\s*([\s\S]+?)\s*\)\s*;?$/.exec(input);
 if(!named||!local(named[1])||!lookup(named[2],scope))return false;
 return named[3]===named[1]||
  new RegExp('^'+named[1]+'\\s*\\?\\s*'+named[1]+'\\.name\\s*:\\s*(["\'])not found\\1$').test(named[3])&&named[2].startsWith('ALL_TOOLS.find(');
}
module.exports={passiveCatalog};
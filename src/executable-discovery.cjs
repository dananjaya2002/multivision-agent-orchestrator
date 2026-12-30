'use strict';
const fs=require('node:fs'),path=require('node:path');
// Local filesystem lookup only; directory order and candidate-name order are intentional.
function findExecutable(names,env=process.env) {
 const parts=String(env.PATH||env.Path||'').split(path.delimiter).filter(Boolean);
 for(const directory of parts)for(const name of names){
  const candidate=path.join(directory,name);
  try{if(fs.statSync(candidate).isFile())return candidate;}catch{}
 }
 return null;
}
module.exports={findExecutable};

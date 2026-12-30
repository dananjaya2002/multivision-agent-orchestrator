'use strict';
const path=require('node:path');
// Lexical OS-aware comparison only; not a filesystem identity verification.
const norm=v=>process.platform==='win32'?v.toLowerCase():v;
function samePath(a,b){return typeof a==='string'&&typeof b==='string'&&norm(path.resolve(a))===norm(path.resolve(b));}
module.exports={samePath};

'use strict';
// Compare persisted bindings only. Live directory resolution and ownership checks stay in project-identity.
const {samePath}=require('./path-comparison.cjs');
function equal(a,b){return !!a&&!!b&&a.schema===1&&b.schema===1&&samePath(a.path,b.path)&&typeof a.device==='string'&&a.device===b.device&&typeof a.inode==='string'&&a.inode===b.inode;}
// Scheduling conflict only: an overlapping path or a relocated verified
// physical directory can block work, but never authorize an agent or task.
function overlaps(a,b){
 const path=require('node:path');
 if(!a||!b||a.schema!==1||b.schema!==1||typeof a.path!=='string'||typeof b.path!=='string'||!path.isAbsolute(a.path)||!path.isAbsolute(b.path))return false;
 if(equal(a,b)||samePath(a.path,b.path))return true;
 const physical=value=>typeof value==='string'&&/^[1-9][0-9]*$/.test(value);
 if(physical(a.device)&&a.device===b.device&&physical(a.inode)&&a.inode===b.inode)return true;
 const contains=(parent,child)=>{const rel=path.relative(parent,child);return rel!==''&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
 return contains(a.path,b.path)||contains(b.path,a.path);
}
module.exports={equal,overlaps};

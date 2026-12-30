'use strict';
// Compare persisted bindings only. Live directory resolution and ownership checks stay in project-identity.
const {samePath}=require('./path-comparison.cjs');
function equal(a,b){return !!a&&!!b&&a.schema===1&&b.schema===1&&samePath(a.path,b.path)&&typeof a.device==='string'&&a.device===b.device&&typeof a.inode==='string'&&a.inode===b.inode;}
module.exports={equal};

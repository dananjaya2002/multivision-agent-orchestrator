'use strict';
// Capture and compare filesystem directory evidence; never grants task authority.
const fs=require('node:fs'),path=require('node:path');
const {directoryIdentity}=require('./verified-file.cjs');
class IdentityMismatch extends Error {}
const {samePath}=require('./path-comparison.cjs');
const {equal}=require('./project-identity-comparison.cjs');
function directory(value){
 if(typeof value!=='string'||!path.isAbsolute(value))throw new Error('Project directory must be absolute');
 try{const real=fs.realpathSync.native(value),st=fs.statSync(real,{bigint:true});if(!st.isDirectory()||st.ino===0n)throw Error();
  // Legacy Windows path metadata omits volume IDs. Bind new approvals to the
  // verified directory volume so a later runtime update does not change them.
  // A saved dev=0 approval cannot establish a historical volume: re-review it.
  const [device,inode]=process.platform==='win32'&&st.dev===0n?directoryIdentity(real).handle:[String(st.dev),String(st.ino)];
  if(inode!==String(st.ino))throw Error();
  return {schema:1,path:real,device,inode};
 }catch{throw new Error('Project directory identity unavailable; inspect the configured directory');}
}
function assertDirectory(binding,cwd){if(!equal(binding,directory(cwd)))throw new IdentityMismatch('Project directory identity differs from authorized checkout');}
module.exports={directory,equal,assertDirectory,samePath,IdentityMismatch};

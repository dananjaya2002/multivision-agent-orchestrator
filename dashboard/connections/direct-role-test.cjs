'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const identity=require('../../src/project-identity.cjs');
const modelCheck=require('../../src/runtimes/opencode-model.cjs').validManagedModel;
const neutral='The synthetic read did not return verified evidence.';
const specs=Object.freeze({
 text:{success:'Codex returned the expected marker from synthetic text and exited without using tools.',summary:'Verified the selected Codex invocation and its text response. No project files or managed Herdr handoff were used.'},
 'codex-read':{success:'Codex read the synthetic file, returned the expected marker, and exited.',summary:'Verified the one fixed native MCP file read, exact response, unchanged fixture and process exit. No managed Herdr handoff was tested.'},
 'codex-edit':{success:'Codex made only the expected synthetic file edit and exited.',summary:'Verified one native Codex patch, the exact resulting bytes, and process exit. No managed Herdr handoff was tested.'},
 'codex-test':{success:'Codex ran the fixed synthetic QA check and exited.',summary:'Verified one native Codex tool receipt, its fixed PASS result, an unchanged fixture and process exit. No managed Herdr handoff was tested.'},
 edit:{success:'OpenCode made only the expected synthetic file edit and exited.',summary:'Verified the native edit, exact resulting file and process exit. No managed Herdr handoff was tested.'},
 test:{success:'OpenCode ran the approved synthetic check, reported the verified result, and exited.',summary:'Verified the native check, unchanged fixture and process exit. No managed Herdr handoff was tested.'}
});
const safeReasons=new Set([
 'Choose a reviewed local model and an unchanged, regular file in the disposable project.',
 'Could not prepare a reviewed native OpenCode 2.5 session for the local read check.',
 'The private OpenCode command timed out; native completion was not verified.',
 'The private OpenCode command or its session export did not finish successfully.',
 'The approved file changed during the read probe.',
 'The exact session did not record one verified native read and a successful final reply.',
 'The verified file read did not return the expected marker.'
]);

const codexFailureReasons=Object.freeze({
 native_patch_failed:'Codex reported that the native patch failed. The synthetic file was not changed.',
 native_qa_failed:'Codex reported that the fixed native QA check failed or returned a stale result.',
 native_read_failed:'Codex reported that the fixed native file read failed. No pass was recorded.',
 native_permission_denied:'The native Codex invocation reported a permission or Windows sandbox access error. No pass was recorded.',
 native_sandbox_denied:'The native Codex sandbox denied the operation. No pass was recorded.',
 native_turn_failed:'The native Codex turn failed before verified completion.',
 invocation_timeout:'The native Codex invocation timed out before verified completion.',
 invocation_failed:'The native Codex invocation failed before verified completion.',
 evidence_unverified:'The native Codex result did not satisfy the verified evidence contract.',
 fixture_mismatch:'The synthetic fixture did not match the expected result.',
 probe_input_invalid:'The reviewed synthetic diagnostic input was invalid.',
 runtime_unavailable:'The reviewed native Codex runtime is unavailable.'
});async function runSyntheticRead(model,run,root){return runSynthetic('read',model,run,root);}
async function runSynthetic(workflow,model,run,root){
 if(workflow!=='read'&&!Object.hasOwn(specs,workflow))return {result:'failed',reason:'This diagnostic is unavailable.'};
 const spec=specs[workflow],codex=workflow==='text'||workflow.startsWith('codex-');
 const edit=workflow==='edit'||workflow==='codex-edit',test=workflow==='test'||workflow==='codex-test';
 const failure=spec?'The synthetic '+workflow+' did not return verified evidence.':neutral;
 let fixture,probe,verifiedRoot,ownedIdentity;
 try{
  if(!(codex?require('../../src/runtimes/codex-direct-text.cjs').validModel(model):modelCheck(model))||typeof run!=='function')return {result:'failed',reason:'The reviewed diagnostic runner is unavailable.'};
  root??=require('../../src/common.cjs').DATA_DIR;
  verifiedRoot=fs.realpathSync.native(root);
  const fixedRead=workflow==='codex-read';
  if(fixedRead){
   fixture=path.join(verifiedRoot,'mv-managed-codex-'+crypto.randomBytes(12).toString('hex'));
   if(process.platform==='win32')require('../../src/client-auth.cjs').createPrivateWindowsDirectory(fixture);
   else fs.mkdirSync(fixture,{mode:0o700});
  }else fixture=fs.mkdtempSync(path.join(verifiedRoot,'direct-role-check-'));
  ownedIdentity=identity.directory(fixture);
  if(path.dirname(ownedIdentity.path)!==verifiedRoot||!(fixedRead?/^mv-managed-codex-[a-f0-9]{24}$/:/^direct-role-check-[a-z0-9]{6}$/i).test(path.basename(ownedIdentity.path)))
   throw Error('Synthetic fixture path could not be verified');
  const file='probe.txt',marker=(fixedRead?'MV-':codex?'MV-CODEX-':'MV-OPENCODE-')+crypto.randomBytes(12).toString('hex').toUpperCase();
  probe=path.join(ownedIdentity.path,file);
  const bytes=Buffer.from(marker+'\n','utf8');
  const afterMarker='MV-EDITED-'+crypto.randomBytes(12).toString('hex');
  const expected=edit?Buffer.from(afterMarker+'\n','utf8'):bytes;
  fs.writeFileSync(probe,bytes,{flag:'wx',mode:0o600});
  const fileHash=crypto.createHash('sha256').update(bytes).digest('hex');
  const outcome=await run({cwd:ownedIdentity.path,file,model,marker,fileHash,
   ...(edit?{beforeMarker:marker,afterMarker}:test?{expectedHash:fileHash}:{})});
  if(workflow==='read'&&outcome?.result!=='passed'&&safeReasons.has(outcome?.reason))return {result:'failed',reason:outcome.reason};
  if(!identity.equal(ownedIdentity,identity.directory(fixture))||
     fs.readdirSync(fixture).length!==1||!regularFixture(probe))
   return {result:'failed',reason:failure};
  const actual=fs.readFileSync(probe);
  if(outcome?.result!=='passed'){
   if(codex&&actual.equals(bytes)&&Object.hasOwn(codexFailureReasons,outcome?.failureCode))
    return {result:'failed',reason:codexFailureReasons[outcome.failureCode]};
   return {result:'failed',reason:failure};
  }
  if(!actual.equals(expected)||!/^[a-f0-9]{64}$/.test(outcome.receiptHash||''))
   return {result:'failed',reason:failure};
  if(spec)return {result:'passed',reason:spec.success,summary:spec.summary};
  return {result:'passed',reason:'OpenCode read the synthetic file, returned the expected marker, and exited.',summary:'Verified native one-file read, exact response, unchanged file and process exit. No managed Herdr delegation was tested.'};
 }catch{
  return {result:'failed',reason:failure};
 }finally{
  // Remove only the known synthetic file, never recurse or delete model output.
  if(ownedIdentity&&verifiedRoot&&probe){
   try{
    if(path.dirname(ownedIdentity.path)===verifiedRoot&&identity.equal(ownedIdentity,identity.directory(fixture))){
     const info=fs.lstatSync(probe);
     if(info.isFile()&&!info.isSymbolicLink()){fs.unlinkSync(probe);if(!fs.readdirSync(fixture).length)fs.rmdirSync(fixture);}
    }
   }catch{}
  }
 }
}
function regularFixture(file){const st=fs.lstatSync(file);return st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=1024;}
module.exports={runSyntheticRead,runSynthetic};

'use strict';
// Syntax only. Persisted task/team authority and native evidence are checked by task-scope.
const ROLE=/^[a-z][a-z0-9_-]{0,23}$/;
const MAX_ROLES=24,MAX_PATHS=32;
const keys=new Set(['implementation','testing','required_roles','excluded_roles','qa_test_paths','opencode_read','opencode_edit','testing_optional','directory_work','testing_role','testing_roles','verification_policy']);
const own=(o,k)=>Object.hasOwn(o,k);
const knownRole=r=>typeof r==='string'&&ROLE.test(r)&&r!=='ceo';
function roleList(value,name,known){
 if(value===undefined)return [];
 if(!Array.isArray(value)||value.length>MAX_ROLES||value.some(r=>!knownRole(r)||known&&!known.has(r)))throw new Error('Invalid '+name);
 if(new Set(value).size!==value.length)throw new Error('Duplicate '+name);
 return [...value].sort();
}
function validRelativeFile(p){
 return typeof p==='string'&&p.length<=240&&p.split('/').every(x=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(x)&&!x.endsWith('.')&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x));
}
function plainFolderFiles(input,{existing=false}={}){
 if(!Array.isArray(input)||input.length<1||input.length>8||
    input.some(p=>!validRelativeFile(p)||p.includes('/')||/^desktop\.ini$|^thumbs\.db$/i.test(p))||
    new Set(input.map(p=>p.toLowerCase())).size!==input.length)
  throw new Error(existing?'Approve one to eight distinct existing file names at the folder root.':
   'Approve one to eight distinct new file names at the root of the empty folder.');
 return [...input].sort();
}
function folderFiles(input,existing=false){
 const files=plainFolderFiles(input,{existing});
 if(files.some(name=>/^(?:opencode\.jsonc?|cli\.json|agents\.md)$/i.test(name)))
  throw new Error('OpenCode settings and instruction files are excluded from folder tasks.');
 return files;
}
const creationFiles=input=>folderFiles(input);
const MAX_OPENCODE_EDIT_FILES=8;
function nativeEditPaths(edit){
 if(!edit||typeof edit!=='object')return null;
 const single=own(edit,'path'),multi=own(edit,'paths');
 if(single===multi)return null;
 const paths=single?[edit.path]:edit.paths;
 if(!Array.isArray(paths)||paths.length<1||paths.length>MAX_OPENCODE_EDIT_FILES||
  paths.some(p=>!validRelativeFile(p))||new Set(paths.map(p=>p.toLowerCase())).size!==paths.length)return null;
 return [...paths].sort();
}
function validPath(p){
 if(typeof p!=='string'||p.length>240||!p.startsWith('tests/'))return false;
 return p.split('/').every(x=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(x)&&!x.endsWith('.')&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x));
}
function normalize(input,allowEdits,configuredRoles){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.has(k))||!own(input,'implementation')||!own(input,'testing')||typeof input.implementation!=='boolean'||typeof input.testing!=='boolean')throw new Error('task_scope requires explicit implementation and testing booleans and known fields');
 const known=configuredRoles===undefined?null:new Set(configuredRoles);
 const required=roleList(input.required_roles,'required_roles',known),excluded=roleList(input.excluded_roles,'excluded_roles',known);
 if(own(input,'directory_work')&&(input.directory_work!==true||!input.implementation&&input.testing||input.opencode_read||input.opencode_edit))
  throw new Error('Invalid private directory-work scope.');
 if(input.implementation&&!input.directory_work&&!required.includes('engineer'))required.push('engineer');
 if(own(input,'verification_policy')&&(!input.directory_work||!input.implementation||!['none','required'].includes(input.verification_policy)||input.testing!==(input.verification_policy==='required')||input.testing_optional===true||input.verification_policy==='required'&&!input.testing_role&&!input.testing_roles))throw Error('Invalid explicit independent verification policy.');
 if(own(input,'testing_optional')&&(input.testing_optional!==true||!input.testing||!input.implementation||input.opencode_read||input.opencode_edit))throw new Error('Optional testing is restricted to normal directory implementation.');
 const candidates=own(input,'testing_roles')?roleList(input.testing_roles,'testing_roles',known):null;
 if(candidates&&(!input.directory_work||!input.testing||!input.testing_optional&&input.verification_policy!=='required'||own(input,'testing_role')||candidates.length<2||candidates.some(r=>excluded.includes(r)||required.includes(r))))throw new Error('Invalid independent verification candidates');
 const checkRole=input.testing_role??'qa';
 if(own(input,'testing_role')&&(!input.directory_work||!input.testing||!knownRole(checkRole)||known&&!known.has(checkRole)||excluded.includes(checkRole)))
  throw new Error('The verification specialist must be part of the private directory scope.');
 if(input.testing&&!input.testing_optional&&!candidates&&!required.includes(checkRole))required.push(checkRole);
 if(!input.directory_work&&!input.testing&&known?.has('qa')&&!excluded.includes('qa'))excluded.push('qa');
 if(!input.directory_work&&!input.testing&&required.includes('qa'))throw new Error('QA conflicts with excluded testing');
 if(required.length>MAX_ROLES||excluded.length>MAX_ROLES||required.some(r=>excluded.includes(r)||known&&!known.has(r)))throw new Error('Required role is excluded or unavailable');
 const files=input.qa_test_paths===undefined?[]:input.qa_test_paths;
 if(!Array.isArray(files)||files.length>MAX_PATHS||files.some(p=>!validPath(p))||new Set(files.map(p=>p.toLowerCase())).size!==files.length)throw new Error('qa_test_paths must be distinct relative new tests/ file paths');
 if(files.length&&!input.testing)throw new Error('Test-file edits require authorized testing');
 if((input.implementation||files.length>0)!==(allowEdits===true))throw new Error('allow_file_edits must match explicit implementation or authorized new test files');
 const read=input.opencode_read;
 if(own(input,'opencode_read')&&(!read||typeof read!=='object'||Array.isArray(read)||Object.keys(read).some(k=>!['role','path','version'].includes(k))||!own(read,'role')||!own(read,'path')||!required.includes(read.role)||['engineer','qa'].includes(read.role)||!validRelativeFile(read.path)))throw new Error('opencode_read requires a required inspection role and a safe relative file path');
 if(read&&own(read,'version')&&(read.version!=='2.5.0'||input.implementation||input.testing||allowEdits===true||required.length!==1))
  throw new Error('OpenCode 2.5.0 is opt-in for one required read-only inspection role, without testing or edits');
 const edit=input.opencode_edit;
 if(own(input,'opencode_edit')&&(!edit||typeof edit!=='object'||Array.isArray(edit)||
  Object.keys(edit).some(k=>!['model','path','paths','role','version'].includes(k))||edit.version!=='2.5.0'||edit.role!=='engineer'||
  !require('../runtimes/opencode-model.cjs').validManagedModel(edit.model)||
  !nativeEditPaths(edit)||read||!input.implementation||input.testing||allowEdits!==true||
  required.length!==1||required[0]!=='engineer'))
  throw new Error('OpenCode 2.5 Engineer requires one to eight distinct owner-approved files, with no other roles or testing');
 return {...(edit?{opencode_edit:{role:'engineer',...(own(edit,'path')?{path:edit.path}:{paths:nativeEditPaths(edit)}),version:edit.version,model:edit.model}}:{}),...(read?{opencode_read:{role:read.role,path:read.path,...(own(read,'version')?{version:read.version}:{})}}:{}),implementation:input.implementation,testing:input.testing,...(input.testing_optional?{testing_optional:true}:{}),...(input.directory_work?{directory_work:true}:{}),...(input.verification_policy?{verification_policy:input.verification_policy}:{}),...(input.testing_role?{testing_role:input.testing_role}:{}),...(candidates?{testing_roles:candidates}:{}),required_roles:required.sort(),excluded_roles:excluded.sort(),qa_test_paths:[...files].sort()};
}
module.exports={knownRole,validRelativeFile,plainFolderFiles,opencodeFolderFiles:folderFiles,opencodeCreationFiles:creationFiles,nativeEditPaths,MAX_OPENCODE_EDIT_FILES,normalize};

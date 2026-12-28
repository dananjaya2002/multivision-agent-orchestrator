'use strict';

const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {runCommand}=require('../process-command.cjs');

const usage='Usage: multivision update <local-package.tgz> --sha256 <checksum>';

function updateRequest(args){
 if(!args.length)return null;
 if(args.length!==3||args[1]!=='--sha256'||!/\.(tgz|tar\.gz)$/i.test(args[0])||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(args[0])||!/^[a-f0-9]{64}$/i.test(args[2]))throw new Error(usage);
 return {archive:path.resolve(args[0]),checksum:args[2].toLowerCase()};
}

function globalPrefix(root,name){
 const modules=path.dirname(root),prefix=path.dirname(modules);
 if(path.basename(root)!==name||path.basename(modules)!=='node_modules')
  throw new Error('Update requires a global npm install. Update a Git checkout through Git.');
 const launcher=path.join(prefix,'multivision.cmd');
 if(!fs.lstatSync(launcher,{throwIfNoEntry:false})?.isFile()||
    !fs.readFileSync(launcher,'utf8').toLowerCase().includes('node_modules\\'+name+'\\src\\cli.cjs'))
  throw new Error('The global npm launcher could not be verified. No update was applied.');
 return prefix;
}

async function update(args){
 const request=updateRequest(args);
 if(!request)return {message:'No update channel is configured for private builds.',usage};
 if(process.platform!=='win32')throw new Error('In-place npm update currently supports Windows only.');
 if(process.env.HERDR_ENV||process.env.HERDR_PANE_ID)throw new Error('Run updates outside Herdr.');
 const c=require('../common.cjs'),current=require('../../package.json');
 const prefix=globalPrefix(c.ROOT,current.name);
 const npm=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
 if(!fs.statSync(npm,{throwIfNoEntry:false})?.isFile())throw new Error('Bundled npm was not found for this Node.js installation.');
 if(!fs.statSync(request.archive,{throwIfNoEntry:false})?.isFile())throw new Error('A local npm archive is required.');
 const work=fs.mkdtempSync(path.join(os.tmpdir(),'multivision-update-'));
 try {
  const archive=path.join(work,'candidate.tgz');
  fs.copyFileSync(request.archive,archive,fs.constants.COPYFILE_EXCL);
  const hash=()=>createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  if(hash()!==request.checksum)throw new Error('Archive SHA-256 does not match. No update was applied.');
  const flags=['--offline','--ignore-scripts','--no-audit','--no-fund','--cache',path.join(work,'npm-cache')];
  const exec=argv=>runCommand(process.execPath,[npm,...argv,...flags],{cwd:work,timeoutMs:60000,
   env:{...process.env,npm_config_update_notifier:'false'}});
  const entries=JSON.parse(await exec(['pack','--dry-run','--json',archive]));
  const candidate=entries?.[0];
  if(!Array.isArray(entries)||entries.length!==1||candidate?.name!==current.name||
     typeof candidate.version!=='string'||!candidate.files?.some(f=>f.path==='src/cli.cjs'))
   throw new Error('This archive is not an installable MultiVision build. No update was applied.');
  return await c.withStateLock(async()=>{
   await require('./setup-lifecycle.cjs').ensureIdle();
   if(hash()!==request.checksum)throw new Error('Archive changed during validation. No update was applied.');
   await exec(['install','--global','--prefix',prefix,archive]);
   const installed=JSON.parse(fs.readFileSync(path.join(c.ROOT,'package.json'),'utf8'));
   if(installed.name!==current.name||installed.version!==candidate.version||installed.bin?.multivision!=='src/cli.cjs')
    throw new Error('npm finished, but the updated MultiVision package could not be verified.');
   return {previous_version:current.version,version:installed.version,checksum:request.checksum};
  });
 } finally {fs.rmSync(work,{recursive:true,force:true});}
}

module.exports={update,updateRequest,globalPrefix};

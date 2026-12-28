'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const scope=require('../src/tasks/task-scope.cjs');
const digest=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');

const edit={role:'engineer',version:'2.5.0',model:'local/coder'};
const input=paths=>({implementation:true,testing:false,opencode_edit:{...edit,paths}});

test('the owner can approve several exact tracked paths in one OpenCode Engineer task',()=>{
 const paths=['src/math.cjs','README.md'];
 assert.deepEqual(scope.normalize(input(paths),true,['engineer']).opencode_edit,
  {...edit,paths:['README.md','src/math.cjs']});
 for(const bad of [[],['src/../README.md'],['src/math.cjs','SRC/MATH.CJS'],['src/*.cjs'],['src/NUL.txt'],['.git/config']])
  assert.throws(()=>scope.normalize(input(bad),true,['engineer']));
 assert.throws(()=>scope.normalize({...input(paths),opencode_edit:{...edit,paths,path:'README.md'}},true,['engineer']));
 assert.throws(()=>scope.normalize(input(paths),false,['engineer']));
});

test('completion requires a bound receipt for every changed file and no change outside approval',()=>{
 const a='README.md',b='src/math.cjs',other='outside.cjs';
 const base={head:'head',branch:'trial',indexFingerprint:'index',dirty:false,
  manifest:{[a]:digest('a'),[b]:digest('b'),[other]:digest('other')}};
 const after={...base,dirty:true,trackedChanges:2,untrackedFiles:0,
  manifest:{...base.manifest,[a]:digest('new a'),[b]:digest('new b')}};
 const files=[a,b].map(path=>({path,beforeHash:base.manifest[path],afterHash:after.manifest[path]}));
 const receipt={receiptHash:digest('receipts'),files};
 assert.equal(scope.nativeEditCompatible(base,after,[a,b],receipt),true);
 assert.equal(scope.nativeEditCompatible(base,after,[a,b],{...receipt,files:files.slice(0,1)}),false);
 assert.equal(scope.nativeEditCompatible(base,after,[a],receipt),false);
 assert.equal(scope.nativeEditCompatible(base,{...after,indexFingerprint:'changed'},[a,b],receipt),false);
 assert.equal(scope.nativeEditCompatible(base,{...after,untrackedFiles:1},[a,b],receipt),false);
 assert.equal(scope.nativeEditCompatible(base,{...after,manifest:{...after.manifest,[other]:digest('new other')}},[a,b],receipt),false);
 const partial={...after,trackedChanges:1,manifest:{...after.manifest,[b]:base.manifest[b]}};
 assert.equal(scope.nativeEditCompatible(base,partial,[a,b],{...receipt,files:files.slice(0,1)}),true);
});

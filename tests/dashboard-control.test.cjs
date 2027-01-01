'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createDashboardControl}=require('../src/setup/dashboard-control.cjs');

function fixture(t){
 const data=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-control-test-')));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const root=path.join(data,'package');fs.mkdirSync(root);
 const stamps=new Map(),owner='a'.repeat(64),deps={data,root,owner,
  processStamp:pid=>stamps.get(pid)||pid+':638000000000000000',
  privateDirectory:p=>fs.mkdirSync(p,{mode:0o700}),
  privateFile:(p,contents)=>fs.writeFileSync(p,contents,{mode:0o600,flag:'wx'}),
  verifyPrivate:()=>{}};
 const control=createDashboardControl(deps);
 return {data,root,owner,control,deps,stamps,dir:path.join(data,'dashboard-control')};
}
const processRow=pid=>({pid,reason:'package_path_match'});
test('a registered instance requests only its own graceful close and retires its receipt',t=>{
 const {control,dir}=fixture(t);let closed=0;
 const one=control.register({pid:1111,mode:'unbound',mayClose:()=>true,close:()=>closed++});
 const two=control.register({pid:2222,mode:'preview',mayClose:()=>true,close:()=>assert.fail('unreviewed dashboard closed')});
 t.after(()=>{one.dispose();two.dispose();});
 const reviewed=control.review([processRow(1111)]);
 assert.deepEqual(reviewed.eligible.map(x=>[x.pid,x.mode]),[[1111,'unbound']]);
 assert.equal(reviewed.blocked.length,0);
 assert.equal(control.request(reviewed.eligible[0],[processRow(1111)]),true);
 two.poll();assert.equal(closed,0);
 one.poll();one.poll();assert.equal(closed,1);
 one.dispose();assert.equal(fs.readdirSync(dir).length,1);
});
test('unknown, foreign, changed and duplicate process inventory stays blocked',t=>{
 const {control,deps}=fixture(t);let closed=0;
 const one=control.register({pid:1111,mode:'overview',mayClose:()=>true,close:()=>closed++});
 t.after(()=>one.dispose());
 const review=control.review([processRow(1111),{pid:2222,reason:'command_line_unavailable'},processRow(3333)]);
 assert.equal(review.eligible.length,1);assert.deepEqual(review.blocked.map(x=>x.pid).sort(),[2222,3333]);
 const foreign=createDashboardControl({...deps,owner:'b'.repeat(64)});
 assert.equal(foreign.review([processRow(1111)]).eligible.length,0);
 assert.equal(control.review([processRow(1111),processRow(1111)]).eligible.length,0);
 assert.throws(()=>control.request(review.eligible[0],[]),/changed|verify/i);
 one.poll();assert.equal(closed,0);
});
test('a busy dashboard declines a reviewed stop rather than closing later silently',t=>{
 const {control}=fixture(t);let busy=true,closed=0;
 const one=control.register({pid:1111,mode:'edit',mayClose:()=>!busy,close:()=>closed++});
 t.after(()=>one.dispose());
 const proof=control.review([processRow(1111)]).eligible[0];
 control.request(proof,[processRow(1111)]);
 one.poll();busy=false;one.poll();
 assert.equal(closed,0);
 assert.throws(()=>control.request(proof,[processRow(1111)]),/already|changed|verify|review/i);
});
test('tampered instance receipt cannot grant a shutdown request',t=>{
 const {control,dir}=fixture(t);let closed=0;
 const one=control.register({pid:1111,mode:'unbound',mayClose:()=>true,close:()=>closed++});
 t.after(()=>one.dispose());
 const proof=control.review([processRow(1111)]).eligible[0];
 const file=path.join(dir,fs.readdirSync(dir)[0]);
 const raw=JSON.parse(fs.readFileSync(file,'utf8'));raw.mode='preview';fs.writeFileSync(file,JSON.stringify(raw)+'\n');
 assert.throws(()=>control.request(proof,[processRow(1111)]),/changed|verify/i);
 one.poll();assert.equal(closed,0);
});
test('a reused operating-system PID cannot adopt an older dashboard receipt',t=>{
 const {control,stamps}=fixture(t);let closed=0;
 const one=control.register({pid:1111,mode:'unbound',mayClose:()=>true,close:()=>closed++});
 t.after(()=>one.dispose());
 const proof=control.review([processRow(1111)]).eligible[0];
 stamps.set(1111,'1111:639000000000000000');
 assert.equal(control.review([processRow(1111)]).eligible.length,0);
 assert.throws(()=>control.request(proof,[processRow(1111)]),/changed|verify/i);
 one.poll();assert.equal(closed,0);
});
test('Windows owner-only control uses a real process creation stamp and private receipt',{skip:process.platform!=='win32'},t=>{
 const data=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-native-control-')));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const root=path.join(data,'package');fs.mkdirSync(root);
 const control=createDashboardControl({data,root,owner:'a'.repeat(64)});let closed=0;
 const one=control.register({mode:'unbound',pid:process.pid,mayClose:()=>true,close:()=>closed++});
 t.after(()=>one.dispose());
 const proof=control.review([processRow(process.pid)]).eligible[0];assert.ok(proof);
 assert.match(proof.processStamp,new RegExp('^'+process.pid+':\\d{18}$'));
 control.request(proof,[processRow(process.pid)]);one.poll();assert.equal(closed,1);
 one.dispose();
});

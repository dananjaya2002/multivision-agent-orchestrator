'use strict';
const c=require('./common.cjs'),m=require('./manager.cjs');
async function main(tag){
 if(!/^[a-f0-9]{10}$/.test(tag||''))throw new Error('Expected exact owner session tag');
 const matches=Object.values(c.readState().sessions).filter(s=>s.tag===tag);
 if(matches.length!==1)throw new Error('Missing or ambiguous owner');
 return m.reopenTeam(matches[0].id);
}
if(require.main===module)main(process.argv[2]).then(r=>console.log(JSON.stringify(r,null,2)))
 .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={main};

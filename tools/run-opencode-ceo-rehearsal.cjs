'use strict';
// Source-checkout compatibility. The packed CLI uses the same implementation.
const {run}=require('../src/setup/ceo-rehearsal.cjs');
Promise.resolve().then(()=>run(process.argv.slice(2))).then(code=>{process.exitCode=code;}).catch(error=>{
 console.error(error.message);
 process.exitCode=1;
});

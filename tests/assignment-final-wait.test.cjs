'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {waitForAssignmentFinal}=require('../src/evidence/assignment-final-wait.cjs');
test('waits for the same native final past ten seconds while avoiding tight scans',async()=>{
 let elapsed=0,checks=0;
 const polls=[];
 const result=await waitForAssignmentFinal({observe:timeout=>{a.ok(timeout<=5000);polls.push(elapsed);return elapsed>=14000?'final':null;},
  reverify:()=>{checks++;},pause:async n=>{elapsed+=n;},now:()=>elapsed});
 a.equal(result,'final');a.deepEqual(polls,[0,1000,3000,6000,11000,18000]);a.equal(checks,polls.length+1);
});
test('permanent missing evidence stops in thirty seconds without extra scans',async()=>{
 let elapsed=0,polls=0;
 const result=await waitForAssignmentFinal({observe:()=>{polls++;return null;},reverify:()=>{},pause:async n=>{elapsed+=n;},now:()=>elapsed});
 a.equal(result,null);a.equal(elapsed,30000);a.equal(polls,8);
});
test('changed assignment interrupts polling and invalidates a concurrently returning report',async()=>{
 let checks=0,polls=0;
 await a.rejects(waitForAssignmentFinal({observe:()=>{polls++;return null;},reverify:()=>{if(++checks>1)throw Error('Task changed');},pause:async()=>{}}),/Task changed/);
 a.equal(polls,1);checks=0;
 await a.rejects(waitForAssignmentFinal({observe:()=>{polls++;return 'final';},reverify:()=>{if(++checks>1)throw Error('Task changed');}}),/Task changed/);
 a.equal(polls,2);
});
test('a report observed beyond the budget is not accepted',async()=>{
 let elapsed=0;
 a.equal(await waitForAssignmentFinal({observe:()=>{elapsed=31000;return 'late';},reverify:()=>{},now:()=>elapsed}),null);
});

test('long recovery is bounded and stops at the earlier deadline',async()=>{
 let elapsed=0,polls=0;
 const opts={observe:()=>{polls++;return null;},reverify:()=>{},pause:async n=>{elapsed+=n;},now:()=>elapsed};
 a.equal(await waitForAssignmentFinal({...opts,budgetMs:90000}),null);
 a.equal(elapsed,90000);a.ok(polls<=20);
 elapsed=0;polls=0;
 a.equal(await waitForAssignmentFinal({...opts,budgetMs:2500}),null);
 a.equal(elapsed,2500);a.ok(polls<=3);
 elapsed=0;
 a.equal(await waitForAssignmentFinal({...opts,budgetMs:90000,observe:()=>elapsed>=55000?'same final':null}),'same final');
 a.equal(elapsed,55000);
});
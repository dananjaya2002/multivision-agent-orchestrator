'use strict';
const {setTimeout:sleep}=require('node:timers/promises');
const delays=Object.freeze([0,1000,2000,3000,5000,7000,7000,5000]);
const BUDGET_MS=30000;
async function waitForAssignmentFinal({observe,reverify,pause=sleep,now=Date.now,budgetMs=BUDGET_MS}){
 const budget=Math.max(0,Math.min(90000,budgetMs));
 const deadline=now()+budget;
 for(const delay of [...delays,...Array(Math.max(0,Math.ceil((budget-BUDGET_MS)/5000))).fill(5000)]){
  const remaining=deadline-now();
  if(remaining<=0)break;
  if(delay)await pause(Math.min(delay,remaining));
  if(now()>deadline)break;
  await reverify();
  const result=await observe(Math.min(5000,Math.max(1,deadline-now())));
  if(result){
   await reverify();
   if(now()<=deadline)return result;
   break;
  }
 }
 return null;
}
module.exports={waitForAssignmentFinal};

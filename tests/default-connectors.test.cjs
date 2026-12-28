'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
test('public organization template disables hosted connectors for managed roles',()=>{
 const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../examples/organization.example.json'),'utf8'));
 assert.ok(config.agents.some(a=>a.role==='qa'));
 assert.ok(config.agents.every(a=>a.appsEnabled===false));
});

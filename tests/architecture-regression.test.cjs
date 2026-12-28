'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {snapshot,compare}=require('../tools/architecture-regression.cjs');
const graph=edges=>({modules:[...new Set(edges.flat())].map(source=>({source,dependencies:edges.filter(e=>e[0]===source).map(e=>({resolved:e[1]}))}))});
const base=graph([['a','b'],['b','a'],['b','c'],['x','y'],['y','x']]);
const check=edges=>compare(snapshot(base),snapshot(graph(edges)));
test('unchanged and reordered cycles pass; removing an edge passes',()=>{
 const e=[['a','b'],['b','a'],['b','c'],['x','y'],['y','x']];
 assert.deepEqual(check(e.reverse()),[]);
 assert.deepEqual(check([['a','b'],['b','c'],['x','y'],['y','x']]),[]);
});
test('new circular edges, new components, expansions, merges and self-loops fail',()=>{
 for(const edges of [
  [['a','b'],['b','a'],['a','a']],
  [['a','b'],['b','a'],['n','m'],['m','n']],
  [['a','b'],['b','a'],['b','c'],['c','a']],
  [['a','b'],['b','a'],['x','y'],['y','x'],['b','x'],['y','a']],
  [['z','z']]
 ])assert.notDeepEqual(check(edges),[]);
});
test('a net reduction cannot conceal a new circular edge',()=>{
 assert.notDeepEqual(check([['a','b'],['b','a'],['a','a']]),[]);
});

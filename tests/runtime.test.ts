import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseStructure } from '../src/parser'
import { samples } from '../src/samples'
import { runtimeEstimate } from '../src/runtime'
import type { Options } from '../src/rules'

const defaults:Options={system:'molecule',priority:'speed',task:'energy',electronic:'unknown',pbc:[false,false,false],charge:0,multiplicity:1,relaxCell:false}
const load=(name:keyof typeof samples)=>parseStructure(new Blob([samples[name].content]),samples[name].name)

test('molecular timing includes allocation, hybrid cost, MO scope and relaxation steps',async()=>{
  const s=await load('water')
  const base=runtimeEstimate(s,defaults)
  assert.match(base.value,/3 秒 – 1.5 分.*4物理コア.*16 GiB/)
  assert.notEqual(runtimeEstimate(s,{...defaults,priority:'accuracy'}).value,base.value)
  assert.equal(runtimeEstimate(s,{...defaults,task:'levels'}).value,base.value)
  assert.match(runtimeEstimate(s,{...defaults,task:'optimize'}).reason,/10〜40/)
  assert.match(runtimeEstimate({...s,counts:{Ce:1}},defaults).value,/個別/)
})

test('QE estimate uses the actual recommended mesh and accounts for the task and unknowns',async()=>{
  const s=await load('si')
  const o:Options={...defaults,system:'periodic',pbc:s.pbc}
  assert.match(runtimeEstimate(s,o).reason,/5×5×5/)
  assert.match(runtimeEstimate(s,{...o,pbc:[true,true,false]}).reason,/×1。/)
  assert.notEqual(runtimeEstimate(s,{...o,task:'levels'}).value,runtimeEstimate(s,o).value)
  assert.match(runtimeEstimate(s,{...o,task:'optimize',relaxCell:true}).reason,/20〜80/)
  assert.match(runtimeEstimate({...s,partial:true},o).value,/個別/)
  assert.match(runtimeEstimate({...s,counts:{Og:1}},o).value,/個別/)
})

test('large systems receive multi-node allocations and do not extrapolate unboundedly',async()=>{
  const s={...await load('water'),atoms:1000,counts:{C:1000}}
  assert.match(runtimeEstimate(s,{...defaults,task:'levels'}).value,/密度計算のみ.*2ノード × 64物理コア/)
  assert.match(runtimeEstimate({...s,atoms:100001},defaults).value,/個別/)
})

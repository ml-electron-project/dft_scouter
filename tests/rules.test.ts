import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recommend, type Options } from '../src/rules'
import type { Structure } from '../src/parser'

const water: Structure = { format: 'XYZ', formula: 'H2O', counts: { H: 2, O: 1 }, atoms: 3, cell: null, pbc: [false, false, false], warnings: [] }
const molecule: Options = { system: 'molecule', priority: 'speed', task: 'energy', electronic: 'unknown', pbc: water.pbc, charge: 0, multiplicity: 1, relaxCell: false }
const crystal: Structure = { ...water, formula: 'Al', counts: { Al: 1 }, atoms: 1, cell: [[4,0,0],[0,4,0],[0,0,4]], pbc: [true,true,true] }
const bulk: Options = { ...molecule, system: 'periodic', electronic: 'metal', pbc: crystal.pbc }

test('water selects molecular GGA / hybrid profiles and their basis sets', () => {
  const quick = recommend(water, molecule)
  assert.match(quick[0].value, /def2-SVP/)
  assert.equal(quick[1].value, 'PBE')
  assert.match(quick[2].value, /RKS/)
  const accurate = recommend(water, { ...molecule, priority: 'accuracy', task: 'levels' })
  assert.match(accurate[0].value, /def2-TZVP/)
  assert.equal(accurate[1].value, 'PBE0')
  assert.match(accurate.at(-1)!.reason, /mo_energy/)
})

test('unknown spin and inconsistent electron count require user input; valid anion uses UKS', () => {
  assert.match(recommend(water, { ...molecule, charge: null })[2].value, /確認/)
  assert.match(recommend(water, { ...molecule, multiplicity: 2 })[2].value, /再確認/)
  const anion = recommend(water, { ...molecule, charge: -1, multiplicity: 2 })
  assert.match(anion[2].value, /UKS.*spin = 1/)
  assert.ok(anion.some(r => r.value.includes('拡散')))
})

test('covers heavy-element ECP and limits of bundled Gaussian bases', () => {
  const heavy = recommend({ ...water, counts: { I: 2 } }, molecule)
  assert.ok(heavy.some(r => r.value.includes('def2-ECP')))
  assert.match(recommend({ ...water, counts: { Ce: 1 } }, molecule)[0].value, /確認/)
})

test('SSSP tables, concrete PAW and USPP types and occupancy follow choices', () => {
  const al = recommend(crystal, bulk)
  assert.ok(al.find(r => r.title === '擬ポテンシャル')!.reason.includes('PAW · Al.pbe'))
  assert.ok(al.some(r => r.value.includes('smearing')))
  const si = recommend({ ...crystal, counts: { Si: 1 } }, { ...bulk, electronic: 'insulator', task: 'levels' })
  assert.ok(si.some(r => r.reason.includes('USPP · Si.pbe')))
  assert.ok(si.some(r => r.value.includes("'fixed'")))
  assert.ok(si.some(r => r.value.includes('bands.x')))
  assert.match(recommend(crystal, { ...bulk, electronic: 'unknown' }).find(r => r.title === '電子占有')!.value, /予備SCF/)
})

test('wavefunction and charge cutoffs use distinct table maxima; unknown elements suppress numeric proposal', () => {
  const values = (counts: Record<string, number>, o = bulk) => recommend({ ...crystal, counts }, o).find(r => r.title === '平面波カットオフ')!.value
  assert.equal(values({ Ag: 1, Al: 1 }), 'ecutwfc = 50 Ry / ecutrho = 240 Ry')
  assert.equal(values({ Ar: 1 }, { ...bulk, priority: 'accuracy' }), 'ecutwfc = 120 Ry / ecutrho = 960 Ry')
  assert.doesNotMatch(values({ Al: 1, Og: 1 }), /Ry/)
})

test('mesh uses reciprocal vectors including oblique cells, clamps vacuum axes and switches density', () => {
  const oblique = { ...crystal, cell: [[4,0,0],[2,2,0],[0,0,20]] }
  const options = { ...bulk, electronic: 'insulator' as const, pbc: [true,true,false] }
  const value = (s: Structure, o = options) => recommend(s, o).find(r => r.title === 'SCFのk点')!.value
  assert.match(value(oblique), /9 × 13 × 1/)
  assert.match(value(oblique, { ...options, priority: 'accuracy' }), /15 × 21 × 1/)
  assert.match(value({ ...oblique, cell: null }), /確認/)
})

test('slab relaxation protects vacuum and partial occupancy requests an explicit model', () => {
  const rows = recommend({ ...crystal, partial: true }, { ...bulk, task: 'optimize', relaxCell: true, pbc: [true,true,false] })
  assert.match(rows[0].value, /モデル化/)
  assert.ok(rows.some(r => r.check.includes('cell_dofree')))
})

test('OpenMX is the first choice at the routing threshold for molecules and solids',()=>{
  for(const options of [molecule,bulk]) {
    assert.doesNotMatch(recommend({...crystal,atoms:999},options)[0].value,/OpenMX/)
    const profile=recommend({...crystal,atoms:1000},{...options,task:'levels'})
    assert.match(profile[0].value,/OpenMX.*LCAO/)
    assert.match(JSON.stringify(profile),/DC-LNO/)
    assert.match(JSON.stringify(profile),/固有値/)
    assert.doesNotMatch(JSON.stringify(profile),/ecutwfc|def2-SVP/)
  }
})

test('slab settings follow the selected axes including user overrides',()=>{
  const slab={...crystal,slab:{axis:0,gap:12}}
  const result=recommend(slab,{...bulk,pbc:[false,true,true]})
  assert.match(result.find(row=>row.title==='SCFのk点')!.value,/^1 × /)
  assert.match(result.at(-1)!.value,/a$/)
  assert.ok(!recommend(slab,bulk).some(row=>row.title==='表面・薄膜モデル'))
})

test('unknown triggers a local estimate and explicit choices bypass inference',()=>{
  const unknown={...bulk,electronic:'unknown' as const}
  const run=(counts:Record<string,number>)=>recommend({...crystal,counts},unknown)
  assert.equal(run({Fe:1,Ni:1})[0].value,'金属候補')
  for(const counts of [{Ga:1,As:1},{Na:1,Cl:1}] as Record<string,number>[]) {
    const rows=run(counts)
    assert.equal(rows[0].value,'半導体・絶縁体候補')
    assert.match(rows.find(r=>r.title==='電子占有')!.value,/予備SCF/)
  }
  assert.equal(run({V:1,O:2})[0].value,'判定保留')
  for(const counts of [{C:1},{Og:1,O:1},{C:1,H:1}] as Record<string,number>[]) assert.equal(run(counts)[0].value,'判定保留')
  assert.equal(run({Fe:1000,Ni:1000})[0].reason,run({Fe:1,Ni:1})[0].reason)
  assert.equal(recommend({...crystal,reference:'Al'},unknown)[0].value,'金属候補')
  assert.equal(recommend({...crystal,slab:{axis:2}},unknown)[0].value,'判定保留')
  assert.equal(recommend(crystal,{...unknown,pbc:[true,true,false]})[0].value,'判定保留')
  assert.ok(recommend({...crystal,partial:true},unknown).some(r=>r.value==='判定保留'))
  assert.ok(!recommend({...crystal,counts:{Fe:1,Ni:1}},{...bulk,electronic:'insulator'}).some(r=>r.title.includes('軽量推定')))
  assert.ok(!recommend(water,molecule).some(r=>r.title.includes('軽量推定')))
  assert.equal(recommend({...crystal,counts:{Ni:500,Fe:500},atoms:1000},unknown)[0].value,'金属候補')
})

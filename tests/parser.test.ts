import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseStructure } from '../src/parser.ts'

const parse=(text:string,name='data.xyz')=>parseStructure(new Blob([text]),name)
const cell='4.05 0 0\n0 4.05 0\n0 0 4.05'
const fcc='0 0 0\n0 .5 .5\n.5 0 .5\n.5 .5 0'
const cifHead=`data_test
_cell_length_a 4.0(2)
_cell_length_b 4
_cell_length_c 4
_cell_angle_alpha 90
_cell_angle_beta 90
_cell_angle_gamma 90
`
const sites=`loop_
_atom_site_label
_atom_site_fract_x
_atom_site_fract_y
_atom_site_fract_z
`

test('XYZ counts one frame, validates truncation and fractional flags',async()=>{
  const s=await parse('3\nwater\nO 0 0 0\nH 1 0 0\nH 0 1 0\n3\nwater')
  assert.deepEqual(s.counts,{O:1,H:2})
  assert.equal(s.atoms,3)
  assert.equal(s.formula,'H2O')
  assert.deepEqual(s.pbc,[false,false,false])
  assert.match(s.warnings.join(''),/先頭/)
  await assert.rejects(parse('2\n\nO 0 0 0'),/足りません/)
  await assert.rejects(parse('1\npbc="T F F"\nC 1 2 3'),/Lattice/)
})

test('extXYZ respects schema offsets and pbc',async()=>{
  const s=await parse('1\nLattice="4 0 0 0 4 0 0 0 15" Properties=id:I:1:pos:R:3:species:S:1 pbc="T T F"\n42 1 2 3 C')
  assert.deepEqual(s.cell,[[4,0,0],[0,4,0],[0,0,15]])
  assert.deepEqual(s.pbc,[true,true,false])
  assert.equal(s.formula,'C')
})
test('POSCAR conventional references require motif, lattice, chemistry',async()=>{
  const al=(c:string,sites:string)=>parse(`Al\n1\n${c}\nAl\n4\nSelective dynamics\nDirect\n${sites}`,'POSCAR')
  assert.equal((await al(cell,fcc)).reference,'Al')
  assert.equal((await al(cell.replace('4.05','5.80'),fcc)).reference,undefined)
  assert.equal((await al(cell,fcc.replace('.5 .5 0','.1 .2 0'))).reference,undefined)
  const siliconC=cell.replaceAll('4.05','5.431')
  const si=await parse(`Si\n1\n${siliconC}\nSi\n8\nD\n${fcc}\n.25 .25 .25\n.25 .75 .75\n.75 .25 .75\n.75 .75 .25`,'CONTCAR')
  assert.equal(si.reference,'Si')
  await assert.rejects(parse(`Al\n1\n${cell}\n4\nD\n${fcc}`,'POSCAR'),/元素名/)
})
test('POSCAR negative target volume scales Cartesian coordinates and cell',async()=>{
  const s=await parse(`Al\n-64\n1 0 0\n0 1 0\n0 0 1\nAl\n4\nCartesian\n${fcc}`,'POSCAR')
  assert.deepEqual(s.cell,[[4,0,0],[0,4,0],[0,0,4]])
  assert.equal(s.reference,'Al')
})
test('CIF operations may follow sites and deduplicate special positions',async()=>{
  const s=await parse(cifHead+sites+`_atom_site_occupancy
O1 .25 0 0 .5
C2 0 0 0 1
loop_
_space_group_symop_operation_xyz
'x,y,z'
'-x,-y,-z'
`,'x.cif')
  assert.equal(s.atoms,3)
  assert.equal(s.asymmetricSites,2)
  assert.equal(s.partial,true)
  assert.deepEqual(s.counts,{O:1,C:1})
})
test('CIF needs symmetry for counts; supports declared multiplicity',async()=>{
  await assert.rejects(parse(cifHead+sites+'O1 0 0 0','x.cif'),/対称操作とサイト多重度/)
  const s=await parse(cifHead+sites+'_atom_site_symmetry_multiplicity\nO1 0 0 0 4','x.cif')
  assert.equal(s.atoms,4)
})
test('streaming parser handles a line split over chunk boundaries',async()=>{
  const prefix='1\n'
  const text=prefix+'a'.repeat(512*1024-6)+'\nSi 1 2 3\n'
  const progress:number[]=[]
  const s=await parseStructure(new Blob([text]),'x.xyz',n=>progress.push(n))
  assert.equal(s.formula,'Si')
  assert.equal(progress.at(-1),1)
  assert.ok(progress.some(n=>n>0&&n<1))
})

test('detects a wrapped slab in an oblique POSCAR; rejects ambiguous vacuum in multiple axes', async () => {
  const model = (a:number,b:number) => `slab\n1\n${a} 0 0\n0 ${b} 0\n8 0 24\nAl\n4\nDirect\n0 0 .98\n.5 0 .02\n0 .5 .06\n.5 .5 .10`
  const slab=await parse(model(4,4),'POSCAR')
  assert.equal(slab.slab?.axis,2)
  assert.ok(Math.abs(slab.slab!.gap! - 21.12)<.1)
  assert.equal((await parse(model(24,24),'POSCAR')).slab,undefined)
  assert.equal((await parse('2\nLattice="4 0 0 0 4 0 24 0 25" pbc="T F T"\nC 0 0 1\nC 0 1 2')).slab?.axis,1)
})

test('CIF slab detection uses symmetry-expanded positions',async()=>{
  const cell=cifHead.replace('_cell_length_c 4','_cell_length_c 40')
  const ops=Array.from({length:8},(_,i)=>`'x,y,z+${i}/8'`).join('\n')
  const bulk=await parse(cell+'loop_\n_space_group_symop_operation_xyz\n'+ops+'\n'+sites+'Si1 0 0 0','test.cif')
  assert.equal(bulk.slab,undefined)
  const slab=await parse(cell+"_space_group_IT_number 1\n"+sites+'Si1 0 0 0','test.cif')
  assert.equal(slab.slab?.axis,2)
})

test('supports explicit atoms in V2000 SDF and V3000 MOL and warns on 2D and collections',async()=>{
  const block='sample\nprogram 2D\n\n  2  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\n    1.0000    0.0000    0.0000 O   0  0\nM  END\n'
  const sdf=await parse(block+'$$$$\n'+block,'molecules.sdf')
  assert.equal(sdf.formula,'CO')
  assert.match(sdf.warnings.join(' '),/2D.*先頭|先頭.*2D/)
  await assert.rejects(parse(block.replace('M  END',''),'bad.mol'),/終端/)
  const v3='sample\n3D\n\n  0  0  0     0  0            999 V3000\nM  V30 BEGIN CTAB\nM  V30 COUNTS 2 0 0 0 0\nM  V30 BEGIN ATOM\nM  V30 1 Na 0 0 0 0 CHG=1\nM  V30 2 Cl 0 0 2 0 CHG=-1\nM  V30 END ATOM\nM  V30 END CTAB\nM  END'
  assert.deepEqual((await parse(v3,'salt.mol')).counts,{Na:1,Cl:1})
})

test('XYZ comment may start with a CIF data block name',async()=>{
  assert.equal((await parse('1\ndata_water\nO 0 0 0')).formula,'O')
})
test('zero occupancy is a vacant site, not a chemical species',async()=>{
  const input=cifHead+'_space_group_IT_number 1\n'+sites+'_atom_site_occupancy\nSi1 0 0 0 0\n'
  await assert.rejects(parse(input,'vacant.cif'),/占有率が0/)
  const mixed=await parse(input+'Ge1 .5 .5 .5 .5','mixed.cif')
  assert.deepEqual(mixed.counts,{Ge:.5})
  assert.equal(mixed.atoms,2)
})

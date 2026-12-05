import { vacuumDetector } from './vacuum'
export interface Structure {
  format: string
  counts: Record<string, number>
  formula: string
  atoms: number
  cell: number[][] | null
  pbc: boolean[]
  slab?: {axis:number, gap?:number}
  warnings: string[]
  reference?: 'Si' | 'Al'
  partial?: boolean
  asymmetricSites?: number
}

type Progress = (fraction: number) => void
type LineReader = AsyncGenerator<string>
const elements = new Set('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' '))
function element(value: string) {
  if (!elements.has(value)) throw Error(`元素記号「${value.slice(0, 24)}」を確認してください。`)
  return value
}

function numeric(value: string | undefined) {
  const token = value?.replace(/\(\d+\)(?=([Ee][+-]?\d+)?$)/, '')
  if (!token || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(token) || !Number.isFinite(Number(token))) {
    throw Error('座標・格子・占有率の数値を読み取れません。')
  }
  return Number(token)
}

function words(line: string) { return line.trim().split(/\s+/) }
function triple(words: string[]) { return [numeric(words[0]), numeric(words[1]), numeric(words[2])] }
function cross(a: number[], b: number[]) {
  return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]
}
function dot(a: number[], b: number[]) { return a[0]*b[0]+a[1]*b[1]+a[2]*b[2] }
function volume(cell: number[][]) { return dot(cell[0], cross(cell[1],cell[2])) }
function checkCell(cell: number[][]) {
  if (!Number.isFinite(volume(cell)) || Math.abs(volume(cell)) < 1e-9) throw Error('格子ベクトルから有効なセル体積を求められません。')
  return cell
}
function toFractional(cell: number[][]) {
  const vol=volume(cell)
  const dual=cell.map((_,i)=>cross(cell[(i+1)%3],cell[(i+2)%3]).map(x=>x/vol))
  return (point:number[])=>dual.map(axis=>dot(axis,point))
}

async function* lines(blob: Blob, progress: Progress): LineReader {
  const decoder = new TextDecoder()
  let tail = ''
  const size = 512*1024
  for (let start=0; start<blob.size; start+=size) {
    const end = Math.min(blob.size, start+size)
    const chunk = tail + decoder.decode(await blob.slice(start,end).arrayBuffer(), {stream:end<blob.size})
    let pos = 0
    for (;;) {
      const nl = chunk.indexOf('\n', pos)
      if (nl < 0) break
      yield chunk.slice(pos,nl).replace(/\r$/, '')
      pos = nl+1
    }
    tail = chunk.slice(pos)
    if (tail.length > 4*1024*1024) throw Error('1行が長すぎます。改行を含むテキスト形式に変換してください。')
    progress(end/blob.size)
  }
  if (tail) yield tail.replace(/\r$/, '')
}

async function nextLine(reader: LineReader) {
  const line = await reader.next()
  if (line.done) throw Error('原子数またはヘッダーに対してファイルの行数が足りません。')
  return line.value
}

function initial(format: string): Structure {
  return {format, counts:{}, atoms:0, formula:'', cell:null, pbc:[false,false,false], warnings:[]}
}
function add(s: Structure, symbol: string, count=1, occupancy=1) {
  if (occupancy>0) s.counts[symbol] = (s.counts[symbol] || 0) + count*occupancy
  s.atoms += count
}
function closeFractional(a: number[], b: number[], tolerance=0.001) {
  return a.every((x,i) => Math.abs(x-b[i]-Math.round(x-b[i])) < tolerance)
}
function identify(s: Structure, points: number[][]) {
  if (!s.cell || s.partial || !s.pbc.every(Boolean) || points.length !== s.atoms) return
  const keys = Object.keys(s.counts)
  if (keys.length !== 1 || (keys[0] !== 'Si' && keys[0] !== 'Al')) return
  const symbol = keys[0]
  const lattice = symbol === 'Si' ? 5.431 : 4.050
  const primitive = s.atoms === (symbol === 'Si' ? 2 : 1)
  const base = primitive ? [[0,0,0]] : [[0,0,0],[0,.5,.5],[.5,0,.5],[.5,.5,0]]
  const expected = symbol === 'Si' ? [...base,...base.map(p=>p.map(v=>v+.25))] : base
  if (s.atoms !== expected.length) return
  const lengths = s.cell.map(p=>Math.sqrt(dot(p,p)))
  const target = primitive ? lattice/Math.sqrt(2) : lattice
  if (lengths.some(l=>Math.abs(l/target-1)>.025)) return
  for (let i=0; i<3; i++) {
    const j=(i+1)%3
    if (Math.abs(dot(s.cell[i],s.cell[j])/(lengths[i]*lengths[j])-(primitive ? .5 : 0))>.015) return
  }
  if (points.some(origin=>expected.every(p=>points.some(actual=>closeFractional(actual,p.map((x,i)=>x+origin[i])))))) s.reference=symbol
}

async function xyz(reader: LineReader) {
  const countText = (await nextLine(reader)).trim()
  if (!/^\d+$/.test(countText) || Number(countText)<1 || !Number.isSafeInteger(Number(countText))) throw Error('XYZの先頭行に正の原子数が必要です。')
  const count = Number(countText)
  const header = await nextLine(reader)
  const s = initial(/\b(?:Lattice|Properties)=/i.test(header) ? '拡張XYZ' : 'XYZ')
  const lattice = header.match(/\bLattice\s*=\s*(?:"([^"]+)"|'([^']+)')/i)
  if (/\bLattice\s*=/i.test(header) && !lattice) throw Error('Latticeには引用符で囲った9個の数値が必要です。')
  if (lattice) {
    const v = words(lattice[1] ?? lattice[2]).map(numeric)
    if (v.length !== 9) throw Error('Latticeには9個の数値が必要です。')
    s.cell=checkCell([v.slice(0,3),v.slice(3,6),v.slice(6)])
    s.pbc=[true,true,true]
  }
  const periodic = header.match(/\bpbc\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i)
  if (periodic) {
    const flags=words(periodic[1]??periodic[2]??periodic[3])
    if(flags.length!==3 || flags.some(v=>!/^(?:[ft01]|true|false)$/i.test(v))) throw Error('pbcには3方向の真偽値が必要です。')
    s.pbc=flags.map(v=>/^(?:t|true|1)$/i.test(v))
    if(s.pbc.some(Boolean) && !s.cell) throw Error('周期方向の指定にはLatticeも必要です。')
  }
  let species=0,position=1
  const schema=header.match(/\bProperties\s*=\s*"?([^"\s]+)/i)
  if(schema) {
    species=position=-1
    const cols=schema[1].split(':')
    let offset=0
    for(let i=0;i<cols.length;i+=3){
      const n=Number(cols[i+2])
      if(!Number.isSafeInteger(n)||n<1) throw Error('Propertiesの列数が不正です。')
      if(cols[i]==='species'&&n===1) species=offset
      if(cols[i]==='pos'&&n===3) position=offset
      offset+=n
    }
    if(species<0||position<0) throw Error('拡張XYZにはspecies列とpos列が必要です。')
  }
  const convert=s.cell ? toFractional(s.cell) : null
  const vacuum=s.cell ? vacuumDetector(s.cell) : null
  const points:number[][]=[]
  for(let i=0;i<count;i++) {
    const cols=words(await nextLine(reader))
    add(s,element(cols[species]??''))
    const xyz=triple(cols.slice(position,position+3))
    if(convert) {
      const point=convert(xyz)
      vacuum?.add(point)
      if(count<=8) points.push(point)
    }
  }
  for await(const rest of reader) if(rest.trim()) {s.warnings.push('複数フレームのうち先頭の構造を使用しました。');break}
  if (s.pbc.filter(Boolean).length === 2) s.slab={axis:s.pbc.indexOf(false)}
  else if (s.pbc.every(Boolean)) s.slab=vacuum?.slab()
  identify(s,points)
  return s
}

async function poscar(reader: LineReader) {
  const s=initial('POSCAR')
  await nextLine(reader)
  const scale=words(await nextLine(reader)).map(numeric)
  if((scale.length!==1&&scale.length!==3)||scale.includes(0)||(scale.length===3&&scale.some(x=>x<0))) throw Error('POSCARのスケール係数を確認してください。')
  const raw=[]
  for(let i=0;i<3;i++) raw.push(triple(words(await nextLine(reader))))
  checkCell(raw)
  const scalar=scale[0]<0?Math.cbrt(-scale[0]/Math.abs(volume(raw))):scale[0]
  const factors=scale.length===3?scale:[scalar,scalar,scalar]
  s.cell=checkCell(raw.map(row=>row.map((x,i)=>x*factors[i])))
  s.pbc=[true,true,true]
  const symbols=words(await nextLine(reader))
  if(symbols.every(v=>/^\d+$/.test(v))) throw Error('旧式POSCARには元素名がありません。格子の直後、原子数の前に元素記号の行を追加してください。')
  symbols.forEach(element)
  const counts=words(await nextLine(reader))
  if(counts.length!==symbols.length||counts.some(v=>!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v)))) throw Error('元素の並びと原子数が一致しません。')
  counts.forEach((n,i)=>{if(Number(n)>0)add(s,symbols[i],Number(n))})
  if(s.atoms<1||!Number.isSafeInteger(s.atoms)) throw Error('原子数を確認してください。')
  let mode=(await nextLine(reader)).trim()
  if(/^s/i.test(mode)) mode=(await nextLine(reader)).trim()
  if(!/^[dck]/i.test(mode)) throw Error('DirectまたはCartesianの座標指定が必要です。')
  const points:number[][]=[]
  const convert=toFractional(s.cell)
  const vacuum=vacuumDetector(s.cell)
  for(let i=0;i<s.atoms;i++) {
    const coords=triple(words(await nextLine(reader)))
    const point=/^d/i.test(mode)?coords:convert(coords.map((v,j)=>v*factors[j]))
    vacuum.add(point)
    if(s.atoms<=8)points.push(point)
  }
  s.slab=vacuum.slab()
  identify(s,points)
  return s
}

type Token={value:string, quoted:boolean}
async function* cifTokens(reader:LineReader):AsyncGenerator<Token> {
  let multiline=false
  for await(const line of reader) {
    if(line.startsWith(';')) {
      if(multiline) yield {value:'', quoted:true}
      multiline=!multiline
      continue
    }
    if(multiline)continue
    for(let i=0;i<line.length;) {
      while(i<line.length && /\s/.test(line[i])) i++
      if(i>=line.length || line[i]==='#')break
      if(line[i]==="'" || line[i]==='"'){
        const quote=line[i++], start=i
        while(i<line.length && !(line[i]===quote && (i+1===line.length || /\s/.test(line[i+1]))))i++
        if(i===line.length)throw Error('CIFの引用符が閉じていません。')
        yield {value:line.slice(start,i++),quoted:true}
      }else{
        const start=i
        while(i<line.length && !/\s/.test(line[i]))i++
        yield {value:line.slice(start,i),quoted:false}
      }
    }
  }
  if(multiline)throw Error('CIFの複数行テキストが閉じていません。')
}
function reserved(t:Token) {return !t.quoted&&/^(?:_|data_|save_|global_|loop_$|stop_$)/i.test(t.value)}
type CifHandler=(tags:string[])=>((row:string[])=>void)|undefined
async function scanCif(reader:LineReader, handler:CifHandler) {
  const tokens=cifTokens(reader)
  let current=(await tokens.next()).value as Token|undefined
  let blocks=0
  while(current) {
    const key=current.value.toLowerCase()
    if(!current.quoted&&key.startsWith('data_') && ++blocks>1) return true
    if(!current.quoted&&key==='loop_'){
      const tags:string[]=[]
      current=(await tokens.next()).value
      while(current&&!current.quoted&&current.value.startsWith('_')){
        tags.push(current.value.toLowerCase())
        if(tags.length>2048)throw Error('CIFループの列数が多すぎます。')
        current=(await tokens.next()).value
      }
      if(!tags.length)throw Error('CIFループの列名がありません。')
      const read=handler(tags)
      let index=0
      const row:string[]=[]
      while(current&&!reserved(current)){
        if(read)row[index]=current.value
        if(++index===tags.length){read?.(row);index=0}
        current=(await tokens.next()).value
      }
      if(index!==0)throw Error('CIFループの列数とデータ項目数が一致しません。')
    }else if(!current.quoted&&key.startsWith('_')){
      current=(await tokens.next()).value
      if(!current||reserved(current))throw Error(`CIF項目 ${key} の値がありません。`)
      handler([key])?.([current.value])
      current=(await tokens.next()).value
    }else current=(await tokens.next()).value
  }
  return false
}

function symmetryOp(expression:string) {
  const parts=expression.toLowerCase().replace(/\s+/g,'').split(',')
  if(parts.length!==3)throw Error('CIFの対称操作を解釈できません。')
  return parts.map(part=>{
    const terms=part.match(/[+-]?[^+-]+/g)??[]
    if(!terms.length||terms.join('')!==part)throw Error('CIFの対称操作が不正です。')
    const coefficients=[0,0,0,0]
    for(const term of terms){
      const variable=term.match(/^([+-]?)(\d*)([xyz])$/)
      if(variable)coefficients['xyz'.indexOf(variable[3])]+=(variable[1]==='-'?-1:1)*Number(variable[2]||1)
      else {
        const ratio=term.split('/')
        if(ratio.length>2)throw Error('CIFの対称移動を解釈できません。')
        const shift=numeric(ratio[0])/(ratio.length===2?numeric(ratio[1]):1)
        if(!Number.isFinite(shift))throw Error('CIFの対称移動が不正です。')
        coefficients[3]+=shift
      }
    }
    return coefficients
  })
}
function cellFromParams(v:number[]) {
  const [a,b,c]=v
  if(v.slice(0,3).some(x=>x<=0)||v.slice(3).some(x=>x<=0||x>=180))throw Error('CIFの格子長・角度を確認してください。')
  const [alpha,beta,gamma]=v.slice(3).map(x=>x*Math.PI/180)
  const cx=c*Math.cos(beta),cy=c*(Math.cos(alpha)-Math.cos(beta)*Math.cos(gamma))/Math.sin(gamma)
  return checkCell([[a,0,0],[b*Math.cos(gamma),b*Math.sin(gamma),0],[cx,cy,Math.sqrt(c*c-cx*cx-cy*cy)]])
}

const cellTags=['_cell_length_a','_cell_length_b','_cell_length_c','_cell_angle_alpha','_cell_angle_beta','_cell_angle_gamma']
const groupTags=['_space_group_it_number','_symmetry_int_tables_number','_space_group_name_h-m_alt','_symmetry_space_group_name_h-m']
const opTags=['_space_group_symop_operation_xyz','_symmetry_equiv_pos_as_xyz']
async function cif(file:Blob,progress:Progress) {
  const s=initial('CIF')
  const values=new Map<string,string>()
  const ops:number[][][]=[]
  const extra=await scanCif(lines(file,n=>progress(n*.5)),tags=>{
    const lookups=tags.map((t,i)=>({t,i})).filter(({t})=>cellTags.includes(t)||groupTags.includes(t)||opTags.includes(t))
    if(lookups.length)return row=>{
      for(const {t,i} of lookups){
        if(opTags.includes(t)){
          if(ops.length>=384)throw Error('CIFの対称操作数が上限を超えました。')
          ops.push(symmetryOp(row[i]))
        }else values.set(t,row[i])
      }
    }
  })
  if(extra)s.warnings.push('複数のデータブロックのうち先頭の構造を使用しました。')
  s.cell=cellFromParams(cellTags.map(t=>numeric(values.get(t))))
  s.pbc=[true,true,true]
  const knownP1=groupTags.some(t=>/^(1|P1)$/i.test((values.get(t)??'').replace(/\s/g,'')))
  const points:number[][]=[]
  s.asymmetricSites=0
  const convert=toFractional(s.cell)
  const vacuum=vacuumDetector(s.cell)
  let completePositions=true
  let missingSym=false
  await scanCif(lines(file,n=>progress(.5+.5*n)),tags=>{
    const ix=(tag:string)=>tags.indexOf('_atom_site_'+tag)
    const frac=['fract_x','fract_y','fract_z'].map(ix)
    const cart=['cartn_x','cartn_y','cartn_z'].map(ix)
    if(!frac.some(i=>i>=0)&&!cart.some(i=>i>=0))return
    const direct=frac.every(i=>i>=0), pos=direct?frac:cart
    const type=ix('type_symbol'),label=ix('label'),occupancy=ix('occupancy'),mult=ix('symmetry_multiplicity')>=0?ix('symmetry_multiplicity'):ix('site_symmetry_multiplicity')
    if(pos.some(i=>i<0)||Math.max(type,label)<0)throw Error('CIFの原子サイトには元素と3方向の座標が必要です。')
    return row=>{
      const raw=type>=0?row[type]:row[label]
      const match=type>=0 ? raw.match(/^([a-z]{1,2})(?:[0-9.+-]+)?$/i) : raw.match(/^([A-Z][a-z]?)(?=[^a-zA-Z]|$)/)
      if(!match)throw Error('CIFの元素を特定できません。_atom_site_type_symbolに元素記号を明示してください。')
      const symbol=element(match[1][0].toUpperCase()+match[1].slice(1).toLowerCase())
      const xyz=pos.map(i=>numeric(row[i])), site=direct?xyz:convert(xyz)
      let occ=1
      if(occupancy>=0) {
        if(row[occupancy]==='?' || row[occupancy]==='.')throw Error('占有率が不明です。占有率を確認したCIFを使用してください。')
        occ=numeric(row[occupancy])
        if(occ<0||occ>1)throw Error('占有率が0〜1の範囲外です。')
        if(occ!==1)s.partial=true
      }
      const sites:number[][]=[]
      for(const op of ops){
        const candidate=op.map(axis=>dot(axis,site)+axis[3])
        if(!sites.some(p=>closeFractional(p,candidate,1e-6))) sites.push(candidate)
      }
      const multValue=mult>=0&&!['.','?'].includes(row[mult])?numeric(row[mult]):null
      if(multValue!==null&&(!Number.isSafeInteger(multValue)||multValue<=0))throw Error('不正なサイト多重度です。')
      if(ops.length&&multValue!==null&&multValue!==sites.length)throw Error('CIFの対称操作による展開数とサイト多重度が一致しません。')
      if(!ops.length&&!knownP1&&multValue===null)missingSym=true
      if (!ops.length && (multValue ?? 1)>1) completePositions=false
      if (occ>0) for(const point of ops.length ? sites : [site]) vacuum.add(point)
      add(s,symbol,ops.length?sites.length:(multValue??1),occ)
      s.asymmetricSites!++
      if(s.atoms<=8)points.push(...(ops.length?sites:[site]))
    }
  })
  if(!s.atoms)throw Error('CIFに原子座標のループがありません。')
  if(!Object.keys(s.counts).length)throw Error('すべてのサイトの占有率が0です。原子を含む構造を選んでください。')
  if(missingSym)throw Error('対称操作とサイト多重度が不足しています。完全な対称操作を含むCIF、または全原子を明示したP1形式に変換してください。')
  if(s.partial)s.warnings.push('部分占有を含みます。原子数は展開後のサイト数、組成は占有率を加味した値です。計算前に秩序構造やスーパーセルを定義してください。')
  if(completePositions && !s.partial) s.slab=vacuum.slab()
  identify(s,points)
  return s
}

async function molfile(reader: LineReader, name: string) {
  await nextLine(reader)
  const header = await nextLine(reader)
  await nextLine(reader)
  const counts = await nextLine(reader)
  const s = initial(/\.sd(?:f)?$/i.test(name) ? 'SDF' : 'MOL')
  let nonzeroZ = false
  function atom(symbol: string, coordinates: string[]) {
    const [, , z] = triple(coordinates)
    nonzeroZ ||= z !== 0
    add(s, element(symbol))
  }
  let expected: number
  if (/V2000\s*$/.test(counts)) {
    const n = counts.slice(0,3).trim()
    if (!/^\d+$/.test(n)) throw Error('MOLの原子数を確認してください。')
    expected = Number(n)
    for (let i=0; i<expected; i++) {
      const line = await nextLine(reader)
      atom(line.slice(31,34).trim(), [line.slice(0,10),line.slice(10,20),line.slice(20,30)].map(v=>v.trim()))
    }
  } else if (/V3000\s*$/.test(counts)) {
    expected = 0
    let inAtoms = false
    for (;;) {
      let line = await nextLine(reader)
      if (!line.startsWith('M  V30 ')) throw Error('MOLの原子ブロックが不正です。')
      line = line.slice(7)
      while (line.endsWith('-')) {
        const next = await nextLine(reader)
        if (!next.startsWith('M  V30 ') || line.length+next.length>4*1024*1024) throw Error('MOLの原子ブロックが不正です。')
        line=line.slice(0,-1)+next.slice(7)
      }
      const cols=words(line)
      if (line==='END ATOM') break
      if (inAtoms) atom(cols[1]??'',cols.slice(2,5))
      else if (line==='BEGIN ATOM') inAtoms=true
      else if (cols[0]==='COUNTS') expected=Number(cols[1])
    }
  } else throw Error('MOLまたはSDFはV2000・V3000形式を使用してください。')
  if (!expected || expected!==s.atoms) throw Error('MOLの原子数を確認してください。')
  let terminated=false
  for await (const line of reader) {
    if (/^M  END\s*$/.test(line)) terminated=true
    if (line.trim()==='$$$$') {
      if (!(await reader.next()).done) s.warnings.push('複数レコードのうち先頭の分子を使用しました。')
      break
    }
  }
  if (!terminated) throw Error('MOLの終端 M  END が見つかりません。')
  if (/2D/i.test(header) || (!/3D/i.test(header) && !nonzeroZ))
    s.warnings.push('2D図または平面座標です。計算前に3D配座と水素原子を確認してください。')
  s.warnings.push('組成は明示された原子のみです。省略水素、形式電荷、多重度を確認してください。')
  return s
}

export async function parseStructure(file:Blob,name:string,onProgress:Progress=()=>{}):Promise<Structure> {
  const prefix=await file.slice(0,4096).text()
  if(!file.size)throw Error('空のファイルです。')
  const header=prefix.split(/\r?\n/)
  const firstContent=header.map(line=>line.trim()).find(line=>line && !line.startsWith('#')) ?? ''
  let s:Structure
  if(/\.cif$/i.test(name)) s=await cif(file,onProgress)
  else if(/\.(?:mol|sdf|sd)$/i.test(name)) s=await molfile(lines(file,onProgress),name)
  else if(/\.(?:ext)?xyz$/i.test(name)) s=await xyz(lines(file,onProgress))
  else if(/(?:poscar|contcar|\.vasp$)/i.test(name)) s=await poscar(lines(file,onProgress))
  else if(/V(?:2000|3000)\s*$/.test(header[3]??'')) s=await molfile(lines(file,onProgress),name)
  else if(/^data_/i.test(firstContent)) s=await cif(file,onProgress)
  else if(/^\s*\d+\s*$/.test(header[0])) s=await xyz(lines(file,onProgress))
  else if(header[2]?.trim().split(/\s+/).length===3) s=await poscar(lines(file,onProgress))
  else throw Error('XYZ・拡張XYZ・MOL・SDF・CIF・POSCAR形式の構造を選んでください。')
  const composition=Object.entries(s.counts)
  if(!s.pbc.some(Boolean)) {
    // Hill ordering gives stable molecular formulae regardless of the input atom order.
    const rank=(symbol:string)=>s.counts.C ? (symbol==='C' ? 0 : symbol==='H' ? 1 : 2) : 0
    composition.sort(([a],[b])=>rank(a)-rank(b)||a.localeCompare(b,'en'))
  }
  s.formula=composition.map(([k,v])=>k+(Math.abs(v-1)<1e-7?'':Number(v.toFixed(4)))).join('')
  onProgress(1)
  return s
}

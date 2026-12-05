import { estimateElectronic } from './electronic'
import { msg, t } from './language'
import type { Structure } from './parser'
import { inconsistentSpin, lacksDefaultBasis, planeWaveSettings, recommendedCode, type Options, type Recommendation } from './rules'

// Planning envelopes for one converged SCF on the paired CPU allocation.
// These are intentionally broad engineering assumptions, not fitted benchmark data.
interface Tier { limit:number; nodes:number; cores:number; ram:number; seconds:[number,number] }
const molecular: Tier[] = [
  {limit:100,nodes:1,cores:4,ram:16,seconds:[3,90]},
  {limit:400,nodes:1,cores:8,ram:32,seconds:[30,1200]},
  {limit:1000,nodes:1,cores:16,ram:64,seconds:[300,7200]},
  {limit:2500,nodes:1,cores:32,ram:192,seconds:[1200,43200]},
  {limit:6000,nodes:1,cores:64,ram:512,seconds:[7200,172800]},
]
const planeWave: Tier[] = [
  {limit:12,nodes:1,cores:8,ram:32,seconds:[2,45]},
  {limit:50,nodes:1,cores:32,ram:128,seconds:[20,900]},
  {limit:160,nodes:2,cores:64,ram:256,seconds:[120,7200]},
  {limit:500,nodes:4,cores:64,ram:256,seconds:[1200,86400]},
  {limit:1500,nodes:8,cores:64,ram:512,seconds:[3600,259200]},
]
const localized: Tier[] = [
  {limit:3000,nodes:2,cores:64,ram:256,seconds:[900,21600]},
  {limit:10000,nodes:8,cores:64,ram:256,seconds:[1800,43200]},
  {limit:30000,nodes:16,cores:64,ram:512,seconds:[3600,86400]},
  {limit:100000,nodes:64,cores:64,ram:512,seconds:[7200,172800]},
]

function duration(seconds:number) {
  const [unit,divisor] = seconds>=172800 ? [t('日','d'),86400] as const
    : seconds>=3600 ? [t('時間','h'),3600] as const
    : seconds>=60 ? [t('分','min'),60] as const : [t('秒','s'),1] as const
  return Number((seconds/divisor).toPrecision(2))+' '+unit
}

export interface HardwareInput { cores?:number; memoryGiB?:number }

export function runtimeEstimate(s:Structure,o:Options,hardwareInput:HardwareInput={}):Recommendation {
  const code=recommendedCode(s,o)
  const acc=o.priority==='accuracy'
  const title=t('DFT計算時間・想定マシン','DFT wall time and hardware')
  const pilot=t('同じ入力・並列設定で数SCF反復を試し、反復時間とピークメモリを測定してください。構造最適化は最初の数ステップで総時間を更新してください。',
    'Time several SCF iterations on the intended allocation and measure peak RAM. For relaxation, update the projection after the first few geometry steps.')
  const source=code==='OpenMX'?'https://openmx-square.org/openmx_man4.0/s27_2_dc-lno.html'
    : code==='PySCF'?'https://microsoft.github.io/skala/benchmarks/index.html':'https://github.com/aws-samples/hpc-applications/tree/main/apps/QuantumEspresso'
  const unavailable=(reason:string)=>({title,value:t('個別ベンチマークが必要','Pilot benchmark needed'),reason,check:pilot,source})
  const {cores,memoryGiB}=hardwareInput
  if ((cores!==undefined && (!Number.isSafeInteger(cores) || cores<1)) ||
      (memoryGiB!==undefined && (!Number.isFinite(memoryGiB) || memoryGiB<=0))) {
    return {title,value:t('入力値を確認してください','Check hardware inputs'),
      reason:t('コア数は正の整数、メモリは0より大きい数で入力してください。','Enter a positive whole number of cores and a memory capacity greater than zero.'),check:'',source:''}
  }
  if(o.system==='molecule' && inconsistentSpin(s,o)) {
    return {title,value:msg('電荷・多重度を再確認'),reason:msg('指定した電荷と多重度が組成の電子数と整合しません。'),
      check:msg('電子数 N に対し、多重度 M は N − (M − 1) が非負の偶数となる正の整数です。'),source:'https://pyscf.org/user/gto.html'}
  }
  if(s.partial) return unavailable(t('部分占有を具体的なスーパーセルに展開してから、原子数と必要メモリを見積もります。','Resolve partial occupations into an explicit supercell before sizing the run.'))
  let tier:Tier|undefined
  let detail:string
  let cost=1
  if(code==='PySCF') {
    if(Object.keys(s.counts).some(lacksDefaultBasis)) return unavailable(t('全元素の基底とECPを確定してから、同じ構成で試算してください。','Select a basis and ECP for all elements before estimating time.'))
    // Approximate spherical Gaussian orbital count for hardware sizing.
    let orbitals=0
    for(const [symbol,count] of Object.entries(s.counts)) {
      const light=symbol==='H'||symbol==='He'
      const main=['Li','Be','B','C','N','O','F','Ne'].includes(symbol)
      orbitals+=count*(light?(acc?6:5):main?(acc?31:14):(acc?50:28))
    }
    tier=molecular.find(v=>orbitals<=v.limit)
    cost=(acc?3:1)*((o.multiplicity??1)>1?1.5:1)
    detail=t(`約${orbitals}基底関数として見積もり。単一ノードのCPU版PySCF、${acc?'PBE0 / def2-TZVP':'PBE / def2-SVP'}を想定。`,
      `Sizing proxy: about ${orbitals} basis functions, single-node CPU PySCF with ${acc?'PBE0 / def2-TZVP':'PBE / def2-SVP'}.`)
  } else if(code==='Quantum ESPRESSO') {
    const estimate=o.electronic==='unknown'?estimateElectronic(s,o.pbc):undefined
    const {grid,wfc,rho}=planeWaveSettings(s,o,estimate)
    if(!grid || !wfc || !rho || !s.cell) return unavailable(t('推奨カットオフと有効なセル・k点メッシュを確定してから試算してください。','Set validated cutoffs, a valid cell and the k mesh before sizing the run.'))
    const [a,b,c]=s.cell
    const volume=Math.abs(a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))
    // Normalize FFT-grid demand to 20 Å³/atom and 40/320 Ry.
    const gridScale=Math.max(.35,volume/(20*s.atoms))*Math.max((wfc/40)**1.5,(rho/320)**1.5)
    tier=planeWave.find(v=>s.atoms*Math.sqrt(gridScale)<=v.limit)
    const k=grid.reduce((x,y)=>x*y,1)
    cost=Math.max(.5,Math.sqrt(gridScale))*Math.max(1,k/(o.pbc.every(Boolean)?8:2))
    detail=t(`セル ${Math.round(volume)} Å³、カットオフ ${wfc}/${rho} Ry、k点 ${grid.join('×')}。対称性で計算する点数が全${k}点の約1/${o.pbc.every(Boolean)?8:2}（最低1点）になる想定です。`,
      `Cell ${Math.round(volume)} Å³, cutoffs ${wfc}/${rho} Ry, mesh ${grid.join('×')}. Assumes symmetry reduces the full ${k} points by a factor of ${o.pbc.every(Boolean)?8:2}, with at least one point.`)
  } else {
    tier=localized.find(v=>s.atoms<=v.limit)
    cost=acc?2:1
    detail=t('OpenMXのDC-LNOで局所クラスターの大きさを固定する想定です。局在半径や使用するPAOで時間とメモリは大きく変わります。','Assumes fixed-size local clusters in OpenMX DC-LNO. PAOs and local cluster radii strongly affect runtime and memory.')
  }
  if(!tier) return unavailable(t('この規模は標準CPU構成の試算範囲外です。小さい代表モデルを複数サイズで測定し、メモリと並列効率からノード数を決めてください。','This workload exceeds the CPU planning tiers. Benchmark several representative sizes and use memory and parallel efficiency to choose a node count.'))
  let [low,high]=tier.seconds.map(v=>v*cost)
  let scope=t('一点SCF 1回（10〜30電子反復を想定）。','One converged SCF, assuming 10–30 electronic iterations.')
  if(o.task==='optimize') {
    const cell=o.system==='periodic' && o.relaxCell
    low*=cell?20:10; high*=cell?80:40
    scope=cell?t('原子・セル緩和20〜80ステップ。各ステップで力と応力を評価。','20–80 ionic and cell relaxation steps with forces and stress.'):
      t('原子位置の緩和10〜40ステップ。各ステップでSCFと力を評価。','10–40 geometry steps, each with SCF and forces.')
  } else if(o.task==='levels' && code==='Quantum ESPRESSO') {
    low*=1.2; high*=3
    scope=t('SCFと、その後の標準的な対称線経路上のバンド計算を含みます。経路の点数と空バンド数で変わります。','Includes SCF and a subsequent band calculation along a typical symmetry path. Path length and empty bands affect timing.')
  } else if(o.task==='levels' && code==='OpenMX') {
    scope=t('下記はDC-LNOで密度を求める段階のみ。スペクトル用の別計算は代表モデルのサイズを決めてから加算してください。','Density stage only. Add the separate spectral calculation once the representative model is sized.')
  } else if(o.task==='levels') scope=t('SCF 1回と収束後の分子軌道準位の読み出し。','One SCF followed by extraction of molecular orbital energies.')
  const standard=t(`${tier.nodes}ノード × ${tier.cores}物理コア・RAM ${tier.ram} GiB/ノード`,
    `${tier.nodes} ${tier.nodes===1?'node':'nodes'} × ${tier.cores} physical cores, ${tier.ram} GiB RAM/node`)
  let hardware=standard
  let memoryNote=''
  if(cores!==undefined || memoryGiB!==undefined) {
    const referenceCores=tier.cores*tier.nodes
    const referenceMemory=tier.ram*tier.nodes
    const availableCores=cores ?? referenceCores
    const availableMemory=memoryGiB ?? referenceMemory
    // Far outside the reference allocation, the parallel-efficiency model is untested.
    if(availableCores>8*referenceCores) {
      return {title,value:t('コア数の試算範囲外','Core count outside estimate range'),
        reason:t(`指定${availableCores}物理コア、RAM ${availableMemory} GiB。標準構成（${standard}）の8倍を超える並列数では時間の外挿を保留します。`,
          `Requested: ${availableCores} physical cores, ${availableMemory} GiB RAM. Above eight times the reference allocation (${standard}), this model withholds the time projection.`),
        check:pilot,source}
    }
    const scale=0.2+0.8*referenceCores/availableCores
    low*=scale
    high*=scale
    hardware=t(`合計${availableCores}物理コア・RAM ${availableMemory} GiB`,`${availableCores} physical cores, ${availableMemory} GiB RAM total`)
    detail+=' '+t(`比較用の標準構成: ${standard}。同等CPUを仮定し、標準時間の20%を固定、80%をコア数に反比例させた概算です。メモリ容量による速度向上は仮定していません。`,
      `Reference allocation: ${standard}. Assuming comparable CPUs, 20% of reference time is fixed and 80% scales inversely with total cores. Extra RAM alone does not reduce the projected time.`)
    if(availableMemory<referenceMemory) {
      memoryNote=t('メモリ要確認 · ','Check RAM · ')
      detail+=' '+t(`指定RAMは標準割当の合計${referenceMemory} GiBを下回ります。時間はメモリ内に収まる場合の値です。試行計算でピーク使用量を確認してください。`,
        `Available RAM is below the reference allocation of ${referenceMemory} GiB. This time assumes the job fits in memory; check peak usage in a pilot run.`)
    }
  }
  const stage=o.task==='levels' && code==='OpenMX'?t('密度計算のみ · ','Density stage only · '):''
  return {title,value:memoryNote+stage+duration(low)+' – '+duration(high)+' · '+hardware,
    reason:t(`${s.atoms.toLocaleString('ja-JP')}原子、GPUなしのCPU計算機での概算経過時間（待ち行列を除く）。`,
      `Planning range for ${s.atoms.toLocaleString('en-US')} atoms on CPU only, excluding queue time. `)+scope+' '+detail+' '+
      t('時間帯とメモリ割当はアプリの仮定です。リンク先は計測条件の参考例です。','Time ranges and RAM allocations are app assumptions. The link provides a benchmark for context.'),
    check:pilot,source}
}

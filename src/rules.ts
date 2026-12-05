import { msg } from './language'
import type { Structure } from './parser'
import efficiency from './data/efficiency.json'
import precision from './data/precision.json'

export interface Options {
  system: 'molecule' | 'periodic'
  priority: 'speed' | 'accuracy'
  task: 'energy' | 'levels' | 'optimize'
  electronic: 'unknown' | 'metal' | 'insulator'
  pbc: boolean[]
  charge: number | null
  multiplicity: number | null
  relaxCell: boolean
}

export interface Recommendation {
  title: string
  value: string
  reason: string
  check: string
  source: string
}

const qe = 'https://www.quantum-espresso.org/Doc/INPUT_PW.html'
const sssp = 'https://archive.materialscloud.org/records/rcyfm-68h65'
const dft = 'https://pyscf.org/user/dft.html'
const gto = 'https://pyscf.org/user/gto.html'
const elements = 'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' ')
const atomicNumber = (symbol: string) => elements.indexOf(symbol) + 1
const entry = (title: string, value: string, reason: string, check: string, source: string): Recommendation => ({ title, value, reason, check, source })

function spinSetting(structure: Structure, { charge, multiplicity }: Options) {
  const electrons = Object.entries(structure.counts).reduce((n, [symbol, count]) => n + atomicNumber(symbol) * count, 0) - (charge ?? 0)
  const knownComposition = Object.keys(structure.counts).every(s => atomicNumber(s) > 0) && !structure.partial
  if (!knownComposition || charge === null || multiplicity === null) {
    return entry(msg('電荷とスピン'), msg('電荷・多重度を確認'), msg('分子の組成だけでは電荷や開殻状態を一意に決められません。'), msg('化学種の電荷と基底状態の多重度を文献で確認し、条件に入力してください。'), gto)
  }
  const spin = multiplicity - 1
  if (!Number.isInteger(charge) || !Number.isInteger(spin) || spin < 0 || electrons < 1 || spin > electrons || (electrons - spin) % 2 !== 0) {
    return entry(msg('電荷とスピン'), msg('電荷・多重度を再確認'), msg('指定した電荷と多重度が組成の電子数と整合しません。'), msg('電子数 N に対し、多重度 M は N − (M − 1) が非負の偶数となる正の整数です。'), gto)
  }
  return entry(msg('電荷とスピン'), (spin === 0 ? msg('RKS（閉殻の候補）') : msg('UKS（開殻）')) + ' · spin = ' + spin, msg('指定した多重度から PySCF の mol.spin = 2S = 多重度 − 1 を設定します。'), spin === 0 ? msg('開殻一重項が疑われる系では、軌道の安定性と別の初期スピン配置も比較してください。') : msg('初期スピン配置を変え、収束したエネルギーと ⟨S²⟩ を比較してください。'), gto)
}

function molecule(s: Structure, o: Options): Recommendation[] {
  const acc = o.priority === 'accuracy'
  const symbols = Object.keys(s.counts)
  const unsupported = symbols.filter(s => {
    const z = atomicNumber(s)
    return z === 0 || (z >= 58 && z <= 71) || z > 86
  })
  const basis = acc ? 'def2-TZVP' : 'def2-SVP'
  const rows = [
    entry(msg('計算ソフト・基底関数'), unsupported.length ? msg('PySCF · 元素別の基底を確認') : 'PySCF · ' + basis,
      unsupported.length ? unsupported.join(msg('・')) + msg(' は標準の自動割当の対象外です。') : msg('孤立分子の原子軌道をガウス型基底で展開します。') + (acc ? msg('三重ゼータ基底を精度重視の出発点にします。') : msg('分極関数を含む二重ゼータ基底で計算量を抑えます。')),
      unsupported.length ? msg('Basis Set Exchange と PySCF の基底表で全元素の軌道基底・対応するECPを照合してください。') : msg('同一の構造・汎関数で ') + (acc ? 'def2-QZVP' : 'def2-TZVP') + msg(' と比較し、対象の相対エネルギーや結合長の変化を確認してください。'), gto),
    entry(msg('交換相関汎関数'), acc ? 'PBE0' : 'PBE', acc ? msg('厳密交換を含むハイブリッド汎関数を比較の出発点にします。') : msg('半局所GGAを用いて厳密交換の計算量を省きます。'), msg('配座や分子間相互作用が目的なら、同じ系で検証された分散補正も比較してください。'), dft),
    spinSetting(s, o),
  ]
  const ecp = symbols.filter(e => atomicNumber(e) >= 37 && !unsupported.includes(e))
  if (ecp.length) rows.push(entry(msg('有効内殻ポテンシャル'), ecp.join(msg('・')) + ' · def2-ECP', msg('これらの重元素ではdef2基底に対応する内殻ポテンシャルを組み合わせます。'), msg('PySCF の mol.ecp に該当元素を明示し、有効価電子数を照合してください。'), gto))
  if (o.charge !== null && o.charge < 0) rows.push(entry(msg('陰イオンの基底'), msg('拡散関数を追加'), msg('空間に広がった余剰電子には緩い指数の関数が効きます。'), msg('構成元素に対応した拡散関数付き基底と比較し、電子束縛と線形従属性を確認してください。'), gto))
  if (o.task === 'optimize') rows.push(entry(msg('構造最適化'), msg('解析的勾配 · geomeTRIC'), msg('各ステップで電子状態を収束させ、PySCF の核勾配から原子位置を更新します。'), msg('最大勾配と変位が閾値以下であることを確認し、極小構造の判定には振動数も確認してください。'), 'https://pyscf.org/user/geomopt.html'))
  else if (o.task === 'levels') rows.push(entry(msg('分子軌道準位'), msg('SCF → 占有数と軌道エネルギー'), msg('収束後に mo_occ と mo_energy を読み、開殻系ではスピン別に比較します。'), msg('光学ギャップには励起状態計算、垂直イオン化エネルギーには同一構造での電荷状態間の全エネルギー差も比較してください。'), dft))
  else rows.push(entry(msg('一点エネルギー'), msg('固定構造のSCF'), msg('指定座標で電子密度と全エネルギーを収束させます。'), msg('SCF閾値と数値積分格子を順に厳しくし、比較したいエネルギー差の変動を確認してください。'), dft))
  return rows
}

type Potential = (typeof efficiency)['H']
function pseudoType(p: Potential) {
  if (/paw/i.test(p.pseudopotential) || /\.paw\./i.test(p.filename)) return 'PAW'
  if (/US|GBRV|THEOS/.test(p.pseudopotential)) return 'USPP'
  if (/SG15|Dojo/.test(p.pseudopotential)) return 'NC'
  return msg('UPFヘッダーを確認')
}

function cross(a: number[], b: number[]): number[] {
  return [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]]
}

function mesh(cell: number[][] | null, axes: boolean[], spacing: number) {
  if (!cell || cell.length !== 3 || cell.some(v => v.length !== 3 || !v.every(Number.isFinite))) return null
  const reciprocal = cell.map((_, i) => cross(cell[(i+1)%3], cell[(i+2)%3]))
  const volume = Math.abs(cell[0].reduce((sum, a, i) => sum + a * reciprocal[0][i], 0))
  if (volume < 1e-10) return null
  return reciprocal.map((v, i) => axes[i] ? Math.max(1, Math.ceil(2*Math.PI*Math.hypot(...v)/(volume*spacing))) : 1)
}

function periodic(s: Structure, o: Options): Recommendation[] {
  const acc = o.priority === 'accuracy'
  const table: Record<string, Potential> = acc ? precision : efficiency
  const family = 'SSSP 1.3.0 PBE ' + (acc ? 'Precision' : 'Efficiency')
  const symbols = Object.keys(s.counts)
  const missing = symbols.filter(e => !Object.hasOwn(table, e))
  const potentials = symbols.filter(e => Object.hasOwn(table, e)).map(e => table[e])
  const complete = !missing.length && potentials.length > 0
  const rows = [
    entry(msg('計算ソフト・基底関数'), msg('Quantum ESPRESSO · 平面波'), msg('周期境界条件のもとで pw.x を使用します。平面波基底の大きさはエネルギーカットオフで制御します。'), msg('非周期方向を含むセルでは真空厚も変え、周期像の影響を確認してください。'), qe),
    entry(msg('交換相関汎関数'), 'PBE', msg('SSSPのPBE擬ポテンシャルが生成された交換相関汎関数とそろえます。'), msg('ギャップの定量評価では実験値やハイブリッド汎関数による計算も照合してください。'), qe),
    entry(msg('擬ポテンシャル'), family, potentials.map(p => pseudoType(p) + ' · ' + p.filename).concat(missing.map(e => e + msg(' · 収録なし'))).join('\n') || msg('元素情報を確認してください。'),
      msg('UPFの元素・汎関数・価電子構成を配布表と照合してください。表の出典は Prandini ほか、Materials Cloud（CC BY 4.0）です。'), sssp),
    entry(msg('平面波カットオフ'), complete ? 'ecutwfc = ' + Math.max(...potentials.map(p => p.cutoff_wfc)) + ' Ry / ecutrho = ' + Math.max(...potentials.map(p => p.cutoff_rho)) + ' Ry' : msg('全元素の推奨値を確認'),
      complete ? msg('構成元素のSSSP推奨値から、波動関数と電荷密度それぞれの最大値を採用しました。') : msg('表にない元素の擬ポテンシャルを選び、推奨値をそろえてください。'),
      msg('k点を固定し、両カットオフを上げたときのエネルギー差・力・応力を用途に応じて確認してください。'), sssp),
  ]
  const spacing = o.electronic === 'insulator' ? (acc ? 0.15 : 0.25) : (acc ? 0.12 : 0.18)
  const grid = mesh(s.cell, o.pbc, spacing)
  rows.push(entry(msg('SCFのk点'), grid ? grid.join(' × ') + msg(' · Γ中心') : msg('格子ベクトルを確認'), grid ? msg('目標間隔 ') + spacing + msg(' Å⁻¹ を目安に、各逆格子ベクトル長を間隔で割って切り上げました。非周期方向は1点です。') : msg('逆格子を得るために、独立な3本の格子ベクトルが必要です。'), msg('QEの自動メッシュではシフトを 0 0 0 に指定し、周期方向を一段密にして目的量を比較してください。'), qe))
  if (o.electronic === 'insulator') rows.push(entry(msg('電子占有'), "occupations = 'fixed'", msg('ギャップを持つ系として、整数占有でSCFを始めます。'), msg('バンド端がフェルミ準位を横切る場合は電子的性質を再評価してください。'), qe))
  else rows.push(entry(msg('電子占有'), o.electronic === 'metal' ? 'cold smearing · 0.01 Ry' : msg('予備SCF · cold smearing 0.01 Ry'), o.electronic === 'metal' ? msg('金属のフェルミ面近傍を滑らかにするため、occupations=smearing、smearing=mv を使います。') : msg('電子的性質が不明のため、幅 degauss を持つ予備計算から始めます。'), msg('k点を密にし、degauss を半減してエネルギーと力を比較してください。電子的性質はバンド交差とDOSの両方で確認します。'), qe))
  if (o.task === 'levels') rows.push(entry(msg('バンド分散'), 'scf → bands → bands.x', msg('均一メッシュで収束した密度を使い、次に対称線に沿って固有値を求めます。'), msg('結晶相と逆格子の座標規約に合う対称線経路を文献と照合し、空バンド数 nbnd を増やして必要なエネルギー範囲を含めてください。'), 'https://www.quantum-espresso.org/Doc/pw_user_guide/node10.html'))
  else if (o.task === 'optimize') rows.push(entry(msg('構造最適化'), o.relaxCell ? msg('vc-relax · 原子位置とセル') : msg('relax · 原子位置'), o.relaxCell ? msg('セル形状と体積を含めて最適化するため、力と応力を評価します。') : msg('格子を固定し、力に沿って原子位置を更新します。'), o.relaxCell && o.pbc.some(v => !v) ? msg('cell_dofree で物理的に緩和する方向を指定し、真空厚を固定してください。') : msg('最大力と全エネルギー差を確認し、セル緩和ではカットオフに対する残留応力も確認してください。'), qe))
  else rows.push(entry(msg('一点エネルギー'), "calculation = 'scf'", msg('固定した原子位置と格子で全エネルギーを求めます。'), msg('比較する構造間で擬ポテンシャル、カットオフ、k点密度をそろえてください。'), qe))
  const z = symbols.map(atomicNumber)
  if (z.some(n => (n >= 21 && n <= 30) || (n >= 39 && n <= 48) || (n >= 57 && n <= 80) || (n >= 89 && n <= 112))) rows.push(entry(msg('磁性・局在電子'), msg('初期磁化と相の文献を照合'), msg('d・f元素を含む系では、同じ組成でも磁気秩序や局在化によって電子状態が変わります。'), msg('非磁性・強磁性・反強磁性の候補を比較します。DFT+Uを検討する場合は同じ酸化状態・投影法でのU値と根拠を確認してください。'), qe))
  if (z.some(n => n >= 49)) rows.push(entry(msg('相対論効果'), msg('SOCの必要性を確認'), msg('重元素のバンド端ではスピン軌道相互作用が効く場合があります。'), msg('同じ相の文献を確認し、SOCを扱う場合は対応する完全相対論的UPFと noncolin・lspinorb を用いて比較してください。'), qe))
  return rows
}

export function recommend(structure: Structure, options: Options): Recommendation[] {
  const rows = options.system === 'periodic' ? periodic(structure, options) : molecule(structure, options)
  if (structure.partial) rows.unshift(entry(msg('部分占有'), msg('占有配置のモデル化が必要'), msg('各サイトを明示的な原子または空孔として定義してから計算条件を確定します。'), msg('実験占有率を再現する秩序構造・スーパーセルを作成し、複数配置の結果を比較してください。'), qe))
  return rows
}

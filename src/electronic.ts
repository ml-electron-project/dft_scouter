import model from './data/metallicity.json'
import { t } from './language'
import type { Structure } from './parser'

type Character = 'metal' | 'insulator' | 'unknown'
export interface Estimate {
  character: Character
  reason: string
  source: string
  reference?: boolean
}

const benchmark = 'https://www.nature.com/articles/s41524-020-00406-3'
const coefficients: Record<string, number[]> = model.elements
const alkali = new Set(['Li','Na','K','Rb','Cs'])
const halogen = new Set(['F','Cl','Br','I'])

export function estimateElectronic(s: Structure, axes: boolean[]): Estimate {
  function abstain(reason: string): Estimate {
    return {character:'unknown', reason, source:benchmark}
  }
  if (!s.cell || !axes.every(Boolean) || s.slab || s.partial) {
    return abstain(t('バルク結晶の組成を対象とする推定です。表面状態、部分占有や低次元構造には適用できません。',
      'This estimator targets bulk crystals. Surface states, partial occupancy and low-dimensional structures fall outside its scope.'))
  }
  if (s.reference) return {
    character: s.reference==='Si' ? 'insulator' : 'metal', reference:true,
    reason: s.reference==='Si' ? t('格子と原子配置がダイヤモンド構造のSiに一致します。','The lattice and atomic positions match diamond-cubic Si.')
      : t('格子と原子配置が面心立方のAlに一致します。','The lattice and atomic positions match face-centered cubic Al.'),
    source: 'https://materialsproject.org/materials/'+(s.reference==='Si'?'mp-149':'mp-134')
  }
  const species = Object.entries(s.counts)
  if (species.length===2 && species.some(([e])=>alkali.has(e)) && species.some(([e])=>halogen.has(e))
      && species[0][1]===species[1][1]) {
    return {character:'insulator', reason:t('1:1のアルカリハライド組成です。常圧の典型的な結晶相ではバンドギャップを持ちます。',
      'The 1:1 alkali-halide composition suggests a gapped crystal in its usual ambient-pressure phase.'), source:'https://doi.org/10.1103/PhysRevB.1.3472'}
  }
  if (species.length<2 || species.some(([e])=>!Object.hasOwn(coefficients,e)) || ('C' in s.counts && 'H' in s.counts)) {
    return abstain(t('参照構造との一致がない単体、学習例の少ない元素、有機結晶の可能性があるC–H系は判定を保留します。',
      'Unmatched elemental structures, sparsely represented elements and potentially organic C–H compounds are outside the model scope.'))
  }
  const total = species.reduce((sum,[,n])=>sum+n,0)
  let sum = model.intercept
  for (const [e,n] of species) {
    const [presence,fraction] = coefficients[e]
    sum += presence + fraction*n/total
  }
  const score = 1/(1+Math.exp(-sum))
  const character = score>=model.upper ? 'metal' : score<=model.lower ? 'insulator' : 'unknown'
  return {character, source:benchmark, reason:t(
    `Matbenchの実験分類で学習したロジスティック回帰に元素の種類と原子比を入力しました。金属側のスコアは ${score.toFixed(3)}。0.15以下を非金属候補、0.85以上を金属候補とし、中間は保留します。スコアはバンドギャップや実測確率を表しません。`,
    `A logistic model trained on experimental Matbench labels uses element identities and atomic fractions. Metal score: ${score.toFixed(3)}. Scores ≤ 0.15 suggest a nonmetal and scores ≥ 0.85 suggest a metal. Intermediate scores are inconclusive. The score is neither a band gap nor a calibrated probability.`)}
}

import { msg, t, setLanguage, type Language } from './language'
import '@fontsource-variable/space-grotesk/index.css'
import type { Structure } from './parser'
import { recommend, recommendedCode } from './rules'
import { notices } from './notices'
import { runtimeEstimate } from './runtime'
import { samples } from './samples'

type Options = Parameters<typeof recommend>[1]
function get<T extends HTMLElement>(id: string) { return document.getElementById(id) as T }
const fileInput = get<HTMLInputElement>('file')
const drop = get('drop')
const analysis = get('analysis')
const controls = get('controls')
const results = get('results')
const status = get('status')
const progress = get<HTMLProgressElement>('progress')
const copy = get<HTMLButtonElement>('copy')
const copyLabel = () => msg('Markdownをコピー')
let statusMessage = ''
let worker: Worker | undefined
let structure: Structure
let options: Options
let fileName = ''
let report = ''
let electronicEdited = false
let copyTimeout: ReturnType<typeof setTimeout>

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}
function stop(message: string) {
  worker?.terminate()
  worker = undefined
  get('work').hidden = false
  statusMessage = message
  status.textContent = msg(message)
  progress.hidden = true
  get('cancel').hidden = true
}
function read(file: File) {
  stop('構造を読み込んでいます…')
  analysis.hidden = true
  fileName = file.name
  progress.max = 1
  progress.value = 0
  progress.hidden = false
  get('cancel').hidden = false
  const job = new Worker(new URL('./worker.ts', import.meta.url), {type:'module'})
  worker = job
  job.onerror = () => { if (worker === job) stop('解析を続けられませんでした。ファイルの形式とサイズを確認してください。') }
  job.onmessage = ({data}) => {
    if (worker !== job) return
    if (data.type === 'progress') { progress.value = data.fraction; return }
    if (data.type === 'error') { stop(data.message); return }
    structure = data.structure
    electronicEdited = false
    const periodic = structure.cell !== null && structure.pbc.some(Boolean)
    options = {
      system: periodic ? 'periodic' : 'molecule', priority: 'speed', task: 'energy',
      electronic: structure.reference === 'Si' ? 'insulator' : structure.reference === 'Al' ? 'metal' : 'unknown',
      pbc: structure.pbc.map((value,i)=>value && i!==structure.slab?.axis), charge: null, multiplicity: null, relaxCell: false
    }
    stop('読み込みが完了しました。')
    renderSummary()
    renderControls()
    renderResults()
    analysis.hidden = false
    analysis.scrollIntoView({block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'})
  }
  job.postMessage({file})
}

function slabEvidence() {
  if (structure.slab) {
    const axis='abc'[structure.slab.axis]
    const gap=structure.slab.gap
    return gap===undefined ? t(`2方向の周期境界を指定した薄膜モデル。面外方向: ${axis}`,`Two periodic directions specified. Out-of-plane direction: ${axis}`)
      : t(`スラブ候補 · 逆格子${axis}軸に沿った原子間の空白は約${gap.toFixed(1)} Å。8 Å以上かつ軸方向のセル厚の35%以上の空白が1方向にある場合の推定です。層状バルクの場合は周期方向を修正してください。`,`Possible slab · empty gap along the ${axis} reciprocal direction ≈ ${gap.toFixed(1)} Å. One direction has a gap of at least 8 Å spanning at least 35% of the cell height. Restore periodicity below for a layered bulk crystal.`)
  }
  return ''
}

function renderSummary() {
  const root = get('summary')
  const cell = structure.cell?.map(row => Math.hypot(...row).toFixed(3)).join(' × ')
  root.replaceChildren(el('strong', structure.formula), el('p', fileName),
    el('p', `${msg(structure.format)} · ${structure.atoms.toLocaleString(document.documentElement.lang)} ${structure.partial ? t('サイト','sites') : t('原子', 'atoms')}`))
  if (structure.asymmetricSites !== undefined) root.append(el('p', t(`非対称単位 ${structure.asymmetricSites} サイト · 展開後 ${structure.atoms} サイト`, `Asymmetric sites: ${structure.asymmetricSites} · Expanded sites: ${structure.atoms}`)))
  if (cell) root.append(el('p', `${t("格子長","Lattice lengths")}  ${cell} Å`))
  if (structure.reference) root.append(el('p', `${t("参照構造と一致","Reference match")} · ${structure.reference === 'Si' ? msg('Si ダイヤモンド構造') : msg('Al 面心立方構造')}`))
  if (structure.slab) root.append(el('p', slabEvidence()))
  for (const warning of structure.warnings) root.append(el('p', msg(warning), 'notice'))
}

function choice<T extends string>(legend: string, current:T, items: readonly (readonly [T,string])[], set:(v:T)=>void) {
  const field = el('fieldset')
  field.append(el('legend', msg(legend)))
  const group = el('div', undefined, 'choices')
  for (const [v,label] of items) {
    const node = el('label')
    const input = el('input')
    input.type = 'radio'
    input.name = legend
    input.checked = current === v
    input.value = v
    input.onchange = () => { set(v); renderResults() }
    node.append(input, el('span',msg(label)))
    group.append(node)
  }
  field.append(group)
  return field
}
function numeric(label:string, key:'charge'|'multiplicity') {
  const field = el('label',undefined,'field')
  const input = el('input')
  input.type='number'
  input.step='1'
  if (key === 'multiplicity') input.min='1'
  input.placeholder=msg('未指定')
  input.value=options[key]?.toString() ?? ''
  input.oninput=()=>{ options[key] = input.validity.valid && input.value.length ? input.valueAsNumber : null; renderResults() }
  field.append(el('span',msg(label)),input)
  return field
}
function renderControls() {
  controls.replaceChildren()
  function refresh(name:string,value:string) {
    renderControls()
    for (const radio of controls.querySelectorAll<HTMLInputElement>('input[type=radio]')) {
      if (radio.name === name && radio.value === value) radio.focus({preventScroll:true})
    }
  }
  if (structure.cell) controls.append(choice('系の種類',options.system,[['molecule','孤立分子'],['periodic','周期系']],v=>{
    options.system=v
    if (v==='periodic' && !options.pbc.some(Boolean)) options.pbc=[true,true,true]
    refresh('系の種類',v)
  }))
  controls.append(choice('計算の用途',options.task,[['energy','一点エネルギー'],['optimize','構造最適化'],['levels',options.system==='periodic'?'バンド':'分子軌道準位']],v=>{
    options.task=v; refresh('計算の用途',v)
  }), choice('優先するもの',options.priority,[['speed','速度重視'],['accuracy','精度重視']],v=>{ options.priority=v }))
  if (options.system==='molecule') {
    controls.append(numeric('全電荷','charge'), numeric('スピン多重度','multiplicity'))
    return
  }
  controls.append(choice('電子的性質',options.electronic,[['unknown','不明'],['metal','金属'],['insulator','半導体・絶縁体']],v=>{ options.electronic=v; electronicEdited=true }))
  const axes = el('fieldset')
  axes.append(el('legend',msg('周期方向')))
  const group = el('div',undefined,'choices')
  for (const [i,axis] of ['a','b','c'].entries()) {
    const label=el('label'), input=el('input')
    input.type='checkbox'
    input.checked=options.pbc[i]
    input.onchange=()=>{
      options.pbc[i]=input.checked
      if (!options.pbc.some(Boolean)) {options.system='molecule'; renderControls()}
      renderResults()
    }
    label.append(input,el('span',axis)); group.append(label)
  }
  axes.append(group); controls.append(axes)
  if (options.task==='optimize') controls.append(choice('緩和する対象',options.relaxCell?'cell':'atoms',[['atoms','原子位置'],['cell','原子位置＋セル']],v=>{options.relaxCell=v==='cell'}))
}

const coreInput=get<HTMLInputElement>('hardware-cores')
const memoryInput=get<HTMLInputElement>('hardware-memory')

function hardwareValue(input: HTMLInputElement) {
  const value = input.value==='' && !input.validity.badInput ? undefined : input.valueAsNumber
  const invalid = value!==undefined && (!Number.isFinite(value) || value<=0 || !input.validity.valid ||
    (input===coreInput && !Number.isSafeInteger(value)))
  input.setAttribute('aria-invalid',String(invalid))
  return invalid ? NaN : value
}

for (const input of [coreInput,memoryInput]) input.oninput=()=>{ if(structure) renderResults() }

function renderResults() {
  const entries=[runtimeEstimate(structure,options,{cores:hardwareValue(coreInput),memoryGiB:hardwareValue(memoryInput)}), ...recommend(structure,options)]
  results.replaceChildren()
  const method = recommendedCode(structure,options)
  const taskName = {energy:'一点エネルギー',optimize:'構造最適化',levels:options.system==='molecule'?'分子軌道準位':'バンド'}[options.task]
  const conditions = [method,msg(taskName),msg(options.priority==='speed'?'速度重視':'精度重視')]
  if(options.system==='periodic') conditions.push(msg(({unknown:t('不明（軽量推定）','Unknown (quick estimate)'),metal:'金属',insulator:'半導体・絶縁体'})[options.electronic]),
    msg('周期方向 ')+['a','b','c'].filter((_,i)=>options.pbc[i]).join(msg('・')))
  if(options.system==='periodic' && options.electronic!=='unknown') conditions.push(msg(electronicEdited ? '電子的性質は利用者が指定' : structure.reference ? '電子的性質は参照結晶から推定' : '電子的性質は未判定'))
  if(options.system==='molecule') conditions.push(`${msg('全電荷')} ${options.charge ?? msg('未指定')} · ${msg('スピン多重度')} ${options.multiplicity ?? msg('未指定')}`)
  const paragraphs=[`# DFT scountor · ${structure.formula}`, `${t("入力","Input")}: ${fileName} (${msg(structure.format)}, ${structure.atoms} ${structure.partial ? t('サイト','sites') : t('原子', 'atoms')})`,conditions.join(' / '),...structure.warnings.map(msg)]
  if (structure.slab) paragraphs.push(slabEvidence())
  results.append(el('p',conditions.join(' · '),'condition-summary'))
  for (const entry of entries) {
    const details=el('details',undefined,'result-row')
    const head=el('summary')
    head.append(el('span',entry.title,'result-name'),el('strong',entry.value))
    const body=el('div',undefined,'explanation')
    body.append(el('p',entry.reason))
    if (entry.check) body.append(el('p',msg('確認方法 · ')+entry.check))
    if (/^https:\/\//.test(entry.source)) {
      const link=el('a',msg('公式資料 ↗'))
      link.href=entry.source; link.target='_blank'; link.rel='noreferrer'; body.append(link)
    }
    details.append(head,body); results.append(details)
    paragraphs.push([`## ${entry.title}\n${entry.value}`,entry.reason,entry.check && msg('確認方法 · ')+entry.check,entry.source].filter(Boolean).join('\n\n'))
  }
  paragraphs.push(msg('## ご利用にあたって'), notices.map(line => '- ' + msg(line)).join('\n'))
  report=paragraphs.join('\n\n')
  clearTimeout(copyTimeout)
  copy.textContent=copyLabel()
}
copy.onclick=async()=>{
  try {
    await navigator.clipboard.writeText(report)
    copy.textContent=msg('コピーしました')
    clearTimeout(copyTimeout)
    copyTimeout=setTimeout(()=>{copy.textContent=copyLabel()},2200)
  } catch {
    const dialog=el('dialog'), area=el('textarea'), close=el('button',msg('閉じる'))
    area.value=report; area.readOnly=true; area.setAttribute('aria-label',msg('Markdownレポート'))
    dialog.append(el('p',msg('全文を選択してコピーしてください。')),area,close)
    document.body.append(dialog); dialog.onclose=()=>dialog.remove()
    close.onclick=()=>dialog.close(); dialog.showModal(); area.select()
  }
}
fileInput.onchange=()=>{const f=fileInput.files?.[0]; if(f) read(f); fileInput.value=''}
for (const name of ['dragenter','dragover']) drop.addEventListener(name,e=>{e.preventDefault(); drop.classList.add('dragging')})
drop.addEventListener('dragleave',()=>drop.classList.remove('dragging'))
drop.addEventListener('drop',e=>{
  e.preventDefault(); drop.classList.remove('dragging')
  const f=e.dataTransfer?.files[0]; if(f) read(f)
})
get('cancel').onclick=()=>stop('読み込みを中断しました。別のファイルを選べます。')
for(const button of document.querySelectorAll<HTMLElement>('[data-sample]')) button.onclick=()=>{
  const sample=samples[button.dataset.sample as keyof typeof samples]
  read(new File([sample.content], sample.name))
}

const staticText = [...document.querySelectorAll<HTMLElement>('[data-en]')].map(node => ({node, ja:node.textContent ?? '', en:node.dataset.en!}))
const staticLabels = [...document.querySelectorAll<HTMLElement>('[data-en-label]')].map(node => ({node, ja:node.getAttribute('aria-label')!, en:node.dataset.enLabel!}))
const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-language]')]

function applyLanguage(language: Language) {
  setLanguage(language)
  document.documentElement.lang = language
  for (const item of staticText) item.node.textContent = item[language]
  for (const item of staticLabels) item.node.setAttribute('aria-label', item[language])
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.language === language))
  status.textContent = msg(statusMessage)
  get('notice-list').replaceChildren(...notices.map(line => el('li', msg(line))))
  if (!analysis.hidden && structure) {
    const expanded = [...results.querySelectorAll('details')].map(row => row.open)
    renderSummary()
    renderControls()
    renderResults()
    results.querySelectorAll('details').forEach((row,i) => { row.open = expanded[i] })
  }
}

for (const button of buttons) button.onclick = () => {
  const language = button.dataset.language === 'en' ? 'en' : 'ja'
  applyLanguage(language)
  try { localStorage.setItem('dft-language', language) } catch { /* Storage is optional. */ }
}
let initialLanguage: Language = 'ja'
try { if (localStorage.getItem('dft-language') === 'en') initialLanguage = 'en' } catch { /* Use the default. */ }
applyLanguage(initialLanguage)

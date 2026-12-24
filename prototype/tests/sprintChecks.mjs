// Deterministic fixtures for Node and both simulator WebViews. No storage, network or host bridge.
import { importReview, mergeImport } from '../src/syncReview'
import { reviewSecret, resolveSecret } from '../src/vaultSync'
import { fresh, reconcile, completionConflict } from '../src/replica'
import { buildSavedPlan, applyPlanCompletion, completionRecordId, getCompletionCandidates,
  snoozeTime, getTodaySections } from '../src/planRules'
import { nextDue, add } from '../src/model'
import { notificationSchedule, destination } from '../src/reminderTargets'
import { planTime, reviewSelection } from '../src/offlineRules'
import { digestRows } from '../src/reviewRules'
import { factView } from '../src/factView'
import { transferSummary } from '../src/composerLogic'
import { evidenceFor } from '../src/insights'
import { suggestion, prompt } from '../src/provider'

export async function sprintChecks() {
  const passed = []
  const check = (label, condition) => {
    if (!condition) throw Error(label)
    passed.push(label)
  }
  const record = (id, text) => ({
    id, text, date: '2026-02-20', time: '10:00', object: '净水器', action: '换芯', tags: [id],
  })
  const row = (kind, value, version = 1) => ({ kind, id: value.id, value, deleted: false, version })
  const decisions = items => Object.fromEntries(items.map(r => [r.key, 'merge']))
  const common = '今天给厨房净水器更换滤芯'
  const local = ['甲','乙'].map(x => row('entry',record(x, common + x), 0))
  const target = [row('entry',record('原',common))]
  const reviews = importReview(local, target)
  const merged = mergeImport(local, target, reviews, decisions(reviews))
  check('ordinary merge', merged.length === 1 && ['甲','乙'].every(x =>
    merged[0].value.text.includes(x) && merged[0].value.tags.includes(x)))
  const book = text => ({ data: { entries: [{ ...record('s',text), private: true }], chains: [], plans: [] }, omitted: [] })
  const secret = reviewSecret(book('原始'), book('甲版'), book('乙版'))
  const joined = resolveSecret(secret, decisions(secret.reviews)).data.entries
  check('private merge', joined.length === 1 && joined[0].private && ['甲版','乙版'].every(x => joined[0].text.includes(x)))

  const p = { id: 'p', title: '换芯', action: '换芯', object: '净水器', mode: '固定', anchor: '2026-01-31',
    due: '2026-02-28', clock: '09:00', advance: 0, unit: '个月', n: 1, completed: [] }
  const moved = buildSavedPlan({ ...p, existing: p, scope: 'current', due: '2026-02-20' })
  const complete = (plan, day, id) => applyPlanCompletion({ entries: [], chains: [], plans: [plan] }, plan, day, '', id)
  check('month 03-31', complete(moved,moved.due,'c').plan.due === '2026-03-31' && nextDue(moved,moved.due) === '2026-03-31')
  const stable = await reconcile([], [row('plan',p)], fresh(), 'test')
  const id = await completionRecordId(p.id,p.due)
  const a = complete(p,'2026-02-27',id), b = complete(p,'2026-02-28',id)
  const result = await reconcile([row('plan',a.plan,0), row('entry',a.entry,0)], [row('plan',b.plan,2), row('entry',b.entry)], stable.meta,'test')
  check('period conflict', result.meta.conflicts.some(r => !!completionConflict(result.meta,a.data,r)))

  const now = new Date('2026-02-28T08:30:00+08:00')
  const pref = { timeZone: 'Asia/Tokyo', due: true, memory: true, month: true, year: true, omitted: [], delivery: p.clock }
  const snooze = snoozeTime('hour', now, pref.timeZone)
  check('snooze 60 min', planTime(p,p.clock,pref.timeZone) < +now &&
    planTime({ ...p, snooze }, p.clock, pref.timeZone) - now === 3600000)
  const plans = Array.from({length: 49}, (_,i) => ({ ...p, id: 'p'+(1+i), due: add(p.due,i+1) }))
  const state = { data: { entries: [], chains: [], plans }, pref }
  const { items, waiting } = await notificationSchedule(state,now)
  check('48 + 1 standby', items.length === 48 && waiting.length === 1 &&
    (await destination(state,waiting[0].id))?.id === 'p49')
  check('stale target', !(await destination({...state, pref:{ ...pref, due:false }},items[0].id)))

  const eligible = e => digestRows([e],'2026-02','2026-03-01',[],false).some(x => x.selected) ||
    reviewSelection([e],pref,'2026-03-01').periods.length || getCompletionCandidates(p,[e],e.date).length ||
    getTodaySections({entries:[e],plans:[],date:'2027-02-20',today:'2027-02-20'}).memories.length
  check('negative text', !eligible(record('n','净水器换芯未能如期进行')))
  check('cancelled clause', ['未能如期进行','后来取消了','但延期了','被推迟了'].every(
    s => !eligible(record('n','净水器换芯，' + s))))
  check('mask and date', prompt(record('n','10 2026-04-05 09:00 备注 13812345678')) === '10 2026-04-05 09:00 备注 █')
  const entry = record('q','净水器换芯')
  const resultFor = state => ({ id:'q', status:'ready', state, evidence:entry.text, summary:entry.text })
  const ordinary = { data: { entries:[entry], plans:[], chains:[] }, pref,
    meta:{ results:[resultFor('negative')] }, providers:{ results:[resultFor('fact')] } }
  const view = factView(ordinary)
  check('conflicting AI', evidenceFor(ordinary).get('q')?.state === 'negative')
  check('evidence veto', !eligible(view.data.entries[0]) && eligible(entry) &&
    !JSON.stringify(view).includes('factBlocked') && !(await notificationSchedule(view, now)).items.length)
  check('ignore restores', eligible(factView({ ...ordinary, data: { ...ordinary.data,
    entries:[{ ...entry, ignored:true }] } }).data.entries[0]))
  const older = { ...entry, date:'2026-01-01', id:'old' }
  const preview = transferSummary({ ...p, completed:['q'], source:'old' }, entry, [entry,older], 'detach')
  check('move preview', preview.includes('50 天') && preview.includes(p.due) && preview.includes(entry.date))
  const text = '昨天小林在河畔路取相机'
  const ai = suggestion(JSON.stringify({ people:['小林'],places:['河畔路'],objects:['相机'],action:'取',
    tags:[], state:'fact', summary:text, evidence:text, eventTime:'昨天' }),
    { ...entry, text, aiReferenceDate:'2026-03-01', writtenAt:'2026-02-28T23:50:00Z' })
  check('AI calendar', ai.eventTime.date === '2026-02-28' && ai.people[0] === '小林' &&
    ai.places[0] === '河畔路' && ai.objects[0] === '相机')
  return passed
}

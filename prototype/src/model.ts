import type { Data, Entry, Plan, Unit } from './types'

const millisecondsPerDay = 86_400_000
export function zonedTime(now: Date, timeZone?: string | null) {
  const date = new Intl.DateTimeFormat('sv-SE', {
    // Legacy sync preferences may explicitly contain null for device time.
    timeZone: timeZone ?? undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string) => date.find((p) => p.type === type)!.value
  return get('year') + '-' + get('month') + '-' + get('day') + 'T' + get('hour') + ':' + get('minute')
}
export let today = zonedTime(new Date()).slice(0, 10)
export function refreshToday(zone?: string) {
  const previous = today
  today = zonedTime(new Date(), zone).slice(0, 10)
  return previous
}

export function uid(): string {
  const parts = globalThis.crypto.getRandomValues(new Uint32Array(4))
  return Array.from(parts, (part) => part.toString(16).padStart(8, '0')).join('')
}

function utcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

export function add(date: string, n: number, unit: Unit = '天'): string {
  const result = utcDate(date)

  if (unit === '天' || unit === '周') {
    result.setUTCDate(result.getUTCDate() + n * (unit === '周' ? 7 : 1))
  } else {
    const day = result.getUTCDate()
    const months = n * (unit === '年' ? 12 : 1)
    result.setUTCMonth(result.getUTCMonth() + months + 1, 0)
    result.setUTCDate(Math.min(day, result.getUTCDate()))
  }

  return result.toISOString().slice(0, 10)
}

export function diff(later: string, earlier: string): number {
  return (utcDate(later).getTime() - utcDate(earlier).getTime()) / millisecondsPerDay
}

function monthIndex(date: string): number {
  const value = utcDate(date)
  return value.getUTCFullYear() * 12 + value.getUTCMonth()
}

export function planOccurrence(plan: Plan): string {
  return plan.mode === '固定' ? plan.occurrence ?? plan.due : plan.due
}

export function nextDue(plan: Plan, actual: string): string {
  const { mode, due, anchor, n, unit } = plan
  if (mode === '一次' || !Number.isInteger(n) || n <= 0) return due
  if (mode === '滚动') return add(actual, n, unit)

  const occurrence = planOccurrence(plan)
  const calendarMonth = unit === '个月' || unit === '年'
  const distance = calendarMonth ? monthIndex(occurrence) - monthIndex(anchor) : diff(occurrence, anchor)
  const interval = n * (unit === '年' ? 12 : unit === '周' ? 7 : 1)
  const period = Math.max(0, Math.floor(distance / interval))

  // 从锚点计算每一期，短月取月末后仍能恢复原来的日号。
  const candidate = add(anchor, period * n, unit)
  return candidate > occurrence ? candidate : add(anchor, (period + 1) * n, unit)
}

export function seed(): Data {
  const daysAgo = (days: number) => add(today, -days)
  const firstFilterChange = daysAgo(184)
  const lastFilterChange = daysAgo(90)
  const bikeService = daysAgo(49)
  const libraryDue = add(today, 6)
  // 2 月 29 日往前找最近一个同月同日的年份。
  let yearsAgo = 3
  let seaDate = add(today, -yearsAgo, '年')
  while (seaDate.slice(5) !== today.slice(5)) {
    yearsAgo += 1
    seaDate = add(today, -yearsAgo, '年')
  }

  const entries: Entry[] = [
    {
      id: 'book-today',
      date: today,
      time: '13:25',
      title: '读完了《山茶文具店》',
      text: '读完了《山茶文具店》。想起抽屉里还有几张没寄出的明信片。',
      tags: ['阅读'],
      object: '山茶文具店',
      action: '读完',
    },
    {
      id: 'coffee-today',
      date: today,
      time: '10:15',
      title: '和小林喝了杯咖啡',
      text: '和小林喝了杯咖啡，聊起明年春天一起去看海的计划。',
      tags: ['朋友'],
      object: '小林',
      action: '喝咖啡',
    },
    {
      id: 'plant-today',
      date: today,
      time: '07:46',
      title: '窗台的罗勒发芽了',
      text: '窗台的罗勒发芽了，今天给它换了一个大一点的盆。',
      tags: ['种植'],
      object: '窗台罗勒',
      action: '换盆',
    },
    {
      id: 'run-today',
      date: today,
      time: '09:32',
      text: '早起沿江慢跑了五公里。',
      tags: ['运动'],
      object: '沿江跑步',
      action: '慢跑',
    },
    {
      id: 'daughter-gallery',
      date: daysAgo(1),
      time: '15:10',
      text: '带女儿去图书馆看了儿童画展，她说下次也想画一片海。',
      tags: ['家庭', '成长'],
      object: '女儿',
      action: '看展',
    },
    {
      id: 'house-lamp',
      date: daysAgo(2),
      time: '20:15',
      text: '给书桌添了一盏黄铜小台灯。晚上读书，光正好落在书页上。',
      tags: ['住房'],
      object: '河畔路的家',
      action: '布置',
    },
    {
      id: 'coffee-note',
      date: daysAgo(3),
      time: '11:40',
      text: '在河边新开的咖啡馆坐了一上午。',
      tags: ['日常'],
      object: '咖啡馆',
      action: '探店',
    },
    {
      id: 'gift',
      date: daysAgo(3),
      time: '16:33',
      text: '收到一张很久以前寄出的明信片。',
      tags: ['朋友'],
      object: '小林',
      action: '收信',
    },
    {
      id: 'garden',
      date: daysAgo(3),
      time: '08:20',
      text: '和女儿在窗台种了一盆罗勒。',
      tags: ['家庭', '种植'],
      object: '窗台罗勒',
      action: '播种',
    },
    {
      id: 'books-last',
      date: daysAgo(6),
      time: '18:20',
      text: '整理了旧书，挑出几本送给邻居。',
      tags: ['阅读'],
      object: '书架',
      action: '整理',
    },
    {
      id: 'library',
      date: daysAgo(1),
      time: '17:40',
      text: '在图书馆借了一本讲城市里的鸟的书，回家才认出窗外常来的那只是白头鹎。',
      tags: ['阅读'],
      object: '图书馆借阅',
      action: '借书',
    },
    {
      id: 'soup',
      date: daysAgo(4),
      time: '19:10',
      text: '照着菜市场阿姨教的办法煮萝卜汤，出锅前撒一把葱，满屋子都是香味。',
      tags: ['做饭'],
      object: '萝卜汤',
      action: '下厨',
    },
    {
      id: 'run-bridge',
      date: daysAgo(8),
      time: '07:18',
      text: '今天第一次一口气跑到桥下。回程走了一段，看见有人在岸边收起钓竿。',
      tags: ['运动'],
      object: '沿江跑步',
      action: '慢跑',
    },
    {
      id: 'pottery-cup',
      date: daysAgo(16),
      time: '15:20',
      text: '去街角的陶艺店做了只歪歪的小杯子。老师说杯口修圆一点，喝水就不会硌嘴。',
      tags: ['手作'],
      object: '陶艺小杯',
      action: '制作',
    },
    {
      id: 'daughter-bike',
      date: daysAgo(27),
      time: '16:22',
      text: '女儿自己骑完了广场的一整圈。她刹车停稳，回头问我刚才有没有偷偷扶着。',
      tags: ['家庭', '成长'],
      object: '女儿',
      action: '学骑车',
      important: true,
    },
    {
      id: 'bike-service',
      date: bikeService,
      time: '11:05',
      text: '把自己的自行车链条擦干净，上了油。出门试了一圈，蹬起来轻了不少。',
      tags: ['维护', '骑行'],
      object: '自行车',
      action: '保养',
    },
    {
      id: 'filter-second',
      date: lastFilterChange,
      time: '10:35',
      text: '厨房净水器又换了一次滤芯。这回记得先关进水阀，水槽下没弄湿。',
      tags: ['维护', '净水器'],
      object: '河畔路厨房净水器',
      action: '换芯',
      source: 'filter-first',
    },
    {
      id: 'filter-leak',
      date: daysAgo(128),
      time: '18:45',
      text: '水槽下的净水器接头在滴水。师傅换了密封圈，我垫张干纸等了一会儿，没再湿。',
      tags: ['维护', '净水器'],
      object: '河畔路厨房净水器',
      action: '修漏水',
      source: 'filter-install',
    },
    {
      id: 'filter-first',
      date: firstFilterChange,
      time: '10:10',
      text: '河畔路厨房净水器第一次换芯。照说明冲了十分钟水，顺手把下次换芯记在了日历上。',
      tags: ['维护', '净水器'],
      object: '河畔路厨房净水器',
      action: '换芯',
    },
    {
      id: 'concert',
      date: daysAgo(221),
      time: '20:30',
      text: '在公园听了场露天音乐会。散场时还有人在哼最后一首歌，我跟着哼了一路。',
      tags: ['音乐', '散步'],
      object: '公园音乐会',
      action: '听演出',
    },
    {
      id: 'run-start',
      date: daysAgo(247),
      time: '07:25',
      text: '第一次沿江跑，跑到第二个路灯就开始走。江边风挺凉快，明早还想来。',
      tags: ['运动'],
      object: '沿江跑步',
      action: '慢跑',
    },
    {
      id: 'filter-install',
      date: daysAgo(276),
      time: '14:20',
      text: '河畔路新家的厨房装好了净水器。师傅走后接了两杯水，顺手洗了搬家时一直没拆封的茶壶。',
      tags: ['住房', '净水器'],
      object: '河畔路厨房净水器',
      action: '安装',
    },
    {
      id: 'daughter-stage',
      date: daysAgo(327),
      time: '15:40',
      text: '女儿第一次上台念诗。开头有点小声，念到最后一句，她抬起头去找台下的我们。',
      tags: ['家庭', '成长'],
      object: '女儿',
      action: '朗诵',
      important: true,
    },
    {
      id: 'home-move',
      date: daysAgo(438),
      time: '20:15',
      text: '搬进河畔路了。纸箱还没拆完，我们就坐在窗边分了一盒热腾腾的饺子。',
      tags: ['住房', '家庭'],
      object: '河畔路的家',
      action: '入住',
      important: true,
    },
    {
      id: 'home-sign',
      date: daysAgo(506),
      time: '11:30',
      text: '签下河畔路那套房子了。走出来又绕去看了眼那扇朝江的窗，已经在想桌子摆哪了。',
      tags: ['住房'],
      object: '河畔路的家',
      action: '签约',
      important: true,
    },
    {
      id: 'home-view',
      date: daysAgo(548),
      time: '16:10',
      text: '去看了河畔路的房子。屋里还空着，打开窗就能听见江边骑车的人按铃。',
      tags: ['住房'],
      object: '河畔路的家',
      action: '看房',
    },
    {
      id: 'hike',
      date: daysAgo(628),
      time: '12:10',
      text: '走到山脊才看到雾散开。就在石阶边吃了个饭团，等前面那座山一点点露出来。',
      tags: ['户外'],
      object: '山间步道',
      action: '徒步',
    },
    {
      id: 'daughter-kite',
      date: daysAgo(791),
      time: '16:05',
      text: '陪女儿在草地上放风筝。她自己把线放出去好远，扯着嗓子喊我快看。',
      tags: ['家庭', '成长'],
      object: '女儿',
      action: '放风筝',
    },
    {
      id: 'basil',
      date: daysAgo(921),
      time: '08:45',
      text: '窗台上的罗勒冒出了第二对叶子。掐了一点放进炒蛋里，临出门手上还是香的。',
      tags: ['种植', '做饭'],
      object: '窗台罗勒',
      action: '收成',
    },
    {
      id: 'sea',
      date: seaDate,
      time: '16:28',
      title: '第一次带女儿看海',
      text: '第一次带女儿看海。浪跑到脚边，她赶紧往后跳，过一会儿又牵着我往前走。临走还问能不能明天再来。',
      tags: ['家庭', '成长', '旅行'],
      object: '女儿',
      action: '看海',
      important: true,
    },
  ]

  return {
    entries,
    plans: [
      {
        id: 'plan-filter',
        title: '更换净水器滤芯',
        due: today,
        mode: '滚动',
        n: 90,
        unit: '天',
        anchor: lastFilterChange,
        object: '河畔路厨房净水器',
        action: '换芯',
        source: 'filter-first',
        completed: ['filter-first', 'filter-second'],
      },
      {
        id: 'plan-library',
        title: '归还图书馆的书',
        due: libraryDue,
        mode: '一次',
        n: 1,
        unit: '天',
        anchor: libraryDue,
        object: '图书馆借阅',
        action: '还书',
        source: 'library',
      },
      {
        id: 'plan-bike-service',
        title: '给自行车链条上油',
        due: add(bikeService, 2, '个月'),
        mode: '固定',
        n: 2,
        unit: '个月',
        anchor: bikeService,
        object: '自行车',
        action: '保养',
        source: 'bike-service',
      },
    ],
    chains: [
      {
        id: 'daughter',
        name: '女儿成长',
        ids: ['sea', 'daughter-kite', 'daughter-stage', 'daughter-bike', 'daughter-gallery'],
      },
      {
        id: 'home',
        name: '河畔路安家',
        ids: ['home-view', 'home-sign', 'home-move', 'filter-install', 'house-lamp'],
      },
      {
        id: 'filter',
        name: '厨房净水器',
        ids: ['filter-install', 'filter-first', 'filter-leak', 'filter-second'],
      },
      { id: 'running', name: '沿江跑步', ids: ['run-start', 'run-bridge', 'run-today'] },
    ],
  }
}

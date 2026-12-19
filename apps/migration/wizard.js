const $ = (id) => document.getElementById(id)
const key = location.hash.slice(1) || sessionStorage.getItem('b1-key')
if (location.hash) {
  sessionStorage.setItem('b1-key', key)
  history.replaceState(null, '', '/')
}
let english = localStorage.getItem('chatroots-locale') === 'en'
const t = (cn, en) => (english ? en : cn)
const number = (n) => n.toLocaleString('en-US')
function el(tag, text = '', cls = '') {
  const v = document.createElement(tag)
  v.className = cls
  v.textContent = text
  return v
}
function button(text, fn, cls = '') {
  const b = el('button', text, cls)
  b.onclick = fn
  return b
}
const name = (s) =>
  s === 'work'
    ? t('工作', 'Work')
    : s === 'personal'
      ? t('私人', 'Personal')
      : s === 'mixed'
        ? t('多个归属', 'Mixed')
        : t('待归属', 'Unassigned')
const previews = new Map()
const reasons = () => ({
  mixed: t('混合线索 · 建议工作', 'Mixed signals · Work'),
  root: t('项目目录', 'Project path'),
  source: t('专用来源', 'Dedicated source'),
  term: t('内容线索 · 建议核对', 'Local keywords · Check'),
  unknown: t('缺少可靠线索', 'Unclear origin'),
})
let plan,
  state,
  choices,
  busy = false,
  filter = 'attention',
  visible = [],
  expanded = new Set(),
  detail = new Set()
const locked = () => busy || !!state.confirmed
const dirty = () => plan.units.some((u) => choices[u.id] !== state.choices[u.id])
const missing = () => plan.units.filter((u) => !choices[u.id]).length
const blocked = () =>
  Object.entries(plan.overlap || {}).some(
    ([k, v]) => (k.startsWith('unmatched') || k === 'extraHistory') && v,
  )
async function api(path, body) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-ChatRoots': key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.error)
  return result
}
function tally(list) {
  const members = list.flatMap((u) => u.members)
  return {
    pending: members.reduce((n, m) => n + (m.pending || 0), 0),
    native: members.filter((m) => ['native', 'manual'].includes(m.material)).length,
    chats: members.filter((m) => m.kind === 'chat').length,
    memories: members.filter((m) => m.kind === 'memory').length,
    drafts: members.reduce((n, m) => n + (m.drafts || 0), 0),
    links: members.reduce((n, m) => n + (m.links || 0), 0),
  }
}
function counts(list) {
  const n = tally(list)
  if (!n.chats && !n.memories) return t('仅项目登记', 'Project only')
  return n.chats + t(' 会话', ' chats') + ' · ' + n.memories + t(' 记忆与指令', ' entries')
}
function metrics() {
  const cards = $('metrics')
  cards.replaceChildren()
  for (const side of ['all', 'work', 'personal', '']) {
    const group = plan.units.filter((u) => side === 'all' || choices[u.id] === side)
    const sum = tally(group)
    const card = el('div', '', 'card')
    card.append(el('h3', side === 'all' ? t('原库合计', 'Original index') : name(side), side || 'unknown'))
    const totals = el('div', '', 'numbers')
    for (const [n, label] of [
      [sum.chats, t('会话', 'Chats')],
      [sum.memories, t('记忆与指令', 'Entries')],
    ]) {
      const col = el('div')
      col.append(el('strong', number(n)), el('small', label))
      totals.append(col)
    }
    card.append(
      totals,
      el(
        'small',
        t(
          sum.native + ' 条记忆 · ' + (sum.memories - sum.native) + ' 条指令 · ' + sum.pending + ' 条待确认',
          sum.native + ' memories · ' + (sum.memories - sum.native) + ' rules · ' + sum.pending + ' pending',
        ),
        'breakdown',
      ),
    )
    cards.append(card)
  }
  $('remaining').textContent = state.confirmed
    ? t('方案已确认，尚未执行迁移', 'Plan confirmed. No records moved.')
    : blocked()
      ? t(
          '对照库存在独有记录，需进一步核对',
          'The other index has independent data. Resolve before approving.',
        )
      : missing()
        ? t('还有 ' + missing() + ' 组需要指定空间', missing() + ' groups still need a space')
        : t('全部记录已指定归属', 'All groups assigned')
  $('saveStatus').textContent = dirty()
    ? t('修改尚未保存，关闭页面前请保存草稿。', 'Unsaved changes. Save a draft before leaving.')
    : state.confirmed
      ? t('已锁定归属。原库和备份保持不变。', 'Assignments locked. Source and backups are unchanged.')
      : state.edited
        ? t('草稿已保存 · ', 'Draft saved · ') + new Date(state.edited).toLocaleString()
        : t(
            '仅确认归属，不会自动迁移或批准记忆。',
            'Review assignments only. No automatic migration or memory approval.',
          )
  $('save').disabled = locked() || (!dirty() && !!state.edited)
  $('approve').disabled = locked() || !!missing() || blocked()
  for (const id of ['work', 'personal', 'reset']) $(id).disabled = locked() || !visible.length
}
function selector(list, sub) {
  const control = el('select')
  const values = new Set(list.map((u) => choices[u.id]))
  const val = values.size === 1 ? [...values][0] : 'mixed'
  if (val === 'mixed') {
    control.add(new Option(name('mixed'), 'mixed'))
    control.options[0].disabled = true
  }
  for (const s of ['', 'work', 'personal']) control.add(new Option(name(s), s))
  control.value = val
  control.className = val || 'unknown'
  control.setAttribute('aria-label', t('归属 · ', 'Assign · ') + sub)
  control.disabled = locked()
  control.onchange = () => assign(list, control.value)
  return control
}
function assign(list, value) {
  if (locked()) return
  if (
    list.length > 1 &&
    !confirm(
      t(
        '修改当前筛选中的 ' + list.length + ' 组？关联会话和记忆会一起调整。',
        'Change ' + list.length + ' matching groups, including linked records?',
      ),
    )
  )
    return render()
  for (const u of list) choices[u.id] = value === 'reset' ? u.target : value
  render()
}
function match(u) {
  const term = $('search').value.trim().toLowerCase()
  return (
    (!term || u.members.some((m) => [m.path, m.title, m.agent].join(' ').toLowerCase().includes(term))) &&
    (filter === 'all' ||
      (filter === 'attention' && (u.review || !choices[u.id])) ||
      (filter === 'unassigned' && !choices[u.id]) ||
      (filter === 'mixed' && u.reason === 'mixed') ||
      (filter === 'term' && u.reason === 'term') ||
      (filter === 'pending' && u.members.some((m) => m.pending)) ||
      (filter === 'changed' && choices[u.id] !== u.target) ||
      (filter === 'linked' && (u.conflicts || u.members.some((m) => m.links || m.drafts))))
  )
}
function showMember(u) {
  const box = el('div', '', 'detail')
  const n = tally([u])
  box.append(
    el(
      'b',
      t('统一归属', 'One assignment') +
        ' · ' +
        n.links +
        t(' 条证据', ' links') +
        ' · ' +
        n.drafts +
        t(' 份旧稿', ' drafts') +
        ' · ' +
        u.conflicts +
        t(' 个冲突组', ' conflicts'),
    ),
  )
  for (const [index, m] of u.members.entries()) {
    const a = el('article')
    a.append(
      el('b', m.title || '—'),
      el(
        'p',
        [
          m.agent,
          m.path || t('全局', 'Global'),
          m.kind === 'chat' ? number(m.messages) + t(' 条消息', ' messages') : m.material,
          m.approved ? t('已确认', 'Approved') : m.pending ? t('已复审待确认', 'Reviewed, pending') : '',
          m.missing ? t('原证据缺失或变化', 'Missing or changed evidence') : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    )
    const preview = previews.get(u.id)?.[index]
    if (preview) {
      const tags = preview.hints.map(
        ([side, reason, term]) =>
          name(side) +
          ' · ' +
          (term ? t('关键词「' + term + '」', 'Keyword “' + term + '”') : reasons()[reason]),
      )
      if (tags.length) a.append(el('p', tags.join('  /  '), 'hints'))
      if (preview.excerpt)
        a.append(el('p', preview.excerpt + (preview.excerpt.length === 280 ? '…' : ''), 'excerpt'))
    }
    box.append(a)
  }
  return box
}
function summaryRow(list, group, unit) {
  const row = el('div', '', unit ? 'unit' : 'group')
  const label = unit
    ? unit.members[0].title || '—'
    : group.split('/').filter(Boolean).at(-1) || t('全局记忆与指令', 'Global memories and rules')
  const item = el('div', '', 'item')
  const toggle = unit ? detail : expanded
  const id = unit ? unit.id : group
  const caption = unit
    ? [
        unit.members[0].agent,
        unit.members[0].time ? new Date(unit.members[0].time).toLocaleDateString() : '',
        unit.members.some((m) => m.pending) ? t('有待确认记忆', 'Pending memory') : '',
        unit.members.length > 1
          ? t('关联 ' + unit.members.length + ' 项', unit.members.length + ' linked items')
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : group || t('无项目范围', 'No project scope')
  const expand = async () => {
    if (toggle.has(id)) toggle.delete(id)
    else {
      if (unit && !previews.has(id)) {
        try {
          previews.set(id, await api('preview/' + id))
        } catch {
          dialog(t('无法加载本机摘要', 'Preview unavailable'), [t('请重新打开向导。', 'Reopen the wizard.')])
          return
        }
      }
      toggle.add(id)
    }
    render()
  }
  const b = button((toggle.has(id) ? '▾  ' : '▸  ') + label, expand)
  b.setAttribute('aria-expanded', String(toggle.has(id)))
  const sub = el('small', caption)
  sub.title = caption
  sub.onclick = expand
  item.append(b, sub)
  const types = new Set(list.map((u) => u.reason))
  const text = types.size === 1 ? reasons()[list[0].reason] : t('多种依据 · 展开查看', 'Multiple signals')
  const note = el('div')
  note.append(el('span', text, 'reason' + (list.some((u) => u.review) ? ' attention' : '')))
  row.append(item, note, el('span', counts(list)), selector(list, label))
  return row
}
function render() {
  const tabs = $('tabs')
  tabs.replaceChildren()
  for (const [value, label] of [
    ['attention', t('重点核对', 'Review')],
    ['unassigned', t('待归属', 'Unassigned')],
    ['mixed', t('混合', 'Mixed') + ' ' + plan.units.filter((u) => u.reason === 'mixed').length],
    ['term', t('仅关键词', 'Keywords') + ' ' + plan.units.filter((u) => u.reason === 'term').length],
    ['all', t('全部', 'All')],
    ['pending', t('待确认记忆', 'Pending')],
    ['linked', t('关联与旧稿', 'Links & drafts')],
    ['changed', t('已调整', 'Changed')],
  ]) {
    const b = button(
      label + (value === 'unassigned' ? ' ' + missing() : ''),
      () => {
        filter = value
        expanded.clear()
        if (['unassigned', 'mixed', 'term'].includes(value))
          for (const u of plan.units.filter(match)) expanded.add(u.group)
        render()
      },
      filter === value ? 'active' : '',
    )
    tabs.append(b)
  }
  visible = plan.units
    .filter(match)
    .sort(
      (a, b) =>
        Number(!!choices[a.id]) - Number(!!choices[b.id]) ||
        Number(b.reason === 'mixed') - Number(a.reason === 'mixed'),
    )
  const grouped = Map.groupBy(visible, (u) => u.group)
  $('description').textContent = t(
    '当前筛选 ' + visible.length + ' 组，关联项一起调整',
    'Filtered to ' + visible.length + ' groups. Linked items move together.',
  )
  const rows = $('rows')
  const cols = el('div', '', 'cols')
  for (const s of [
    t('项目 / 展开查看摘要', 'Project / Expand for excerpt'),
    t('推荐依据', 'Signal'),
    t('记录数', 'Records'),
    t('目标空间', 'Destination'),
  ])
    cols.append(el('span', s))
  rows.replaceChildren(cols)
  for (const [group, units] of grouped) {
    rows.append(summaryRow(units, group))
    if (expanded.has(group))
      for (const u of units) {
        rows.append(summaryRow([u], group, u))
        if (detail.has(u.id)) rows.append(showMember(u))
      }
  }
  if (!visible.length) rows.append(el('div', t('当前筛选没有记录', 'No matching records'), 'detail'))
  metrics()
}
function dialog(title, paragraphs, accept) {
  $('modal').replaceChildren(el('h2', title), ...paragraphs.map((text) => el('p', text)))
  $('close').textContent = accept ? t('继续检查', 'Back') : t('关闭', 'Close')
  if (accept)
    $('modal').append(
      button(
        t('确认并锁定方案', 'Confirm and lock'),
        () => {
          $('dialog').close()
          accept()
        },
        'primary',
      ),
    )
  $('dialog').showModal()
}
async function save(confirm = false) {
  busy = true
  render()
  try {
    if (dirty() || !state.edited)
      state = await api('decisions', { version: state.version, changes: choices, confirm: false })
    if (confirm) state = await api('decisions', { version: state.version, changes: {}, confirm: true })
  } catch (e) {
    dialog(t('没有确认方案', 'Plan not confirmed'), [
      e.message === 'stale'
        ? t(
            '草稿、备份或原库已变化。请重新核对快照，避免覆盖更新。',
            'The draft, backup or source changed. Recheck the snapshot.',
          )
        : t(
            '请检查归属选择及本机服务，未迁移任何记录。',
            'Check assignments and the local service. No data moved.',
          ),
    ])
  } finally {
    busy = false
    render()
  }
}
function init() {
  const c = plan.counts
  document.documentElement.lang = english ? 'en' : 'zh-CN'
  $('language').textContent = t('EN', '中文')
  $('crumb').textContent = t('迁移向导', 'Migration')
  $('secure').textContent = t('本机预演 · 原库只读', 'Local preview · Read-only source')
  document.title = $('title').textContent = t('工作与私人空间归属', 'Work and personal spaces')
  $('subtitle').textContent = t(
    '按来源、目录和本机内容线索推荐。混合内容暂建议工作，缺少依据的记录留空。',
    'Rules use local profiles, paths and text. Mixed signals suggest Work. Unknown items stay unassigned.',
  )
  $('audit').textContent = t('查看保留清单', 'Preservation details')
  $('proof').replaceChildren()
  for (const [label, value] of [
    [t('会话消息', 'Messages'), c.messages],
    [t('已复审待确认', 'Reviewed, pending'), c.pending],
    [t('历史旧稿', 'Old drafts'), c.drafts],
    [t('证据关联', 'Evidence links'), c.links],
    [t('冲突组', 'Conflicts'), c.conflicts],
    [t('已确认记忆', 'Approved'), c.approved],
  ]) {
    const cell = el('span')
    cell.append(el('b', number(value)), label)
    $('proof').append(cell)
  }
  $('audit').onclick = () => {
    const o = plan.overlap
    const lines = [
      t(
        '快照校验通过。项目 ' +
          c.projects +
          ' 个，保留 ' +
          c.revisions +
          ' 个原始版本和所有审核记录。原证据异常涉及 ' +
          c.missing +
          ' 个版本。',
        'Verified snapshot. ' +
          c.projects +
          ' projects and ' +
          c.revisions +
          ' original versions. ' +
          c.missing +
          ' versions have missing or changed evidence.',
      ),
      t(
        '每条记忆与全部修订、旧稿、关联会话及冲突版本一起归属。同一项目可在两边独立出现。',
        'Each memory stays with its revisions, drafts, linked sessions and conflict variants. Projects can exist in both spaces.',
      ),
      t(
        '原库和备份保持不变。确认只保存并锁定分配方案。实际迁移需另外执行，目标必须是新目录。模型与同步配置不会自动启用。',
        'Confirmation locks the plan. Migration is separate and only writes a new directory. Model and sync settings remain off.',
      ),
    ]
    if (o)
      lines.splice(
        1,
        0,
        blocked()
          ? t(
              '对照库有独立内容，确认已暂停。',
              'Independent data in the comparison snapshot blocks confirmation.',
            )
          : t(
              '另一个备份中的 ' +
                o.chats +
                ' 个会话、' +
                number(o.messages) +
                ' 条消息及 ' +
                o.memories +
                ' 条记忆均已覆盖。' +
                o.extended +
                ' 个会话在当前来源中更新，' +
                o.advanced +
                ' 条候选已确认。保留当前审核状态，不重复导入。',
              'The main snapshot covers ' +
                o.chats +
                ' chats, ' +
                number(o.messages) +
                ' messages and ' +
                o.memories +
                ' entries in the other snapshot. ' +
                o.extended +
                ' chats differ. ' +
                o.advanced +
                ' candidates have since been approved. No duplicate import.',
            ),
      )
    dialog($('audit').textContent, lines)
  }
  $('search').placeholder = t('搜索项目、来源或标题', 'Search projects, agents or titles')
  $('search').setAttribute('aria-label', $('search').placeholder)
  $('work').textContent = t('筛选结果归工作', 'Assign work')
  $('personal').textContent = t('筛选结果归私人', 'Assign personal')
  $('reset').textContent = t('还原推荐', 'Reset')
  $('save').textContent = t('保存草稿', 'Save draft')
  $('approve').textContent = t('确认归属方案', 'Confirm plan')
  render()
}
$('language').onclick = () => {
  english = !english
  localStorage.setItem('chatroots-locale', english ? 'en' : 'zh-CN')
  init()
}
$('search').oninput = render
for (const id of ['work', 'personal', 'reset']) $(id).onclick = () => assign(visible, id)
$('save').onclick = () => save()
$('approve').onclick = () =>
  dialog(
    t('最后核对空间归属', 'Check final assignments'),
    [
      ...['work', 'personal'].map(
        (s) => name(s) + ' · ' + counts(plan.units.filter((u) => choices[u.id] === s)),
      ),
      t(
        '确认后分配方案将锁定。此操作不会迁移数据、调用模型或批准候选记忆。',
        'The plan will be locked. This does not move data, run a model or approve memories.',
      ),
    ],
    () => save(true),
  )
window.addEventListener('beforeunload', (e) => {
  if (state && dirty()) {
    e.preventDefault()
    e.returnValue = ''
  }
})
try {
  const response = await api('plan')
  plan = response.plan
  state = response.state
  choices = { ...state.choices }
  for (const u of plan.units) if (!choices[u.id]) expanded.add(u.group)
  init()
  $('empty').hidden = true
  $('main').hidden = document.querySelector('footer').hidden = false
} catch {
  $('empty').textContent = t(
    '请从本机打开带访问码的迁移链接。',
    'Open the private migration link on this device.',
  )
}

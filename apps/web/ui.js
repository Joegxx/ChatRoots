import {
  memoryTools,
  types,
  warning,
  displayEdit,
  tagList,
  verdict,
  t,
  content as memoryContent,
} from './editor.js'
import { openSpaces } from './spaces.js'
import { showDelivery } from './delivery.js'
import { reviewReport } from './report.js'
import { insightsPanel } from './insights.js'
import { tr, locale } from './i18n.js'
import { curatorPanel } from './curator.js'
import { $, el, button, icon, avatar, key, num, table, distribution } from './admin.js'
let token = location.hash.slice(1) || sessionStorage.getItem('chatroots-key')
if (location.hash) {
  history.replaceState(null, '', location.pathname)
  sessionStorage.setItem('chatroots-key', token)
}
let workspace
const empty = (text) => el('div', text, 'help')
const project = () => $('project').value
const label = (src) => catalog.sources.find((s) => s.id === src)?.label || tr('手动')
const date = (stamp) =>
  stamp
    ? new Date(stamp).toLocaleString(locale, {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : ''
let catalog,
  listing,
  session,
  focus,
  highlight,
  poll,
  searchTimer,
  request = 0,
  detailVersion = 0
const short = (s, n = 60) => (s.length > n ? s.slice(0, n) + '…' : s)
async function api(name, params = {}, write = false) {
  const options = { headers: { 'X-ChatRoots': token } }
  if (workspace?.space) options.headers['X-ChatRoots-Space'] = workspace.space
  const payload = { project: project(), ...params }
  if (write)
    Object.assign(options, {
      method: 'POST',
      headers: { ...options.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  const res = await fetch('/api/' + name + (write ? '' : '?' + new URLSearchParams(payload)), options)
  if (res.status === 403) {
    lock()
    throw Error(tr('请重新打开启动终端给出的完整链接。'))
  }
  const body = await res.json()
  if (name === 'catalog' && locale === 'en')
    for (const p of body.projects || []) {
      if (p.id.startsWith('u-')) p.name = p.name.replace(/^待分配 · /, 'Unassigned · ')
      if (p.id.startsWith('g-')) p.name = p.name.replace(/ · 独立会话$/, ' · Standalone sessions')
    }
  if (!res.ok)
    throw Error(
      body.error === 'busy'
        ? tr('正在同步或初审，请稍候。')
        : name.startsWith('curator')
          ? tr('请检查插件、模型、地址及评审范围，或刷新后重试。')
          : tr(body.error),
    )
  return body
}
function lock() {
  $('dialog').close()
  $('app').hidden = true
  $('gate').hidden = false
  $('gate').textContent = tr('此工作台仅供本机访问。请从运行 npm start 的终端打开带有访问码的完整链接。')
}
window.onunhandledrejection = (e) => {
  $('error').textContent = e.reason.message
  setTimeout(() => ($('error').textContent = ''), 4500)
}
function dialog(title) {
  $('dialogTitle').textContent = title
  $('detail').replaceChildren()
  if (!$('dialog').open) $('dialog').showModal()
}
$('close').onclick = () => $('dialog').close()
$('context').onclick = async () => {
  const prior = request
  const rows = await api('context', { language: $('language').value })
  if (prior !== request) return
  dialog(project() ? tr('当前项目可用记忆') : tr('个人全局可用记忆'))
  if (!rows.length) $('detail').append(empty(tr('没有已确认且来源可用的记忆。')))
  for (const row of rows)
    $('detail').append(el('article', (row.project ? tr('本项目 · ') : tr('个人全局 · ')) + row.body))
}
function draft(m, asDecision = false) {
  dialog(asDecision ? t('摘为决策提议', 'Capture as proposal') : tr('从原文摘取记忆'))
  const text = el('textarea')
  text.value = m.text.slice(0, 8000)
  text.maxLength = 8000
  text.setAttribute('aria-label', tr('记忆正文'))
  $('detail').append(
    empty(tr('可以编辑后提交。仅保存在当前项目，最多 8,000 个字符。')),
    text,
    button(
      tr('保存候选'),
      async () => {
        if (!text.value.trim()) return
        const result = await api('note', { session, message: m.uuid, body: text.value, asDecision }, true)
        $('dialog').close()
        focus = result.id
        $('kind').value = ''
        $('find').value = ''
        await openMemory(focus)
      },
      'primary',
    ),
  )
}
function attach(m) {
  const rows = listing.memories.filter(
    (r) => r.state === 'candidate' && r.eligible && r.project === project(),
  )
  dialog(tr('关联已有候选记忆'))
  const select = el('select')
  for (const r of rows) select.add(new Option(short(r.title || r.body, 42), r.id))
  $('detail').append(
    select,
    empty(tr('只关联本项目待确认的记忆。确认后的版本不可修改。')),
    button(
      tr('关联这条原文'),
      async () => {
        focus = select.value
        await api('link', { session, message: m.uuid, id: focus }, true)
        $('dialog').close()
        $('find').value = ''
        $('kind').value = ''
        await openMemory(focus)
      },
      'primary',
    ),
  )
}
function showBody(item, text, cap = 850) {
  const p = el('p', short(text, cap))
  item.append(p)
  if (text.length > cap) {
    const toggle = button(tr('展开全文'), () => {
      const more = toggle.textContent === tr('展开全文')
      p.textContent = more ? text : short(text, cap)
      toggle.textContent = more ? tr('收起') : tr('展开全文')
    })
    item.append(toggle)
  }
}
function nav() {
  $('list').replaceChildren()
  $('count').textContent = listing.sessions.length + tr(' 段')
  if (!listing.sessions.length)
    $('list').append(empty(project() ? tr('没有匹配的会话。') : tr('选择项目查看会话。')))
  for (const s of listing.sessions) {
    const item = button(short(s.title, 48), () => select(s.id), session === s.id ? 'selected' : '')
    const meta = el('span', label(s.source) + ' · ' + s.count + tr(' 条'), 'listmeta')
    meta.prepend(avatar(s.source))
    meta.append(el('time', date(s.modified)))
    item.prepend(meta)
    $('list').append(item)
  }
}
function linksTo(id, mid) {
  return listing.memories.filter((r) => r.evidence.some((e) => e.session === id && e.message === mid))
}
function backlinks(item, id, mid) {
  for (const r of linksTo(id, mid)) {
    item.append(
      button(tr('↗ 关联记忆 · ') + short(r.title, 32), () => {
        openMemory(r.id)
      }),
    )
  }
}
async function select(id, message = null, linked = null) {
  const previous = ++detailVersion
  session = id
  highlight = message
  focus = linked
  nav()
  $('related').hidden = !listing.memories.some((r) => r.evidence.some((e) => e.session === id))
  const s = listing.sessions.find((s) => s.id === id)
  $('source').textContent = s ? label(s.source) : ''
  const pane = $('thread')
  pane.replaceChildren()
  if (!s) {
    pane.append(
      empty(
        project() ? tr('暂无可读的会话。') : tr('全局记忆可在所有项目中查看。项目原文只会在所属项目中显示。'),
      ),
    )
    return
  }
  pane.append(el('h3', s.title))
  backlinks(pane, s.id, null)
  const rows = await api('thread', { session: s.id })
  if (previous !== detailVersion) return
  const canAttach = listing.memories.some(
    (r) => r.state === 'candidate' && r.eligible && r.project === project(),
  )
  const editable = !project().startsWith('u-') && !catalog.sources.find((r) => r.id === s.source)?.failed
  const frag = document.createDocumentFragment()
  for (const m of rows) {
    const item = el('article', '', highlight === m.uuid ? 'active' : m.role === 'user' ? 'question' : '')
    item.id = m.uuid
    item.append(el('div', (m.role === 'user' ? tr('用户') : tr('助手')) + '　' + date(m.sent), 'meta'))
    showBody(item, m.text)
    backlinks(item, s.id, m.uuid)
    if (editable) {
      const controls = el('div', '', 'actions')
      controls.append(button(tr('＋ 摘为记忆'), () => draft(m)))
      controls.append(button(t('摘为决策', 'Capture decision'), () => draft(m, true)))
      if (canAttach) controls.append(button(tr('关联候选'), () => attach(m)))
      item.append(controls)
    }
    frag.append(item)
  }
  pane.append(frag)
  $('thread').scrollTop = 0
  if (message) $(message)?.scrollIntoView({ block: 'center' })
}
let reviewFilter = ''
const verdicts = {
  edited: t('手动稿', 'Edits'),
  keep: t('保留原文', 'Keep original'),
  conflict: tr('冲突'),
  rewrite: tr('建议采用'),
  check: tr('需核对'),
  duplicate: tr('重复'),
  skip: tr('建议跳过'),
  new: tr('未初审'),
}
async function refreshCatalog() {
  const current = await api('catalog')
  catalog = current
  return catalog
}
const tools = memoryTools({
  api,
  dialog,
  refresh: async (id, preserve = false) => {
    const scope = project()
    await refreshCatalog()
    if (view === 'memory') await go('memory', { project: scope, focus: id, preserve })
  },
})
const report = reviewReport({ api, dialog, go, tools, verdicts, refreshCatalog })
const insights = insightsPanel({ api, go })
const curator = curatorPanel({ api, dialog, verdicts, openMemory: (batch) => go('report', { batch }) })
for (const [k, v] of Object.entries(types)) $('category').add(new Option(v, k))
function banner(root, home) {
  const global = home || !project()
  root.classList.toggle('personal', global)
  const info = el('div')
  const mark = el('i')
  mark.append(icon(global ? 'globe' : 'folder'))
  const name = global
    ? workspace?.space
      ? workspace.name + t('空间 · 全局记忆', ' · Global memories')
      : t('个人全局记忆', 'Personal memories')
    : catalog.projects.find((p) => p.id === project())?.name
  const counts = catalog.globalCounts
  const scope = home ? '*' : project()
  const pending = catalog.reviewSummary.reduce(
    (sum, r) => sum + (home || (r.project || '') === scope ? r.n : 0),
    0,
  )
  const description = global
    ? t('跨项目共享偏好与常用知识。', 'Shared preferences and knowledge across projects.') +
      '　' +
      t('已确认 ', 'Approved ') +
      counts.approved +
      ' · ' +
      t('待确认 ', 'Pending ') +
      (counts.total - counts.approved) +
      ' · ' +
      t('可用 ', 'Available ') +
      counts.usable
    : t(
        '仅限此项目，保留技术标识与实现细节。',
        'Project only. Keep technical identifiers and implementation details.',
      )
  info.append(el('b', name), el('p', description))
  const actions = el('div', '', 'controls')
  if (home) actions.append(button(t('查看全局', 'Personal'), () => go('personal'), ''))
  if (!home && global)
    actions.append(
      button(
        t('记忆有效性', 'Effectiveness'),
        () => go('insights', { insightScope: '', insightTab: 'effect' }),
        '',
      ),
    )
  if (!global) {
    const toggle = el('label', '', 'checkline'),
      c = el('input')
    c.type = 'checkbox'
    c.id = 'includePersonal'
    c.checked = includeGlobal
    c.onchange = () => {
      includeGlobal = c.checked
      cards()
    }
    toggle.append(c, t('同时显示全局', 'Include personal'))
    actions.append(toggle)
  }
  if (home && catalog.latestBatch) {
    const run = catalog.latestBatch
    actions.append(
      button(
        t('最近整理', 'Latest review') + ' · ' + run.done + '/' + run.total,
        () => go('report', { batch: run.id }),
        'primary',
      ),
    )
  } else
    actions.append(
      button(
        (home ? t('全部待确认', 'All pending') : t('集中审核', 'Review pending')) + ' · ' + pending,
        () => go('report', { batch: 'pending', scope }),
        'primary',
      ),
    )
  root.replaceChildren(mark, info, actions)
}
let includeGlobal = false
const inScope = (r) => !project() || r.project || includeGlobal
function renderReviewNav() {
  const bar = $('reviewNav')
  const rows = listing.memories.filter(
    (r) =>
      inScope(r) &&
      ['native', 'manual'].includes(r.kind) &&
      r.state === 'candidate' &&
      (!$('memoryAgent').value || $('memoryAgent').value === r.source_id),
  )
  bar.replaceChildren()
  const select = (key) => {
    reviewFilter = key
    $('kind').value = key ? 'candidate' : ''
    cards()
  }
  const all = button(tr('全部'), () => select(''), '')
  all.setAttribute('aria-pressed', !reviewFilter)
  bar.append(all)
  for (const [k, name] of Object.entries(verdicts)) {
    const n = rows.filter((r) => verdict(r) === k).length
    if (!n && k !== reviewFilter) continue
    const b = button(name + ' ' + n, () => select(k), '')
    b.setAttribute('aria-pressed', reviewFilter === k)
    bar.append(b)
  }
  const pending = catalog.reviewSummary || []
  const sum = (key) => pending.filter((r) => !key || r.verdict === key).reduce((v, r) => v + r.n, 0)
  const summary = button(
    tr('全库初审 ') + (sum() - sum('new')) + ' / ' + sum(),
    () => {
      dialog(tr('全库待确认记忆'))
      const info = el(
        'p',
        Object.entries(verdicts)
          .map(([k, v]) => v + ' ' + sum(k))
          .join('　'),
      )
      $('detail').append(
        info,
        empty(
          t(
            '每条只统计一次，项目视图可选择包含全局。',
            'Each version is counted once. Project views can include personal memories.',
          ),
        ),
      )
      for (const p of [{ id: null, name: tr('个人全局') }, ...catalog.projects]) {
        const n = pending.filter((r) => r.project === p.id).reduce((a, r) => a + r.n, 0)
        if (n)
          $('detail').append(
            arrow(p.name + ' · ' + n + tr(' 条'), () => go('memory', { project: p.id || '' })),
          )
      }
    },
    'link',
  )
  bar.append(
    summary,
    button(tr('配置初审'), () => go('curator'), 'link'),
  )
}
function renderSuggestion(article, r) {
  if (r.edit) return displayEdit(article, r)
  const a = r.assessment
  if (!a) {
    if (r.title !== r.body) article.append(el('b', short(r.title, 65)))
    showBody(article, r.body, 140)
    return
  }
  const suggestion = a.verdict === 'rewrite'
  const status =
    r.state === 'confirmed'
      ? a.adopted === 'rewrite'
        ? tr('已采用双语稿')
        : tr('已采用原文')
      : verdicts[a.verdict]
  const row = el('div', '', 'reviewRow')
  row.append(
    chip(status, suggestion ? 'blue' : 'neutral'),
    el('span', locale === 'en' && a.reason_en ? a.reason_en : a.reason),
  )
  if (a.provider) {
    row.append(el('span', [a.provider, a.model].filter(Boolean).join(' · '), 'muted'))
    if (['conflict', 'duplicate'].includes(a.verdict)) {
      const peer = listing.memories.find((m) => m.id === a.related && m.project === r.project)
      if (peer) {
        row.append(
          button(tr('对照相关记忆'), () => {
            dialog(verdicts[a.verdict])
            const compare = el('section')
            compare.id = 'compareMemory'
            const ref = memoryContent(peer, $('language').value)
            for (const [title, entry] of [
              [tr('当前候选'), r],
              [tr('相关记忆'), ref || peer],
            ]) {
              compare.append(el('h3', title + ' · ' + entry.title), el('article', entry.body))
            }
            $('detail').append(compare)
          }),
        )
      } else row.append(el('span', tr('相关记忆已变更，请人工核对。')))
    }
  }
  article.append(row)
  if (suggestion && a.adopted !== 'original') {
    const variant = a.variants[$('language').value]
    const content = el('div', '', 'translation')
    content.lang = $('language').value
    content.append(el('b', variant.title), el('p', variant.body))
    article.append(content)
    const detail = el('details')
    detail.append(el('summary', tr('对照另一语言和原文')))
    const other = a.variants[$('language').value === 'zh-CN' ? 'en' : 'zh-CN']
    detail.append(
      el('b', other.title),
      el('p', other.body),
      el('b', tr('来源原文 · ') + r.title),
      el('p', r.body),
    )
    article.append(detail)
  } else {
    article.append(el('b', short(r.title, 90)))
    const detail = el('details')
    detail.append(el('summary', tr('查看来源原文')), el('p', r.body))
    article.append(detail)
  }
}
function cards() {
  renderReviewNav()
  const word = $('find').value.trim().toLowerCase(),
    kind = $('kind').value
  const records = listing.memories.filter((r) => {
    const rule = ['instruction', 'steering'].includes(r.kind)
    if (!inScope(r)) return false
    if ($('category').value && (rule || !r.categories.includes($('category').value))) return false
    if ($('memoryAgent').value && r.source_id !== $('memoryAgent').value) return false
    if (reviewFilter && (rule || r.state !== 'candidate' || verdict(r) !== reviewFilter)) return false
    const matches =
      !kind ||
      kind === r.kind ||
      (kind === 'rules' && rule) ||
      (kind === 'candidate' && !rule && r.state === 'candidate') ||
      (kind === 'confirmed' && r.state === 'confirmed')
    return (
      matches &&
      [
        r.title,
        r.body,
        label(r.source_id),
        r.assessment?.reason,
        r.assessment?.reason_en,
        ...Object.values(r.edit || r.assessment?.variants || {}).flatMap((v) => [v.title, v.body]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(word)
    )
  })
  $('pending').textContent = records.length + tr(' 条')
  $('memories').replaceChildren()
  for (const r of records) {
    const confirmed = r.state === 'confirmed'
    const rule = ['instruction', 'steering'].includes(r.kind)
    const article = el('article', '', focus === r.id ? 'active' : '')
    article.id = r.id
    const meta = el('div', '', 'meta')
    const kindName = {
      native: tr('原生'),
      manual: tr('摘取'),
      instruction: tr('规则'),
      steering: tr('引导'),
    }[r.kind]
    meta.append(
      el('span', label(r.source_id) + ' · ' + (r.project ? tr('项目') : tr('全局')) + ' · ' + kindName),
      el(
        'span',
        rule ? tr('只读') : confirmed ? tr('已确认') : tr('待确认'),
        confirmed ? 'chip done' : 'chip',
      ),
    )
    meta.firstChild.prepend(avatar(r.source_id))
    article.append(meta)
    if (!rule) article.append(tagList(r))
    renderSuggestion(article, r)
    if (!rule) article.append(warning(r))
    if (r.origin) meta.append(el('span', r.origin.toUpperCase(), 'chip'))
    if (r.conflict && !r.preferred && !r.stale)
      article.append(
        button(t('选择这个来源', 'Choose this source'), () => {
          dialog(t('选择冲突版本', 'Resolve conflicting sources'))
          $('detail').append(
            el(
              'p',
              t(
                '同一范围内其他冲突来源将暂停使用。已确认的版本可恢复分发，待确认的版本仍需单独审核。',
                'Other variants in this scope will be paused. Approved versions may resume delivery. Candidates still need review.',
              ),
            ),
            el('article', r.body),
            button(
              t('确认选择', 'Select source'),
              async () => {
                await api('variant', { project: r.project, id: r.id, token: r.reviewToken }, true)
                $('dialog').close()
                await refreshCatalog()
                await load()
              },
              'primary',
            ),
          )
        }),
      )
    for (const e of r.evidence) {
      if (e.state === 'resolved')
        article.append(
          button((e.message ? tr('↖ 原文 · ') : tr('↖ 会话 · ')) + short(e.title, 32), async () => {
            $('search').value = ''
            $('filter').value = ''
            await go('sessions', { project: project(), id: e.session, message: e.message })
            if (!e.message) $('thread').scrollIntoView({ block: 'nearest' })
          }),
        )
    }
    if (r.stale) article.append(empty(tr('上次同步不完整，已暂停召回。')))
    if (!rule && !confirmed) {
      const actions = el('div', '', 'actions')
      const review = async (action, choice) => {
        const version = request
        const stamp = r.assessment?.stamp
        for (const b of actions.children) b.disabled = true
        try {
          await api(
            'review',
            { project: r.project, id: r.id, action, stamp, choice, token: r.reviewToken },
            true,
          )
          if (version === request) {
            const next = await api('catalog')
            if (version !== request) return
            catalog = next
            banner($('memoryBanner'), false)
            focus = null
            await load()
          }
        } finally {
          for (const b of actions.children) b.disabled = false
        }
      }
      if (r.eligible) {
        if (r.edit)
          actions.append(
            button(t('确认手动稿', 'Approve edit'), () => review('confirmed', 'edit'), 'primary'),
          )
        else if (!r.assessment) actions.append(button(tr('确认'), () => review('confirmed'), 'primary'))
        else {
          if (r.assessment.verdict === 'rewrite')
            actions.append(button(tr('采用双语稿'), () => review('confirmed', 'rewrite'), 'primary'))
          actions.append(
            button(
              tr('确认原文'),
              () => {
                dialog(tr('确认使用原文'))
                $('detail').append(
                  el('p', tr('确认后将使用原始内容。请检查过时信息、敏感值及适用范围。')),
                  el('article', r.body),
                  button(
                    tr('确认原文'),
                    () => {
                      $('dialog').close()
                      return review('confirmed', 'original')
                    },
                    'primary',
                  ),
                )
              },
              '',
            ),
          )
        }
      }
      tools.actions(article, r, actions)
      actions.append(button(tr('拒绝'), () => review('rejected'), ''))
      article.append(actions)
    } else if (confirmed && !rule) {
      const bar = el('div', '', 'actions')
      tools.actions(article, r, bar)
      article.append(bar)
    }
    $('memories').append(article)
  }
  if (!records.length) $('memories').append(empty(tr('没有符合条件的记忆或规则。')))
}
async function load(wanted = session, message = null, linked = focus) {
  const seq = ++request
  detailVersion++
  const data = await api('list', { q: $('search').value.trim(), source: $('filter').value })
  if (seq !== request) return
  listing = data
  if (view === 'memory') {
    if (linked && project() && listing.memories.some((r) => r.id === linked && !r.project)) {
      includeGlobal = true
      banner($('memoryBanner'), false)
    }
    cards()
    if (linked) $(linked)?.scrollIntoView({ block: 'center' })
    return
  }
  await select(data.sessions.some((s) => s.id === wanted) ? wanted : data.sessions[0]?.id, message, linked)
}
$('bind').onclick = () => {
  const origin = project()
  const p = catalog.projects.find((p) => p.id === origin)
  dialog(tr('项目绑定'))
  if (origin.startsWith('u-')) {
    const list = el('select')
    list.add(new Option(tr('选择目标项目'), ''))
    for (const to of catalog.projects.filter((p) => p.path && p.id.startsWith('p-')))
      list.add(new Option(to.path, to.id))
    $('detail').append(
      empty(
        p.name +
          '　' +
          p.chats +
          tr(' 段会话，') +
          p.records +
          tr(' 份材料。整个来源分组将归入目标项目，记忆仍需确认。'),
      ),
      list,
      button(
        tr('确认绑定'),
        async () => {
          if (!list.value) return
          await api('bind', { target: list.value }, true)
          $('dialog').close()
          $('filter').value = $('search').value = $('find').value = $('kind').value = ''
          await update(list.value)
        },
        'primary',
      ),
    )
  } else {
    $('detail').append(empty(tr('解除后，原分组回到待分配区，来自该分组的记忆需要重新确认。')))
    for (const item of catalog.bindings.filter((b) => b.target === origin)) {
      $('detail').append(
        button(tr('解除 · ') + item.label, async () => {
          await api('bind', { origin: item.origin, target: null }, true)
          $('dialog').close()
          await update(item.origin)
        }),
      )
    }
  }
}
let view = 'overview',
  selected = '',
  agent = '',
  scope = '',
  inventory,
  globalData,
  page = 1
const pageSize = 12
const resources = () => view === 'mcp' || view === 'skill'
const tab = (name) => document.querySelector('[data-view="' + name + '"]')
const states = {
  configured: tr('已配置'),
  installed: tr('已发现'),
  check: tr('待核实'),
  disabled: tr('已禁用'),
}
const live = (r) => r.status === 'configured' || r.status === 'installed'
const order = ['codex', 'claude', 'opencode', 'kiro', 'workbuddy']
const named = (id, fn) => {
  const b = button(label(id), fn, 'named')
  b.prepend(avatar(id))
  return b
}
function arrow(text, fn) {
  const b = button(text, fn)
  b.append(icon('right'))
  return b
}
const chip = (text, cls = '') => el('span', text, 'chip ' + cls)
const lines = (title, detail) => {
  const wrap = el('div', '', 'lines')
  wrap.append(typeof title === 'string' ? el('b', title) : title, el('small', detail))
  wrap.title = detail
  return wrap
}
function sourceDetails(s) {
  dialog(s.label + tr(' · 数据来源'))
  $('detail').append(
    el(
      'p',
      [
        num(s.sessions) + tr(' 段会话，') + num(s.messages) + tr(' 条消息'),
        s.memories + tr(' 份原生记忆，') + s.rules + tr(' 份规则或引导'),
        tr('最近成功同步　') + (date(s.synced) || tr('尚无')),
        s.failed ? tr('同步问题　') + Object.keys(JSON.parse(s.issues)).join(' / ') : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  )
  for (const type of ['mcp', 'skill']) {
    $('detail').append(
      arrow(type === 'mcp' ? tr('查看 MCP 服务') : tr('查看 Skills 技能'), () => go(type, { agent: s.id })),
    )
  }
  $('detail').append(el('h3', tr('项目分布')))
  for (const p of catalog.projects) {
    const r = p.distribution.find((a) => a.source === s.id)
    if (r)
      $('detail').append(
        arrow((p.path || p.name) + ' · ' + r.sessions + tr(' 段会话，') + r.memories + tr(' 份记忆'), () =>
          go(r.sessions ? 'sessions' : 'memory', { project: p.id, agent: s.id }),
        ),
      )
  }
}
function sourceTarget(s, type) {
  const candidates = catalog.projects
    .map((p) => ({ p, n: p.distribution.find((d) => d.source === s.id)?.[type] || 0 }))
    .sort((a, b) => b.n - a.n)
  return candidates[0]?.n ? candidates[0].p.id : ''
}
function overview() {
  banner($('homeBanner'), true)
  const list = catalog.sources
  const items = globalData?.items || []
  const count = (type, id) =>
    globalData ? items.filter((r) => live(r) && r.type === type && (!id || r.agent === id)).length : null
  const sum = (k) => list.reduce((acc, s) => acc + s[k], 0)
  const metrics = $('metrics')
  metrics.replaceChildren()
  for (const [dest, name, n, symbol] of [
    ['sessions', tr('会话总数'), sum('sessions'), 'chat'],
    ['memory', tr('原生记忆'), sum('memories'), 'brain'],
    ['mcp', tr('MCP 服务'), count('mcp'), 'plug'],
    ['skill', tr('Skills 技能'), count('skill'), 'layers'],
  ]) {
    const b = button('', () => go(dest, { activeOnly: true }), 'metric ' + dest)
    const tile = el('i')
    tile.append(icon(symbol))
    const text = el('div')
    text.append(el('span', name), el('strong', n === null ? '—' : num(n)))
    b.append(tile, text, icon('right'))
    metrics.append(b)
  }
  $('agentCount').textContent = tr('全局资源 · 按 Agent 统计')
  const rows = list.map((s) => {
    const cell = (n, fn) =>
      n === null ? '—' : n > 0 ? button(num(n), fn, 'numeric') : el('span', '0', 'muted')
    return [
      named(s.id, () => sourceDetails(s)),
      cell(s.sessions, () => go('sessions', { project: sourceTarget(s, 'sessions'), agent: s.id })),
      cell(s.memories, () => go('memory', { project: sourceTarget(s, 'memories'), agent: s.id })),
      cell(count('mcp', s.id), () => go('mcp', { agent: s.id, activeOnly: true })),
      cell(count('skill', s.id), () => go('skill', { agent: s.id, activeOnly: true })),
      chip(
        s.failed ? tr('待检查') : catalog.status.busy ? tr('同步中') : tr('已同步'),
        s.failed ? '' : 'done',
      ),
      arrow(tr('详情'), () => sourceDetails(s)),
    ]
  })
  $('sources').replaceChildren(
    table(
      ['Agent', tr('会话'), tr('原生记忆'), tr('MCP 服务'), 'Skills', tr('同步状态'), ''],
      rows,
      catalog.status.busy ? tr('正在建立索引…') : tr('暂无来源，请重新同步。'),
    ),
  )
  $('active').replaceChildren()
  if (!rows.length && workspace?.space) {
    const prompt = el('div', '', 'spaceRow')
    prompt.append(
      el('span', t('本空间还没有同步来源。', 'No sources synced in this space.')),
      button(t('管理来源与归属', 'Manage sources'), () => go('spaces')),
    )
    $('sources').replaceChildren(prompt)
  }
  const top = catalog.projects.filter((p) => !p.id.startsWith('u-')).slice(0, 4)
  for (const p of top) {
    const b = button('', () => go(p.chats ? 'sessions' : 'memory', { project: p.id }), 'projectRow')
    const name = el('b', p.name)
    name.title = p.path || p.name
    const meter = el('progress')
    meter.max = top[0].chats || 1
    meter.value = p.chats
    b.append(icon('folder'), name, meter, el('span', num(p.chats) + tr(' 段')), icon('right'))
    $('active').append(b)
  }
  if (!top.length) $('active').append(el('div', tr('暂无已归属项目'), 'blank'))
  distribution(list)
}
function projects() {
  const filter = $('projectFilter').value,
    q = $('projectFind').value.toLowerCase().trim()
  const rows = catalog.projects.filter(
    (p) =>
      (!filter || (filter === 'pending') === p.id.startsWith('u-')) &&
      (p.name + ' ' + p.path).toLowerCase().includes(q),
  )
  $('projectCount').textContent = rows.length + tr(' 项')
  $('projectTable').replaceChildren(
    table(
      [tr('项目名称'), 'Agent', tr('会话'), tr('记忆与规则'), tr('管理')],
      rows.map((p) => {
        const group = el('div', '', 'group')
        for (const d of p.distribution) {
          const b = button(
            '',
            () => go(d.sessions ? 'sessions' : 'memory', { project: p.id, agent: d.source }),
            'mini',
          )
          b.title = label(d.source)
          b.setAttribute('aria-label', b.title)
          b.append(avatar(d.source))
          group.append(b)
        }
        const pending = p.id.startsWith('u-'),
          bound = catalog.bindings.some((b) => b.target === p.id)
        return [
          lines(
            button(p.name, () => go(p.chats ? 'sessions' : 'memory', { project: p.id }), 'titleLink'),
            p.path || (pending ? tr('待分配') : catalog.demo ? tr('示例项目') : tr('独立会话')),
          ),
          group,
          button(num(p.chats), () => go('sessions', { project: p.id }), 'numeric'),
          button(num(p.records), () => go('memory', { project: p.id }), 'numeric'),
          pending || bound
            ? button(pending ? tr('绑定项目') : tr('管理绑定'), async () => {
                await go('memory', { project: p.id })
                $('bind').click()
              })
            : arrow(tr('进入'), () => go(p.chats ? 'sessions' : 'memory', { project: p.id })),
        ]
      }),
    ),
  )
}
function resourceDetail(row) {
  dialog(row.name)
  const d = $('detail')
  d.append(named(row.agent, () => go(view, { agent: row.agent, project: scope })))
  if (row.description) d.append(el('p', row.description))
  d.append(
    el(
      'p',
      [
        (row.scope === 'project' ? tr('项目级') : tr('个人全局')) + ' · ' + states[row.status],
        row.protocol ? tr('传输方式　') + row.protocol : '',
        row.status === 'check' ? tr('需在 Agent 中核对插件、项目授权或具体配置。') : '',
      ]
        .filter(Boolean)
        .join('\n'),
    ),
  )
  d.append(el('h3', tr('配置来源')))
  d.append(el('code', row.source))
  for (const path of row.origins || [])
    if (path !== row.source) d.append(el('code', path + tr('（同名来源）')))
  d.append(empty(tr('只读本地配置。实际可用性取决于 Agent 设置、权限及运行环境。')))
}
function showResources(reset = true) {
  if (!inventory || !resources()) return
  if (reset) page = 1
  const list = inventory.items.filter((r) => r.type === view)
  const state = $('resourceStatus').value
  const inScope = (r) => (!state || state === r.status) && (!$('level').value || $('level').value === r.scope)
  const q = $('resourceSearch').value.toLowerCase().trim()
  const tabs = $('agents')
  tabs.replaceChildren()
  for (const id of ['', ...catalog.sources.map((s) => s.id)]) {
    const act = () => {
      agent = id
      showResources()
    }
    const b = id ? named(id, act) : button(tr('全部 Agent'), act, 'named')
    b.setAttribute('aria-pressed', id === agent)
    const count = list.filter((r) => inScope(r) && (!id || r.agent === id)).length
    b.append(el('small', num(count)))
    tabs.append(b)
  }
  const current = tabs.querySelector('[aria-pressed=true]')
  if (current && tabs.scrollWidth > tabs.clientWidth)
    tabs.scrollLeft = Math.max(0, current.offsetLeft - tabs.offsetLeft - 15)
  const rows = list.filter(
    (r) =>
      (!agent || r.agent === agent) &&
      inScope(r) &&
      [r.name, r.source, r.description, label(r.agent), r.protocol, ...(r.origins || [])]
        .join(' ')
        .toLowerCase()
        .includes(q),
  )
  const start = (page - 1) * pageSize
  const data = rows.slice(start, start + pageSize).map((r) => {
    const name = button(r.name, () => resourceDetail(r), 'titleLink')
    const b = named(r.agent, () => {
      agent = r.agent
      showResources()
    })
    const src = el('code', r.source)
    src.title = r.source
    return [
      name,
      b,
      r.scope === 'project' ? chip(tr('项目级'), 'blue') : tr('个人全局'),
      ...(view === 'mcp' ? [r.protocol] : []),
      src,
      chip(states[r.status], live(r) ? 'done' : r.status === 'disabled' ? 'neutral' : ''),
      arrow(tr('详情'), () => resourceDetail(r)),
    ]
  })
  $('inventory').replaceChildren(
    table(
      [
        view === 'mcp' ? tr('服务名称') : tr('技能名称'),
        'Agent',
        tr('范围'),
        ...(view === 'mcp' ? [tr('传输')] : []),
        tr('配置来源'),
        tr('状态'),
        '',
      ],
      data,
      tr('没有匹配的资源。请调整筛选条件或检查本地配置。'),
    ),
  )
  $('resourceCount').textContent = rows.length + tr(' 条')
  $('pageLabel').textContent =
    tr('第 ') + page + ' / ' + Math.max(1, Math.ceil(rows.length / pageSize)) + tr(' 页')
  $('next').disabled = start + pageSize >= rows.length
  $('prev').disabled = page <= 1
  const warn = inventory.issues.filter((i) => !agent || agent === i.agent)
  $('hint').textContent =
    (view === 'mcp'
      ? tr('依据本地配置列出服务，未启动服务或检测连接。')
      : tr('依据本地 SKILL.md 列出技能，点击名称查看说明。')) + tr(' 同一 Agent 的同名条目已合并。')
  if (warn.length)
    $('hint').append(
      button(warn.length + tr(' 项读取提示'), () => {
        dialog(tr('读取提示'))
        for (const w of warn)
          $('detail').append(
            el(
              'p',
              label(w.agent) +
                ' · ' +
                w.source +
                ' · ' +
                {
                  extension: tr('扩展读取失败，请检查本机安装及权限'),
                  format: tr('配置格式无法解析'),
                  limit: tr('目录条目过多'),
                  read: tr('文件不可读或超出目录范围'),
                }[w.reason],
            ),
          )
      }),
    )
}

function status() {
  const { busy, error, source } = catalog.status
  $('sync').setAttribute('aria-label', tr('重新同步'))
  $('sync').disabled = busy
  $('sync').querySelector('span').textContent = busy ? tr('同步中') : tr('重新同步')
  const latest = Math.max(0, ...catalog.sources.map((s) => s.synced || 0))
  $('last').textContent = busy
    ? tr('正在读取 ') + (catalog.sources.find((s) => s.id === source)?.label || tr('本地数据'))
    : latest
      ? tr('上次同步　') + date(latest)
      : tr('等待同步')
  const problems = catalog.sources.filter((s) => s.failed).map((s) => s.label)
  const note = problems.length
    ? problems.join(locale === 'en' ? ', ' : '、') + tr(' 读取不完整，已保留上次索引。')
    : error
      ? tr('同步未完成，请重试。')
      : ''
  $('status').hidden = !note
  $('status').textContent = note
}
async function go(dest, opts = {}) {
  if (dest !== 'spaces') $('spaces').replaceChildren()
  if (dest === 'personal') {
    dest = 'memory'
    opts.project = ''
  }
  if (dest !== 'report') report.hide()
  if (dest !== 'insights') insights.hide()
  const seq = ++request
  detailVersion++
  clearTimeout(searchTimer)
  $('dialog').close()
  $('app').classList.remove('mobileNav')
  if (dest !== 'curator') curator.hide()
  if (['curator', 'report'].includes(view) && view !== dest) await refreshCatalog()
  if (seq !== request) return
  const previous = view
  view = dest
  if (previous !== dest) window.scrollTo(0, 0)
  for (const b of document.querySelectorAll('[data-view]')) {
    if (b === tab(view)) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  }
  $('current').textContent = tab(view).textContent
  $('title').textContent = view === 'overview' ? tr('工作台概览') : $('current').textContent
  document.title = [workspace?.name, $('title').textContent, 'ChatRoots'].filter(Boolean).join(' · ')
  $('parent').textContent =
    resources() || view === 'delivery'
      ? tr('Agent 资源')
      : workspace?.space
        ? workspace.name + t('空间', ' space')
        : tr('工作空间')
  const target = resources() ? 'resources' : dest
  if (target !== 'sessions') $('thread').replaceChildren()
  if (target !== 'memory') $('memories').replaceChildren()
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== target
  $('scope').hidden = !['sessions', 'memory', 'resources'].includes(target)
  $('context').hidden = dest !== 'memory'
  $('bind').hidden = true
  $('hint').textContent = ''
  const set = $('project')
  if (!$('scope').hidden) {
    const ext = resources()
    const valid = catalog.projects.filter((p) => !ext || catalog.demo || p.path.startsWith('~/'))
    const scopeId = opts.project ?? (ext ? '' : selected || valid[0]?.id || '')
    set.replaceChildren()
    if (ext) set.add(new Option(tr('个人全局'), ''))
    for (const p of valid) {
      const duplicate = valid.filter((a) => a.name === p.name).length > 1
      set.add(new Option((duplicate ? p.path : p.name) + (ext ? '' : ' · ' + p.chats + tr(' 段')), p.id))
    }
    if (dest === 'memory') set.add(new Option(tr('个人全局'), ''))
    if ([...set.options].some((o) => o.value === scopeId)) set.value = scopeId
    set.title = valid.find((p) => p.id === project())?.path || tr('个人全局')
  }
  if (dest === 'spaces') return workspace.show()
  if (dest === 'report') return report.show(catalog, opts.batch, { scope: opts.scope })
  if (dest === 'insights') return insights.show(catalog, opts)
  if (dest === 'curator') return curator.show(catalog, opts.batch)
  if (dest === 'delivery') return showDelivery(api, go, catalog)
  if (dest === 'projects') return projects()
  if (resources() || view === 'overview') {
    if (resources()) {
      scope = project()
      agent = opts.agent || ''
      if (!opts.preserve) {
        $('resourceSearch').value = $('level').value = ''
        $('resourceStatus').replaceChildren(new Option(tr('全部状态'), ''))
        for (const [val, name] of Object.entries(states))
          if (val !== (dest === 'mcp' ? 'installed' : 'configured'))
            $('resourceStatus').add(new Option(name, val))
        if (opts.activeOnly) $('resourceStatus').value = dest === 'mcp' ? 'configured' : 'installed'
      }
      $('level').hidden = !scope
      if (!scope) $('level').value = ''
      inventory = null
      $('agents').replaceChildren()
      $('inventory').replaceChildren(el('div', tr('正在读取本地配置…'), 'blank'))
      $('resourceCount').textContent = $('pageLabel').textContent = ''
      $('prev').disabled = $('next').disabled = true
    } else overview()
    const root = resources() ? scope : ''
    let data
    try {
      data = (!root && globalData) || (await api('inventory', { project: root }))
    } catch (e) {
      if (seq !== request) return
      if (resources()) $('inventory').replaceChildren(el('div', e.message, 'blank'))
      throw e
    }
    if (seq !== request) return
    if (!root) globalData = data
    if (resources()) {
      inventory = data
      showResources()
    } else overview()
    return
  }
  selected = project()
  if (dest === 'memory') {
    if (!opts.preserve) {
      $('category').value = ''
      includeGlobal = false
    }
    if (!selected) {
      tab('memory').removeAttribute('aria-current')
      tab('personal').setAttribute('aria-current', 'page')
      $('current').textContent = $('title').textContent = workspace?.space
        ? workspace.name + t('空间 · 全局记忆', ' · Global memories')
        : t('个人全局记忆', 'Personal memories')
      document.title = [workspace?.name, $('title').textContent, 'ChatRoots'].filter(Boolean).join(' · ')
    }
    banner($('memoryBanner'), false)
  }
  $('context').disabled = selected.startsWith('u-')
  $('bind').hidden = !(selected.startsWith('u-') || catalog.bindings.some((b) => b.target === selected))
  if (selected.startsWith('g-'))
    $('hint').textContent = tr('仅包含该来源未指定项目的会话。此处摘取的记忆仅在本分组内使用。')
  if (selected.startsWith('u-')) $('hint').textContent = tr('此来源的项目尚未确定。绑定项目后可审核记忆。')
  const oldKind = $('kind').value
  for (const k of ['filter', 'memoryAgent']) {
    const control = $(k)
    control.replaceChildren(new Option(tr('全部 Agent'), ''))
    for (const s of catalog.sources) control.add(new Option(s.label, s.id))
    if (k === 'memoryAgent') control.add(new Option(tr('手动摘取'), 'manual'))
    if (opts.agent) control.value = opts.agent
  }
  if (!opts.preserve) reviewFilter = ''
  if (!opts.preserve) $('find').value = $('search').value = $('kind').value = ''
  else $('kind').value = oldKind
  for (const k of ['list', 'thread', 'memories', 'pending', 'count', 'source']) $(k).replaceChildren()
  listing = null
  focus = opts.focus || null
  if (dest === 'memory') $('filter').value = ''
  $('related').hidden = true
  await load(opts.id || null, opts.message || null, focus)
}
async function openMemory(id) {
  await go('memory', { project: project(), focus: id })
}
let synced = false,
  updateId = 0
async function update(preferred) {
  clearTimeout(poll)
  const id = ++updateId
  const data = await api('catalog', { project: '' })
  if (id !== updateId) return
  catalog = data
  const rank = (s) => {
    const i = order.indexOf(key(s.id))
    return i === -1 ? order.length : i
  }
  catalog.sources.sort((a, b) => rank(a) - rank(b))
  $('gate').hidden = true
  $('app').hidden = false
  $('mode').textContent = catalog.demo ? tr('示例数据') : tr('本机私有')
  status()
  if (catalog.status.busy) {
    poll = setTimeout(() => update(), 900)
    if (synced) return
  }
  const last = data.latestBatch
  if (
    !synced &&
    !restore &&
    last?.provider === 'reassessment' &&
    localStorage.getItem('chatroots-seen-review-' + (workspace?.space || 'legacy')) !== last.id
  )
    view = 'report'
  const keep = synced && !preferred
  synced = true
  if (!catalog.status.busy) globalData = null
  if ($('dialog').open && !preferred) {
    $('dialog').addEventListener('close', () => update(), { once: true })
    return
  }
  const chosen = preferred ?? (resources() ? scope : project())
  await go(view, {
    project: chosen,
    preserve: keep,
    agent: keep ? (resources() ? agent : view === 'memory' ? $('memoryAgent').value : $('filter').value) : '',
    id: keep ? session : null,
    focus: keep ? focus : null,
  })
}
for (const b of document.querySelectorAll('[data-view]')) {
  b.title = b.textContent
  b.onclick = () =>
    go(
      b.dataset.view,
      resources() && ['mcp', 'skill'].includes(b.dataset.view) ? { agent, project: scope } : {},
    )
}
$('menu').onclick = () =>
  $('app').classList.toggle(matchMedia('(max-width: 850px)').matches ? 'mobileNav' : 'compact')
$('scrim').onclick = () => $('app').classList.remove('mobileNav')
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('app').classList.remove('mobileNav')
})
$('about').onclick = () => {
  dialog(tr('ChatRoots · 聊源'))
  $('detail').append(
    el(
      'p',
      catalog.demo
        ? tr('当前使用合成数据，与本地索引隔离。')
        : tr('当前服务仅监听本机。会话与记忆以明文保存在本地数据库中，请妥善保管。'),
    ),
    el(
      'p',
      tr('同步只读取本地文件，不修改 Agent，也不会启动 MCP 服务。资源清单按配置推断，不代表连接成功。'),
    ),
    empty('v0.2.0 · Apache 2.0'),
  )
}
$('related').onclick = () => {
  dialog(tr('这段会话的关联记忆'))
  for (const r of listing.memories.filter((r) => r.evidence.some((e) => e.session === session)))
    $('detail').append(arrow(short(r.title || r.body, 80), () => openMemory(r.id)))
}
$('moreProjects').onclick = () => go('projects')
$('sync').onclick = async () => {
  $('sync').disabled = true
  try {
    await api('sync', {}, true)
    await update()
  } catch (e) {
    $('sync').disabled = false
    throw e
  }
}
$('project').onchange = () =>
  go(view, { project: project(), agent: resources() ? agent : '', preserve: resources() })
$('projectFilter').onchange = $('projectFind').oninput = projects
$('resourceSearch').oninput = $('level').onchange = $('resourceStatus').onchange = () => showResources()
$('next').onclick = () => {
  page++
  showResources(false)
  $('agents').scrollIntoView({ block: 'start' })
}
$('prev').onclick = () => {
  page--
  showResources(false)
  $('agents').scrollIntoView({ block: 'start' })
}
$('filter').onchange = () => load(null)
$('search').oninput = () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => load(null), 250)
}
$('kind').onchange = () => {
  reviewFilter = ''
  if (listing) cards()
}
$('category').onchange =
  $('language').onchange =
  $('memoryAgent').onchange =
  $('find').oninput =
    () => {
      if (listing) cards()
    }
$('language').value = locale
$('locale').value = locale
$('locale').onchange = () => {
  localStorage.setItem('chatroots-locale', $('locale').value)
  sessionStorage.setItem('chatroots-return', JSON.stringify({ view, project: project() }))
  // Invalidate in-flight requests from the old locale before navigation cancels them.
  request++
  clearTimeout(poll)
  curator.hide()
  location.reload()
}
const restore = JSON.parse(sessionStorage.getItem('chatroots-return') || 'null')
sessionStorage.removeItem('chatroots-return')
if (restore && [...document.querySelectorAll('[data-view]')].some((b) => b.dataset.view === restore.view))
  view = restore.view
if (token) {
  try {
    workspace = await openSpaces(token)
    token = workspace.token
    if (workspace.space) {
      $('navigation').querySelector('small').textContent = workspace.name + t('空间', ' space')
      tab('personal').lastChild.textContent = t('空间全局', 'Space global')
      $('mode').textContent = workspace.name
    }
    await update(restore?.project)
  } catch (error) {
    lock()
    throw error
  }
} else lock()

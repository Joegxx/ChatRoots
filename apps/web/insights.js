import { $, button, el } from './admin.js'
import { locale } from './i18n.js'
import { t, types, stages, localized, ratings } from './editor.js'
import { picker, summaryCards, scopeLabel } from './report.js'

export function insightsPanel({ api, go }) {
  const root = $('insights')
  let epoch = 0,
    tab = 'decisions',
    scope = '*',
    source = '',
    days = '30',
    selection = 'all'
  function hide() {
    epoch++
    root.replaceChildren()
  }
  async function show(catalog, opts = {}) {
    const id = ++epoch
    if (opts.insightTab) tab = opts.insightTab
    if (opts.insightScope !== undefined) scope = opts.insightScope
    const label = (key) => catalog.sources.find((s) => s.id === key)?.label || t('手动', 'Manual')
    const controls = el('div', '', 'boardHead')
    const tabs = el('div', '', 'subTabs')
    for (const [key, name] of [
      ['decisions', t('决策演进', 'Decision history')],
      ['effect', t('记忆有效性', 'Memory effectiveness')],
    ]) {
      const b = button(
        name,
        () => {
          tab = key
          show(catalog)
        },
        '',
      )
      b.setAttribute('aria-pressed', key === tab)
      tabs.append(b)
    }
    const filters = el('div', '', 'filterLine')
    const scopeInput = picker(
      t('范围', 'Scope'),
      [
        ['*', t('全部范围', 'All scopes')],
        ['', t('个人全局', 'Personal')],
        ...catalog.projects.map((p) => [p.id, scopeLabel(catalog, p.id)]),
      ],
      scope,
    )
    const agent = picker(
      t('来源', 'Source'),
      [
        ['', t('全部来源', 'All sources')],
        ['manual', label('manual')],
        ...catalog.sources.map((s) => [s.id, s.label]),
      ],
      source,
    )
    const window = picker(
      t('统计窗口', 'Period'),
      ['7', '30', '90', '180', '365'].map((n) => [n, t('近 ' + n + ' 天', 'Last ' + n + ' days')]),
      days,
    )
    window.hidden = tab !== 'effect'
    filters.append(scopeInput, agent, window)
    controls.append(tabs, filters)
    scope = scopeInput.value
    source = agent.value
    scopeInput.onchange =
      agent.onchange =
      window.onchange =
        () => {
          scope = scopeInput.value
          source = agent.value
          days = window.value
          selection = 'all'
          return show(catalog)
        }
    root.replaceChildren(controls)
    const data = await api('insights', { scope, source, days })
    if (id !== epoch) return
    if (tab === 'decisions') {
      const decisions = data.decisions
      const groups = new Map()
      for (const r of decisions) {
        const k = JSON.stringify([r.project, r.topic])
        if (!groups.has(k)) groups.set(k, [])
        groups.get(k).push(r)
      }
      const panel = el('section', '', 'panel explain')
      panel.append(
        el('h2', t('是什么改变了决定？', 'What changed the decision?')),
        el(
          'p',
          t(
            '只串联同一范围、同一主题的决策版本。提议、批准记忆和实际执行分别记录。日期为本地记录或确认时间。',
            'The timeline groups revisions by scope and exact topic. A proposal, an approved memory and implementation are distinct. Dates reflect capture or approval.',
          ),
          'subtle',
        ),
        button(t('从会话摘为决策', 'Capture from a session'), () =>
          go('sessions', scope && scope !== '*' ? { project: scope } : {}),
        ),
      )
      root.append(panel)
      const pending = decisions.filter((d) => !d.approved).length
      root.append(
        summaryCards([
          [t('决策主题', 'Topics'), groups.size],
          [t('待核对版本', 'Pending versions'), pending],
          [t('多版本主题', 'Multiple versions'), [...groups.values()].filter((g) => g.length > 1).length],
          [t('原文待核对', 'Source unavailable'), decisions.filter((d) => !d.active || d.broken).length],
        ]),
      )
      if (!groups.size)
        root.append(
          el(
            'div',
            t(
              '暂无已标记的决策。在会话中选择“摘为决策”，或编辑一条记忆并勾选“决策”。',
              'No decisions tagged yet. Capture a decision from a message or select Decision in the memory editor.',
            ),
            'panel blank',
          ),
        )
      for (const group of groups.values()) {
        const card = el('article', '', 'panel eventGroup')
        const heading = el('div', '', 'heading')
        heading.append(el('h2', group[0].topic), el('span', scopeLabel(catalog, group[0].project)))
        card.append(heading)
        for (const r of group) {
          const item = el('div', '', 'eventRow')
          const meta = el('div', '', 'batchMeta')
          meta.append(
            el('time', new Date(r.at).toLocaleString(locale)),
            el('span', stages[r.stage], 'chip blue'),
            el(
              'span',
              r.state === 'superseded'
                ? t('历史版本', 'Older version')
                : r.approved
                  ? t('记忆已确认', 'Memory approved')
                  : t('待确认', 'Pending'),
            ),
            el('span', label(r.source)),
          )
          const copy = localized(r.variants) || r
          item.append(meta, el('p', copy.body))
          if (r.rationale) item.append(el('p', t('决策依据 · ', 'Rationale · ') + r.rationale, 'muted'))
          if (r.broken || !r.active)
            item.append(
              el(
                'small',
                t('来源暂不可用，保留历史决定。', 'Source unavailable. Historical decision retained.'),
                'problem',
              ),
            )
          const actions = el('div', '', 'actions')
          if (r.active && r.state !== 'superseded')
            actions.append(
              button(t('查看或修订', 'View or edit'), () =>
                go('memory', { project: r.project || '', focus: r.id }),
              ),
            )
          for (const link of r.links.filter((l) => l.state === 'resolved'))
            actions.append(
              button(t('会话证据', 'Source session'), () =>
                go('sessions', { project: r.project, id: link.session, message: link.message }),
              ),
            )
          item.append(actions)
          card.append(item)
        }
        root.append(card)
      }
      return
    }
    const { counts: c, records, log } = data
    const rated = c.helpful + c.unhelpful + c.outdated
    root.append(
      summaryCards([
        [t('已确认', 'Approved'), c.approved, t('待确认 ', 'Pending ') + c.pending],
        [t('当前可用', 'Available now'), c.usable, t('引用异常 ', 'Broken links ') + c.broken],
        [t('证据可追溯', 'Linked to sources'), c.withEvidence, t('当前已确认版本', 'Current approvals')],
        [
          t('反馈有帮助', 'Rated helpful'),
          rated ? c.helpful + ' / ' + rated : '—',
          rated ? t('按已评价版本统计', 'Rated versions only') : t('尚无反馈', 'No ratings yet'),
        ],
      ]),
    )
    const panel = el('section', '', 'panel explain')
    panel.append(
      el('h2', t('使用与反馈', 'Use and feedback')),
      el(
        'p',
        [
          t('近 ' + days + ' 天', 'Last ' + days + ' days'),
          t('确认 ', 'Approved ') + (log.confirmed || 0),
          t('拒绝 ', 'Rejected ') + (log.rejected || 0),
          t('当前版本复制 ', 'Current version copies ') + c.copies,
          t('涉及记忆 ', 'Memories copied ') + c.copied,
          t('当前版本分发 ', 'Current version outputs ') + c.delivered,
        ].join('　·　'),
      ),
      el(
        'p',
        t(
          '上方是当前状态。下方按每个已确认版本的最新反馈统计。复制与分发分别统计剪贴板操作和客户端输出，无法推断 Agent 是否使用或任务是否成功。',
          'Current state is shown above. Ratings reflect the latest feedback per approved version. Copies and delivery track clipboard actions and client outputs separately. Agent use and task outcomes are unknown.',
        ),
        'subtle',
      ),
    )
    root.append(panel)
    const list = el('section', '', 'panel insightList')
    const by = picker(
      t('反馈与证据', 'Feedback and sources'),
      [
        ['all', t('全部已确认', 'All approved')],
        ['broken', t('引用异常', 'Broken references')],
        ['none', t('未评价', 'Not rated')],
        ...Object.entries(ratings),
      ],
      selection,
    )
    const head = el('div', '', 'heading')
    head.append(el('h2', t('逐条核对', 'Review individual memories')), by)
    const body = el('div')
    list.append(head, body)
    root.append(list)
    function draw() {
      selection = by.value
      body.replaceChildren()
      const rows = records.filter(
        (r) =>
          r.state === 'confirmed' &&
          (selection === 'all' ||
            (selection === 'broken' ? r.broken : selection === (r.feedback?.value || 'none'))),
      )
      if (!rows.length)
        body.append(el('p', t('没有符合筛选条件的已确认记忆。', 'No matching approved memories.'), 'blank'))
      for (const r of rows) {
        const line = el('div', '', 'recordLine')
        const meta = el('div')
        meta.append(
          el('b', localized(r.titles) || r.title),
          el(
            'div',
            [scopeLabel(catalog, r.project), label(r.source), ...r.categories.map((k) => types[k])].join(
              ' · ',
            ),
            'subtle',
          ),
        )
        const status = r.missing
          ? t('原文缺失', 'Missing source')
          : r.broken
            ? t('引用待核对', 'Check links')
            : r.usable
              ? t('可用', 'Available')
              : t('已暂停', 'Paused')
        line.append(
          meta,
          el('span', status, 'chip ' + (r.usable ? 'done' : 'warn')),
          el('span', t('复制 ', 'Copies ') + r.copies + ' · ' + t('分发 ', 'Sent ') + r.delivered),
          el('span', ratings[r.feedback?.value] || t('未评价', 'Not rated')),
          button(t('反馈 / 修订', 'Rate / edit'), () =>
            go('memory', { project: r.project || '', focus: r.id }),
          ),
        )
        body.append(line)
      }
    }
    by.onchange = draw
    draw()
  }
  return { show, hide }
}

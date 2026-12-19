import { $, el, button } from './admin.js'
import { locale } from './i18n.js'
import { highlight, t, content, verdict, warning, tagList, types, localized } from './editor.js'

export const scopeLabel = (catalog, key) => {
  if (key === null) return t('个人全局', 'Personal')
  const p = catalog.projects.find((v) => v.id === key)
  if (!p) return t('未归属', 'Unassigned')
  return catalog.projects.filter((v) => v.name === p.name).length > 1
    ? p.path || p.name + ' · ' + p.id.slice(-5)
    : p.name
}
export function picker(name, options, current) {
  const select = el('select')
  select.setAttribute('aria-label', name)
  for (const [key, label] of options) select.add(new Option(label, key))
  if (current !== undefined && options.some(([key]) => key === current)) select.value = current
  return select
}
export function summaryCards(stats) {
  const bar = el('div', '', 'statGrid')
  for (const [name, n, desc] of stats) {
    const box = el('div')
    box.append(el('span', name), el('strong', String(n)))
    if (desc) box.append(el('small', desc))
    bar.append(box)
  }
  return bar
}
export function reviewReport({ api, dialog, go, tools, verdicts, refreshCatalog }) {
  let gen = 0,
    timer
  const root = $('report')
  function draftColumn(row, label, language) {
    const block = el('section', '', 'draftColumn')
    const a = row.assessment
    const copy = localized(row.edit || a?.variants, language)
    const heading = el('div', '', 'batchMeta')
    heading.append(el('b', label), el('span', verdicts[verdict(row)], 'chip'), tagList(row))
    block.append(heading)
    if (copy) block.append(el('b', copy.title), el('p', copy.body))
    else block.append(el('p', t('本次建议未生成改写稿', 'No rewritten draft for this recommendation.')))
    if (a) block.append(el('p', locale === 'en' && a.reason_en ? a.reason_en : a.reason, 'subtle'))
    if (row.omissions.length)
      block.append(el('small', t('标识提醒 ', 'Identifier warnings ') + row.omissions.length, 'problem'))
    return block
  }
  function hide() {
    gen++
    clearTimeout(timer)
    root.replaceChildren()
  }
  async function show(catalog, batch = '', filters = {}, saved = new Map()) {
    const tick = ++gen
    clearTimeout(timer)
    const report = await api('report', { batch })
    if (tick !== gen) return
    const { runs, selected, rows, counts, states, archives } = report
    const run = runs.find((r) => r.id === selected)
    const compared = rows.filter((r) => r.previous)
    const changed = (r) => r.previous && verdict(r) !== r.previous.assessment.verdict
    const flaggedBefore = (r) => !!r.previous?.omissions.length
    const prior = compared.filter(flaggedBefore)
    const changedRows = compared.filter(changed)
    if (compared.length)
      rows.sort(
        (a, b) =>
          Number(!!b.omissions.length) - Number(!!a.omissions.length) ||
          Number(flaggedBefore(b)) - Number(flaggedBefore(a)) ||
          Number(!!changed(b)) - Number(!!changed(a)),
      )
    const pending = rows.filter((r) => r.state === 'candidate')
    const fmt = (r) =>
      r.id === 'legacy'
        ? t('历史初审', 'Earlier reviews')
        : new Date(r.started).toLocaleString(locale) +
          ' · ' +
          (r.provider === 'reassessment' ? t('重新评审', 'Reassessment') : r.provider) +
          (r.model ? ' · ' + r.model : '')
    const phases = {
      running: t('整理中', 'Running'),
      finished: t('已完成', 'Finished'),
      failed: t('未完成', 'Failed'),
      interrupted: t('已中断', 'Interrupted'),
      cancelled: t('已停止', 'Stopped'),
    }
    const heading = el('div', '', 'boardHead')
    const batchSelect = picker(
      t('整理批次', 'Review batch'),
      [
        ['pending', t('所有待确认记忆', 'All pending memories')],
        ...runs.map((r) => [r.id, fmt(r) + ' · ' + r.done + '/' + r.total]),
      ],
      selected,
    )
    batchSelect.id = 'batchSelect'
    batchSelect.onchange = () => show(catalog, batchSelect.value)
    heading.append(
      batchSelect,
      button(t('前往初审', 'Open curator'), () => go('curator'), ''),
    )
    if (
      run &&
      run.phase !== 'running' &&
      pending.some((r) => r.assessment && !r.edit && !r.stale && !r.broken && (!r.conflict || r.preferred))
    )
      heading.append(
        button(t('重新评审本批', 'Reassess batch'), () => go('curator', { batch: selected }), 'primary'),
      )
    const total = run?.total ?? rows.length
    const stats = run
      ? counts
      : pending.reduce((a, r) => {
          const k = verdict(r)
          a[k] = (a[k] || 0) + 1
          return a
        }, {})
    const needsCheck = (r) =>
      !r.eligible ||
      !!r.conflict ||
      r.independent ||
      r.categories.includes('decision') ||
      r.omissions.length ||
      ['conflict', 'check', 'duplicate'].includes(verdict(r))
    const risk = pending.filter(needsCheck).length
    const cards = summaryCards([
      [
        run ? t('本批已整理', 'Processed') : t('待处理总数', 'Queue'),
        run ? run.done + ' / ' + total : total,
        run ? phases[run.phase] : t('按版本去重', 'Distinct versions'),
      ],
      [t('待确认', 'Pending'), pending.length, t('含需核对项', 'Includes flagged items')],
      [
        t('建议改写', 'Rewrites'),
        stats.rewrite || 0,
        t('保留原文', 'Keep original') + ' ' + (stats.keep || 0),
      ],
      [
        t('需要留意', 'Needs attention'),
        risk,
        t('标识缺失、冲突或引用异常等', 'Identifiers, conflicts or evidence'),
      ],
    ])
    const info = el(
      'p',
      Object.entries(stats)
        .map(([k, n]) => (verdicts[k] || k) + ' ' + n)
        .join('　·　'),
      'subtle',
    )
    const panel = el('section', '', 'panel batchPanel')
    const options = el('div', '', 'filterLine')
    const selectedScopes = [...new Set(rows.map((r) => r.project))]
    if (filters.scope != null && filters.scope !== '*' && !selectedScopes.includes(filters.scope || null))
      selectedScopes.push(filters.scope || null)
    const scope = picker(
      t('范围', 'Scope'),
      [['*', t('全部范围', 'All scopes')], ...selectedScopes.map((k) => [k || '', scopeLabel(catalog, k)])],
      filters.scope,
    )
    const vs = picker(
      t('初审结果', 'Verdict'),
      [
        ['', t('全部建议', 'All verdicts')],
        ...(compared.length
          ? [
              ['prior', t('旧稿有标识提醒', 'Previously flagged')],
              ['changed', t('建议已变化', 'Changed verdict')],
            ]
          : []),
        ['ready', t('可快捷采纳', 'Ready to approve')],
        ['flagged', t('需要留意', 'Needs attention')],
        ['omitted', t('标识可能遗漏', 'Missing identifiers')],
        ['broken', t('证据异常', 'Source issues')],
        ...Object.entries(verdicts),
      ],
      filters.v,
    )
    const visibleState = picker(
      t('状态', 'Status'),
      [
        ['candidate', t('待确认', 'Pending')],
        ['confirmed', t('已确认', 'Approved')],
        ['', t('当前全部', 'All current')],
      ],
      filters.state,
    )
    const cats = picker(
      t('分类', 'Category'),
      [['', t('全部分类', 'All categories')], ...Object.entries(types)],
      filters.cat,
    )
    const query = el('input')
    query.type = 'search'
    query.placeholder = t('搜索标题或正文', 'Search title or text')
    query.value = filters.q || ''
    query.setAttribute('aria-label', query.placeholder)
    const language = picker(
      t('稿件语言', 'Draft language'),
      [
        ['zh-CN', '简体中文'],
        ['en', 'English'],
      ],
      filters.lang || locale,
    )
    options.append(scope, visibleState, vs, cats, query, language)
    const toolbar = el('div', '', 'massBar')
    const list = el('div', '', 'batchList')
    list.classList.toggle('dense', rows.length > 10)
    const how = el('div', '', 'batchTips')
    const comparison = el('section', '', 'panel compareStats')
    comparison.hidden = !compared.length
    if (compared.length) {
      const focusList = (value) => {
        vs.value = value
        scope.value = '*'
        visibleState.value = cats.value = query.value = ''
        render()
      }
      comparison.append(
        el('b', t('新旧稿对照', 'Compared drafts') + ' · ' + compared.length),
        button(t('旧稿标识提醒', 'Previously flagged') + ' ' + prior.length, () => focusList('prior')),
        button(
          t('新稿标识提醒', 'Still flagged') + ' ' + compared.filter((r) => r.omissions.length).length,
          () => focusList('omitted'),
        ),
        button(t('建议变化', 'Changed verdicts') + ' ' + changedRows.length, () => focusList('changed')),
        el(
          'small',
          t(
            '按当前可见版本统计。展开单条对照可查看两次建议，旧稿只读。标识检查不能验证业务含义。',
            'Counts reflect current versions. Expand a comparison to see both reviews. Earlier drafts are read-only. Identifier checks cannot verify meaning.',
          ),
        ),
      )
    }
    if (archives.length) {
      const history = el('details', '', 'archivedDrafts')
      history.append(
        el(
          'summary',
          t('已归档旧稿与建议 · 只读', 'Archived drafts and recommendations · read-only') +
            ' · ' +
            archives.length,
        ),
      )
      const page = el('div')
      history.append(page)
      history.ontoggle = () => {
        page.replaceChildren()
        if (!history.open) return
        for (const row of archives) {
          const entry = el('details')
          entry.append(
            el(
              'summary',
              scopeLabel(catalog, row.project) +
                ' · ' +
                (localized(row.assessment.variants, language.value)?.title || row.title),
            ),
            draftColumn(row, t('旧稿', 'Previous'), language.value),
            button(t('进入复审批次', 'Open reassessment'), () => show(catalog, row.nextBatch)),
          )
          page.append(entry)
        }
      }
      how.append(history)
    }
    how.append(
      el(
        'p',
        t(
          '快捷选择排除决策、独立修订、标识遗漏和需核对项。仅提交勾选项，改变筛选会清空选择。',
          'Quick select excludes decisions, independent edits, identifier warnings and items requiring review. Changing filters clears selection.',
        ),
      ),
    )
    if (run)
      how.append(
        el(
          'p',
          [
            t('已确认 ', 'Approved ') + states.confirmed,
            t('已拒绝 ', 'Rejected ') + states.rejected,
            t('已替代或移除 ', 'Replaced or removed ') + states.other,
          ].join('　·　'),
        ),
      )
    if (run?.error)
      how.append(
        el(
          'p',
          t(
            '本次提前结束，未处理的条目仍在增量队列。',
            'Run stopped early. Unprocessed items remain queued.',
          ) +
            ' · ' +
            run.error,
          'problem',
        ),
      )
    const choices = new Map()
    const enabled = run?.phase !== 'running'
    const defaultChoice = (r) =>
      r.edit ? 'edit' : verdict(r) === 'keep' ? 'original' : verdict(r) === 'rewrite' ? 'rewrite' : null
    const eligible = (r) => enabled && r.state === 'candidate' && r.eligible && defaultChoice(r)
    const safe = (r) =>
      eligible(r) && !r.omissions.length && !r.independent && !r.categories.includes('decision')
    const matchesReview = (r) => {
      switch (vs.value) {
        case 'prior':
          return flaggedBefore(r)
        case 'changed':
          return changed(r)
        case 'ready':
          return safe(r)
        case 'flagged':
          return needsCheck(r)
        case 'omitted':
          return r.omissions.length > 0
        case 'broken':
          return r.stale || r.broken
        default:
          return !vs.value || vs.value === verdict(r)
      }
    }
    const selection = el('b')
    const choose = button(t('勾选可直接采纳项', 'Select ready items'), () => mass(safe), '')
    const selectPending = button(
      t('勾选筛选内待确认项', 'Select filtered pending'),
      () => mass((r) => r.state === 'candidate'),
      '',
    )
    const clear = button(t('清空', 'Clear'), () => mass(() => false), 'link')
    const approve = button(t('批量确认', 'Approve selected'), () => review('confirmed'), 'primary')
    approve.id = 'approveBatch'
    const reject = button(t('拒绝所选', 'Reject selected'), () => review('rejected'), '')
    toolbar.append(choose, selectPending, clear, selection, reject, approve)
    let filtered = [],
      inputs = []
    function update() {
      const picked = [...choices.keys()]
      selection.textContent = t('已选 ', 'Selected ') + picked.length + ' / ' + filtered.length
      clear.disabled = !picked.length
      reject.disabled = !picked.length || picked.length > 500
      if (picked.length > 500)
        selection.textContent += t(' · 每次最多 500 条', ' · Maximum 500 per submission')
      approve.disabled = reject.disabled || picked.some((r) => !eligible(r))
      selectPending.disabled = !enabled || !filtered.some((r) => r.state === 'candidate')
      choose.disabled = !filtered.some(safe)
    }
    function mass(predicate) {
      choices.clear()
      for (const [r, c, choice] of inputs) {
        c.checked = !!predicate(r)
        if (c.checked) choices.set(r, choice?.value || defaultChoice(r))
      }
      update()
    }
    const filtersNow = () => ({
      scope: scope.value,
      v: vs.value,
      state: visibleState.value,
      cat: cats.value,
      q: query.value,
      lang: language.value,
    })
    async function reload(opts = filtersNow(), preserve = false) {
      const kept = preserve ? new Map([...choices].map(([r, v]) => [r.reviewToken, v])) : new Map()
      const latest = await refreshCatalog()
      if (tick === gen) await show(latest, selected, opts, kept)
    }
    function review(action) {
      const items = [...choices.entries()]
      if (!items.length) return
      const accept = action === 'confirmed'
      dialog(
        accept
          ? t('确认采用所选记忆', 'Approve selected memories')
          : t('确认拒绝所选记忆', 'Reject selected memories'),
      )
      const container = el('div', '', 'batchConfirm')
      const totals = new Map()
      for (const [r] of items) totals.set(r.project, (totals.get(r.project) || 0) + 1)
      container.append(
        el(
          'p',
          items.length +
            t(' 条记忆 · ', ' memories · ') +
            [...totals].map(([k, n]) => scopeLabel(catalog, k) + ' ' + n).join(' / '),
        ),
      )
      const warn = items.filter(([r, v]) => accept && v !== 'original' && r.omissions.length)
      if (warn.length)
        container.append(
          el(
            'p',
            warn.length +
              t(
                ' 条稿件可能遗漏技术标识，请确认已核对原文。',
                ' drafts may omit identifiers. Verify against their originals.',
              ),
            'problem',
          ),
        )
      const preview = el('div', '', 'confirmList')
      for (const [r, v] of items) {
        const source = v === 'original' ? r : content(r, language.value)
        const label =
          v === 'original'
            ? t('原文', 'Original')
            : v === 'edit'
              ? t('手动稿', 'Edit')
              : t('双语稿', 'Bilingual')
        preview.append(el('p', (accept ? label + ' · ' : '') + source.title))
      }
      const message = el(
        'p',
        accept
          ? t('提交后仅已确认且符合条件的版本可用。', 'Only eligible approved versions enter context.')
          : t('拒绝只改变审核状态，原始文件不会被删除。', 'Rejection leaves source files unchanged.'),
        'subtle',
      )
      const submit = button(
        accept ? t('确认采用', 'Approve') : t('确认拒绝', 'Reject'),
        async () => {
          submit.disabled = true
          try {
            await api(
              'review-batch',
              {
                batch: selected,
                choices: items.map(([r, v]) => ({
                  id: r.id,
                  project: r.project,
                  action,
                  stamp: r.assessment?.stamp,
                  token: r.reviewToken,
                  choice: accept ? v : undefined,
                  checkedDetails: warn.length > 0,
                })),
              },
              true,
            )
          } catch {
            message.textContent = t(
              '本批未提交，请刷新核对版本、范围和证据后重试。',
              'No changes saved. Refresh and check scope, versions and evidence.',
            )
            message.className = 'problem'
            submit.disabled = false
            return
          }
          $('dialog').close()
          await reload()
        },
        'primary',
      )
      container.append(preview, message, submit)
      $('detail').append(container)
    }
    function render() {
      list.replaceChildren()
      choices.clear()
      inputs = []
      const word = query.value.trim().toLowerCase()
      filtered = rows.filter(
        (r) =>
          (scope.value === '*' || scope.value === (r.project || '')) &&
          matchesReview(r) &&
          (!visibleState.value || visibleState.value === r.state) &&
          (!cats.value || r.categories.includes(cats.value)) &&
          [
            r.title,
            r.body,
            ...Object.values(r.edit || r.assessment?.variants || {}).flatMap((x) => [x.title, x.body]),
            ...Object.values(r.previous?.assessment.variants || {}).flatMap((x) => [x.title, x.body]),
          ]
            .join(' ')
            .toLowerCase()
            .includes(word),
      )
      for (const r of filtered) {
        const line = el('article', '', 'batchRow'),
          box = el('div')
        const c = el('input')
        c.type = 'checkbox'
        const v = verdict(r),
          copy = content(r, language.value),
          a = r.assessment
        const header = el('div', '', 'batchMeta')
        header.append(
          el(
            'span',
            r.state === 'confirmed' ? t('已确认', 'Approved') : verdicts[v],
            'chip ' + (r.state === 'confirmed' ? 'done' : eligible(r) ? 'blue' : 'warn'),
          ),
          el('span', scopeLabel(catalog, r.project)),
          el('span', catalog.sources.find((s) => s.id === r.source_id)?.label || t('手动', 'Manual')),
          tagList(r),
        )
        box.append(header, el('b', copy.title))
        if (copy.body !== copy.title) box.append(el('p', copy.body))
        if (a) box.append(el('div', locale === 'en' && a.reason_en ? a.reason_en : a.reason, 'subtle'))
        box.append(warning(r))
        if (r.previous) {
          const compare = el('details', '', 'draftComparison')
          const labels = [t('对照旧稿与新稿', 'Compare previous and current')]
          if (changed(r)) labels.push(verdicts[r.previous.assessment.verdict] + ' → ' + verdicts[v])
          if (flaggedBefore(r))
            labels.push(
              t('标识提醒 ', 'Identifier warnings ') +
                r.previous.omissions.length +
                ' → ' +
                r.omissions.length,
            )
          const grid = el('div', '', 'draftColumns')
          grid.append(
            draftColumn(r.previous, t('旧稿', 'Previous'), language.value),
            draftColumn(r, t('新稿', 'Current'), language.value),
          )
          const before = localized(r.previous.assessment.variants, language.value)
          const after = localized(r.edit || r.assessment?.variants, language.value)
          if (before && after && before.body !== after.body) {
            const parts = highlight(before.body, after.body)
            Array.from(grid.children).forEach((col, i) => col.querySelector('p').replaceWith(parts[i]))
          }
          compare.append(el('summary', labels.join('　·　')), grid)
          const restored = r.previous.omissions.filter((s) => !r.omissions.includes(s) && !s.endsWith('...'))
          if (restored.length && (r.edit || v === 'rewrite'))
            compare.append(
              el('p', t('两种语言均已补回的标识', 'Identifiers restored in both languages'), 'subtle'),
              el('code', restored.join(' · ')),
            )
          box.append(compare)
        }
        if (a?.related) {
          const peer = rows.find((x) => x.id === a.related && x.project === r.project)
          if (peer) {
            const linked = el('details')
            linked.append(
              el('summary', t('对照关联建议', 'Compare linked recommendation')),
              draftColumn(peer, t('同范围', 'Same scope'), language.value),
            )
            box.append(linked)
          }
        }
        if (!r.eligible)
          box.append(
            el(
              'small',
              r.project?.startsWith('u-')
                ? t('需先绑定项目', 'Assign project first')
                : t('暂不可用，请核对来源。', 'Unavailable. Check source.'),
              'problem',
            ),
          )
        const foot = el('div', '', 'formActions')
        let option
        if (eligible(r) && v === 'rewrite') {
          option = picker(t('采用版本', 'Version'), [
            ['rewrite', t('采用双语稿', 'Bilingual draft')],
            ['original', t('采用原文', 'Original')],
          ])
          option.onchange = () => {
            if (c.checked) choices.set(r, option.value)
          }
          foot.append(option)
        }
        if (!r.newer && !r.stale)
          foot.append(
            button(t('编辑', 'Edit'), () =>
              tools.edit(r, async () =>
                reload({ ...filtersNow(), v: '', cat: '', q: '', state: 'candidate' }, true),
              ),
            ),
          )
        foot.append(
          button(t('详情', 'Details'), () => go('memory', { project: r.project || '', focus: r.id })),
        )
        const detail = el('details')
        detail.append(
          el('summary', t('原文与译稿', 'Original and drafts')),
          el('b', r.title),
          el('p', r.body),
        )
        for (const [key, alt] of Object.entries(r.edit || a?.variants || {}))
          detail.append(
            el('b', (key === 'en' ? 'English' : '简体中文') + ' · ' + alt.title),
            el('p', alt.body),
          )
        c.setAttribute('aria-label', copy.title)
        c.disabled = !enabled || r.state !== 'candidate'
        c.onchange = () => {
          if (c.checked) choices.set(r, option?.value || defaultChoice(r))
          else choices.delete(r)
          update()
        }
        if (!c.disabled && saved.has(r.reviewToken)) {
          if (option) option.value = saved.get(r.reviewToken)
          c.checked = true
          choices.set(r, option?.value || defaultChoice(r))
        }
        inputs.push([r, c, option])
        box.append(detail, foot)
        line.append(c, box)
        list.append(line)
      }
      if (!filtered.length)
        list.append(el('p', t('当前筛选下没有记录。', 'No records match these filters.'), 'blank'))
      saved.clear()
      update()
    }
    for (const input of [scope, vs, visibleState, cats, language]) input.onchange = render
    query.oninput = render
    panel.append(options, toolbar, how, list)
    root.replaceChildren(heading, cards, info, ...(compared.length ? [comparison] : []), panel)
    render()
    if (run?.provider === 'reassessment' && run.id === catalog.latestBatch?.id)
      localStorage.setItem(
        'chatroots-seen-review-' + (document.documentElement.dataset.space || 'legacy'),
        run.id,
      )
    if (!enabled) timer = setTimeout(() => show(catalog, selected, filtersNow()), 1500)
  }
  return { show, hide }
}

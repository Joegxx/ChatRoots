import { $, el, button } from './admin.js'
import { locale } from './i18n.js'

export const t = (zh, en) => (locale === 'en' ? en : zh)
export const types = {
  summary: t('摘要', 'Summary'),
  fact: t('事实', 'Fact'),
  decision: t('决策', 'Decision'),
  guide: t('开发指导', 'Development guide'),
  preference: t('用户习惯', 'Preference'),
  constraint: t('约束', 'Constraint'),
  lesson: t('经验教训', 'Lesson'),
  principle: t('原则', 'Principle'),
}
export const stages = {
  proposed: t('提议', 'Proposed'),
  adopted: t('已决定', 'Adopted'),
  implemented: t('已执行', 'Implemented'),
  verified: t('已验证', 'Verified'),
  withdrawn: t('已撤销', 'Withdrawn'),
}
export const ratings = {
  helpful: t('有帮助', 'Helpful'),
  unhelpful: t('没帮助', 'Unhelpful'),
  outdated: t('已过时', 'Outdated'),
}
export const strategies = {
  keep: t('保留原文', 'Keep original'),
  clean: t('轻度整理', 'Clean up'),
  rewrite: t('结构改写', 'Reformat'),
  translate: t('忠实翻译', 'Translate'),
  generalize: t('提炼共性', 'Generalize'),
  summarize: t('摘要', 'Summarize'),
}
export const localized = (variants, lang = locale) => variants?.[lang] || variants?.['zh-CN'] || variants?.en
export const verdict = (r) => (r.edit ? 'edited' : r.assessment?.verdict || 'new')
export const content = (r, lang = locale) =>
  localized(r.edit || (r.assessment?.adopted !== 'original' && r.assessment?.variants), lang) || r
export function tagList(row) {
  const bar = el('div', '', 'tags')
  for (const k of row.categories) bar.append(el('span', types[k]))
  if (row.categories.includes('decision'))
    bar.append(el('span', stages[row.decision?.stage || 'proposed'], 'stage'))
  if (row.independent) bar.append(el('span', t('独立修订', 'Independent edit')))
  if (row.assessment?.strategy) bar.append(el('span', strategies[row.assessment.strategy]))
  return bar
}
export function warning(r) {
  const box = el('div', '', 'notice')
  if (r.feedback?.value === 'outdated')
    box.append(el('p', t('标记为过期，已暂停分发。', 'Marked outdated. Delivery paused.')))
  if (r.conflict)
    box.append(
      el(
        'p',
        t('同 ID 来源冲突', 'Source ID conflict') +
          ' · ' +
          r.conflict.slice(0, 8) +
          ' · ' +
          (r.preferred
            ? t('已选来源', 'Selected source')
            : t('暂停使用，请在记忆页选择来源。', 'Paused. Choose a source on the memory page.')),
      ),
    )
  if (r.omissions.length)
    box.append(
      el('p', t('译稿可能遗漏技术标识，请对照原文。', 'A draft may omit identifiers. Check the original.')),
      el(
        'code',
        r.omissions
          .slice(0, 6)
          .map((v) => (v.endsWith('...') ? t('已隐藏片段', 'Hidden fragment') : v))
          .join(' · ') + (r.omissions.length > 6 ? ' …' : ''),
      ),
    )
  if (r.broken)
    box.append(
      el(
        'p',
        r.missing
          ? t(
              '原会话或消息已缺失，暂停使用。可核对后另存独立版本。',
              'Source session or message missing. Use paused. Verify and save an independent revision.',
            )
          : t('来源已变化或暂不可读，暂停使用。', 'Source changed or unavailable. Use paused.'),
      ),
    )
  if (
    r.categories.includes('decision') &&
    !['adopted', 'implemented', 'verified'].includes(r.decision?.stage)
  )
    box.append(
      el(
        'p',
        t(
          '提议和已撤销决策只保留记录，不进入上下文。',
          'Proposals and withdrawn decisions stay out of context.',
        ),
      ),
    )
  box.hidden = !box.childNodes.length
  return box
}
// Trim the common edges by Unicode code point. This stays linear on long records.
export function highlight(before, after) {
  const a = Array.from(before),
    b = Array.from(after)
  let start = 0,
    end = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return [a, b].map((chars, i) => {
    const p = el('p', '', 'revisionDiff')
    p.append(
      chars.slice(0, start).join(''),
      el(i ? 'ins' : 'del', chars.slice(start, chars.length - end).join('')),
      chars.slice(chars.length - end).join(''),
    )
    return p
  })
}
export function field(text, control) {
  const label = el('label', text)
  label.append(control)
  return label
}
function original(r) {
  const box = el('details')
  box.append(el('summary', t('查看来源原文', 'Show original')), el('b', r.title), el('p', r.body))
  return box
}
export function displayEdit(article, r) {
  const lang = $('language').value
  const copy = localized(r.edit, lang)
  const block = el('div', '', 'translation')
  block.lang = r.edit[lang] ? lang : Object.keys(r.edit)[0]
  block.append(el('b', copy.title), el('p', copy.body))
  article.append(
    el(
      'span',
      r.state === 'confirmed'
        ? t('已采用手动稿', 'Edited version approved')
        : t('手动稿 · 待确认', 'Manual draft · pending'),
      'chip blue',
    ),
    block,
  )
  const other = Object.values(r.edit).find((v) => v !== copy)
  const details = original(r)
  if (other) {
    details.firstChild.textContent = t('对照另一语言和原文', 'Compare translation and original')
    details.firstChild.after(
      el('b', other.title),
      el('p', other.body),
      el('small', t('来源原文', 'Original')),
    )
  } else if (!r.edit[lang])
    article.append(
      el(
        'small',
        t(
          '当前语言暂无译文，显示已保存版本。',
          'No translation for this language. Showing the saved version.',
        ),
        'subtle',
      ),
    )
  article.append(details)
}
export function memoryTools({ api, dialog, refresh }) {
  function edit(r, onSave = refresh, restore = null) {
    dialog(t('编辑记忆', 'Edit memory'))
    const form = el('form', '', 'editForm')
    const src = restore || r
    const group = el('fieldset', '', 'typePick')
    group.append(el('legend', t('记忆分类 · 可多选', 'Categories · select all that apply')))
    const variants = restore
      ? restore.choice === 'original' || !Object.keys(restore.variants).length
        ? null
        : restore.variants
      : r.edit ||
        (r.assessment?.verdict === 'rewrite' && r.assessment?.adopted !== 'original'
          ? r.assessment.variants
          : null)
    const preferred = /\p{Script=Han}/u.test(src.body) ? 'zh-CN' : 'en'
    const fields = {}
    const info = el('div', '', 'decisionFields')
    const stage = el('select'),
      topic = el('input'),
      rationale = el('textarea')
    for (const [k, v] of Object.entries(stages)) stage.add(new Option(v, k))
    stage.value = src.decision?.stage || 'proposed'
    topic.value = src.decision?.topic || localized(variants)?.title || src.title
    topic.maxLength = 180
    rationale.value = src.decision?.rationale || ''
    rationale.maxLength = 1200
    info.append(
      field(t('决策主题 · 同项目同主题串联', 'Decision topic · grouped within this scope'), topic),
      field(t('实际阶段', 'Actual stage'), stage),
      field(t('理由、取舍和适用条件', 'Rationale, alternatives and conditions'), rationale),
      el(
        'small',
        t('提议与已撤销的版本不进入可用上下文。', 'Proposed and withdrawn versions stay out of context.'),
        'subtle',
      ),
    )
    const selected = () => [...group.querySelectorAll('input:checked')].map((c) => c.value)
    for (const [key, name] of Object.entries(types)) {
      const c = el('input')
      c.type = 'checkbox'
      c.value = key
      c.checked = src.categories.includes(key)
      const label = el('label')
      label.append(c, name)
      group.append(label)
      c.onchange = () => {
        info.hidden = !selected().includes('decision')
      }
    }
    info.hidden = !selected().includes('decision')
    form.append(
      el(
        'p',
        r.project
          ? t(
              '项目记忆 · 保留模块、字段、步骤、限制和决策依据。',
              'Project memory · Keep names, steps, conditions and rationale.',
            )
          : t(
              '个人全局 · 仅保留适用于多个项目的知识或偏好。',
              'Personal memory · Keep knowledge or preferences that apply across projects.',
            ),
        'subtle',
      ),
      original(r),
      warning(r),
      group,
      info,
    )
    const detach = el('input')
    detach.type = 'checkbox'
    if (r.detachable) {
      const box = el('label', '', 'checkline')
      box.append(
        detach,
        t(
          '我已独立核对内容，另存不依赖原会话的新版本，旧证据保留在历史中。',
          'I verified this independently. Save without relying on the original session. Earlier links stay in history.',
        ),
      )
      form.append(box)
    }
    for (const [lang, name] of [
      ['zh-CN', '简体中文'],
      ['en', 'English'],
    ]) {
      const v = variants?.[lang] || (!variants && lang === preferred ? src : null)
      const title = el('input'),
        body = el('textarea')
      title.maxLength = 180
      body.maxLength = 8000
      title.value = v?.title || ''
      body.value = v?.body || ''
      title.placeholder = t('标题', 'Title')
      body.placeholder = t('正文', 'Body')
      body.lang = lang
      title.lang = lang
      title.setAttribute('aria-label', name + ' · ' + title.placeholder)
      body.setAttribute('aria-label', name + ' · ' + body.placeholder)
      const section = el('fieldset')
      section.append(el('legend', name), title, body)
      fields[lang] = { title, body, initial: [title.value.trim(), body.value.trim()] }
      if (r.body.length <= 8000) {
        const fill = button(t('用来源原文填入', 'Fill from original'), () => {
          title.value = r.title
          body.value = r.body
        })
        fill.type = 'button'
        section.append(fill)
      }
      form.append(section)
    }
    const err = el('span', '', 'problem')
    err.setAttribute('role', 'alert')
    const translation = el('label', '', 'checkline')
    const checked = el('input')
    checked.type = 'checkbox'
    translation.append(
      checked,
      t(
        '仅修改了一种语言。我已核对两份稿件的含义仍一致。',
        'I changed one language and checked that both versions still agree.',
      ),
    )
    translation.hidden = true
    form.append(translation)
    form.oninput = (e) => {
      if (e.target !== checked) {
        checked.checked = false
        translation.hidden = true
      }
      err.textContent = ''
    }
    const save = el('button', t('保存为待确认版本', 'Save for approval'), 'primary')
    save.type = 'submit'
    form.append(
      el(
        'p',
        t(
          '至少填写一种语言。编辑后请核对两份正文，留空整组可只保留单语。保存保留历史，确认后才替换旧版。',
          'Complete at least one language. Verify both versions or clear one pair. Approval replaces the active version and preserves history.',
        ),
        'subtle',
      ),
      err,
      save,
    )
    form.onsubmit = async (e) => {
      e.preventDefault()
      const versions = {}
      for (const [key, f] of Object.entries(fields)) {
        const title = f.title.value.trim(),
          body = f.body.value.trim()
        if (!title && !body) continue
        if (!title || !body || title.length > 180 || body.length > 8000) {
          err.textContent = t(
            '每个版本需要标题和正文，正文最多 8,000 字符。',
            'Each version needs a title and body, up to 8,000 characters.',
          )
          return
        }
        versions[key] = { title, body }
      }
      const categories = selected()
      if (!Object.keys(versions).length || !categories.length) {
        err.textContent = t(
          '请选择分类并填写至少一种语言。',
          'Select categories and fill in at least one language.',
        )
        return
      }
      if (!info.hidden && !topic.value.trim()) {
        err.textContent = t('请填写决策主题。', 'Enter a decision topic.')
        return
      }
      if (variants?.en && variants['zh-CN'] && Object.keys(versions).length === 2) {
        const changed = Object.entries(versions).filter(
          ([k, v]) => fields[k].initial[0] !== v.title || fields[k].initial[1] !== v.body,
        )
        if (changed.length === 1 && !checked.checked) {
          translation.hidden = false
          checked.focus()
          return
        }
      }
      save.disabled = true
      try {
        const result = await api(
          'edit',
          {
            id: r.id,
            project: r.project,
            state: r.state,
            stamp: r.assessment?.stamp,
            token: r.reviewToken,
            variants: versions,
            categories,
            detach: detach.checked,
            decision: { topic: topic.value, stage: stage.value, rationale: rationale.value.trim() },
          },
          true,
        )
        $('dialog').close()
        await onSave(result.id)
      } catch {
        err.textContent = t(
          '保存失败。请检查敏感值、当前版本或重新打开记忆。',
          'Check sensitive values and the current revision, then try again.',
        )
      } finally {
        save.disabled = false
      }
    }
    $('detail').append(form)
    $('dialog').scrollTop = 0
  }
  async function history(r) {
    const rows = await api('history', { id: r.id, project: r.project || '' })
    dialog(t('版本历史', 'Version history'))
    for (const [index, entry] of rows.entries()) {
      const box = el('article')
      const states = {
        candidate: t('待确认', 'Pending'),
        confirmed: t('已确认', 'Approved'),
        rejected: t('已拒绝', 'Rejected'),
        superseded: t('历史版本', 'Superseded'),
      }
      box.append(
        el(
          'small',
          [
            new Date(entry.created).toLocaleString(locale),
            states[entry.state],
            entry.edited ? t('手动稿', 'Edited') : t('采集版本', 'Source version'),
          ].join(' · '),
        ),
        tagList(entry),
      )
      if (entry.evidenceCount)
        box.append(
          el(
            'p',
            t('当前可回溯证据 ', 'Sources still available ') +
              (entry.evidenceCount - entry.broken) +
              ' / ' +
              entry.evidenceCount,
            entry.broken ? 'problem' : 'subtle',
          ),
        )
      if (entry.decision)
        box.append(el('p', [entry.decision.topic, entry.decision.rationale].filter(Boolean).join(' · ')))
      for (const v of Object.values(entry.variants)) box.append(el('b', v.title), el('p', v.body))
      box.append(original(entry))
      const prior = rows[index + 1]
      if (prior) {
        const body = (r) => r.variants?.[locale]?.body || Object.values(r.variants || {})[0]?.body || r.body
        if (body(prior) !== body(entry)) {
          const diff = el('details')
          diff.append(
            el('summary', t('与上一版本对比', 'Compare to prior version')),
            ...highlight(body(prior), body(entry)),
          )
          box.append(diff)
        }
      }
      if (entry.id !== r.id && !r.newer && !r.stale)
        box.append(button(t('以此版本重新编辑', 'Edit from this version'), () => edit(r, refresh, entry)))
      $('detail').append(box)
    }
  }
  function actions(article, r, bar) {
    if (!r.newer && !r.stale) bar.append(button(t('编辑', 'Edit'), () => edit(r), ''))
    else if (r.newer)
      article.append(
        el(
          'p',
          t('已有更新的待确认版本，请编辑新版。', 'A newer version is pending. Edit that one instead.'),
          'subtle',
        ),
      )
    bar.append(button(t('版本历史', 'History'), () => history(r)))
    if (r.state !== 'confirmed') return
    if (r.usable) {
      const copy = button(t('复制可用正文', 'Copy active text'), async () => {
        const text = content(r, $('language').value).body
        await navigator.clipboard.writeText(text)
        await api('copied', { id: r.id, project: r.project }, true)
        copy.textContent = t('已复制', 'Copied')
      })
      bar.append(copy)
    }
    const rating = el('div', '', 'actions ratings')
    rating.append(el('span', t('实际使用反馈', 'Your experience'), 'subtle'))
    for (const [value, name] of Object.entries(ratings)) {
      const chosen = r.feedback?.value === value
      const b = button(
        name,
        async () => {
          await api('feedback', { id: r.id, project: r.project, value: chosen ? null : value }, true)
          await refresh(r.id, true)
        },
        '',
      )
      b.setAttribute('aria-pressed', chosen)
      rating.append(b)
    }
    article.append(rating)
  }
  return { edit, history, actions }
}

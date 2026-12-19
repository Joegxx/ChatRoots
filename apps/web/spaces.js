import { $, el, button, table, icon } from './admin.js'
import { t } from './editor.js'
import { locale } from './i18n.js'

const names = { work: t('工作', 'Work'), personal: t('私人', 'Personal') }
const title = (id) => names[id] || t('待归属', 'Unassigned')
const host = $('spaces')
const hint = (text) => el('p', text, 'subtle')
function panel(label, description) {
  const box = el('section', '', 'panel spaceCard')
  box.append(el('h2', label))
  if (description) box.append(hint(description))
  return box
}
function input(label) {
  const field = el('input')
  field.placeholder = label
  field.setAttribute('aria-label', label)
  return field
}
function select(label, blank, value = '') {
  const field = el('select')
  field.setAttribute('aria-label', label)
  field.add(new Option(blank, ''))
  for (const [id, name] of Object.entries(names)) field.add(new Option(name, id))
  field.value = value
  return field
}
const msg = t(
  '操作未完成，请检查权限、来源格式和同步状态，再刷新重试。',
  'Could not complete the operation. Check permissions, source format and sync status, then refresh.',
)
export async function openSpaces(owner) {
  async function manage(action, params = {}) {
    const res = await fetch('/api/manage', {
      method: 'POST',
      headers: { 'X-ChatRoots': owner, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...params }),
    })
    if (!res.ok) throw Error(msg)
    return res.json()
  }
  const menu = await manage('menu')
  const multi = menu.spaces.length > 0
  const current = sessionStorage.getItem('chatroots-space')
  const space = multi ? (menu.spaces.includes(current) ? current : menu.spaces[0]) : null
  const token = multi ? (await manage('open', { space })).token : owner
  const picker = $('spacePicker')
  const nav = $('spaceNav')
  nav.hidden = !!menu.demo
  nav.title = t('空间与来源', 'Spaces & sources')
  nav.append(nav.title)
  picker.hidden = !multi
  if (multi) {
    sessionStorage.setItem('chatroots-space', space)
    document.documentElement.dataset.space = space
    picker.setAttribute('aria-label', t('当前空间', 'Current space'))
    for (const id of menu.spaces) picker.add(new Option(title(id) + t('空间', ' space'), id))
    picker.value = space
    picker.onchange = () => {
      if (
        !confirm(
          t(
            '切换空间将关闭当前页面并清空尚未保存的选择，是否继续？',
            'Switch spaces and discard unsaved changes on this page?',
          ),
        )
      ) {
        picker.value = space
        return
      }
      sessionStorage.setItem('chatroots-space', picker.value)
      sessionStorage.removeItem('chatroots-return')
      location.reload()
    }
  }
  function action(label, fn, cls = '') {
    const b = button(
      label,
      async () => {
        b.disabled = true
        try {
          await fn()
        } finally {
          b.disabled = false
        }
      },
      cls,
    )
    return b
  }
  function migration(report) {
    const panelEl = panel(
      t('旧库迁移预演', 'Legacy migration preview'),
      t(
        '只读统计。旧库中的项目、会话和审核历史不会自动复制到任一空间。',
        'Read-only counts. Projects, chats and review history are never copied automatically.',
      ),
    )
    if (!report) return panelEl
    const stats = el('div', '', 'spaceStats')
    for (const [key, name] of [
      ['sessions', t('会话', 'Sessions')],
      ['candidates', t('候选记忆', 'Candidates')],
      ['pending', t('已审待确认', 'Reviewed, pending')],
      ['archives', t('旧稿', 'Past drafts')],
      ['conflicts', t('冲突组', 'Conflicts')],
      ['evidence', t('证据', 'Evidence')],
      ['global', t('全局材料', 'Global entries')],
    ]) {
      const cell = el('div')
      cell.append(el('strong', String(report[key])), el('small', name))
      stats.append(cell)
    }
    const detail = el('details')
    detail.append(
      el('summary', t('核对旧项目与工作区', 'Review old projects and workspaces')),
      table(
        [t('原项目', 'Original project'), t('会话', 'Chats'), t('记忆与指令', 'Memories and rules')],
        report.projects.map((p) => [p.path || p.label, p.chats, p.records]),
      ),
    )
    panelEl.append(
      stats,
      detail,
      hint(
        t(
          '如需保留历史，请先运行 npm run migrate -- --backup --snapshot "$HOME/chatroots-backup" --open，单独核对归属方案。',
          'To keep history, first run npm run migrate -- --backup --snapshot "$HOME/chatroots-backup" --open and review assignments separately.',
        ),
      ),
    )
    return panelEl
  }
  function register(version, list) {
    const row = el('div', '', 'spaceRow')
    const type = el('select')
    type.setAttribute('aria-label', t('采集器', 'Adapter'))
    for (const p of list.filter((p) => p.custom)) type.add(new Option(p.label, p.id))
    const name = input(t('实例名称', 'Instance name')),
      root = input(t('独立配置目录，如 ~/.codex-work', 'Profile root, e.g. ~/.codex-work'))
    row.append(
      type,
      name,
      root,
      action(t('添加实例', 'Add instance'), async () => {
        await manage('add', { adapter: type.value, label: name.value, root: root.value, version })
        await show()
      }),
    )
    return row
  }
  function projectPanel() {
    const card = panel(
      t('登记项目', 'Register project'),
      t(
        '同一路径可属于多个空间。仅登记目录，不复制会话、记忆或配置。',
        'The same path may belong to multiple spaces. Only the path is registered. No chats, memories or configuration are copied.',
      ),
    )
    const row = el('div', '', 'spaceRow')
    const path = input(t('本机项目目录，例如 ~/code/demo', 'Local project path, e.g. ~/code/demo'))
    const choice = select(t('登记到', 'Register in'), t('两个空间', 'Both spaces'), space)
    row.append(
      path,
      choice,
      action(t('登记项目', 'Register project'), async () => {
        await manage('pin', { root: path.value, targets: choice.value ? [choice.value] : menu.spaces })
        sessionStorage.setItem('chatroots-return', JSON.stringify({ view: 'projects' }))
        location.reload()
      }),
    )
    card.append(row)
    return card
  }
  async function plan(item) {
    const p = panel(
      item.label,
      t('只读分析中，不写入会话和记忆…', 'Analyzing locally without saving chats or memories…'),
    )
    host.replaceChildren(action(t('‹ 返回来源', '‹ Back to sources'), show, 'link'), p)
    let data
    try {
      data = await manage('preview', { id: item.id })
    } catch {
      p.lastChild.textContent = msg
      return
    }
    if (!p.isConnected) return
    const { groups, rules } = data
    p.lastChild.textContent = t(
      '默认留在待归属。可指定整个实例、按工作区分流，或展开逐条选择。已入库的记录保持原归属。',
      'Leave unassigned, dedicate the instance, route by workspace or expand to choose individual chats. Imported records retain their owner.',
    )
    const fields = new Map()
    function choose(key, name, current, blank) {
      const field = select(name, blank, current)
      field.disabled = !!current
      fields.set(key, field)
      return field
    }
    const fallback = choose(
      'default',
      t('默认用途', 'Default use'),
      rules.default,
      t('按工作区分流', 'Route by workspace'),
    )
    const header = el('div', '', 'spaceRow')
    header.append(
      el('b', t('未匹配的记录', 'Unmatched records')),
      fallback,
      hint(t('包括以后发现的新项目和全局材料', 'Includes new projects and global material')),
    )
    p.append(header)
    const root = el('div', '', 'scroll')
    const rows = []
    for (const g of groups) {
      const name = g.path || g.label || t('全局材料及资源', 'Global entries and resources')
      const wrap = el('div', '', 'spaceGroup')
      wrap.append(el('strong', name))
      const choice = choose(g.id, name, rules[g.id], t('随默认用途', 'Use default'))
      if (g.id.startsWith('p-') && g.path.startsWith('~/')) {
        const label = el('label', '', 'spaceTree')
        const tree = el('input')
        tree.type = 'checkbox'
        tree.checked = !!rules['tree-' + g.id]
        tree.disabled = tree.checked
        tree.dataset.tree = g.id
        label.append(tree, t('也匹配子目录', 'Include subdirectories'))
        wrap.append(label)
      }
      if (g.sessions.length) {
        const d = el('details')
        d.append(el('summary', g.sessions.length + t(' 段会话 · 逐条归属', ' chats · Assign individually')))
        d.ontoggle = () => {
          if (!d.open || d.childElementCount > 1) return
          for (const s of g.sessions) {
            const row = el('label', '', 'spaceSession')
            const text = (s.time ? new Date(s.time).toLocaleString(locale) : '—') + ' · ' + s.id.slice(2, 10)
            row.append(
              el('span', text),
              choose(s.id, text, s.locked || rules[s.id], t('随工作区', 'Use workspace')),
            )
            d.append(row)
          }
        }
        wrap.append(d)
      }
      rows.push([
        wrap,
        g.memories + ' ' + t('份材料', 'materials'),
        g.notes + ' ' + t('份日记', 'notes'),
        choice,
      ])
    }
    root.append(
      table(
        [
          t('工作区', 'Workspace'),
          t('记忆与指令', 'Materials'),
          t('日记文件', 'Daily files'),
          t('归属', 'Assign to'),
        ],
        rows,
      ),
    )
    const stats = el('div', '', 'spaceSummary')
    const value = (id) => fields.get(id)?.value || rules[id]
    function calculate() {
      const counts = { work: 0, personal: 0, pending: 0 }
      const trees = new Map(
        [...root.querySelectorAll('[data-tree]:checked')].map((c) => [c.dataset.tree, value(c.dataset.tree)]),
      )
      for (const g of groups) {
        const inherited = g.parents?.map((k) => trees.get(k) || rules['tree-' + k]).find(Boolean)
        for (const s of g.sessions)
          counts[s.locked || value(s.id) || value(g.id) || inherited || fallback.value || 'pending']++
      }
      stats.textContent =
        t('会话预览', 'Chat preview') +
        '　' +
        Object.keys(counts)
          .map((k) => title(k) + ' ' + counts[k])
          .join('　·　')
    }
    p.onchange = calculate
    calculate()
    const footer = el('div', '', 'spaceRow')
    footer.append(
      stats,
      action(
        t('确认归属', 'Apply assignments'),
        async () => {
          const changes = Object.fromEntries(
            [...fields].filter(([, f]) => !f.disabled && f.value).map(([k, f]) => [k, f.value]),
          )
          for (const box of root.querySelectorAll('[data-tree]:checked:not(:disabled)')) {
            const key = box.dataset.tree
            if (!value(key))
              throw Error(
                t('匹配子目录时请选择该工作区的空间。', 'Choose the parent workspace assignment first.'),
              )
            changes['tree-' + key] = value(key)
          }
          if (!Object.keys(changes).length) throw Error(t('请先选择归属。', 'Choose an assignment first.'))
          if (
            !confirm(
              stats.textContent +
                '\n' +
                t(
                  '规则保存后仅可追加。请分别在目标空间同步，原有数据不会搬移。',
                  'Rules are additive. Sync each destination separately. No existing data will move.',
                ),
            )
          )
            return
          await manage('assign', { id: item.id, nonce: data.nonce, changes })
          await show(true)
        },
        'primary',
      ),
    )
    p.append(root, footer)
  }
  async function show(saved = false) {
    const intro = panel(
      t('本机管理', 'Local administration'),
      t(
        '此页由本机所有者管理两个空间。归属预览仅展示目录、数量、时间和短标识。',
        'The local owner manages both spaces here. Previews show paths, counts, times and short IDs only.',
      ),
    )
    host.replaceChildren(intro)
    const report = await manage('preflight')
    if (!intro.isConnected) return
    if (!multi) {
      const card = migration(report)
      card.append(
        hint(
          t(
            '启用后将打开两个空白空间，旧库保留在原目录，旧版入口停止提供数据。请先备份，核对后再启用。',
            'Activation opens two empty spaces. The old files stay in place and leave the active workspace. Back up and review before enabling.',
          ),
        ),
        action(
          t('启用独立空间', 'Enable isolated spaces'),
          async () => {
            if (
              !confirm(
                t(
                  '保留旧库并切换到两个空白空间？不会迁移历史。',
                  'Keep the old index and switch to two empty spaces without moving history?',
                ),
              )
            )
              return
            await manage('activate', { confirm: true })
            sessionStorage.setItem('chatroots-return', JSON.stringify({ view: 'spaces' }))
            location.reload()
          },
          'primary',
        ),
      )
      host.append(card)
      return
    }
    const { version, list } = await manage('list')
    if (!intro.isConnected) return
    const card = panel(
      t('来源实例', 'Source instances'),
      saved
        ? t('已保存。请在各目标空间分别点「重新同步」。', 'Saved. Run Sync in each destination space.')
        : t(
            '新来源默认不采集。预览并选择归属后，再到对应空间同步。',
            'New sources are off by default. Preview, assign, then sync in the destination space.',
          ),
    )
    const grid = el('div', '', 'scroll')
    grid.append(
      table(
        [
          t('来源', 'Source'),
          t('本机目录', 'Local directory'),
          t('已分配空间', 'Assigned spaces'),
          t('操作', 'Action'),
        ],
        list.map((item) => [
          item.label,
          item.root || t('由扩展管理', 'Extension managed'),
          item.assigned.map(title).join(' · ') || title(),
          item.changed
            ? t('配置或账号已变更', 'Profile or account changed')
            : item.ready
              ? action(t('预览与归属', 'Preview & assign'), () => plan(item), 'link')
              : t('未检测到', 'Not detected'),
        ]),
      ),
    )
    const extra = el('details')
    extra.append(
      el('summary', t('添加同一 Agent 的其他配置目录', 'Add another agent profile')),
      register(version, list),
    )
    card.append(grid, extra)
    host.append(card, projectPanel())
    if (report) host.append(migration(report))
  }
  return { space, token, show, name: space ? title(space) : '' }
}

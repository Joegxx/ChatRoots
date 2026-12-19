import { $, el, button } from './admin.js'
import { t } from './editor.js'
import { locale } from './i18n.js'
import { picker, scopeLabel, summaryCards } from './report.js'

const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
export async function showDelivery(api, go, catalog) {
  const host = $('delivery')
  const { activity, home, dataDir, node, cli, space } = await api('delivery')
  const total = (key) => activity.reduce((n, a) => n + a[key], 0)
  const header = el('div', '', 'boardHead')
  header.append(
    el(
      'p',
      t(
        '本机累计 · 输出计数仅表示写入客户端，不代表采纳或任务成功。',
        'Local totals. Output counts measure writes to clients, not adoption or task success.',
      ),
      'subtle',
    ),
    button(t('刷新', 'Refresh'), () => go('delivery'), ''),
  )
  const cards = summaryCards([
    [t('检索请求', 'Search requests'), total('searches'), t('含无结果请求', 'Includes empty results')],
    ...['mcp', 'cli', 'hook'].map((k) => [
      k.toUpperCase(),
      activity.find((r) => r.channel === k)?.delivered || 0,
      t('已输出记忆条次', 'Memory items emitted'),
    ]),
  ])
  const setup = el('section', '', 'panel deliveryPanel')
  const toolbar = el('div', '', 'filterLine')
  const scope = picker(t('工作目录', 'Workspace'), [
    ['auto', t('启动目录自动匹配', 'Detect from working directory')],
    ['', t('仅个人全局', 'Personal only')],
    ...catalog.projects
      .filter((p) => p.id.startsWith('p-') && p.path && p.path !== '~' && p.path !== '/')
      .map((p) => [p.id, p.path]),
  ])
  const language = picker(
    t('内容语言', 'Content language'),
    [
      ['zh-CN', '简体中文'],
      ['en', 'English'],
    ],
    locale,
  )
  const mode = picker(t('接入方式', 'Connection'), [
    ['mcp', 'MCP · stdio'],
    ['context', 'CLI'],
    ['hook', 'Hook · SessionStart'],
  ])
  const permission = picker(t('权限', 'Permissions'), [
    ['read', t('只读', 'Read only')],
    ['write', t('允许提交待审候选', 'Allow proposals')],
  ])
  toolbar.append(mode, scope, language, permission)
  const preview = el('pre'),
    notice = el('p', '', 'subtle')
  const copy = button(
    t('复制配置', 'Copy configuration'),
    async () => {
      await navigator.clipboard.writeText(preview.textContent)
      copy.textContent = t('已复制', 'Copied')
    },
    'primary',
  )
  const privacy = el(
    'p',
    t(
      '只输出有效、已确认且未标记过期的记忆。接入后，客户端及其模型可能收到个人与项目内容。请只连接可信客户端。',
      'Only approved, valid memories without an outdated flag are returned. Your client and its model may receive both personal and project content. Connect trusted clients only.',
    ),
    'notice',
  )
  const heading = el('div', '', 'boardHead')
  heading.append(el('h2', t('连接 Agent', 'Connect an agent')), copy)
  setup.append(heading, toolbar, notice, preview, privacy)
  if (catalog.demo) {
    scope.value = ''
    scope.disabled = true
    setup.prepend(
      el(
        'p',
        t(
          '演示库只有虚构项目路径。示例限定为演示库的个人全局。',
          'Demo projects have no local paths. Examples use the demo personal scope.',
        ),
        'subtle',
      ),
    )
  }
  function render() {
    const p = catalog.projects.find((p) => p.id === scope.value)
    const dir = p?.path?.replace(/^~(?=\/)/, () => home)
    const args = scope.value === 'auto' ? [] : scope.value ? ['--cwd', dir] : ['--global']
    const command = mode.value
    permission.hidden = command !== 'mcp'
    if (command === 'mcp' && permission.value === 'write') args.push('--allow-proposals')
    const params = [cli, command, ...(space ? ['--space', space] : []), ...args, '--language', language.value]
    preview.textContent =
      command === 'mcp'
        ? JSON.stringify(
            {
              mcpServers: {
                chatroots: { command: node, args: params, env: { CHATROOTS_DATA_DIR: dataDir } },
              },
            },
            null,
            2,
          )
        : 'CHATROOTS_DATA_DIR=' + quote(dataDir) + ' ' + [node, ...params].map(quote).join(' ')
    copy.textContent = t('复制配置', 'Copy configuration')
    notice.textContent =
      command === 'hook'
        ? t(
            '仅用于兼容 SessionStart 的客户端，需手动启用。不会改动任何 Hook。',
            'For clients that support SessionStart. Enable manually. No hook is installed.',
          )
        : command === 'mcp'
          ? t(
              '通用 JSON 示例。建议按项目固定目录，工具参数不能更换项目。',
              'Generic JSON example. Pin a project directory. Tool arguments cannot switch projects.',
            )
          : t(
              '在终端运行，可追加 --query 和 --budget。',
              'Run in a terminal. Optionally add --query and --budget.',
            )
  }
  toolbar.onchange = render
  render()
  const tools = el('section', '', 'panel deliveryPanel')
  tools.append(
    el('h2', t('导入、导出与备份', 'Import, export and backup')),
    el(
      'p',
      t(
        '在终端执行。导出只包含所选范围的可用记忆，导入产生待审候选。备份包含整个明文会话和记忆库，请保存在私有目录。恢复只写到新目录。',
        'Run in a terminal. Exports include only active memories in one scope. Imports create candidates. Backups include all plaintext sessions and memories. Store privately. Restore only creates a new directory.',
      ),
      'subtle',
    ),
  )
  const format = picker(t('格式', 'Format'), [
    ['json', 'JSON'],
    ['md', 'Markdown'],
  ])
  const project = picker(t('读写范围', 'Transfer scope'), [
    ['', t('仅个人全局', 'Personal only')],
    ...catalog.projects
      .filter((p) => p.id.startsWith('p-') && p.path && p.path !== '~' && p.path !== '/')
      .map((p) => [p.id, scopeLabel(catalog, p.id)]),
  ])
  const transfer = el('div', '', 'filterLine'),
    code = el('pre')
  transfer.append(project, format)
  function examples() {
    const path = catalog.projects.find((p) => p.id === project.value)?.path.replace(/^~(?=\/)/, () => home)
    const flag = space ? '--space ' + space + ' ' : ''
    const args = flag + (path ? '--cwd ' + quote(path) : '--global')
    const cmd = 'CHATROOTS_DATA_DIR=' + quote(dataDir) + ' ' + quote(node) + ' ' + quote(cli) + ' '
    const file = quote(home + '/chatroots-export.' + format.value)
    const backup = quote(home + '/chatroots-backup'),
      restored = quote(home + '/chatroots-restored')
    code.textContent = [
      cmd + 'export ' + args + ' --file ' + file,
      cmd + 'import ' + args + ' --file ' + file,
      cmd + 'backup ' + flag + '--to ' + backup,
      cmd + 'restore --from ' + backup + ' --to ' + restored,
    ].join('\n\n')
  }
  transfer.onchange = examples
  examples()
  const details = el('details')
  details.append(el('summary', t('查看命令示例', 'View command examples')), code)
  tools.append(transfer, details)
  host.replaceChildren(header, cards, setup, tools)
}

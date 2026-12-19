import { t } from './editor.js'
import { tr, locale } from './i18n.js'
import { $, el, button } from './admin.js'

export function curatorPanel({ api, dialog, openMemory, verdicts }) {
  let state,
    timer,
    dirty = false,
    visible = false,
    epoch = 0,
    syncing = false,
    loading = false
  let watch = null,
    from = null
  const source = $('reviewFrom')
  source.onchange = () => {
    from = source.value || null
    display()
  }
  const form = $('reviewConfig')
  const phases = {
    idle: tr('就绪'),
    running: tr('初审中'),
    finished: tr('已完成'),
    failed: tr('失败'),
    cancelled: tr('已停止'),
  }
  const errors = {
    output: tr('返回内容未通过结构或双语校验。请检查模型输出后重试。'),
    network: tr('无法连接模型。请检查服务地址、网络和模型名称。'),
    auth: tr('认证失败，请检查 API 密钥。'),
    rate: tr('服务限流，请稍后重试。'),
    http: tr('模型服务返回错误，请检查地址、模型和账户。'),
    stale: tr('记忆在初审时发生变更，请重新运行。'),
    timeout: tr('模型调用超时，请检查服务后重试。'),
    unavailable: tr('插件不可用，请检查 CLI 安装和配置。'),
    cli: tr('CLI 执行失败，请检查版本、登录状态和模型配置。'),
    large: tr('候选记忆过长，请先人工核对。'),
    invalid: tr('评审未完成，请检查配置。'),
  }
  const selected = () => state.providers.find((p) => p.id === $('provider').value)
  function inputs() {
    const apiMode = $('provider').value === 'openai'
    $('apiFields').hidden = !apiMode
    $('baseUrl').required = apiMode
    $('model').required = apiMode
    $('baseUrl').disabled = !apiMode
    $('model').placeholder = apiMode ? tr('输入模型 ID') : tr('留空使用 CLI 默认模型')
    $('apiKey').placeholder = state.hasKey ? tr('已设置，留空沿用') : tr('可选')
    $('forgetKey').hidden = !state.hasKey && !state.config.needsKey
    $('providerNote').textContent = !selected()?.available
      ? tr('当前进程未找到该插件或可执行文件。')
      : apiMode
        ? tr('使用 Chat Completions 接口，支持 HTTPS 或本机 HTTP。')
        : ['codex', 'claude'].includes($('provider').value)
          ? tr('已检测到本机命令。') +
            tr('使用隔离的调用设置，可能不沿用自定义网关。使用专用网关时请选择兼容 API。')
          : tr('本机已注册的评审插件。')
  }
  function fields(projects) {
    const c = state.config
    $('provider').replaceChildren(
      ...state.providers.map(
        (p) =>
          new Option(
            (p.id === 'openai' ? tr('OpenAI 兼容 API') : p.label) + (p.available ? '' : tr(' · 未检测到')),
            p.id,
          ),
      ),
    )
    $('reviewScope').replaceChildren(
      new Option(tr('仅个人全局'), ''),
      new Option(tr('全部范围，分别评审'), '*'),
      ...projects.map(
        (p) =>
          new Option(
            p.name + (projects.filter((x) => x.name === p.name).length > 1 ? ' · ' + (p.path || p.id) : ''),
            p.id,
          ),
      ),
    )
    $('provider').value = c.provider
    $('model').value = c.model
    $('baseUrl').value = c.baseUrl || 'https://api.openai.com/v1'
    $('apiKey').value = ''
    $('clearKey').checked = false
    $('modelConsent').hidden = !state.requireConsent
    $('modelConsent').querySelector('span').textContent = t(
      '允许本空间调用评审模型（包括可能联网的 CLI）',
      'Allow model review in this space, including networked CLI calls',
    )
    $('allowModel').checked = !!c.allowModel
    $('autoReview').checked = c.auto
    $('batch').value = c.limit
    $('reviewScope').value = c.scope || ''
    inputs()
  }
  function display() {
    if (!visible || !state) return
    const { job, config } = state
    const batch = state.batches.find((b) => b.batch === from)
    const pending = from ? batch?.count || 0 : state.pending
    const retry = ['failed', 'cancelled'].includes(job.phase) && !job.test && job.from === from && pending > 0
    source.replaceChildren(
      new Option(t('新增与变更', 'New and changed'), ''),
      ...state.batches.map(
        (b) =>
          new Option(
            [new Date(b.started).toLocaleString(locale), b.provider, b.model, b.count]
              .filter(Boolean)
              .join(' · '),
            b.batch,
          ),
      ),
    )
    if (from && !batch)
      source.add(new Option(t('本批在该范围内暂无可复审项', 'No eligible items in this scope'), from))
    source.value = from || ''
    $('queueTitle').textContent = from ? t('重新评审', 'Reassess') : tr('增量队列')
    $('runReview').textContent = retry
      ? t('继续未完成项', 'Retry remaining')
      : from
        ? t('开始复审', 'Start reassessment')
        : tr('开始初审')
    source.disabled = loading || dirty || job.phase === 'running'
    const running = job.phase === 'running'
    const locked = running || loading
    const valid = selected()?.available && $('reviewScope').selectedIndex >= 0
    const missing = config.needsKey && !state.hasKey && !dirty
    for (const control of form.elements) control.disabled = locked
    $('baseUrl').disabled = locked || $('provider').value !== 'openai'
    const blocked = state.requireConsent && !$('allowModel').checked
    $('autoReview').disabled = locked || blocked
    if (blocked) $('autoReview').checked = false
    $('saveReview').disabled = locked || !dirty || !valid
    $('testReview').disabled = blocked || locked || syncing || dirty || !valid || missing
    $('runReview').disabled = blocked || locked || syncing || dirty || !valid || missing || !pending
    $('runReview').hidden = running
    $('cancelReview').hidden = !running
    $('toMemory').disabled = dirty || locked
    $('saveState').textContent = missing
      ? tr('请重新填写密钥')
      : dirty
        ? tr('未保存')
        : config.auto
          ? tr('自动初审已开启')
          : tr('手动初审')
    $('jobState').textContent =
      (job.test ? tr('连接测试 · ') : '') +
      (running && job.from ? t('复审中', 'Reassessing') : phases[job.phase])
    $('jobState').className =
      'chip ' + (job.phase === 'finished' ? 'done' : job.phase === 'failed' ? 'warn' : 'blue')
    $('queueCount').textContent = pending
    $('queueHint').textContent = dirty
      ? tr('此数量对应已保存的范围，请先保存修改。')
      : from
        ? t(
            '按已保存范围复审，保留旧稿。每批上限 ',
            'Reassess in saved scope and archive previous drafts. Limit ',
          ) + config.limit
        : syncing
          ? tr('正在同步，请稍候。')
          : pending
            ? tr('待初审 · 本批最多 ') + config.limit + tr(' 条')
            : tr('该范围没有新增或变更的待初审记忆。')
    $('jobProgress').hidden = !job.total
    $('jobProgress').max = job.total || 1
    $('jobProgress').value = job.done
    const info = $('jobInfo')
    info.replaceChildren()
    if (job.total && !job.test) {
      const stats = Object.entries(job.counts).map(([k, n]) => verdicts[k] + ' ' + n)
      info.append(el('p', [job.done + ' / ' + job.total, ...stats].join(' · ')))
    }
    if (job.test && job.phase === 'finished')
      info.append(el('p', tr('测试成功，返回结果已通过校验。未写入记忆。')))
    if (job.batch && !running && job.phase !== 'finished')
      info.append(button(t('查看已处理部分', 'See completed items'), () => openMemory(job.batch)))
    if (missing) info.append(el('p', errors.auth, 'problem'))
    else if (job.error) info.append(el('p', errors[job.error] || errors.invalid, 'problem'))
    clearTimeout(timer)
    if (running) timer = setTimeout(() => refresh(), 950)
    else if (watch && watch === job.batch && !loading) {
      watch = null
      if (job.phase === 'finished') void openMemory(job.batch)
    }
  }
  async function refresh() {
    const current = epoch
    const data = await api('curator')
    if (!visible || current !== epoch) return
    if (state && data.version !== state.version) {
      dirty = true
      $('saveState').textContent = tr('配置已变更，请重新打开此页。')
      $('runReview').disabled = $('saveReview').disabled = $('testReview').disabled = true
      return
    }
    state = data
    display()
  }
  async function action(name, data = {}) {
    if (loading || !visible || !state) return
    const current = ++epoch
    loading = true
    display()
    try {
      const result = await api('curator/' + name, { ...data, version: state.version }, true)
      if (!visible || current !== epoch) return
      state = result
      if (name === 'run' && !data.test) watch = result.job.batch
      if (name === 'settings') {
        dirty = false
        $('apiKey').value = ''
        $('clearKey').checked = false
        $('baseUrl').value = state.config.baseUrl || 'https://api.openai.com/v1'
        inputs()
      }
    } finally {
      if (current === epoch) {
        loading = false
        display()
      }
    }
  }
  function confirm(title, fn) {
    const name = $('provider').selectedOptions[0]?.textContent
    const scope = $('reviewScope').selectedOptions[0]?.textContent
    dialog(title)
    $('detail').append(
      el(
        'article',
        [name, $('model').value, $('provider').value === 'openai' ? $('baseUrl').value : '', scope]
          .filter(Boolean)
          .join(' · '),
      ),
      el(
        'p',
        tr(
          '所选服务将收到候选记忆和同范围内的参考内容，可能产生费用。模型只提供建议，所有采纳操作都需人工确认。',
        ),
      ),
      button(
        title,
        () => {
          $('dialog').close()
          return fn()
        },
        'primary',
      ),
    )
  }
  form.oninput = () => {
    dirty = true
    inputs()
    display()
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    if (!state || !dirty || loading) return
    const config = {
      provider: $('provider').value,
      model: $('model').value.trim(),
      baseUrl: $('baseUrl').value.trim(),
      allowModel: $('allowModel').checked,
      auto: $('autoReview').checked,
      scope: $('reviewScope').value || null,
      limit: $('batch').valueAsNumber,
    }
    const save = () =>
      action('settings', {
        config,
        apiKey: config.provider === 'openai' ? $('apiKey').value : '',
        clearKey: $('clearKey').checked,
      })
    if (config.auto) confirm(tr('保存并开启自动初审'), save)
    else return save()
  }
  $('testReview').onclick = () => action('run', { test: true })
  $('runReview').onclick = () => {
    const batch = from
    confirm(batch ? t('开始复审', 'Start reassessment') : tr('开始初审'), () =>
      action('run', { from: batch }),
    )
    if (batch)
      $('detail').prepend(
        el(
          'p',
          source.selectedOptions[0].textContent +
            ' · ' +
            t('仅处理本批仍待确认的旧稿。', 'Only remaining pending suggestions in this batch.'),
        ),
      )
  }
  $('cancelReview').onclick = () => action('cancel')
  $('toMemory').onclick = () => openMemory(state.job.batch)
  return {
    hide() {
      visible = false
      watch = null
      epoch++
      clearTimeout(timer)
      $('apiKey').value = ''
      state = null
    },
    async show(catalog, batch) {
      if (!visible) from = batch || null
      if (!visible) source.disabled = true
      syncing = catalog.status.busy
      if (visible && state) {
        display()
        return refresh()
      }
      const current = ++epoch
      visible = true
      loading = dirty = false
      for (const control of form.elements) control.disabled = true
      $('runReview').disabled = $('toMemory').disabled = true
      const data = await api('curator')
      if (!visible || current !== epoch) return
      state = data
      if (data.job.phase === 'running' && !batch) {
        from = data.job.from
        watch = data.job.batch
      }
      fields(catalog.projects)
      display()
    },
  }
}

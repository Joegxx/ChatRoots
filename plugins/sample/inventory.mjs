// Synthetic data only. The demo never consults a local Agent or a plugin.
export function exampleInventory(project) {
  const items = []
  const config = [
    '~/.codex/config.toml',
    '~/.claude.json',
    '~/.config/opencode/opencode.json',
    '~/.kiro/settings/mcp.json',
  ]
  const names = [
    'context7',
    'github',
    'filesystem',
    'playwright',
    'postgres',
    'notion',
    'figma',
    'linear',
    'sqlite',
    'sentry',
  ]
  const labels = [
    'code-review',
    'api-design',
    'frontend-design',
    'release-notes',
    'documentation',
    'test-generator',
    'query-review',
    'accessibility',
    'design-system',
    'issue-triage',
    'data-quality',
    'browser-test',
    'sql-style',
    'logs',
    'performance',
    'diagrams',
    'git-workflow',
  ]
  const agents = ['demo-codex', 'demo-studio', 'demo-opencode', 'demo-kiro']
  agents.forEach((agent, i) => {
    names.forEach((name, n) => {
      if ((n + 2 * i) % 5 === 0) return
      items.push({
        agent,
        type: 'mcp',
        name,
        protocol: [2, 3, 4, 8].includes(n) ? 'stdio' : 'HTTP',
        status: n === 8 && i === 0 ? 'disabled' : 'configured',
        scope: 'global',
        source: config[i],
      })
    })
    labels.forEach((name, n) => {
      if ((n + i) % 4 === 0) return
      items.push({
        agent,
        type: 'skill',
        name,
        status: 'installed',
        scope: 'global',
        source: '~/.' + ['codex', 'claude', 'config/opencode', 'kiro'][i] + '/skills/' + name + '/SKILL.md',
      })
    })
    if (project)
      items.push({
        agent,
        type: 'skill',
        name: 'project-guide',
        status: 'installed',
        scope: 'project',
        source: './.agents/skills/project-guide/SKILL.md',
      })
  })
  return { items, issues: [] }
}

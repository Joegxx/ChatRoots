import { join, dirname, basename } from 'node:path'
import {
  canonical,
  emit,
  files,
  lines,
  localRule,
  projectRules,
  transcript,
} from '../../packages/ingest/read.mjs'

export default {
  id: 'claude',
  label: 'Claude Code',
  async collect(ctx) {
    const root = ctx.paths.claude,
      projects = join(root, 'projects')
    const rootsByDir = new Map()
    for (const file of files(projects, /\.jsonl$/, 3)) {
      try {
        const t = transcript()
        let id, cwd, title, stamp
        for await (const o of lines(file, ctx)) {
          if (o.type === 'custom-title') title = o.customTitle
          if (o.type === 'ai-title') title ??= o.aiTitle
          if (!['user', 'assistant'].includes(o.type) || o.isMeta || o.isCompactSummary) continue
          id ??= o.sessionId
          cwd ??= o.cwd
          stamp = o.timestamp
          t.push(o.type, o.message?.content, o.uuid || o.message?.id, stamp)
        }
        const sub = basename(dirname(file)) === 'subagents'
        id = sub ? (id || 'agent') + '/' + basename(file, '.jsonl') : id || basename(file, '.jsonl')
        const project = ctx.project(cwd, 'claude-' + basename(dirname(file)))
        if (!sub && canonical(cwd)) {
          const roots = rootsByDir.get(dirname(file)) || new Set()
          roots.add(project)
          rootsByDir.set(dirname(file), roots)
        }
        emit(ctx, id, project, title, t.rows, stamp)
      } catch {
        ctx.issue('conversation-read')
      }
    }
    for (const file of files(projects, /\.md$/i, 2)) {
      if (basename(dirname(file)) !== 'memory') continue
      const dir = dirname(dirname(file))
      const roots = rootsByDir.get(dir)
      const project = roots?.size === 1 ? [...roots][0] : ctx.project(null, 'claude-' + basename(dir))
      localRule(ctx, file, project, 'native')
    }
    localRule(ctx, join(root, 'CLAUDE.md'))
    for (const f of files(join(root, 'rules'), /\.md$/i, 2)) localRule(ctx, f)
    projectRules(ctx, ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'], '.claude/rules')
  },
}

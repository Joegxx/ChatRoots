import { spawn } from 'node:child_process'
import { accessSync, constants, mkdtempSync, rmSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const presets = {
  codex: {
    label: 'Codex CLI',
    args: [
      'exec',
      '--skip-git-repo-check',
      '--ephemeral',
      '--ignore-user-config',
      '--sandbox',
      'read-only',
      '--disable',
      'shell_tool',
      '--disable',
      'unified_exec',
      '--disable',
      'hooks',
      '-c',
      'web_search="disabled"',
      '--color',
      'never',
    ],
  },
  claude: {
    label: 'Claude Code',
    args: [
      '-p',
      '--output-format',
      'text',
      '--no-session-persistence',
      '--tools',
      '',
      '--disable-slash-commands',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--settings',
      '{"disableAllHooks":true}',
      '--permission-mode',
      'dontAsk',
    ],
  },
}
function find(name) {
  const dirs = [
    ...(process.env.PATH || '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, name)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {}
  }
}
export function cliProvider(id) {
  const preset = presets[id]
  if (!Object.hasOwn(presets, id)) throw Error('provider')
  const executable = find(id)
  return {
    id,
    label: preset.label,
    available: !!executable,
    async complete({ prompt, model, signal }) {
      signal.throwIfAborted()
      if (!executable) throw Error('unavailable')
      const args = [...preset.args]
      if (model) args.push('--model', model)
      if (id === 'codex') args.push('-')
      const cwd = mkdtempSync(join(tmpdir(), 'chatroots-review-'))
      try {
        return await new Promise((resolve, reject) => {
          const env = { ...process.env }
          for (const name of [
            'CLAUDECODE',
            'CLAUDE_CODE_ENTRYPOINT',
            'CODEX_THREAD_ID',
            'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
            'CHATROOTS_CURATOR_API_KEY',
            'CHATROOTS_DATA_DIR',
            'PWD',
            'OLDPWD',
          ])
            delete env[name]
          const child = spawn(executable, args, {
            cwd,
            env,
            stdio: ['pipe', 'pipe', 'ignore'],
            shell: false,
            windowsHide: true,
          })
          let result = '',
            overflow = false
          const stop = () => child.kill('SIGKILL')
          signal.addEventListener('abort', stop, { once: true })
          child.once('error', () => reject(Error('cli')))
          child.stdin.on('error', () => {})
          child.stdout.setEncoding('utf8')
          child.stdout.on('data', (s) => {
            if (result.length + s.length > 128 * 1024) {
              overflow = true
              stop()
            } else result += s
          })
          child.once('close', (code) => {
            signal.removeEventListener('abort', stop)
            if (signal.aborted || code !== 0 || overflow) reject(Error('cli'))
            else resolve(result.trim())
          })
          child.stdin.end(prompt)
        })
      } finally {
        rmSync(cwd, { force: true, recursive: true })
      }
    },
  }
}

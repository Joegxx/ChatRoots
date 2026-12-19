import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest } from '../plugin-sdk/ids.mjs'
import { buildPlan, validateChoices } from './plan.mjs'
import { ensure, verifyLive } from './snapshot.mjs'

const signature = ({ plan, choices, edited }) => digest(JSON.stringify([plan, choices, edited]))
function current(dir, plan) {
  const file = join(dir, 'decisions.json')
  if (!existsSync(file)) {
    const state = {
      plan: plan.id,
      choices: Object.fromEntries(plan.units.map((u) => [u.id, u.target])),
      edited: 0,
    }
    return { ...state, version: signature(state) }
  }
  ensure(lstatSync(file).isFile(), 'invalid')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  ensure(state.plan === plan.id && signature(state) === state.version, 'stale')
  ensure(Object.keys(state.choices).length === plan.units.length, 'invalid')
  validateChoices(plan, state.choices, !!state.confirmed)
  return state
}
export function checkSources(options, { plan, hashes }, fn) {
  return verifyLive(options.source, hashes, () =>
    options.compareSource ? verifyLive(options.compareSource, plan.overlap.hashes, fn) : fn(),
  )
}
export function loadReview(options) {
  const built = buildPlan(options)
  return { built, state: current(options.review, built.plan) }
}
export function reviewSession(options) {
  const { built } = loadReview(options)
  const { plan, hashes, previews } = built
  const dir = options.review
  mkdirSync(dir, { mode: 0o700, recursive: true })
  ensure(lstatSync(dir).isDirectory(), 'invalid')
  return {
    read() {
      const state = current(dir, plan)
      return { plan, state }
    },
    preview(id) {
      ensure(previews.has(id))
      return previews.get(id)
    },
    update({ version, changes, confirm }) {
      const state = current(dir, plan)
      ensure(state.version === version && !state.confirmed, 'stale')
      ensure(confirm === true || confirm === false)
      validateChoices(plan, changes)
      if (confirm) ensure(!Object.keys(changes).length, 'save-first')
      Object.assign(state.choices, changes)
      validateChoices(plan, state.choices, confirm)
      state.edited = Math.max(Date.now(), state.edited + 1)
      state.version = signature(state)
      if (confirm) {
        checkSources(options, { plan, hashes }, () =>
          ensure(buildPlan(options).plan.id === state.plan, 'stale'),
        )
        state.confirmed = state.version
      }
      const tmp = join(dir, '.save-' + randomUUID())
      writeFileSync(tmp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
      renameSync(tmp, join(dir, 'decisions.json'))
      return state
    },
  }
}

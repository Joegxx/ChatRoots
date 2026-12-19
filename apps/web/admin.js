import { tr } from './i18n.js'
const icons = {
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
  report: 'M8 5H5v16h14V5h-3M9 3h6v4H9zM8 13l3 3 5-5',
  trends: 'M3 3v18h18M7 14l4-4 3 2 6-7m-5 0h5v5',

  tune: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0M13 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2.5 3H20a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  chat: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5.5 3v-4A3 3 0 0 1 3 15V7a3 3 0 0 1 3-3Zm2 6h8m-8 4h5',
  brain:
    'M12 6a3 3 0 0 0-6 0v1c-3 0-4 4-2 6-2 3 0 6 3 6a3 3 0 0 0 5-2Zm0 0a3 3 0 0 1 6 0v1c3 0 4 4 2 6 2 3 0 6-3 6a3 3 0 0 1-5-2ZM6 7q0 2 2 2m10-2q0 2-2 2M7 19q-1-3 2-4m8 4q1-3-2-4',
  plug: 'm14 4 6 6M17 7l4-4M4 14l6 6M7 17l-4 4M5 15l4-4 4 4-4 4m6-14-4 4 4 4 4-4',
  layers: 'm2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  shield: 'm12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8.5 12l2.5 2.5 5-5',
  menu: 'M3 4h18v16H3zM9 4v16',
  right: 'm9 6 6 6-6 6',
  left: 'm15 6-6 6 6 6',
  sync: 'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
  eye: 'M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  link: 'm10 14 4-4m-4-2 3-3a4.3 4.3 0 0 1 6 6l-3 3m-2 2-3 3a4.3 4.3 0 0 1-6-6l3-3',
  close: 'M6 6l12 12M6 18 18 6',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
}
export const $ = (id) => document.getElementById(id)
export function el(tag, text = '', cls = '') {
  const n = document.createElement(tag)
  n.textContent = text
  n.className = cls
  return n
}
export function button(text, fn, cls = 'link') {
  const n = el('button', text, cls)
  n.onclick = fn
  return n
}
const svg = (tag, attrs) => {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v)
  return n
}
export function icon(name) {
  const n = svg('svg', {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    class: 'icon',
  })
  n.append(svg('path', { d: icons[name] }))
  return n
}
for (const entry of document.querySelectorAll('[data-icon]')) entry.prepend(icon(entry.dataset.icon))
export const key = (id) => (id === 'demo-studio' ? 'claude' : id.replace(/^demo-/, ''))
export function avatar(id) {
  const type = key(id)
  const out = el('span', '', 'avatar ' + type)
  const mark = svg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true', fill: 'currentColor' })
  if (type === 'claude') {
    for (let i = 0; i < 12; i++)
      mark.append(
        svg('path', { d: 'M12.9 14 12 2 15 1.4 15.4 14Z', transform: 'rotate(' + i * 30 + ' 14 14)' }),
      )
  } else if (type === 'codex') {
    mark.append(
      svg('path', {
        d: 'M8 22H7a6 6 0 0 1-1-12 8.5 8.5 0 0 1 16-.4A6.5 6.5 0 0 1 21 22h-9m-2-11 3 3-3 3m6 0h3',
        stroke: 'currentColor',
        fill: 'none',
        'stroke-width': 2.3,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    )
  } else if (type === 'opencode') {
    mark.append(
      svg('path', { d: 'M4 3h20v22H4zM9 8v12h10V8Z', 'fill-rule': 'evenodd' }),
      svg('path', { d: 'M9 13h10v7H9z', opacity: '.4' }),
    )
  } else if (type === 'kiro') {
    mark.append(
      svg('path', {
        d: 'M3 23V13C3 0 24 0 24 13v11l-5-3-5 3-5-3-6 3ZM8 11v5h2v-5Zm6 0v5h2v-5Z',
        'fill-rule': 'evenodd',
      }),
    )
  } else if (type === 'workbuddy') {
    mark.append(svg('path', { d: 'M3 6h4l4 13 3-8 3 8 4-13h4l-6 17h-4l-1-4-1 4H9Z' }))
  } else if (id === 'manual') return icon('brain')
  else {
    out.classList.add('extension')
    const badge = icon('plug')
    out.append(badge)
    return out
  }
  out.append(mark)
  return out
}
export const num = (n) => n.toLocaleString('en-US')
export function table(headers, rows, empty = tr('没有符合条件的记录')) {
  if (!rows.length) return el('div', empty, 'blank')
  const t = el('table'),
    h = t.createTHead().insertRow(),
    body = t.createTBody()
  for (const label of headers) h.append(el('th', label))
  for (const values of rows) {
    const row = body.insertRow()
    for (const value of values) row.insertCell().append(value)
  }
  return t
}
export function distribution(sources) {
  const box = $('distribution')
  box.replaceChildren()
  const sum = sources.reduce((s, x) => s + x.sessions, 0)
  if (!sum) return box.append(el('div', tr('暂无会话'), 'blank'))
  const holder = el('div', '', 'donut')
  const graph = svg('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' })
  let offset = 0
  const legend = el('div', '', 'legend')
  for (const s of sources) {
    const v = (s.sessions / sum) * 100
    if (v)
      graph.append(
        svg('circle', {
          cx: 60,
          cy: 60,
          r: 51,
          fill: 'none',
          class: key(s.id) + ' agentColor',
          stroke: 'currentColor',
          'stroke-width': 13,
          pathLength: 100,
          'stroke-dasharray': Math.max(v * 0.8, v - (v === 100 ? 0 : 0.65)) + ' 100',
          'stroke-dashoffset': -offset,
          transform: 'rotate(-90 60 60)',
        }),
      )
    offset += v
    const row = el('div')
    row.append(el('i', '', key(s.id)), el('span', s.label), el('b', v.toFixed(1) + '%'))
    legend.append(row)
  }
  const center = el('div')
  center.append(el('strong', num(sum)), el('small', tr('总会话')))
  holder.append(graph, center)
  box.append(holder, legend)
}

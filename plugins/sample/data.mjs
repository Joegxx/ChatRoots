// Invented local fixtures. The IDs and decisions have no connection to live systems.
import { digest } from '../../packages/plugin-sdk/ids.mjs'
export const projects = [
  { id: 'hotel_data', name: '酒店售后' },
  { id: 'flight_data', name: '机票售后' },
]
const pair = (question, answer) => [
  { id: 'q', role: 'user', text: question },
  { id: 'a', role: 'assistant', text: answer },
]
export function fixtures() {
  const hotel = '以支付成功订单为分母，剔除测试订单。'
  const verify = '核对通过。退款率按支付成功订单统计，测试订单不参与计算。'
  const flight = '本项目按已出票的有效客票统计。'
  const ref = (sourceId, session, text) => ({
    sourceId,
    session,
    message: 'a',
    role: 'assistant',
    digest: digest(text),
  })
  return [
    {
      id: 'demo-codex',
      label: 'Codex 示例',
      sessions: [
        {
          id: '11',
          project: 'hotel_data',
          title: '确认酒店退款率分母',
          messages: pair('酒店退款率的分母怎么定？', hotel),
        },
        {
          id: '12',
          project: 'flight_data',
          title: '机票统计口径',
          messages: pair('机票退票按订单还是客票计算？', flight),
        },
      ],
      memories: [],
    },
    {
      id: 'demo-studio',
      label: 'Code Studio 示例',
      sessions: [
        {
          id: '11',
          project: 'hotel_data',
          title: '复核测试订单过滤条件',
          messages: pair('请复核测试订单是否已剔除。', verify),
        },
        {
          id: '13',
          project: 'hotel_data',
          title: '汇总表的时间边界',
          messages: pair('日汇总按哪个时区？', '使用北京时间，以自然日划分。'),
        },
      ],
      memories: [
        {
          key: 'format',
          revision: 'v1',
          project: null,
          body: '优先用中文回答，并标明假设和数据来源。',
          evidence: [],
        },
        {
          key: 'denominator',
          revision: 'v1',
          project: 'hotel_data',
          body: '酒店退款率以支付成功订单为分母，剔除测试订单。',
          evidence: [ref('demo-codex', '11', hotel), ref('demo-studio', '11', verify)],
        },
        {
          key: 'air',
          revision: 'v1',
          project: 'flight_data',
          body: '机票退票统计以已出票的有效客票为单位。',
          evidence: [ref('demo-codex', '12', flight)],
        },
      ],
    },
  ]
}

// Keep the small two-source fixtures stable for contract tests.
export function dashboardFixtures() {
  const rows = fixtures()
  rows[0].label = 'Codex'
  rows[1].label = 'Claude Code'
  for (const [id, label, title, body] of [
    ['demo-opencode', 'OpenCode', '账期对齐', '账期按本地自然日划分。'],
    ['demo-kiro', 'Kiro', '数据校验', '每日检查空值比例与重复订单。'],
  ]) {
    rows.push({
      id,
      label,
      sessions: [{ id: '1', project: 'flight_data', title, messages: pair('如何处理' + title + '？', body) }],
      memories: [{ key: 'guide', revision: 'v1', project: 'flight_data', body, evidence: [] }],
    })
  }
  return rows
}

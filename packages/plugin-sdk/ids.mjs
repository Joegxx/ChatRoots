import { createHash } from 'node:crypto'
export const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex')
const encode = (value) => {
  if (typeof value !== 'string' || !value) throw Error('Missing native ID')
  return Buffer.from(value, 'utf8').toString('base64url')
}
export const sid = (source, session) => 'cr.' + [source, session].map(encode).join('.')
export const mid = (source, session, message) => sid(source, session) + '.' + encode(message)

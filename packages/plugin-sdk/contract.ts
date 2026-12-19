// Local plugin contract. Only trusted, explicitly registered code runs in process.
export type Message = { id: string; role: 'user' | 'assistant'; text: string; time?: number }
export type Conversation = {
  id: string
  project: string
  title: string
  time: number
  messages: Message[]
  stamp?: string
}
export type Origin = {
  sourceId: string
  session: string
  message?: string
  role?: Message['role']
  digest?: string
}
export type RecordKind = 'native' | 'instruction' | 'steering' | 'manual'
export type Memory = {
  key: string
  revision?: string
  conflict?: string
  kind: RecordKind
  title?: string
  project: string | null
  body: string
  evidence?: Origin[]
}
export interface Sink {
  readonly home: string
  readonly roots: Map<string, string | null>
  readonly paths: Record<string, string>
  stamp(...files: string[]): string
  reuse(stamp: string, nativeId: string, project: string): boolean
  inbox(): string
  project(cwd: string | undefined, fallback: string): string
  session(row: Conversation): void
  memory(row: Memory): void
  deleted(nativeId: string): void
  reference(project: string): void
  issue(code: string): void
}
export type InventoryRow = {
  type: 'mcp' | 'skill'
  name: string
  source: string
  status: 'configured' | 'installed' | 'disabled' | 'check'
  scope?: 'project' | 'global'
  description?: string
  protocol?: 'HTTP' | 'SSE' | 'stdio' | 'remote'
}
export interface Collector {
  id: string
  label: string
  inventory?(context: {
    home: string
    root: string | null
  }): Promise<{ items: InventoryRow[]; issues?: string[] }>
  collect(sink: Sink): Promise<void> | void
}

/** Trusted local model transport. Return one JSON string. The host owns selection, validation and writes. */
export interface CuratorPlugin {
  readonly id: string
  readonly label: string
  readonly available?: boolean
  complete(input: { prompt: string; model: string; signal: AbortSignal }): Promise<string>
}

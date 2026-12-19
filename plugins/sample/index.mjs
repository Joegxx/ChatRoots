export function sample(data) {
  return {
    id: data.id,
    label: data.label,
    collect(ctx) {
      for (const session of data.sessions) ctx.session({ ...session, time: session.time || 0 })
      for (const row of data.memories) ctx.memory({ ...row, kind: 'native' })
    },
  }
}

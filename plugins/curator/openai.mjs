export function endpoint(input) {
  if (typeof input !== 'string' || input.length > 500 || /[?#\\\s]/.test(input)) throw Error('url')
  const url = new URL(input)
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password)
    throw Error('url')
  return url.href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
}

export const openai = {
  id: 'openai',
  label: 'OpenAI-compatible API',
  available: true,
  async complete({ prompt, model, signal, baseUrl, apiKey }) {
    const res = await fetch(endpoint(baseUrl) + '/chat/completions', {
      method: 'POST',
      signal,
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
      },
      body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: prompt }] }),
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw Error([401, 403].includes(res.status) ? 'auth' : res.status === 429 ? 'rate' : 'http')
    }
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > 512 * 1024) throw Error('output')
      chunks.push(chunk)
    }
    const output = JSON.parse(Buffer.concat(chunks).toString())
    return output.choices?.[0]?.message?.content
  },
}

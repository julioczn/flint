import crypto from 'node:crypto'
import { serve } from './helpers.mjs'

const sha = (s) => crypto.createHash('sha1').update(s).digest('hex')
const blob = (s) => sha(`blob ${Buffer.byteLength(s)}\0${s}`)

/** The bits of the GitHub API the sync uses, in memory. */
export async function github(t, { empty = false, priv = true } = {}) {
  const g = { blobs: new Map(), trees: new Map(), commits: new Map(), head: null, beforePatch: null, priv }
  const commit = (files, parents) => {
    for (const c of Object.values(files)) g.blobs.set(blob(c), c)
    const tree = sha(JSON.stringify(files) + parents), id = sha(tree + 'c')
    g.trees.set(tree, files)
    g.commits.set(id, { tree, parents })
    return id
  }
  g.files = () => g.trees.get(g.commits.get(g.head).tree)
  g.push = (patch) => { const f = { ...g.files(), ...patch }; for (const k in f) if (f[k] === null) delete f[k]; g.head = commit(f, [g.head]) }
  if (!empty) g.head = commit({ 'README.md': 'x' }, [])
  const s = await serve(t, (q, r, raw) => {
    const body = raw ? JSON.parse(raw) : null
    const out = (code, v) => { r.statusCode = code; r.end(JSON.stringify(v)) }
    if (q.headers.authorization !== 'Bearer good') return out(401, { message: 'Bad credentials' })
    const p = q.url.replace('/repos/me/api', '')
    if (q.url === '/user') return out(200, { login: 'me' })
    if (q.url.startsWith('/user/repos')) return out(200, [{ full_name: 'me/api', private: true, permissions: { push: true } }, { full_name: 'me/pub', private: false }])
    if (p === '') return out(200, { full_name: 'me/api', private: g.priv, default_branch: 'main', permissions: { push: true } })
    if (p === '/git/ref/heads/main') return g.head ? out(200, { object: { sha: g.head } }) : out(409, { message: 'Git Repository is empty.' })
    let m
    if ((m = /^\/git\/commits\/(\w+)$/.exec(p))) return out(200, { tree: { sha: g.commits.get(m[1]).tree } })
    if ((m = /^\/git\/trees\/(\w+)\?/.exec(p))) return out(200, { tree: Object.entries(g.trees.get(m[1])).map(([path, c]) => ({ path, type: 'blob', sha: blob(c) })) })
    if ((m = /^\/git\/blobs\/(\w+)$/.exec(p))) return out(200, { content: Buffer.from(g.blobs.get(m[1])).toString('base64'), encoding: 'base64' })
    if (p === '/git/trees') {
      if (!g.head) return out(409, { message: 'Git Repository is empty.' })
      const f = { ...g.trees.get(body.base_tree) }
      for (const e of body.tree) if (e.sha === null) delete f[e.path]; else f[e.path] = e.content
      const id = sha(raw + Math.random())
      g.trees.set(id, f)
      for (const c of Object.values(f)) g.blobs.set(blob(c), c)
      return out(201, { sha: id })
    }
    if (p === '/git/commits') { const id = sha(raw); g.commits.set(id, { tree: body.tree, parents: body.parents }); return out(201, { sha: id }) }
    if (p === '/git/refs/heads/main') {
      g.beforePatch?.()
      g.beforePatch = null
      if (g.commits.get(body.sha).parents[0] !== g.head) return out(422, { message: 'Update is not a fast forward' })
      g.head = body.sha
      return out(200, {})
    }
    if (p.startsWith('/contents/')) { g.head = commit({ [p.slice(10)]: Buffer.from(body.content, 'base64').toString() }, []); return out(201, {}) }
    out(404, { message: 'Not Found ' + q.method + p })
  })
  process.env.FLINT_GITHUB_API = s.url
  g.seen = s.seen
  return g
}

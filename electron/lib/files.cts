// The workspace as files in a repository, and the three-way merge.
//
//   flint.yml                                 marker and format version
//   collections/<name>/collection.yml
//   collections/<name>/<folders…>/<name>.yml  one request per file
//   environments/<name>.yml
//   protos/<path>.proto
//
// Only the public document gets here (no secrets, see shared/model).
import YAML from 'yaml'
import { cleanAuth, cleanRequest, cleanVars, clone, emptyDoc, isProtoPath, newId, newRequest } from '../../shared/model.mts'
import type { Collection, Doc, Environment, Req, Variable } from '../../shared/model.mts'
import { t } from '../../shared/i18n.mts'

export type Files = Record<string, string>
export const OURS = /^(flint\.yml|collections\/.+\.yml|environments\/[^/]+\.yml|protos\/.+\.proto)$/

export const slug = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

const yml = (v: unknown) => YAML.stringify(v, { lineWidth: 0 })
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function requestFile(r: Req): string {
  const d = newRequest() as any
  const out: Record<string, unknown> = { id: r.id, name: r.name, kind: r.kind }
  if (r.kind === 'http') out.method = r.method
  out.url = r.url
  for (const [k, v] of Object.entries(r)) {
    if (k in out || k === 'collection' || same(v, d[k])) continue
    out[k] = ['params', 'headers', 'fields', 'captures', 'checks'].includes(k) ? (v as any[]).map(({ on, ...x }) => ({ ...x, ...(!on && { on }) })) : v
  }
  return yml(out)
}

export function toFiles(d: Doc): Files {
  const out: Files = { 'flint.yml': yml({ flint: 1 }) }
  // Case-insensitive disks: two names never differ only by case (slugs are lower case).
  const free = (base: string, id: string) => {
    if (!(`${base}.yml` in out)) return `${base}.yml`
    return `${base}-${id}.yml`
  }
  const byId = <T extends { id: string }>(l: T[]) => [...l].sort((a, b) => (a.id < b.id ? -1 : 1))
  const dirs = new Set<string>()
  for (const c of byId(d.collections)) {
    let dir = `collections/${slug(c.name) || c.id}`
    if (dirs.has(dir)) dir += `-${c.id}`
    dirs.add(dir)
    out[`${dir}/collection.yml`] = yml({ id: c.id, name: c.name, ...(c.auth.type !== 'none' && { auth: c.auth }) })
    for (const r of byId(d.requests.filter((x) => x.collection === c.id))) {
      const folder = r.folder.split('/').filter(Boolean).map((f) => slug(f) || 'pasta').join('/')
      out[free(`${dir}/${folder ? folder + '/' : ''}${slug(r.name) || r.id}`, r.id)] = requestFile(r)
    }
  }
  for (const e of byId(d.environments)) out[free(`environments/${slug(e.name) || e.id}`, e.id)] = yml({ id: e.id, name: e.name, vars: e.vars })
  for (const p of byId(d.protos)) out[`protos/${p.id}`] = p.text
  return out
}

/** Throws on a file that can't be read: a broken file must not look like a deleted one. */
export function fromFiles(files: Files): Doc {
  const d = emptyDoc()
  const read = (p: string): any => {
    let v: unknown
    try {
      v = YAML.parse(files[p])
    } catch (e) {
      throw new Error(t('O arquivo {file} não é um YAML válido: {error}', { file: p, error: e.message.split('\n')[0] }))
    }
    if (!v || typeof v !== 'object') throw new Error(t('O arquivo {file} está vazio ou não é do Flint', { file: p }))
    return v
  }
  const paths = Object.keys(files).sort()
  const dirs = new Map<string, Collection>()
  const ids = new Set<string>()
  // A file copied by hand carries the original's id: give the copy its own, the same on every machine.
  const own = (v: any, p: string): string => {
    let id = /^[\w-]{1,64}$/.test(String(v.id ?? '')) ? String(v.id) : slug(p).slice(-60) || newId()
    if (ids.has(id)) id = slug(p).slice(-60)
    ids.add(id)
    return id
  }
  for (const p of paths) {
    const m = /^collections\/([^/]+)\/collection\.yml$/.exec(p)
    if (!m) continue
    const v = read(p)
    const c: Collection = { id: own(v, p), name: String(v.name || m[1]), auth: cleanAuth(v.auth, 'none') }
    dirs.set(m[1], c)
    d.collections.push(c)
  }
  for (const p of paths) {
    let m = /^collections\/([^/]+)\/(.+)\.yml$/.exec(p)
    if (m && !p.endsWith('/collection.yml')) {
      let c = dirs.get(m[1])
      if (!c) {
        c = { id: slug(m[1]) || newId(), name: m[1], auth: { type: 'none' } }
        dirs.set(m[1], c)
        d.collections.push(c)
      }
      const v = read(p)
      d.requests.push({ ...cleanRequest({ name: m[2].split('/').pop(), folder: m[2].split('/').slice(0, -1).join('/'), ...v, id: own(v, p) }), collection: c.id })
    } else if ((m = /^environments\/([^/]+)\.yml$/.exec(p))) {
      const v = read(p)
      d.environments.push({ id: own(v, p), name: String(v.name || m[1]), vars: cleanVars(v.vars) })
    } else if ((m = /^protos\/(.+)$/.exec(p)) && isProtoPath(m[1])) d.protos.push({ id: m[1], text: files[p] })
  }
  return d
}

// --- merge -------------------------------------------------------------------------------

type Item = { id: string }

function mergeVars(b: Variable[], l: Variable[], r: Variable[]): Variable[] {
  const get = (x: Variable[], n: string) => x.find((v) => v.name === n)
  const names = [...new Set([...l, ...r].map((v) => v.name))]
  return names.flatMap((n) => {
    const [bv, lv, rv] = [get(b, n), get(l, n), get(r, n)]
    const v = same(lv, bv) ? rv : same(rv, bv) ? lv : lv || rv
    return v ? [v] : []
  })
}

/** Both sides changed the same item: field by field; clash = the same field changed in two ways. */
function mergeItem(b: any, l: any, r: any): { v: any; clash: boolean } {
  const v = { ...l }
  let clash = false
  for (const k of new Set([...Object.keys(l), ...Object.keys(r)])) {
    if (same(l[k], r[k])) continue
    if (k === 'vars') v.vars = mergeVars(b?.vars || [], l.vars, r.vars)
    else if (b && same(l[k], b[k])) v[k] = r[k]
    else if (!b || !same(r[k], b[k])) clash = true
  }
  return { v, clash }
}

export interface Merge { doc: Doc; conflicts: string[] }

/** base: as of the last sync (null the first time). A clash keeps both versions. */
export function merge3(base: Doc | null, local: Doc, remote: Doc): Merge {
  const b0 = base || emptyDoc()
  const conflicts: string[] = []
  const merge = <T extends Item>(b: T[], l: T[], r: T[], both: (l: T, r: T) => T | null): T[] => {
    const at = (x: T[], id: string) => x.find((v) => v.id === id)
    const extra: T[] = []
    const out = [...new Set([...l, ...r].map((v) => v.id))].flatMap((id): T[] => {
      const [bv, lv, rv] = [at(b, id), at(l, id), at(r, id)]
      if (same(lv, rv) || same(rv, bv)) return lv ? [lv] : []
      if (same(lv, bv)) return rv ? [rv] : []
      if (!lv || !rv) return [(lv || rv)!] // edited on one side, deleted on the other: the edit wins
      const { v, clash } = mergeItem(bv, lv, rv)
      if (!clash) return [v]
      const copy = both(lv, rv)
      if (copy) extra.push(copy)
      return [copy ? lv : v]
    })
    return [...out, ...extra]
  }
  const doc: Doc = {
    collections: merge(b0.collections, local.collections, remote.collections, (l) => (conflicts.push(l.name), null)),
    requests: merge<Req>(b0.requests, local.requests, remote.requests, (l, r) => {
      conflicts.push(l.name)
      return { ...r, id: newId(), name: `${r.name} (GitHub)` }
    }),
    environments: merge<Environment>(b0.environments, local.environments, remote.environments, (l) => (conflicts.push(l.name), null)),
    protos: merge(b0.protos, local.protos, remote.protos, (l) => (conflicts.push(l.id), null)),
  }
  // A collection deleted on one side while the other added to it stays.
  for (const r of doc.requests) {
    if (doc.collections.some((c) => c.id === r.collection)) continue
    const c = [local, remote, b0].map((d) => d.collections.find((x) => x.id === r.collection)).find(Boolean)
    doc.collections.push(c || { id: r.collection, name: t('Recuperadas'), auth: { type: 'none' } })
  }
  return { doc: clone(doc), conflicts }
}

/** Equal whatever the order of the lists. */
export const sameDoc = (a: Doc, b: Doc): boolean => same(toFiles(a), toFiles(b))

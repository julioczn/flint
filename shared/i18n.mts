// Same idea as Graphite's i18n: the pt-BR text is the key. Only pt-BR ships for
// now; every string already goes through t(), so another language is one
// dictionary away.
//   t('Pasta {name}', { name })          → interpolation
//   t('{n} item|{n} itens', { n })       → plural (one|other)
export type TParams = Record<string, unknown>
const rules = new Intl.PluralRules('pt-BR')

export function t(key: string, params?: TParams): string {
  if (!params) return key
  let s = key
  const bar = s.indexOf('|')
  if ('n' in params && bar >= 0) s = rules.select(Number(params.n)) === 'one' ? s.slice(0, bar) : s.slice(bar + 1)
  return s.replace(/\{(\w+)\}/g, (m, k: string) => {
    if (!(k in params)) return m
    const v = params[k]
    return typeof v === 'number' ? v.toLocaleString('pt-BR') : String(v)
  })
}

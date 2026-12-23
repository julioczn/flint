// One collection as a folder of YAML files, the same the GitHub sync writes
// and flint-cli runs. Without the secrets.
import fs from 'node:fs'
import path from 'node:path'
import { publicDoc } from '../../shared/model.mts'
import type { Doc } from '../../shared/model.mts'
import { t } from '../../shared/i18n.mts'
import { toFiles } from './files.cts'

export function exportFolder(dir: string, doc: Doc, collection: string): void {
  if (fs.existsSync(dir) && (!fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length)) throw new Error(t('Já existe algo em {file}. Escolha um nome novo.', { file: dir }))
  const requests = doc.requests.filter((r) => r.collection === collection)
  const files = toFiles(publicDoc({ ...doc, collections: doc.collections.filter((c) => c.id === collection), requests, protos: requests.some((r) => r.proto) ? doc.protos : [] }))
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
    fs.writeFileSync(path.join(dir, p), text)
  }
}

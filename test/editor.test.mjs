import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { closeBrackets, insertBracket } from '@codemirror/autocomplete'
import { json } from '@codemirror/lang-json'
import { erased, tabbed, typed } from '../src/lib/pairs.mts'

/** Types into a text where | is the cursor, the way the editor does; ⇥ is Tab and ⌫ Backspace. */
function type(lang, start, keys) {
  let s = EditorState.create({ doc: start.replace('|', ''), selection: { anchor: start.indexOf('|') }, extensions: lang === 'json' ? [json(), closeBrackets()] : [] })
  for (const k of keys) {
    const spec = k === '⇥' ? tabbed(lang, s) : k === '⌫' ? erased(lang, s) : typed(lang, s, k)
    if (spec) { s = s.update(spec).state; continue }
    assert.ok(k !== '⇥' && k !== '⌫', `${k} did nothing`)
    s = ((lang === 'json' && insertBracket(s, k)) || s.update(s.replaceSelection(k))).state
  }
  const { head } = s.selection.main
  return s.sliceDoc(0, head) + '|' + s.sliceDoc(head)
}

test('json: a key brings its quotes and colon', () => {
  assert.equal(type('json', '|', '{'), '{|}')
  assert.equal(type('json', '|', '{"'), '{"|": }')
  assert.equal(type('json', '|', '{"nome"'), '{"nome": |}')
  assert.equal(type('json', '|', '{"nome⇥'), '{"nome": |}')
  assert.equal(type('json', '|', '{"nome""Bia"'), '{"nome": "Bia"|}')
  assert.equal(type('json', '|', '{"a"{"b"[1'), '{"a": {"b": [1|]}}')
})
test('json: typing everything by hand gives the same', () => {
  assert.equal(type('json', '|', '{"a": "x", "b": [1, "y"]}').replace('|', ''), '{"a": "x", "b": [1, "y"]}')
  assert.equal(type('json', '|', '{"a":1,"b":"c:d"}').replace('|', ''), '{"a": 1,"b": "c:d"}')
})
test('json: values, arrays, strings and existing text are left alone', () => {
  assert.equal(type('json', '["a", |]', '"'), '["a", "|"]')
  assert.equal(type('json', '{"a": |}', '"'), '{"a": "|"}')
  assert.equal(type('json', '{"a": "x|"}', ':'), '{"a": "x:|"}')
  assert.equal(type('json', '{"a": "x\\|"}', '"'), '{"a": "x\\"|"}')
  assert.equal(type('json', '{|a": 1}', '"'), '{"|a": 1}')
  assert.equal(type('json', '{"a"|: 1}', ':'), '{"a": |1}')
  assert.equal(type('json', '{"a"|}', ':'), '{"a": |}')
})
test('json: {{variables}} do not confuse it', () => {
  assert.equal(type('json', '{"a": {{id}}, |}', '"'), '{"a": {{id}}, "|": }')
})
test('json: backspace takes the empty pair back', () => assert.equal(type('json', '{|}', '"⌫'), '{|}'))

test('xml: tags and attributes', () => {
  assert.equal(type('xml', '|', '<'), '<|>')
  assert.equal(type('xml', '|', '<⌫'), '|')
  assert.equal(type('xml', '|', '<a id='), '<a id="|">')
  assert.equal(type('xml', '|', '<a id="1"'), '<a id="1"|>')
  assert.equal(type('xml', '|', '<a id=1⇥'), '<a id="1"|>')
  assert.equal(type('xml', '|', '<a id=⌫'), '<a id=|>')
  assert.equal(type('xml', '|', '<br/>'), '<br/>|')
})
test('xml: closing by hand a tag that is already closed goes past it', () => {
  assert.equal(type('xml', '<a>x|</a>', '</'), '<a>x</a>|')
})
test('xml: text and values are left alone', () => {
  assert.equal(type('xml', '<a>|</a>', 'x="1"'), '<a>x="1"|</a>')
  assert.equal(type('xml', '<a u="|">', 'x?b=1>2'), '<a u="x?b=1>2|">')
  assert.equal(type('xml', '<a u="1>2">|</a>', '<b'), '<a u="1>2"><b|></a>')
})

import { expect, test } from 'claude-code/testing'
import { nomnomlToD2 } from '../hooks/core/nomnoml-d2.lib'
import { parse } from '../hooks/vendor/nomnoml/nomnoml.mjs'

const d2 = (source: string): string[] => {
  const { root, directives } = parse(source)
  return nomnomlToD2(root, directives).split('\n')
}

test('a shape is a quoted name under a key of its own, a database, an actor, a package and a choice keep their shape, and every edge keeps its arrowheads and labels', () => {
  expect(d2('[<actor> 사용자] -> [API 서버]\n[API 서버] 요청 1 --> 0..* 응답 [<database> DB]\n[API 서버] <:- [Child]\n[a] - [b]\n[a] <-> [<package> pkg]\n[<choice> ok?] o-> [a]\n')).toEqual([
    'direction: down',
    'n1: "사용자" {shape: person}',
    'n2: "API 서버"',
    'n3: "DB" {shape: cylinder}',
    'n4: "Child"',
    'n5: "a"',
    'n6: "b"',
    'n7: "pkg" {shape: package}',
    'n8: "ok?" {shape: diamond}',
    'n1 -> n2',
    'n2 -> n3: "요청 1 … 0..* 응답"',
    'n2 <- n4',
    'n5 -- n6',
    'n5 <-> n7',
    'n8 -> n5',
    '',
  ])
})

test('lines of text below a name are the rows of a table, a single row gets an empty second one, and a name of several lines keeps the first', () => {
  expect(d2('[Order|id: string;total(): Money|ship()]\n[Line|qty: int]\n[<note> a note\nsecond line]\n')).toEqual([
    'direction: down',
    'n1: "Order" {',
    '  shape: sql-table',
    '  "id: string": ""',
    '  "total(): Money": ""',
    '  "ship()": ""',
    '}',
    'n2: "Line" {',
    '  shape: sql-table',
    '  "qty: int": ""',
    '  " ": ""',
    '}',
    'n3: "a note" {',
    '  shape: sql-table',
    '  "second line": ""',
    '  " ": ""',
    '}',
    '',
  ])
})

test('a shape with shapes inside is a container with its lines of text as boxes, its edges stay inside it, and the direction follows the directive', () => {
  expect(d2('#direction: right\n#fill: #eee\n[api|port: 8080|[cache] -> [store]]\n[api] -> [cache]\n')).toEqual([
    'direction: right',
    'n1: "api" {',
    '  n2: "port: 8080"',
    '  n3: "cache"',
    '  n4: "store"',
    '  n3 -> n4',
    '}',
    // A second shape named cache, outside the container: nomnoml keeps the two apart, and so do the keys.
    'n5: "cache"',
    'n1 -> n5',
    '',
  ])
})

test('a hidden shape, its edges and a hidden edge are left out', () => {
  expect(d2('[<hidden> h] -> [a]\n[a] -/- [b]\n[a] -> [b]\n')).toEqual(['direction: down', 'n1: "a"', 'n2: "b"', 'n1 -> n2', ''])
})

test('no text of the source is read as D2: a quote, a backslash, a dollar sign and a line break are escaped in every name, row and label', () => {
  // nomnoml reads "\\" as one backslash.
  const lines = d2('[a "q" \\\\ ${v} {shape: image}|row "r" $x]\n[a "q" \\\\ ${v} {shape: image}] say "hi" $1 -> [b]\n')
  expect(lines).toEqual([
    'direction: down',
    'n1: "a \\"q\\" \\\\ \\${v} {shape: image}" {',
    '  shape: sql-table',
    '  "row \\"r\\" \\$x": ""',
    '  " ": ""',
    '}',
    'n2: "b"',
    'n1 -> n2: "say \\"hi\\" \\$1"',
    '',
  ])
})

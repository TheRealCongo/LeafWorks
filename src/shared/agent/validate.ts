/**
 * Checks a tool call's arguments against the tool's inputSchema before it runs. It understands the part of JSON Schema
 * that tools.ts uses: type (one name or a list), properties, required, enum, items, oneOf, additionalProperties (false
 * or a schema for the other keys), minimum, maximum and minItems. Descriptions, titles and examples are not checked,
 * but `title` and `examples` make the "missing" message say what to give.
 *
 * Each error is one plain sentence that names the argument, so the agent can fix the call and send it again.
 */
import type { ToolDef } from './tools'

type Schema = Record<string, unknown>

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const asSchema = (v: unknown): Schema => (isObject(v) ? v : {})
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

type TypeName = 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object' | 'null'

/** How a type reads in "must be ...". */
const TYPE_WORDS: Record<string, string> = {
  string: 'text',
  integer: 'a whole number',
  number: 'a number',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
  null: 'null'
}

/** How a type reads in "must be ...", when there are several to choose from. */
function typeWords(types: string[]): string {
  if (types.length === 1) return TYPE_WORDS[types[0]] ?? types[0]
  return orList(types.map((t) => (t === 'boolean' ? 'a boolean' : (TYPE_WORDS[t] ?? t))))
}

/** What a value that has the wrong type is called: a number shows as itself, anything else by its type. */
function what(v: unknown): string {
  return typeof v === 'number' ? String(v) : (TYPE_WORDS[typeOf(v)] ?? typeOf(v))
}

function typeOf(v: unknown): TypeName | 'unknown' {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  switch (typeof v) {
    case 'string':
      return 'string'
    case 'boolean':
      return 'boolean'
    case 'number':
      return Number.isInteger(v) ? 'integer' : 'number'
    case 'object':
      return 'object'
    default:
      return 'unknown'
  }
}

function isType(name: string, v: unknown): boolean {
  const t = typeOf(v)
  return name === 'number' ? t === 'number' || t === 'integer' : t === name
}

/** "a, b or c" (or "a, b and c" with word "and") */
function orList(items: string[], word = 'or'): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} ${word} ${items[items.length - 1]}`
}

/** A value as it reads in a message: JSON with a space after colons and commas. */
function inline(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(inline).join(', ')}]`
  if (isObject(v)) return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`).join(', ')}}`
  return JSON.stringify(v)
}

const article = (noun: string): string => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`)
const join = (path: string, key: string): string => (path ? `${path}.${key}` : key)
const arg = (path: string): string => `Argument "${path}"`

/** The types a schema allows, or null when it doesn't say. */
function typesOf(schema: Schema): string[] | null {
  if (typeof schema.type === 'string') return [schema.type]
  if (Array.isArray(schema.type)) return schema.type.filter((t): t is string => typeof t === 'string')
  return null
}

/** What to give for a missing value: from the schema's title and first example. */
function hint(schema: Schema): string {
  const examples = asList(schema.examples)
  if (!examples.length) return ''
  const noun = typeof schema.title === 'string' && schema.title ? article(schema.title) : 'a value'
  return `; give ${noun} such as ${inline(examples[0])}`
}

/** True when a schema takes null (so an explicit null is a real value, not a stand-in for "left out"). */
function allowsNull(schema: Schema): boolean {
  return (typesOf(schema) ?? []).includes('null') || asList(schema.oneOf).some((alt) => allowsNull(asSchema(alt)))
}

/** What a oneOf alternative looks like in "use ...". */
function shape(alt: Schema): string {
  const only = asList(alt.enum)
  if (only.length) return only.map(inline).join(' or ')
  const examples = asList(alt.examples)
  if (examples.length) return inline(examples[0])
  const types = typesOf(alt)
  return types ? typeWords(types) : 'a value'
}

/** The single value an alternative's property must have (like op: "rotate"), if it has one. */
function fixedValue(alt: Schema, key: string): unknown {
  const values = asList(asSchema(asSchema(alt.properties)[key]).enum)
  return values.length === 1 ? values[0] : undefined
}

/** A property that every object alternative pins to one value (like op), so the value says which one is meant. */
function discriminator(alts: Schema[]): string | null {
  const first = alts[0] && Object.keys(asSchema(alts[0].properties))
  if (!first) return null
  return first.find((key) => alts.every((alt) => fixedValue(alt, key) !== undefined)) ?? null
}

/** How well an object value fits an alternative: how many of its keys the alternative knows. */
function fit(alt: Schema, value: Record<string, unknown>): number {
  const props = asSchema(alt.properties)
  return Object.keys(value).filter((k) => k in props).length
}

function checkOneOf(schema: Schema, value: unknown, path: string): string | null {
  const alts = asList(schema.oneOf).map(asSchema)
  const matching = alts.filter((alt) => check(alt, value, path) === null)
  if (matching.length === 1) return null
  if (matching.length > 1) return `${arg(path)} fits more than one form; give only one.`

  // None fits. If the value says which alternative it means, report what is wrong with that one.
  if (isObject(value)) {
    const key = discriminator(alts)
    if (key) {
      const names = alts.map((alt) => inline(fixedValue(alt, key)))
      const named = alts.filter((alt) => fixedValue(alt, key) === value[key])
      if (named.length === 1) return check(named[0], value, path)
      const where = arg(join(path, key))
      return value[key] === undefined
        ? `${where} is missing; it must be ${orList(names)}.`
        : `${where} must be ${orList(names)}.`
    }
    const scored = alts
      .filter((alt) => typesOf(alt)?.includes('object'))
      .map((alt) => ({ alt, score: fit(alt, value) }))
      .sort((a, b) => b.score - a.score)
    if (scored.length && scored[0].score > 0) return check(scored[0].alt, value, path)
  }
  const what = typeof schema.title === 'string' && schema.title ? article(schema.title) : 'a recognized form'
  return `${arg(path)} is not ${what}; use ${orList(alts.map(shape))}.`
}

function checkObject(schema: Schema, value: Record<string, unknown>, path: string): string | null {
  const props = asSchema(schema.properties)
  const known = Object.keys(props)
  const extra = schema.additionalProperties

  if (extra === false) {
    const stray = Object.keys(value).find((k) => !(k in props))
    if (stray !== undefined) {
      const words = path ? 'fields' : 'arguments'
      const accepted = known.length ? `; the accepted ${words} are ${orList(known, 'and')}` : ' here'
      return `${arg(join(path, stray))} is not recognized${accepted}.`
    }
  }
  for (const key of asList(schema.required)) {
    if (typeof key === 'string' && value[key] === undefined) {
      return `${arg(join(path, key))} is missing${hint(asSchema(props[key]))}.`
    }
  }
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) continue
    const sub = key in props ? asSchema(props[key]) : isObject(extra) ? extra : null
    if (!sub) continue
    if (v === null && !allowsNull(sub)) return `${arg(join(path, key))} is null; leave it out when you don't need it.`
    const problem = check(sub, v, join(path, key))
    if (problem) return problem
  }
  return null
}

function checkArray(schema: Schema, value: unknown[], path: string): string | null {
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
    const n = schema.minItems
    return `${arg(path)} needs at least ${n} ${n === 1 ? 'item' : 'items'}.`
  }
  if (isObject(schema.items)) {
    for (let i = 0; i < value.length; i++) {
      const problem = check(schema.items, value[i], `${path}[${i}]`)
      if (problem) return problem
    }
  }
  return null
}

/** The first problem with `value` against `schema`, as one sentence, or null when it fits. `path` names it. */
function check(schema: Schema, value: unknown, path: string): string | null {
  if (Array.isArray(schema.oneOf)) {
    const problem = checkOneOf(schema, value, path)
    if (problem) return problem
  }
  const types = typesOf(schema)
  if (types && !types.some((t) => isType(t, value))) {
    return `${arg(path)} must be ${typeWords(types)}, not ${what(value)}.`
  }
  const allowed = asList(schema.enum)
  if (allowed.length && !allowed.some((a) => a === value)) {
    return `${arg(path)} must be ${orList(allowed.map(inline))}.`
  }
  if (typeof value === 'number') {
    const { minimum, maximum } = schema
    if (typeof minimum === 'number' && value < minimum) return `${arg(path)} must be at least ${minimum}.`
    if (typeof maximum === 'number' && value > maximum) return `${arg(path)} must be at most ${maximum}.`
  }
  if (Array.isArray(value)) return checkArray(schema, value, path)
  if (isObject(value)) return checkObject(schema, value, path)
  return null
}

/** The first problem with a value against a schema, as one sentence naming `name`, or null when it fits. */
export function validateSchema(schema: Schema, value: unknown, name = 'value'): string | null {
  return check(schema, value, name)
}

/** The first problem with a tool call's arguments, as one sentence that names the argument, or null when they fit. */
export function validateArgs(tool: ToolDef, args: unknown): string | null {
  const given = args === undefined || args === null ? {} : args
  if (!isObject(given)) return `The arguments for ${tool.name} must be an object of named values.`
  return check(tool.inputSchema, given, '')
}

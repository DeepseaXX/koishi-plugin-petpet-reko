import type { LengthValue } from './types'

export interface LengthContext {
  vw: number // canvas width
  vh: number // canvas height
  cw: number // element current width
  ch: number // element current height
  basePercent?: number // for % unit (usually cw or ch or parent dimension)
  vars: Record<string, number>
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'unit'; value: number; unit: string }
  | { type: 'ident'; name: string }
  | { type: 'op'; op: string }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' }

const VAR_REGEX = /[a-zA-Z_][a-zA-Z0-9_]*/g
const RESERVED_FUNCS = new Set(['min', 'max', 'calc', 'abs', 'floor', 'ceil', 'round'])
const RESERVED_UNITS = new Set(['px', 'vw', 'vh', 'cw', 'ch'])

export function extractLengthDependencies(expr: LengthValue | undefined): string[] {
  if (expr === undefined || expr === null || typeof expr === 'number') return []
  const s = String(expr).trim()
  if (!s) return []
  const deps = new Set<string>()
  const matches = s.match(VAR_REGEX)
  if (!matches) return []
  for (const m of matches) {
    if (RESERVED_FUNCS.has(m) || RESERVED_UNITS.has(m)) continue
    deps.add(m)
  }
  return [...deps]
}

function tokenize(expr: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const n = expr.length

  while (i < n) {
    const ch = expr[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' })
      i++
      continue
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' })
      i++
      continue
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' })
      i++
      continue
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', op: ch })
      i++
      continue
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let start = i
      while (i < n && ((expr[i] >= '0' && expr[i] <= '9') || expr[i] === '.')) {
        i++
      }
      const num = Number.parseFloat(expr.slice(start, i))
      if (expr[i] === '%') {
        i++
        tokens.push({ type: 'unit', value: num, unit: '%' })
      } else if (i < n && /[a-zA-Z]/.test(expr[i])) {
        const uStart = i
        while (i < n && /[a-zA-Z]/.test(expr[i])) i++
        const unit = expr.slice(uStart, i).toLowerCase()
        tokens.push({ type: 'unit', value: num, unit })
      } else {
        tokens.push({ type: 'num', value: num })
      }
      continue
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i
      while (i < n && /[a-zA-Z0-9_]/.test(expr[i])) i++
      tokens.push({ type: 'ident', name: expr.slice(start, i) })
      continue
    }
    // Skip unknown character safely
    i++
  }

  return tokens
}

function resolveUnitValue(value: number, unit: string, ctx: LengthContext): number {
  switch (unit) {
    case 'px':
      return value
    case 'vw':
      return (value / 100) * ctx.vw
    case 'vh':
      return (value / 100) * ctx.vh
    case 'cw':
      return (value / 100) * ctx.cw
    case 'ch':
      return (value / 100) * ctx.ch
    case '%':
      return (value / 100) * (ctx.basePercent ?? ctx.cw)
    default:
      return value
  }
}

export function evaluateLength(expr: LengthValue | undefined, ctx: LengthContext, fallback = 0): number {
  if (expr === undefined || expr === null || expr === '') return fallback
  if (typeof expr === 'number') return Number.isFinite(expr) ? expr : fallback

  const trimmed = String(expr).trim()
  if (!trimmed) return fallback

  // Fast path for simple number
  if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
    return Number.parseFloat(trimmed)
  }

  const tokens = tokenize(trimmed)
  if (!tokens.length) return fallback

  let pos = 0

  function peek(): Token | undefined {
    return tokens[pos]
  }

  function consume(): Token | undefined {
    return tokens[pos++]
  }

  function parseExpression(): number {
    let left = parseTerm()
    while (true) {
      const t = peek()
      if (t?.type === 'op' && (t.op === '+' || t.op === '-')) {
        consume()
        const right = parseTerm()
        left = t.op === '+' ? left + right : left - right
      } else {
        break
      }
    }
    return left
  }

  function parseTerm(): number {
    let left = parseUnary()
    while (true) {
      const t = peek()
      if (t?.type === 'op' && (t.op === '*' || t.op === '/')) {
        consume()
        const right = parseUnary()
        left = t.op === '*' ? left * right : right === 0 ? 0 : left / right
      } else {
        break
      }
    }
    return left
  }

  function parseUnary(): number {
    const t = peek()
    if (t?.type === 'op' && (t.op === '+' || t.op === '-')) {
      consume()
      const val = parseUnary()
      return t.op === '-' ? -val : val
    }
    return parsePrimary()
  }

  function parsePrimary(): number {
    const t = consume()
    if (!t) return 0
    if (t.type === 'num') return t.value
    if (t.type === 'unit') return resolveUnitValue(t.value, t.unit, ctx)
    if (t.type === 'lparen') {
      const val = parseExpression()
      if (peek()?.type === 'rparen') consume()
      return val
    }
    if (t.type === 'ident') {
      const next = peek()
      if (next?.type === 'lparen') {
        consume() // '('
        const args: number[] = []
        if (peek()?.type !== 'rparen') {
          args.push(parseExpression())
          while (peek()?.type === 'comma') {
            consume()
            args.push(parseExpression())
          }
        }
        if (peek()?.type === 'rparen') consume()
        const fn = t.name.toLowerCase()
        if (fn === 'calc') return args[0] ?? 0
        if (fn === 'min') return args.length ? Math.min(...args) : 0
        if (fn === 'max') return args.length ? Math.max(...args) : 0
        if (fn === 'abs') return Math.abs(args[0] ?? 0)
        if (fn === 'floor') return Math.floor(args[0] ?? 0)
        if (fn === 'ceil') return Math.ceil(args[0] ?? 0)
        if (fn === 'round') return Math.round(args[0] ?? 0)
        return args[0] ?? 0
      }
      if (t.name === 'vw') return ctx.vw
      if (t.name === 'vh') return ctx.vh
      if (t.name === 'cw') return ctx.cw
      if (t.name === 'ch') return ctx.ch
      return ctx.vars[t.name] ?? 0
    }
    return 0
  }

  const res = parseExpression()
  return Number.isFinite(res) ? res : fallback
}

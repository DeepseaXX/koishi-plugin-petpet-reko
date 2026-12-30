import { extractLengthDependencies } from './length'
import type { ElementTemplate, LengthValue, PetpetTemplate } from './types'

export interface DependencyNode {
  kind: 'canvas' | 'element'
  index: number // -1 for canvas
  id?: string
}

function collectExprsFromElement(el: ElementTemplate): LengthValue[] {
  const out: LengthValue[] = []
  if (el.type === 'image') {
    const collectCoords = (c: unknown) => {
      if (!Array.isArray(c)) return
      for (const item of c) {
        if (Array.isArray(item)) collectCoords(item)
        else if (typeof item === 'string' || typeof item === 'number') out.push(item)
      }
    }
    collectCoords(el.coords)
  } else if (el.type === 'text') {
    const collectCoords = (c: unknown) => {
      if (!Array.isArray(c)) return
      for (const item of c) {
        if (Array.isArray(item)) collectCoords(item)
        else if (typeof item === 'string' || typeof item === 'number') out.push(item)
      }
    }
    collectCoords(el.coords)
  }
  return out
}

/**
 * Returns evaluation order indices: -1 means canvas, 0..N-1 means template.elements[i].
 * Note: Drawing still follows template.elements original order!
 */
export function buildEvaluationOrder(template: PetpetTemplate): number[] {
  const idToNode = new Map<string, number>()
  template.elements.forEach((el, idx) => {
    if (el.id) idToNode.set(el.id, idx)
  })

  const nodes = [-1, ...template.elements.map((_, i) => i)]
  const edges = new Map<number, Set<number>>() // dep -> dependents
  const inDegree = new Map<number, number>()
  for (const n of nodes) {
    edges.set(n, new Set())
    inDegree.set(n, 0)
  }

  const addDep = (targetNode: number, depVar: string) => {
    // e.g. avatar0_width -> id = avatar0
    const match = depVar.match(/^(.+)_(width|height|length)$/)
    if (!match) return
    const refId = match[1]
    const depNode = idToNode.get(refId)
    if (depNode !== undefined && depNode !== targetNode) {
      if (!edges.get(depNode)!.has(targetNode)) {
        edges.get(depNode)!.add(targetNode)
        inDegree.set(targetNode, (inDegree.get(targetNode) ?? 0) + 1)
      }
    }
  }

  for (const v of [
    ...extractLengthDependencies(template.canvas.width),
    ...extractLengthDependencies(template.canvas.height),
    ...extractLengthDependencies(template.canvas.length),
  ]) {
    addDep(-1, v)
  }

  const isReachable = (from: number, target: number): boolean => {
    const visited = new Set<number>()
    const stack = [from]
    while (stack.length > 0) {
      const curr = stack.pop()!
      if (curr === target) return true
      if (visited.has(curr)) continue
      visited.add(curr)
      for (const next of edges.get(curr) ?? []) stack.push(next)
    }
    return false
  }

  template.elements.forEach((el, idx) => {
    for (const expr of collectExprsFromElement(el)) {
      if (typeof expr === 'string' && /\b\d+(?:\.\d+)?v[wh]\b/i.test(expr) && !isReachable(idx, -1)) {
        if (!edges.get(-1)!.has(idx)) {
          edges.get(-1)!.add(idx)
          inDegree.set(idx, (inDegree.get(idx) ?? 0) + 1)
        }
      }
      for (const v of extractLengthDependencies(expr)) {
        addDep(idx, v)
      }
    }
  })

  // Kahn's topological sort
  const queue: number[] = []
  for (const n of nodes) {
    if ((inDegree.get(n) ?? 0) === 0) queue.push(n)
  }

  const order: number[] = []
  while (queue.length > 0) {
    const curr = queue.shift()!
    order.push(curr)
    for (const next of edges.get(curr)!) {
      const deg = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, deg)
      if (deg === 0) queue.push(next)
    }
  }

  // Fallback for any cycle: append remaining nodes in natural order
  if (order.length < nodes.length) {
    const seen = new Set(order)
    for (const n of nodes) {
      if (!seen.has(n)) order.push(n)
    }
  }

  return order
}

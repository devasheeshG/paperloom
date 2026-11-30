import type { Paper } from './types'

export type Metric = 'publication' | 'citation' | 'references'
export type Scale = 'linear' | 'log'
export type Axis = { metric: Metric; scale: Scale; base: number; compact: boolean; reverse: boolean }
export type Size = { metric: 'fixed' | Exclude<Metric, 'publication'>; scale: Scale; base: number }
export type GraphPreferences = {
  x: Axis
  y: Axis
  size: Size
  arrows: 'always' | 'selection' | 'never'
  direction: 'cited' | 'citing'
  aspect: 'free' | 'square'
  collisions: boolean
  labelSize: number
}

export const defaultGraphPreferences: GraphPreferences = {
  x: { metric: 'publication', scale: 'log', base: 4, compact: true, reverse: false },
  y: { metric: 'citation', scale: 'log', base: 4, compact: true, reverse: false },
  size: { metric: 'citation', scale: 'log', base: 4 },
  arrows: 'always',
  direction: 'cited',
  aspect: 'free',
  collisions: true,
  labelSize: 12,
}

export const metricLabels: Record<Metric, string> = {
  publication: 'Publication date',
  citation: 'Citation count',
  references: 'Reference count',
}

const metricKeys = ['publication', 'citation', 'references'] as const
const bases = [2, 4, 10, 100]
export const labelSizes = [11, 12, 14, 16]
export const logBases = bases

function choice<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.find((option) => value === option) ?? fallback
}

function readAxis(value: Partial<Axis> | undefined, fallback: Axis): Axis {
  return {
    metric: choice(value?.metric, metricKeys, fallback.metric),
    scale: choice(value?.scale, ['linear', 'log'], fallback.scale),
    base: choice(value?.base, bases, fallback.base),
    compact: choice(value?.compact, [true, false], fallback.compact),
    reverse: choice(value?.reverse, [true, false], fallback.reverse),
  }
}

export function parsePreferences(raw: string | null): GraphPreferences {
  const fallback = defaultGraphPreferences
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<GraphPreferences> | null
    return {
      x: readAxis(value?.x, fallback.x),
      y: readAxis(value?.y, fallback.y),
      size: {
        metric: choice(value?.size?.metric, ['fixed', 'citation', 'references'], fallback.size.metric),
        scale: choice(value?.size?.scale, ['linear', 'log'], fallback.size.scale),
        base: choice(value?.size?.base, bases, fallback.size.base),
      },
      arrows: choice(value?.arrows, ['always', 'selection', 'never'], fallback.arrows),
      direction: choice(value?.direction, ['cited', 'citing'], fallback.direction),
      aspect: choice(value?.aspect, ['free', 'square'], fallback.aspect),
      collisions: choice(value?.collisions, [true, false], fallback.collisions),
      labelSize: choice(value?.labelSize, labelSizes, fallback.labelSize),
    }
  } catch {
    return fallback
  }
}

export function graphFrame(width: number, height: number, aspect: GraphPreferences['aspect'] = 'free') {
  const compact = width < 520
  const left = compact ? 44 : 65
  const top = compact ? 24 : 32
  const innerWidth = Math.max(50, width - left - 20)
  const innerHeight = Math.max(50, height - top - 60)
  const span = Math.min(innerWidth, innerHeight)
  const offsetX = aspect === 'square' ? (innerWidth - span) / 2 : 0
  const offsetY = aspect === 'square' ? (innerHeight - span) / 2 : 0
  return {
    width, height,
    left: left + offsetX, top: top + offsetY,
    right: left + innerWidth - offsetX, bottom: top + innerHeight - offsetY,
  }
}

export const plot = graphFrame(1000, 620)

export function graphDomain(papers: Paper[]) {
  const years = [...new Set(papers.flatMap(({ year }) => year == null ? [] : [year]))].sort((a, b) => a - b)
  return years.length ? { first: years[0], last: years.at(-1)!, years } : null
}

export function graphTicks(domain: ReturnType<typeof graphDomain>) {
  if (!domain) return []
  const { first, last } = domain
  const step = Math.max(1, Math.ceil((last - first) / 5))
  return [...Array.from({ length: Math.ceil((last - first) / step) }, (_, index) => first + index * step), last]
}

export function yearX(year: number, domain: { first: number; last: number }) {
  return domain.first === domain.last
    ? plot.width / 2
    : plot.left + 38 + ((year - domain.first) / (domain.last - domain.first)) * (plot.right - plot.left - 76)
}

function metricValue(paper: Paper, metric: Metric) {
  if (metric === 'publication') return paper.year
  if (metric === 'citation') return paper.citation_count
  return paper.references_count ?? (Array.isArray(paper.references) ? paper.references.length : null)
}

function scaledCount(value: number, max: number, scale: Scale, base: number) {
  // Shift the log curve by the selected base so it controls compression after normalization.
  return scale === 'linear'
    ? value / max
    : Math.log1p(value / (base - 1)) / Math.log1p(max / (base - 1))
}

export function axisScale(axis: Axis, papers: Paper[], tickLimit = 5, dateDomain = graphDomain(papers)) {
  const { metric, reverse } = axis
  let scale: (value: number) => number
  let ticks: number[]
  if (metric === 'publication') {
    const domain = dateDomain
    const years = domain?.years ?? []
    const first = domain?.first ?? 0
    const last = domain?.last ?? first
    scale = (year) => {
      if (first === last) return 0.5
      if (!axis.compact) return (year - first) / (last - first)
      return Math.max(0, years.indexOf(year)) / Math.max(1, years.length - 1)
    }
    if (axis.compact) {
      const step = Math.max(1, Math.ceil((years.length - 1) / tickLimit))
      ticks = years.filter((_, index) => index % step === 0 || index === years.length - 1)
    } else {
      const step = Math.max(1, Math.ceil((last - first) / tickLimit))
      ticks = domain ? [...Array.from({ length: Math.ceil((last - first) / step) }, (_, index) => first + index * step), last] : []
    }
  } else {
    const max = Math.max(1, ...papers.map((paper) => metricValue(paper, metric) ?? 0))
    scale = (value) => scaledCount(value, max, axis.scale, axis.base)
    ticks = [...new Set(Array.from({ length: tickLimit + 1 }, (_, index) => {
      const fraction = index / tickLimit
      return Math.round(axis.scale === 'linear'
        ? max * fraction
        : (axis.base - 1) * Math.expm1(Math.log1p(max / (axis.base - 1)) * fraction))
    }))]
  }
  function fraction(value: number | null) {
    const normalized = value == null ? 0 : scale(value)
    return reverse ? 1 - normalized : normalized
  }
  return {
    locate: (paper: Paper) => fraction(metricValue(paper, metric)),
    ticks: ticks.map((value) => ({ value, fraction: fraction(value) })),
  }
}

export function axisCoordinate(fraction: number, start: number, end: number) {
  const padding = Math.min(38, Math.abs(end - start) * 0.12)
  const sign = Math.sign(end - start)
  return start + sign * padding + fraction * (end - start - sign * padding * 2)
}

function stableFraction(id: string) {
  let result = 2166136261
  for (const character of id) result = Math.imul(result ^ character.charCodeAt(0), 16777619)
  return (result >>> 0) / 4294967296
}

export function layoutPapers(
  papers: Paper[],
  seedIds: Set<string>,
  domain = graphDomain(papers),
  options = defaultGraphPreferences,
  frame = plot,
  domainPapers = papers,
) {
  const xAxis = axisScale(options.x, domainPapers, 5, domain)
  const yAxis = axisScale(options.y, domainPapers, 5, domain)
  const sizeMetric = options.size.metric
  const maxSize = sizeMetric === 'fixed' ? 1 : Math.max(1, ...domainPapers.map((paper) => metricValue(paper, sizeMetric) ?? 0))
  const crowding = Math.max(0.65, Math.min(1, Math.sqrt(60 / Math.max(1, papers.length))))
  const nodes = [...papers].sort((a, b) => a.id.localeCompare(b.id)).map((paper) => {
    const isSeed = seedIds.has(paper.id)
    const radius = (sizeMetric === 'fixed' ? 10 : 6 + scaledCount(metricValue(paper, sizeMetric) ?? 0, maxSize, options.size.scale, options.size.base) * 9) * crowding
    const scatter = options.collisions ? Math.min(26, 8 + papers.length / 5) : 0
    const x = axisCoordinate(xAxis.locate(paper), frame.left, frame.right) + (stableFraction(paper.id) - 0.5) * scatter
    const y = axisCoordinate(yAxis.locate(paper), frame.bottom, frame.top) + (stableFraction(paper.id + '-y') - 0.5) * scatter
    return { paper, x, y, ownX: x, ownY: y, radius, isSeed }
  })

  if (!options.collisions) return nodes
  for (let pass = 0; pass < (nodes.length > 150 ? 24 : 36); pass++) {
    for (const [index, node] of nodes.entries()) {
      for (let otherIndex = index + 1; otherIndex < nodes.length; otherIndex++) {
        const other = nodes[otherIndex]
        const dx = other.x - node.x
        const dy = other.y - node.y
        const minimum = node.radius + other.radius + 8
        if (Math.abs(dx) >= minimum || Math.abs(dy) >= minimum) continue
        const distance = Math.hypot(dx, dy)
        if (distance >= minimum) continue
        const move = (minimum - distance) * 0.3
        const pushX = distance ? (dx / distance) * move : move
        const pushY = distance ? (dy / distance) * move : 0
        node.x -= pushX
        node.y -= pushY
        other.x += pushX
        other.y += pushY
      }
      node.x = Math.max(frame.left + node.radius, Math.min(frame.right - node.radius, node.x + (node.ownX - node.x) * 0.035))
      node.y = Math.max(frame.top + node.radius, Math.min(frame.bottom - node.radius, node.y + (node.ownY - node.y) * 0.035))
    }
  }
  return nodes
}

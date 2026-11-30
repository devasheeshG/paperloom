import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import { Maximize, Network, Sprout, ZoomIn, ZoomOut } from 'lucide-react'
import { axisCoordinate, axisScale, graphDomain, graphFrame, layoutPapers, metricLabels } from './graph-layout'
import type { GraphPreferences } from './graph-layout'
import { authorSurname, compactNumber, type Edge, type Paper } from './types'

interface Props {
  papers: Paper[]
  domainPapers: Paper[]
  edges: Edge[]
  seeds: Set<string>
  selected: string | null
  onSelect: (id: string) => void
  emptyAction?: ReactNode
  isLoading: boolean
  layout: GraphPreferences
}

const initial = { scale: 1, x: 0, y: 0 }

export function CitationGraph({ papers, domainPapers, edges, seeds, selected, onSelect, emptyAction, isLoading, layout }: Props) {
  const viewport = useRef<SVGSVGElement>(null)
  const outer = useRef<HTMLDivElement>(null)
  const arrowId = useId()
  const clipId = useId()
  const drag = useRef<{ id: number; x: number; y: number; viewX: number; viewY: number } | null>(null)
  const [view, setView] = useState(initial)
  const [dimensions, setDimensions] = useState({ width: 1000, height: 620 })
  const [hovered, setHovered] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const frame = useMemo(() => graphFrame(dimensions.width, dimensions.height, layout.aspect), [dimensions, layout.aspect])
  const domain = useMemo(() => graphDomain(domainPapers), [domainPapers])
  const nodes = useMemo(
    () => layoutPapers(papers, seeds, domain, layout, frame, domainPapers),
    [papers, seeds, domain, layout, frame, domainPapers],
  )
  const positions = useMemo(() => new Map(nodes.map((node) => [node.paper.id, node])), [nodes])
  const xTicks = axisScale(layout.x, domainPapers, frame.width < 520 ? 3 : 5, domain).ticks
  const yTicks = axisScale(layout.y, domainPapers, frame.height < 360 ? 3 : 5, domain).ticks
  const active = hovered ?? selected
  const connected = useMemo(() => new Set(edges.flatMap((edge) =>
    edge.source === active ? [edge.target] : edge.target === active ? [edge.source] : [],
  )), [active, edges])

  function zoom(factor: number, x: number, y: number) {
    setView((current) => {
      const scale = Math.min(5, Math.max(0.65, current.scale * factor))
      const applied = scale / current.scale
      return { scale, x: x - (x - current.x) * applied, y: y - (y - current.y) * applied }
    })
  }

  useEffect(() => {
    const element = outer.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) setDimensions({ width: Math.round(width), height: Math.round(height) })
    })
    observer.observe(element)
    function wheel(event: WheelEvent) {
      if (!viewport.current || !(event.target instanceof Element) || !viewport.current.contains(event.target)) return
      event.preventDefault()
      const rect = viewport.current.getBoundingClientRect()
      zoom(Math.exp(-event.deltaY * 0.0015), event.clientX - rect.left, event.clientY - rect.top)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      element.removeEventListener('wheel', wheel)
    }
  }, [])

  function startPan(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || (event.target as Element).closest('[data-node]')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, viewX: view.x, viewY: view.y }
    setDragging(true)
  }

  function pan(event: PointerEvent<SVGSVGElement>) {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    setView((current) => ({
      ...current, x: start.viewX + event.clientX - start.x, y: start.viewY + event.clientY - start.y,
    }))
  }

  function stopPan() {
    drag.current = null
    setDragging(false)
  }

  const projectX = (x: number) => x * view.scale + view.x
  const projectY = (y: number) => y * view.scale + view.y
  const visibleX = xTicks.map((tick) => ({ ...tick, pos: projectX(axisCoordinate(tick.fraction, frame.left, frame.right)) }))
    .filter(({ pos }) => pos >= frame.left && pos <= frame.right)
  const visibleY = yTicks.map((tick) => ({ ...tick, pos: projectY(axisCoordinate(tick.fraction, frame.bottom, frame.top)) }))
    .filter(({ pos }) => pos >= frame.top && pos <= frame.bottom)
  const formatTick = (value: number, metric: string) => metric === 'publication' ? value : compactNumber(value)

  // Mark only labels that can fit on the screen at the current zoom. A selected paper takes priority.
  const labels = new Map<string, string>()
  const boxes: { left: number; right: number; top: number; bottom: number }[] = []
  for (const node of [...nodes].sort((a, b) =>
    Number(b.paper.id === active) - Number(a.paper.id === active) ||
    Number(b.isSeed) - Number(a.isSeed) || b.radius - a.radius)) {
    const isActive = node.paper.id === active
    if (!layout.collisions && nodes.length > 30 && !node.isSeed && !isActive) continue
    const surname = authorSurname(node.paper)
    const text = (surname === 'Unknown author' ? node.paper.title : surname).slice(0, 16) + (node.paper.year ? ' ' + node.paper.year : '')
    const x = projectX(node.x)
    const y = projectY(node.y) + node.radius * view.scale + layout.labelSize + 4
    const half = text.length * layout.labelSize * 0.29 + 4
    const box = { left: x - half, right: x + half, top: y - layout.labelSize, bottom: y + 4 }
    if (box.left < frame.left || box.right > frame.right || box.bottom > frame.bottom) continue
    if (boxes.some((other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top)) continue
    labels.set(node.paper.id, text)
    boxes.push(box)
  }

  return (
    <div className="plot-wrap" ref={outer}>
      <svg ref={viewport} className={`plot${dragging ? ' is-dragging' : ''}`}
        viewBox={`0 0 ${frame.width} ${frame.height}`} role="group" aria-label="Citation graph"
        onPointerDown={startPan} onPointerMove={pan} onPointerUp={stopPan} onPointerCancel={stopPan} onLostPointerCapture={stopPan}>
        <defs>
          <clipPath id={clipId}><rect x={frame.left + 1} y={frame.top - 4} width={frame.right - frame.left} height={frame.bottom - frame.top + 4} /></clipPath>
          <marker id={arrowId} viewBox="0 0 8 8" markerWidth="6" markerHeight="6" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0 0 8 4 0 8Z" className="citation-arrow" />
          </marker>
        </defs>
        {nodes.length > 0 && <g className="plot-axis" aria-hidden="true">
          <path d={`M${frame.left} ${frame.top}V${frame.bottom}H${frame.right}`} />
          {visibleY.map(({ value, pos }) => <g key={value}>
            <path className="plot-gridline" d={`M${frame.left} ${pos}H${frame.right}`} />
            <text x={frame.left - 7} y={pos + 4} textAnchor="end">{formatTick(value, layout.y.metric)}</text>
          </g>)}
          {visibleX.map(({ value, pos }) => <g key={value}>
            <path className="plot-gridline" d={`M${pos} ${frame.top}V${frame.bottom}`} />
            <text x={pos} y={frame.bottom + 19} textAnchor="middle">{formatTick(value, layout.x.metric)}</text>
          </g>)}
          <text className="axis-title" x={frame.left} y={frame.top - 10}>{metricLabels[layout.y.metric]}</text>
          <text className="axis-title" x={frame.left} y={frame.bottom + 37}>{metricLabels[layout.x.metric]}</text>
        </g>}
        <g clipPath={`url(#${clipId})`}>
          <g aria-hidden="true">
            {edges.map((edge) => {
              const source = positions.get(layout.direction === 'citing' ? edge.target : edge.source)
              const target = positions.get(layout.direction === 'citing' ? edge.source : edge.target)
              if (!source || !target) return null
              const dx = target.x - source.x
              const dy = target.y - source.y
              const distance = Math.hypot(dx, dy)
              if (distance <= source.radius + target.radius) return null
              const emphasized = active === edge.source || active === edge.target
              const showArrow = edge.kind === 'citation' && (layout.arrows === 'always' || (layout.arrows === 'selection' && emphasized))
              return <line key={`${edge.source}:${edge.target}:${edge.kind}`}
                x1={projectX(source.x + dx / distance * source.radius)}
                y1={projectY(source.y + dy / distance * source.radius)}
                x2={projectX(target.x - dx / distance * (target.radius + 2 / view.scale))}
                y2={projectY(target.y - dy / distance * (target.radius + 2 / view.scale))}
                className={`plot-edge ${edge.kind}${emphasized ? ' emphasized' : ''}${active && !emphasized ? ' muted' : ''}`}
                markerEnd={showArrow ? `url(#${arrowId})` : undefined} />
            })}
          </g>
          {nodes.map(({ paper, x, y, radius, isSeed }) => {
            const isSelected = paper.id === selected
            const prominent = isSelected || paper.id === hovered
            const r = radius * view.scale
            return <g data-node key={paper.id} transform={`translate(${projectX(x)} ${projectY(y)})`}
              className={`plot-node${isSeed ? ' is-seed' : ''}${isSelected ? ' selected' : ''}${active && !prominent && !connected.has(paper.id) ? ' muted' : ''}`}
              role="button" tabIndex={0} aria-label={paper.title} aria-pressed={isSelected}
              onClick={() => onSelect(paper.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelect(paper.id)
                }
              }}
              onPointerEnter={(event) => { if (event.pointerType !== 'touch') setHovered(paper.id) }}
              onPointerLeave={() => setHovered(null)}>
              <title>{paper.title}</title>
              <circle className="node-hit-area" r={Math.max(15, r)} />
              {(isSeed || prominent) && <circle className="node-ring" r={r + 4} />}
              <circle className="node-dot" r={r} />
              {isSeed && <Sprout data-seed-mark x={-r * 0.53} y={-r * 0.53} size={r * 1.06} strokeWidth={1.7} aria-hidden="true" />}
              {(labels.has(paper.id) || isSeed) && <text className="node-label" aria-hidden="true" y={r + layout.labelSize + 4} textAnchor="middle" style={{ fontSize: layout.labelSize }}>{labels.get(paper.id) ?? authorSurname(paper)}</text>}
            </g>
          })}
        </g>
      </svg>
      {nodes.length === 0 && <div className="plot-empty">
        <span className="empty-icon"><Network size={23} /></span>
        <h2>{isLoading ? 'Loading graph…' : domainPapers.length ? 'No papers match these filters' : 'Start with a seed paper'}</h2>
        {!isLoading && emptyAction}
      </div>}
      {nodes.length > 0 && <div className="plot-controls" aria-label="Graph controls">
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(0.8, frame.width / 2, frame.height / 2)}><ZoomOut size={17} /></button>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(1.25, frame.width / 2, frame.height / 2)}><ZoomIn size={17} /></button>
        <button type="button" aria-label="Reset graph view" title="Reset graph view" onClick={() => setView(initial)}><Maximize size={16} /></button>
      </div>}
    </div>
  )
}

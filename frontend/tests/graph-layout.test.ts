import { describe, expect, it } from 'vitest'
import {
  graphDomain,
  graphTicks,
  layoutPapers,
  plot,
  yearX,
} from '../src/graph-layout'
import type { Paper } from '../src/types'

function paper(id: string, year: number | null, citation_count: number): Paper {
  return {
    id,
    title: id,
    year,
    citation_count,
    authors: [],
    venue: null,
    abstract: null,
    identifiers: {},
    citations: {},
    locations: [],
    versions: [],
    sources: [],
  }
}

describe('citation graph layout', () => {
  it('plots older papers to the left and heavily cited papers higher', () => {
    const papers = [paper('classic', 1975, 1000), paper('recent', 2025, 20)]
    const nodes = layoutPapers(papers, new Set(['classic']))
    expect(nodes[0].x).toBeLessThan(nodes[1].x)
    expect(nodes[0].y).toBeLessThan(nodes[1].y)
    expect(nodes[0].radius).toBeGreaterThan(nodes[1].radius)
    expect(nodes[0].isSeed).toBe(true)
  })

  it('keeps year ticks stable for filtered papers and tolerates undated records', () => {
    const papers = [
      paper('first', 2005, 0),
      paper('last', 2025, 0),
      paper('unknown', null, 0),
    ]
    const domain = graphDomain(papers)
    expect(graphTicks(domain)).toEqual([2005, 2009, 2013, 2017, 2021, 2025])
    expect(layoutPapers([papers[1]], new Set(), domain)[0].x).toBeGreaterThan(
      plot.width * 0.8,
    )
    expect(layoutPapers([papers[2]], new Set(), domain)[0].x).toBeLessThan(
      plot.width * 0.2,
    )
    expect(yearX(2025, { first: 2025, last: 2025 })).toBe(plot.width / 2)
    expect(graphTicks(graphDomain([papers[2]]))).toEqual([])
  })

  it('produces stable positions when the input order changes', () => {
    const papers = Array.from({ length: 20 }, (_, index) =>
      paper(`paper-${index}`, 2024, 25),
    )
    expect(layoutPapers(papers, new Set())).toEqual(
      layoutPapers([...papers].reverse(), new Set()),
    )
  })
})

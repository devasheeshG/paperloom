import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowDown,
  Check,
  ChartScatter,
  Ellipsis,
  Download,
  FileSearch,
  GitFork,
  List,
  Network,
  Plus,
  Search,
  SlidersHorizontal,
  Sprout,
  X,
} from 'lucide-react'
import { api, errorMessage } from './api'
import { CitationGraph } from './CitationGraph'
import { defaultGraphPreferences, parsePreferences } from './graph-layout'
import { LayoutSettings } from './LayoutSettings'
import { PaperDetails } from './PaperDetails'
import { Dialog, Notice, Spinner } from './ui'
import { authorSurname, compactNumber, emptyGraph } from './types'
import type { Graph, Paper, Project, SearchResults } from './types'

type GraphFilter = 'all' | 'seeds' | 'results'
type Rank = 'default' | 'citations' | 'newest'

function openAccess(paper: Paper) {
  return paper.locations.some((location) => location.is_open)
}

function PaperCard({
  paper,
  seed,
  selected,
  canWrite,
  busy,
  onOpen,
  onSeed,
}: {
  paper: Paper
  seed: boolean
  selected: boolean
  canWrite: boolean
  busy: boolean
  onOpen: () => void
  onSeed: () => void
}) {
  const citations = paper.citation_count
  return (
    <article className={`paper-card${selected ? ' is-selected' : ''}`}>
      <button
        type="button"
        className="paper-open"
        onClick={onOpen}
        aria-label={`View paper: ${paper.title}`}
      >
        <span className="paper-author">
          {authorSurname(paper)}
          {paper.year && (
            <>
              <span className="dot">·</span> {paper.year}
            </>
          )}
        </span>
        <strong>{paper.title}</strong>
        {paper.venue && <span className="paper-venue">{paper.venue}</span>}
      </button>
      <button
        type="button"
        title={seed ? 'Remove seed' : 'Add as seed'}
        aria-label={`${seed ? 'Remove seed' : 'Add as seed'}: ${paper.title}`}
        className={`seed-button${seed ? ' seeded' : ''}`}
        disabled={!canWrite || busy}
        onClick={onSeed}
      >
        {seed ? <Sprout size={15} /> : <Plus size={15} />}
      </button>
      {paper.abstract && <p className="paper-abstract">{paper.abstract}</p>}
      <div className="paper-meta">
        {citations != null && (
          <span title={`${citations} citations`}>
            <GitFork size={12} /> {compactNumber(citations)} citations
          </span>
        )}
        {openAccess(paper) && (
          <span className="access">
            <span /> Open access
          </span>
        )}
      </div>
    </article>
  )
}

export function Workspace({ project }: { project: Project }) {
  const [graph, setGraph] = useState<Graph>(emptyGraph)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [selectedPaper, setSelectedPaper] = useState<Paper | null>(null)
  const [searchMode, setSearchMode] = useState(false)
  const [filter, setFilter] = useState<GraphFilter>('all')
  const [sort, setSort] = useState<Rank>('default')
  const [showFilters, setShowFilters] = useState(false)
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [fromYear, setFromYear] = useState('')
  const [throughYear, setThroughYear] = useState('')
  const [mobile, setMobile] = useState<'papers' | 'graph'>('papers')
  const [query, setQuery] = useState('')
  const [searchedQuery, setSearchedQuery] = useState('')
  const [results, setResults] = useState<SearchResults | null>(null)
  const [searching, setSearching] = useState(false)
  const [working, setWorking] = useState(false)
  const [graphRevision, setGraphRevision] = useState(0)
  const [showExport, setShowExport] = useState(false)
  const [paperToRemove, setPaperToRemove] = useState<Paper | null>(null)
  const [showLayout, setShowLayout] = useState(false)
  const [layout, setLayout] = useState(() => {
    try { return parsePreferences(localStorage.getItem('paperloom.graph-layout')) }
    catch { return defaultGraphPreferences }
  })
  useEffect(() => {
    try { localStorage.setItem('paperloom.graph-layout', JSON.stringify(layout)) }
    catch { /* Storage may be unavailable in some browser modes. */ }
  }, [layout])

  const queryInput = useRef<HTMLInputElement>(null)
  const currentSearch = useRef<AbortController | null>(null)
  const mutating = useRef(false)
  const canWrite = !project.archived && project.role !== 'viewer'

  useEffect(() => {
    const controller = new AbortController()
    api
      .graph(project.id, controller.signal)
      .then(setGraph)
      .catch((error) => {
        if (!controller.signal.aborted) setError(errorMessage(error))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [project.id])

  useEffect(() => () => currentSearch.current?.abort(), [])

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setMobile('papers')
        window.requestAnimationFrame(() => queryInput.current?.focus())
      }
      if (event.key === 'Escape') {
        setShowExport(false)
        setShowFilters(false)
      }
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [])

  const seeds = useMemo(() => new Set(graph.seeds), [graph.seeds])
  const papersById = useMemo(
    () => new Map(graph.papers.map((paper) => [paper.id, paper])),
    [graph.papers],
  )
  const selected = selectedPaper?.id ?? null
  const currentPaper = (selected && papersById.get(selected)) || selectedPaper
  const graphPapers = useMemo(
    () =>
      graph.papers.filter((paper) => {
        if (filter === 'seeds' && !seeds.has(paper.id)) return false
        if (filter === 'results' && seeds.has(paper.id)) return false
        if (onlyOpen && !openAccess(paper)) return false
        if (fromYear && (paper.year == null || paper.year < Number(fromYear)))
          return false
        if (
          throughYear &&
          (paper.year == null || paper.year > Number(throughYear))
        )
          return false
        return true
      }),
    [filter, fromYear, graph.papers, onlyOpen, seeds, throughYear],
  )

  const visiblePapers = useMemo(() => {
    const items = searchMode ? (results?.papers ?? []) : graphPapers
    if (sort === 'citations')
      return [...items].sort(
        (a, b) => (b.citation_count ?? 0) - (a.citation_count ?? 0),
      )
    if (sort === 'newest')
      return [...items].sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
    if (!searchMode)
      return [...items].sort(
        (a, b) => Number(seeds.has(b.id)) - Number(seeds.has(a.id)),
      )
    return items
  }, [graphPapers, searchMode, results, seeds, sort])

  async function runSearch(term: string, page = 1) {
    if (!term.trim()) return
    currentSearch.current?.abort()
    const controller = new AbortController()
    currentSearch.current = controller
    setSearchMode(true)
    setSearching(true)
    setSearchedQuery(term)
    setError('')
    if (page === 1) setResults(null)
    try {
      const next = await api.search(term, page, controller.signal)
      if (controller.signal.aborted) return
      setResults((previous) => {
        if (page === 1 || !previous) return next
        const combined = new Map(
          [...previous.papers, ...next.papers].map((paper) => [
            paper.id,
            paper,
          ]),
        )
        return { ...next, papers: [...combined.values()] }
      })
    } catch (error) {
      if (!controller.signal.aborted) setError(errorMessage(error))
    } finally {
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void runSearch(query.trim())
  }

  function choosePaper(paper: Paper) {
    setSelectedPaper(paper)
    setMobile('graph')
  }

  function focusSearch() {
    setMobile('papers')
    window.requestAnimationFrame(() => queryInput.current?.focus())
  }

  async function mutate(
    operation: () => Promise<Graph>,
    describe: (next: Graph) => string,
    afterSuccess?: () => void,
  ) {
    if (mutating.current) return
    mutating.current = true
    setWorking(true)
    setError('')
    setMessage('')
    try {
      const result = await operation()
      setGraph(result)
      setGraphRevision((revision) => revision + 1)
      setMessage(describe(result))
      afterSuccess?.()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      mutating.current = false
      setWorking(false)
    }
  }

  function changeSeed(paper: Paper) {
    const remove = seeds.has(paper.id)
    if (!remove) setFilter('all')
    void mutate(
      () =>
        remove
          ? api.removeSeed(project.id, paper.id)
          : api.addSeed(project.id, paper.id),
      () => (remove ? 'Seed removed.' : 'Seed added to your graph.'),
    )
  }

  function expand(paperId?: string, direction = 'both') {
    void mutate(
      () => api.expand(project.id, paperId, direction),
      (result) => {
        const added =
          result.expansion?.added ??
          Math.max(0, result.papers.length - graph.papers.length)
        const change = added
          ? `${added} ${added === 1 ? 'paper' : 'papers'} added to the network.`
          : 'No additional papers on this expansion.'
        return change
      },
    )
  }

  const warnings = [
    ...new Set([...graph.warnings, ...(results?.warnings ?? [])]),
  ]
  const hasFilters = onlyOpen || fromYear || throughYear

  return (
    <main className={`workspace mobile-${mobile}`}>
      <div className="mobile-view" aria-label="Workspace view">
        <button
          type="button"
          onClick={() => setMobile('papers')}
          aria-pressed={mobile === 'papers'}
        >
          <List size={17} /> Papers
        </button>
        <button
          type="button"
          onClick={() => setMobile('graph')}
          aria-pressed={mobile === 'graph'}
        >
          <Network size={17} /> Graph
        </button>
      </div>
      <aside className="papers-panel" aria-label="Papers">
        <div className="papers-head">
          <div className="papers-heading"><h2>Papers</h2></div>
          <form className="search" role="search" onSubmit={submitSearch}>
            <button
              type="submit"
              className="search-submit"
              aria-label="Search papers"
              title="Search papers"
            >
              <Search size={18} />
            </button>
            <input
              type="search"
              id="paper-search"
              aria-label="Find papers"
              placeholder="Title, keywords, or DOI"
              ref={queryInput}
              value={query}
              maxLength={300}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query && (
              <button
                className="search-clear"
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  currentSearch.current?.abort()
                  setSearching(false)
                  setQuery('')
                  setSearchMode(false)
                  setResults(null)
                  setSearchedQuery('')
                  queryInput.current?.focus()
                }}
              >
                <X size={14} />
              </button>
            )}
          </form>
        </div>
        <div className="papers-toolbar">
          <span>
            {searchMode
              ? `${visiblePapers.length} ${visiblePapers.length === 1 ? 'match' : 'matches'}`
              : `${visiblePapers.length} ${visiblePapers.length === 1 ? 'paper' : 'papers'}`}
          </span>
          <div className="paper-tools">
            <button
              type="button"
              className={`icon-button filter-button${hasFilters ? ' is-active' : ''}`}
              aria-label="Filter and sort papers"
              title="Filter and sort papers"
              aria-expanded={showFilters}
              onClick={() => setShowFilters(!showFilters)}
            >
              <SlidersHorizontal size={17} />
            </button>
            {showFilters && (
              <div className="filter-popup">
                <div>
                  <strong>Filter and sort</strong>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Close filters"
                    onClick={() => setShowFilters(false)}
                  >
                    <X size={15} />
                  </button>
                </div>
                <label className="paper-sort">
                  Sort by
                  <select aria-label="Sort papers" value={sort} onChange={(event) => setSort(event.currentTarget.value as Rank)}>
                    <option value="default">{searchMode ? 'Relevance' : 'Seeds first'}</option>
                    <option value="citations">Most cited</option>
                    <option value="newest">Newest</option>
                  </select>
                </label>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={onlyOpen}
                    disabled={searchMode}
                    onChange={(event) =>
                      setOnlyOpen(event.currentTarget.checked)
                    }
                  />{' '}
                  Open access only
                </label>
                <fieldset disabled={searchMode} className="year-range">
                  <label>
                    From year
                    <input
                      type="number"
                      min="1000"
                      max="2200"
                      placeholder="Any"
                      value={fromYear}
                      onChange={(event) => setFromYear(event.target.value)}
                    />
                  </label>
                  <label>
                    Through year
                    <input
                      type="number"
                      min="1000"
                      max="2200"
                      placeholder="Any"
                      value={throughYear}
                      onChange={(event) => setThroughYear(event.target.value)}
                    />
                  </label>
                </fieldset>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setOnlyOpen(false)
                    setFromYear('')
                    setThroughYear('')
                  }}
                >
                  Reset filters
                </button>
              </div>
            )}
          </div>
        </div>
        <div
          className="paper-list"
          aria-label={
            searchMode ? 'Search results' : 'Papers in project'
          }
        >
          {searchMode && error && <Notice>{error}</Notice>}
          {(searchMode && searching && !results) || loading ? (
            <div className="list-empty">
              <Spinner />
              <p>{loading ? 'Loading project papers' : 'Searching papers'}</p>
            </div>
          ) : visiblePapers.length ? (
            visiblePapers.map((paper) => (
              <PaperCard
                key={paper.id}
                paper={paper}
                selected={selected === paper.id}
                seed={seeds.has(paper.id)}
                canWrite={canWrite}
                busy={working || loading}
                onOpen={() => choosePaper(paper)}
                onSeed={() => changeSeed(paper)}
              />
            ))
          ) : (
            <div className="list-empty">
              <FileSearch size={24} />
              <strong>
                {searchMode
                  ? 'No matching papers'
                  : 'No papers here yet'}
              </strong>
              <p>
                {searchMode
                  ? 'Try a different title, topic, or DOI.'
                  : filter === 'seeds'
                    ? 'Save a paper as a seed to start exploring.'
                    : graph.papers.length
                      ? 'Adjust your filters to show more papers.'
                      : 'Search for papers and add the ones you want to explore.'}
              </p>
            </div>
          )}
          {searchMode && results?.has_more && (
            <button
              className="button secondary load-results"
              type="button"
              disabled={searching}
              onClick={() => void runSearch(searchedQuery, results.page + 1)}
            >
              {searching ? <Spinner /> : <ArrowDown size={16} />} Load more
              results
            </button>
          )}
        </div>
      </aside>
      <section className="graph-panel" aria-label="Graph workspace">
        <div className="graph-header">
          <h1>Citation graph</h1>
          <div className="graph-actions">
            <button type="button" className="icon-button layout-button" aria-label="Layout settings"
              title="Layout settings" aria-haspopup="dialog" onClick={() => setShowLayout(true)}>
              <ChartScatter size={20} />
            </button>
            <div className="export-wrap">
              <button
                type="button"
                className="icon-button export-button"
                title="Export project"
                aria-label="Export project"
                aria-expanded={showExport}
                onClick={() => setShowExport(!showExport)}
              >
                <Ellipsis size={20} />
              </button>
              {showExport && (
                <div className="dropdown align-right export-menu">
                  <strong>Export project</strong>
                  {['json', 'csv', 'bibtex'].map((format) => (
                    <a
                      key={format}
                      href={api.exportUrl(project.id, format)}
                      onClick={() => setShowExport(false)}
                    >
                      {format === 'bibtex' ? 'BibTeX' : format.toUpperCase()}{' '}
                      <Download size={14} />
                    </a>
                  ))}
                </div>
              )}
            </div>
            {canWrite && (
              <button
                type="button"
                className="button primary expand-button"
                aria-label="Expand graph"
                disabled={working || loading || !seeds.size}
                onClick={() =>
                  expand(
                    selected && papersById.has(selected) ? selected : undefined,
                  )
                }
              >
                {working ? <Spinner /> : <GitFork size={16} />}{' '}
                <span>Expand graph</span>
              </button>
            )}
          </div>
        </div>
        <div className="graph-bar">
          <div className="graph-pills" aria-label="Filter by paper type">
            <button
              type="button"
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              All <span>{graph.papers.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={filter === 'seeds'}
              onClick={() => setFilter('seeds')}
            >
              <Sprout size={14} /> Seeds <span>{seeds.size}</span>
            </button>
            <button
              type="button"
              aria-pressed={filter === 'results'}
              onClick={() => setFilter('results')}
            >
              Results{' '}
              <span>{graph.papers.length - seeds.size}</span>
            </button>
          </div>
        </div>
        {(message || (!searchMode && error) || warnings.length > 0) && (
          <div className="graph-message" aria-live="polite">
            <div>
              {searchMode && error && <Notice>{error}</Notice>}
              {warnings.length > 0 && <Notice>{warnings.join(' ')}</Notice>}
              {message && (
                <span>
                  <Check size={15} /> {message}
                </span>
              )}
            </div>
            <button
              type="button"
              className="icon-button"
              aria-label="Dismiss message"
              onClick={() => {
                setMessage('')
                setError('')
                setGraph((previous) => ({ ...previous, warnings: [] }))
                setResults((previous) =>
                  previous ? { ...previous, warnings: [] } : previous,
                )
              }}
            >
              <X size={15} />
            </button>
          </div>
        )}
        <CitationGraph
          layout={layout}
          papers={graphPapers}
          domainPapers={graph.papers}
          edges={graph.edges}
          seeds={seeds}
          selected={selected}
          isLoading={loading}
          onSelect={(id) => {
            const paper = papersById.get(id)
            if (paper) choosePaper(paper)
          }}
          emptyAction={
            !graph.papers.length && canWrite ? (
              <button
                type="button"
                className="button primary graph-empty-search"
                onClick={focusSearch}
              >
                <Search size={16} /> Find a paper
              </button>
            ) : undefined
          }
        />
        {currentPaper && (
          <PaperDetails
            key={currentPaper.id}
            projectId={project.id}
            paper={currentPaper}
            inGraph={papersById.has(currentPaper.id)}
            isSeed={seeds.has(currentPaper.id)}
            canWrite={canWrite}
            busy={working || loading}
            revision={graphRevision}
            edges={graph.edges}
            onRemove={() => setPaperToRemove(currentPaper)}
            onSelect={choosePaper}
            onClose={() => setSelectedPaper(null)}
            onSeed={() => changeSeed(currentPaper)}
            onExpand={(direction) => expand(currentPaper.id, direction)}
          />
        )}
      </section>
      {showLayout && <LayoutSettings value={layout} onChange={setLayout} onClose={() => setShowLayout(false)} />}
      {paperToRemove && (
        <Dialog
          title="Remove paper?"
          subtitle="This removes the paper and its connections from this project."
          onClose={() => {
            if (!working) setPaperToRemove(null)
          }}
        >
          <div className="remove-dialog-actions">
            <button
              type="button"
              className="button secondary"
              disabled={working}
              onClick={() => setPaperToRemove(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button danger-button"
              disabled={working}
              onClick={() => {
                setPaperToRemove(null)
                void mutate(
                  () => api.removePaper(project.id, paperToRemove.id),
                  () => 'Paper removed from this project.',
                  () => setSelectedPaper(null),
                )
              }}
            >
              Remove paper
            </button>
          </div>
        </Dialog>
      )}
    </main>
  )
}

import { useEffect, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  BadgePlus,
  BookOpen,
  CircleHelp,
  ExternalLink,
  GitFork,
  Sprout,
  Trash2,
  X,
} from 'lucide-react'
import { api, errorMessage } from './api'
import {
  compactNumber,
  type Edge,
  type Paper,
  type PaperDetails as Details,
} from './types'
import { Notice, Spinner } from './ui'

const providerName: Record<string, string> = {
  openalex: 'OpenAlex',
  semantic_scholar: 'Semantic Scholar',
  crossref: 'Crossref',
  opencitations: 'OpenCitations',
}
const identifierName: Record<string, string> = {
  doi: 'DOI',
  arxiv: 'arXiv',
  pmid: 'PMID',
  openalex: 'OpenAlex',
  semantic_scholar: 'Semantic Scholar',
}

function publicLink(value?: string | null) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

interface Props {
  projectId: string
  paper: Paper
  inGraph: boolean
  isSeed: boolean
  canWrite: boolean
  busy: boolean
  revision: number
  edges: Edge[]
  onRemove: () => void
  onClose: () => void
  onSelect: (paper: Paper) => void
  onSeed: () => void
  onExpand: (direction: string) => void
}

export function PaperDetails({
  projectId,
  paper,
  inGraph,
  isSeed,
  canWrite,
  busy,
  revision,
  edges,
  onRemove,
  onClose,
  onSelect,
  onSeed,
  onExpand,
}: Props) {
  const [details, setDetails] = useState<Details | null>(null)
  const [failure, setFailure] = useState('')
  const [tab, setTab] = useState<
    'details' | 'references' | 'citing' | 'related'
  >('details')
  const displayedPaper = details ?? paper
  const sourceUrl = displayedPaper.locations
    .map((location) => publicLink(location.url))
    .find(Boolean)
  const references = details?.references ?? []
  const citing = details?.citing ?? []
  const related = details?.related ?? []

  useEffect(() => {
    if (!inGraph) return
    const controller = new AbortController()
    api
      .details(projectId, paper.id, controller.signal)
      .then((result) => {
        setDetails(result)
        setFailure('')
      })
      .catch((error) => {
        if (!controller.signal.aborted) setFailure(errorMessage(error))
      })
    return () => controller.abort()
  }, [inGraph, paper.id, projectId, revision])

  const relationship =
    tab === 'references'
      ? 'references'
      : tab === 'citing'
        ? 'citing papers'
        : 'related papers'
  const direction = tab === 'citing' ? 'citations' : tab
  const relationshipPapers =
    tab === 'references' ? references : tab === 'citing' ? citing : related

  return (
    <aside className="paper-detail" aria-label="Selected paper">
      <div className="detail-head">
        <span>
          {isSeed ? <Sprout size={14} /> : <BookOpen size={14} />}{' '}
          {isSeed ? 'Seed paper' : 'Paper details'}
        </span>
        <button
          type="button"
          className="icon-button"
          title="Close paper details"
          aria-label="Close paper details"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      <div className="detail-scroll">
        <div className="detail-title">
          <h2>{displayedPaper.title}</h2>
          <p>
            {[
              displayedPaper.authors.join(', '),
              displayedPaper.year,
              displayedPaper.venue,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="detail-actions">
            {canWrite && (
              <button
                type="button"
                className="button secondary small"
                onClick={onSeed}
                disabled={busy}
              >
                <BadgePlus size={15} /> {isSeed ? 'Remove seed' : 'Add as seed'}
              </button>
            )}
            {sourceUrl && (
              <a
                className="button secondary small"
                href={sourceUrl}
                target="_blank"
                rel="noreferrer"
              >
                Open source <ExternalLink size={14} />
              </a>
            )}
            {canWrite && inGraph && (
              <button
                type="button"
                className="button primary small"
                onClick={() => onExpand('both')}
                disabled={busy}
              >
                <GitFork size={15} /> Expand
              </button>
            )}
          </div>
        </div>
        <div className="detail-tabs" aria-label="Paper information">
          <button
            type="button"
            aria-pressed={tab === 'details'}
            onClick={() => setTab('details')}
          >
            Overview
          </button>
          <button
            type="button"
            aria-pressed={tab === 'references'}
            onClick={() => setTab('references')}
          >
            References {references.length}
          </button>
          <button
            type="button"
            aria-pressed={tab === 'citing'}
            onClick={() => setTab('citing')}
          >
            Cited by {citing.length}
          </button>
          {(related.length > 0 || (canWrite && inGraph)) && (
            <button
              type="button"
              aria-pressed={tab === 'related'}
              onClick={() => setTab('related')}
            >
              Related {related.length}
            </button>
          )}
        </div>
        {failure && <Notice>{failure}</Notice>}
        {!!details?.warnings?.length && (
          <Notice>{details.warnings.join(' ')}</Notice>
        )}
        {inGraph && !details && !failure && (
          <div className="detail-loading">
            <Spinner /> Loading metadata
          </div>
        )}
        {tab === 'details' ? (
          <div className="detail-content">
            {displayedPaper.abstract && (
              <section>
                <h3>Abstract</h3>
                <p>{displayedPaper.abstract}</p>
              </section>
            )}
            {Object.entries(displayedPaper.citations).some(
              ([, value]) => value != null,
            ) && (
              <section>
                <h3>Citation counts</h3>
                <dl>
                  {Object.entries(displayedPaper.citations)
                    .filter(([, count]) => count != null)
                    .map(([provider, count]) => (
                      <div key={provider}>
                        <dt>{providerName[provider] ?? provider}</dt>
                        <dd title={String(count)}>
                          {compactNumber(count ?? 0)}
                        </dd>
                      </div>
                    ))}
                </dl>
              </section>
            )}
            {Object.entries(displayedPaper.identifiers).some(
              ([, value]) => value,
            ) && (
              <section>
                <h3>Identifiers</h3>
                <dl>
                  {Object.entries(displayedPaper.identifiers)
                    .filter(([, value]) => value)
                    .map(([type, value]) => (
                      <div key={type}>
                        <dt>{identifierName[type] ?? type}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                </dl>
              </section>
            )}
            {displayedPaper.locations.length > 0 && (
              <section>
                <h3>Locations</h3>
                <ul>
                  {displayedPaper.locations.map((location) => (
                    <li key={location.url}>
                      {publicLink(location.url) && (
                        <a
                          href={publicLink(location.url)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {location.name || 'Publisher page'}{' '}
                          <ArrowUpRight size={13} />
                        </a>
                      )}
                      {location.is_open && <span>Open access</span>}
                      {publicLink(location.pdf_url) && (
                        <a
                          href={publicLink(location.pdf_url)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          PDF <ArrowUpRight size={13} />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {displayedPaper.versions.length > 0 && (
              <section>
                <h3>Versions</h3>
                <ul>
                  {displayedPaper.versions.map((version) => (
                    <li
                      key={`${version.identifier}:${version.provider}:${version.kind}`}
                    >
                      {publicLink(version.url) ? (
                        <a
                          href={publicLink(version.url)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {version.identifier} <ArrowUpRight size={13} />
                        </a>
                      ) : (
                        <strong>{version.identifier}</strong>
                      )}{' '}
                      <span>
                        {version.kind} ·{' '}
                        {providerName[version.provider] ?? version.provider}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {canWrite && inGraph && (
              <button
                type="button"
                className="text-button danger remove-paper"
                onClick={onRemove}
                disabled={busy}
              >
                <Trash2 size={14} /> Remove from project
              </button>
            )}
            {displayedPaper.sources.length > 0 && (
              <p className="detail-sources">
                Metadata from{' '}
                {displayedPaper.sources
                  .map((provider) => providerName[provider] ?? provider)
                  .join(', ')}
              </p>
            )}
          </div>
        ) : (
          <div className="detail-content relationships">
            {canWrite && inGraph && (
              <button
                type="button"
                className="button secondary small"
                disabled={busy}
                onClick={() => onExpand(direction)}
              >
                <GitFork size={15} /> Load {relationship}
              </button>
            )}
            {relationshipPapers.length > 0 ? (
              <ul>
                {relationshipPapers.map((item) => {
                  const edge = edges.find((link) =>
                    tab === 'related'
                      ? link.kind === 'related' &&
                        ((link.source === paper.id &&
                          link.target === item.id) ||
                          (link.target === paper.id && link.source === item.id))
                      : link.kind === 'citation' &&
                        (tab === 'references'
                          ? link.source === paper.id && link.target === item.id
                          : link.target === paper.id &&
                            link.source === item.id),
                  )
                  const providers =
                    edge?.providers.map(
                      (provider) => providerName[provider] ?? provider,
                    ) ?? []
                  return (
                    <li key={item.id}>
                      <button type="button" onClick={() => onSelect(item)}>
                        {tab === 'references' ? (
                          <ArrowDownLeft size={15} />
                        ) : (
                          <ArrowUpRight size={15} />
                        )}
                        <span>
                          {item.title}
                          <small>
                            {[item.authors[0], item.year, ...providers]
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </span>
                      </button>
                      {!!edge?.contexts.length && (
                        <details className="citation-context">
                          <summary>Citation context</summary>
                          {edge.contexts.map((context) => (
                            <p key={context}>{context}</p>
                          ))}
                        </details>
                      )}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="relationship-empty">
                <CircleHelp size={16} /> No {relationship} in this network yet.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}

export interface User {
  id: string
  username: string
  is_root: boolean
  disabled: boolean
}

export type ProjectRole = 'owner' | 'editor' | 'viewer'

export interface Project {
  id: string
  name: string
  owner_id: string
  role: ProjectRole
  archived: boolean
  created_at: string
  updated_at: string
}

export interface Share {
  user_id: string
  username?: string
  role: 'editor' | 'viewer'
}

export interface Paper {
  id: string
  title: string
  authors: string[]
  year: number | null
  venue: string | null
  abstract: string | null
  identifiers: Record<string, string | null>
  citations: Record<string, number | null>
  citation_count: number | null
  references_count?: number | null
  references?: string[] | Paper[]
  locations: {
    url: string
    pdf_url?: string | null
    name?: string | null
    is_open?: boolean
  }[]
  versions: {
    kind: string
    identifier: string
    url?: string | null
    provider: string
  }[]
  sources: string[]
}

export interface PaperDetails extends Paper {
  references: Paper[]
  citing: Paper[]
  related: Paper[]
  warnings?: string[]
}

export interface Edge {
  source: string
  target: string
  kind: 'citation' | 'related'
  providers: string[]
  contexts: string[]
}

export interface Expansion {
  paper_id: string
  direction: 'both' | 'references' | 'citations' | 'related'
  page: number
  has_more: boolean
  added: number
}

export interface Graph {
  papers: Paper[]
  edges: Edge[]
  seeds: string[]
  warnings: string[]
  expansion?: Expansion
}

export interface SearchResults {
  papers: Paper[]
  page: number
  has_more: boolean
  warnings: string[]
}

export const emptyGraph: Graph = {
  papers: [],
  edges: [],
  seeds: [],
  warnings: [],
}

export function authorSurname(paper: Paper) {
  return paper.authors[0]?.trim().split(/\s+/).at(-1) ?? 'Unknown author'
}

const numberFormat = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
})

export function compactNumber(number: number) {
  return numberFormat.format(number)
}

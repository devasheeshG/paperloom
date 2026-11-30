import type {
  Graph,
  PaperDetails,
  Project,
  SearchResults,
  Share,
  User,
} from './types'

const apiRoot = (import.meta.env.VITE_PAPERLOOM_API_BASE ?? '/api').replace(
  /\/$/,
  '',
)
export const sessionExpiredEvent = 'paperloom:session-expired'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(detail)
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${apiRoot}${path}`, {
      ...options,
      credentials: 'include',
      headers: { Accept: 'application/json', ...options.headers },
    })
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error
    throw new ApiError(
      0,
      'Paperloom could not reach the server. Try again in a moment.',
    )
  }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) {
      window.dispatchEvent(new Event(sessionExpiredEvent))
    }
    const error = await response.json().catch(() => null)
    throw new ApiError(
      response.status,
      typeof error?.detail === 'string'
        ? error.detail
        : `Paperloom could not complete the request (${response.status}).`,
    )
  }
  if (response.status === 204) return undefined as T
  return response.json()
}

function json<T>(method: string, path: string, body: object) {
  return request<T>(path, {
    method,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

const projectPath = (id: string) => `/projects/${encodeURIComponent(id)}`
const paperPath = (id: string) => encodeURIComponent(id)

export const api = {
  me: () => request<User>('/auth/me'),
  login: (username: string, password: string) =>
    json<{ token: string; user: User }>('POST', '/auth/login', {
      username,
      password,
    }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  projects: () => request<Project[]>('/projects'),
  createProject: (name: string) => json<Project>('POST', '/projects', { name }),
  updateProject: (id: string, fields: { name?: string; archived?: boolean }) =>
    json<Project>('PATCH', projectPath(id), fields),
  graph: (id: string, signal?: AbortSignal) =>
    request<Graph>(`${projectPath(id)}/graph`, { signal }),
  search: (query: string, page: number, signal?: AbortSignal) =>
    request<SearchResults>(
      `/papers/search?${new URLSearchParams({ q: query, page: String(page) })}`,
      { signal },
    ),
  addSeed: (id: string, paperId: string) =>
    json<Graph>('POST', `${projectPath(id)}/seeds`, { paper_id: paperId }),
  removeSeed: (id: string, paperId: string) =>
    request<Graph>(`${projectPath(id)}/seeds/${paperPath(paperId)}`, {
      method: 'DELETE',
    }),
  removePaper: (id: string, paperId: string) =>
    request<Graph>(`${projectPath(id)}/papers/${paperPath(paperId)}`, {
      method: 'DELETE',
    }),
  expand: (id: string, paperId?: string, direction = 'both') =>
    json<Graph>('POST', `${projectPath(id)}/expand`, {
      paper_id: paperId,
      direction,
      limit: 12,
    }),
  details: (id: string, paperId: string, signal?: AbortSignal) =>
    request<PaperDetails>(`${projectPath(id)}/papers/${paperPath(paperId)}`, {
      signal,
    }),
  users: () => request<User[]>('/users'),
  createUser: (username: string, password: string) =>
    json<User>('POST', '/users', { username, password }),
  updateUser: (id: string, fields: { disabled?: boolean; password?: string }) =>
    json<User>('PATCH', `/users/${encodeURIComponent(id)}`, fields),
  shares: (id: string) => request<Share[]>(`${projectPath(id)}/shares`),
  putShare: (id: string, userId: string, role: Share['role']) =>
    json<Share>('PUT', `${projectPath(id)}/shares`, { user_id: userId, role }),
  deleteShare: (id: string, userId: string) =>
    request<void>(`${projectPath(id)}/shares/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    }),
  exportUrl: (id: string, format: string) =>
    `${apiRoot}${projectPath(id)}/export?${new URLSearchParams({ format })}`,
}

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'An unexpected error occurred.'

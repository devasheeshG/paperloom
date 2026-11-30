import { expect, test, type Page } from '@playwright/test'

const paper = {
  id: 'openalex:W4818',
  title: 'A Field Guide to Citation Graphs',
  authors: ['Ada Example'],
  year: 2024,
  venue: 'Journal of Information Networks',
  abstract: 'A study of research discovery using citation graphs.',
  identifiers: { doi: '10.5555/example.4818', openalex: 'W4818' },
  citations: { openalex: 27 },
  citation_count: 27,
  locations: [],
  versions: [],
  sources: ['openalex'],
}

const neighbor = {
  ...paper,
  id: 'openalex:W4819',
  title: 'Early Citation Analysis',
  year: 1997,
  identifiers: { openalex: 'W4819' },
}

const user = { id: 'user-1', username: 'researcher@example.com', is_root: false, disabled: false }
const sampleProject = {
  id: 'citation-network',
  name: 'Citation network',
  owner_id: user.id,
  role: 'owner',
  archived: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

async function mockWorkspace(page: Page, initialProjects = [sampleProject]) {
  const projects = [...initialProjects]
  const seededProjects = new Set<string>()
  const expandedProjects = new Set<string>()
  const graph = (project: string) => ({
    papers: expandedProjects.has(project) ? [paper, neighbor] : seededProjects.has(project) ? [paper] : [],
    edges: expandedProjects.has(project) ? [{
      source: paper.id, target: neighbor.id, kind: 'citation', providers: ['openalex'], contexts: [],
    }] : [],
    seeds: seededProjects.has(project) ? [paper.id] : [],
    warnings: [],
  })

  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const method = request.method()

    if (pathname === '/api/auth/login' && method === 'POST') {
      expect(request.postDataJSON()).toMatchObject({
        username: user.username,
        password: 'test-password',
      })
      return route.fulfill({
        headers: { 'Set-Cookie': 'paperloom_session=browser-test-token; HttpOnly; Path=/; SameSite=Strict' },
        json: { token: 'browser-test-token', user },
      })
    }
    const authenticated = (await request.headerValue('cookie'))?.includes('paperloom_session=browser-test-token')
    if (pathname === '/api/auth/me' && method === 'GET') {
      return route.fulfill(authenticated ? { json: user } : { status: 401, json: { detail: 'Sign in' } })
    }
    expect(authenticated).toBe(true)

    if (pathname === '/api/auth/logout' && method === 'POST') {
      return route.fulfill({
        headers: { 'Set-Cookie': 'paperloom_session=; Max-Age=0; HttpOnly; Path=/; SameSite=Strict' },
        json: { ok: true },
      })
    }

    if (pathname === '/api/projects' && method === 'GET') {
      return route.fulfill({ json: projects })
    }
    if (pathname === '/api/projects' && method === 'POST') {
      const { name } = request.postDataJSON() as { name: string }
      const project = { ...sampleProject, id: 'new-project', name }
      projects.push(project)
      return route.fulfill({ status: 201, json: project })
    }
    if (pathname === '/api/papers/search' && method === 'GET') {
      const matches = paper.title.toLowerCase().includes(searchParams.get('q')?.toLowerCase() ?? '')
      return route.fulfill({ json: { papers: matches ? [paper] : [], page: 1, has_more: false, warnings: [] } })
    }
    const match = pathname.match(/^\/api\/projects\/([^/]+)\/(graph|seeds|expand)$/)
    if (match?.[2] === 'graph' && method === 'GET') {
      return route.fulfill({ json: graph(match[1]) })
    }
    if (match?.[2] === 'expand' && method === 'POST') {
      expect(seededProjects.has(match[1])).toBe(true)
      expandedProjects.add(match[1])
      return route.fulfill({ json: graph(match[1]) })
    }
    if (match?.[2] === 'seeds' && method === 'POST') {
      expect(request.postDataJSON()).toEqual({ paper_id: paper.id })
      seededProjects.add(match[1])
      return route.fulfill({ json: graph(match[1]) })
    }
    if (pathname.endsWith(`/papers/${encodeURIComponent(paper.id)}`) && method === 'GET') {
      return route.fulfill({ json: { ...paper, references: [], citing: [], related: [] } })
    }
    return route.fulfill({ status: 404, json: { detail: `Unexpected browser test request ${method} ${pathname}` } })
  })
}

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username or email').fill(user.username)
  await page.getByLabel('Password').fill('test-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

test('keeps the workspace behind sign-in and hides it on sign-out', async ({ page }) => {
  await mockWorkspace(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByLabel('Citation graph')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Switch project' })).toHaveCount(0)
  await signIn(page)
  await expect(page.getByRole('button', { name: 'Switch project' })).toBeVisible()
  await page.getByRole('button', { name: 'Open account menu' }).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByLabel('Citation graph')).toHaveCount(0)
})

test('signs in, searches, adds a seed to the graph, and switches projects', async ({ page }) => {
  await mockWorkspace(page)
  await signIn(page)

  const projectSwitcher = page.getByRole('button', { name: 'Switch project', exact: true })
  await expect(projectSwitcher).toContainText(sampleProject.name)

  const search = page.getByRole('textbox', { name: 'Find papers' }).or(page.getByRole('searchbox', { name: 'Find papers' }))
  await search.fill('Field Guide to Citation')
  await search.press('Enter')
  await expect(page.getByText(paper.title, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: `Add as seed: ${paper.title}`, exact: true }).click()

  const graph = page.getByLabel('Citation graph')
  const node = graph.getByRole('button', { name: paper.title, exact: false })
  await expect(node).toBeVisible()
  await node.click()
  const closeDetails = page.getByRole('button', { name: 'Close paper details' })
  await expect(closeDetails).toBeVisible()
  await closeDetails.click()
  await page.getByRole('button', { name: 'Expand graph', exact: true }).click()
  const neighborNode = graph.getByRole('button', { name: neighbor.title, exact: true })
  await expect(neighborNode).toBeVisible()
  const initialWidth = (await neighborNode.boundingBox())?.width ?? 0
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect.poll(async () => (await neighborNode.boundingBox())?.width ?? 0).toBeGreaterThan(initialWidth)
  await page.getByLabel('Filter by paper type').getByRole('button', { name: /Seeds/ }).click()
  await expect(neighborNode).toHaveCount(0)
  await page.getByLabel('Filter by paper type').getByRole('button', { name: /All/ }).click()
  await expect(neighborNode).toBeVisible()

  await projectSwitcher.click()
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.getByLabel('Project name').fill('A different literature review')
  await page.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(projectSwitcher).toContainText('A different literature review')
  await expect(node).toHaveCount(0)

  await projectSwitcher.click()
  await page.getByRole('button', { name: sampleProject.name, exact: false }).click()
  await expect(node).toBeVisible()
  await expect(neighborNode).toBeVisible()
})

test('persists graph layout and keeps labels readable while zooming', async ({ page }) => {
  await mockWorkspace(page)
  await signIn(page)
  await page.getByLabel('Find papers').fill('Field Guide to Citation')
  await page.getByLabel('Find papers').press('Enter')
  await page.getByRole('button', { name: `Add as seed: ${paper.title}` }).click()
  const graph = page.getByLabel('Citation graph')
  await expect(graph.getByRole('button', { name: paper.title })).toBeVisible()

  await page.getByRole('button', { name: 'Layout settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Layout Settings' })
  await settings.getByRole('button', { name: 'Reference count', exact: true }).click()
  await settings.getByRole('button', { name: 'Y Axis', exact: true }).click()
  await settings.getByLabel('Interpolation').selectOption('linear')
  await settings.getByRole('button', { name: 'Size', exact: true }).click()
  await settings.getByRole('button', { name: 'Fixed', exact: true }).click()
  await settings.getByRole('button', { name: 'Advanced', exact: true }).click()
  await settings.getByLabel('Label size').selectOption('16')
  await settings.getByLabel('Show citation arrows').selectOption('never')
  await settings.getByRole('button', { name: 'Close Layout Settings' }).click()
  await expect(graph.getByText('Reference count')).toBeVisible()
  const label = graph.locator('.node-label').first()
  await expect(label).toHaveCount(1)
  await expect(label).toHaveCSS('font-size', '16px')
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(label).toHaveCSS('font-size', '16px')
  await page.reload()
  await page.getByRole('button', { name: 'Layout settings', exact: true }).click()
  await expect(settings.getByRole('button', { name: 'Reference count', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await settings.getByRole('button', { name: 'Advanced', exact: true }).click()
  await expect(settings.getByLabel('Label size')).toHaveValue('16')
  await expect(settings.getByLabel('Show citation arrows')).toHaveValue('never')
  await settings.getByRole('button', { name: 'Reset', exact: true }).click()
  await expect(settings.getByLabel('Label size')).toHaveValue('12')
})

test('lets a new account create its first project', async ({ page }) => {
  await mockWorkspace(page, [])
  await signIn(page)
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.getByLabel('Project name').fill('First reading list')
  await page.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch project', exact: true })).toContainText('First reading list')
})

test.describe('mobile workspace', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('switches between the paper list and citation graph', async ({ page }) => {
    await mockWorkspace(page)
    await signIn(page)
    const papers = page.getByRole('button', { name: 'Papers', exact: true }).or(page.getByRole('tab', { name: 'Papers', exact: true }))
    const graph = page.getByRole('button', { name: 'Graph', exact: true }).or(page.getByRole('tab', { name: 'Graph', exact: true }))
    await graph.click()
    await expect(page.getByLabel('Citation graph')).toBeVisible()
    await page.getByRole('button', { name: 'Layout settings', exact: true }).click()
    const layout = page.getByRole('dialog', { name: 'Layout Settings' })
    await layout.getByRole('button', { name: 'Advanced', exact: true }).click()
    await expect(layout.getByLabel('Avoid collisions')).toBeVisible()
    expect(await layout.evaluate((element) => element.scrollWidth <= innerWidth)).toBe(true)
    await layout.getByRole('button', { name: 'Close Layout Settings' }).click()
    await papers.click()
    await expect(page.getByLabel('Citation graph')).toBeHidden()
    await expect(page.getByRole('button', { name: 'Open account menu' })).toBeVisible()

    const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    expect(horizontalOverflow).toBe(false)
  })
})

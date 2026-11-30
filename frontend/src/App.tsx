import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Archive, ArrowRight, Check, ChevronDown, Leaf, LockKeyhole, LogOut, Plus, Search, Settings2, Share2, UsersRound } from 'lucide-react'
import { AccountAdmin, ProjectSharing } from './AccountAdmin'
import { api, ApiError, errorMessage, sessionExpiredEvent } from './api'
import { Dialog, Notice, Spinner } from './ui'
import { Workspace } from './Workspace'
import type { Project, User } from './types'
import './admin.css'

type Panel = 'create' | 'library' | 'users' | 'share' | null

function Login({ onSuccess, notice }: { onSuccess: (user: User) => void; notice: string }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setFailure('')
    try {
      const { user } = await api.login(username.trim(), password)
      onSuccess(user)
    } catch (error) {
      setFailure(errorMessage(error))
      setBusy(false)
    }
  }

  return (
    <main className="sign-in-screen">
      <section className="sign-in-story" aria-label="Paperloom">
        <div className="brand"><span className="brand-mark"><Leaf size={18} /></span><span>paperloom</span></div>
        <div className="sign-in-intro">
          <p className="sign-in-headline">Follow the<br /> footnotes.</p>
          <p>Trace citations and build a reading list as you go.</p>
        </div>
        <LoginIllustration />
      </section>
      <section className="sign-in-form-side" aria-labelledby="sign-in-title">
        <form className="auth-form" onSubmit={submit}>
          <div className="sign-in-lock"><LockKeyhole size={19} /></div>
          <h1 id="sign-in-title">Sign in</h1>
          <label>Username or email
            <input name="username" required autoComplete="username" autoCapitalize="none" spellCheck={false}
              maxLength={254} value={username} onChange={(event) => setUsername(event.currentTarget.value)} />
          </label>
          <label>Password
            <input name="password" required type="password" autoComplete="current-password"
              maxLength={256} value={password} onChange={(event) => setPassword(event.currentTarget.value)} />
          </label>
          {(failure || notice) && <Notice>{failure || notice}</Notice>}
          <button className="button primary submit-button" type="submit" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'} {busy ? <Spinner /> : <ArrowRight size={18} />}
          </button>
        </form>
      </section>
    </main>
  )
}

const illustrationPoints = [[3, 63], [17, 39], [25, 78], [38, 44], [51, 25], [56, 67], [70, 50], [83, 19], [89, 68], [97, 41]]
const illustrationEdges = [[0, 1], [0, 2], [1, 3], [2, 3], [2, 5], [3, 4], [3, 5], [3, 6], [4, 6], [4, 7], [5, 6], [5, 8], [6, 7], [6, 8], [7, 9], [8, 9]]

function LoginIllustration() {
  const width = 480
  const height = 220
  return (
    <div className="sign-in-illustration" aria-hidden="true">
      {illustrationEdges.map(([from, to]) => {
        const [x, y] = illustrationPoints[from]
        const dx = (illustrationPoints[to][0] - x) * width / 100
        const dy = (illustrationPoints[to][1] - y) * height / 100
        return <i className="illustration-thread" key={from + ':' + to}
          style={{ left: x + '%', top: y + '%', width: Math.hypot(dx, dy), transform: 'rotate(' + Math.atan2(dy, dx) + 'rad)' }} />
      })}
      {illustrationPoints.map(([x, y], index) => <i key={x} className={(index === 3 || index === 6) ? 'illustration-node seed' : 'illustration-node'}
        style={{ left: x + '%', top: y + '%', width: 12 + index % 3 * 5, height: 12 + index % 3 * 5 }} />)}
    </div>
  )
}

function CreateProject({ onCreate, onClose }: { onCreate: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    setFailure('')
    try {
      await onCreate(name.trim())
    } catch (error) {
      setFailure(errorMessage(error))
      setBusy(false)
    }
  }

  return <Dialog title="New project" onClose={onClose}>
    <form className="auth-form" onSubmit={submit}>
      {failure && <Notice>{failure}</Notice>}
      <label>Project name<input autoFocus required maxLength={120} value={name} onChange={event => setName(event.currentTarget.value)} placeholder="e.g. Climate adaptation" /></label>
      <button type="submit" className="button primary submit-button" disabled={busy || !name.trim()}>{busy ? <Spinner /> : <Plus size={16} />} Create project</button>
    </form>
  </Dialog>
}

function ManageProjects({ projects, onSelect, onUpdate, onCreate, onClose }: {
  projects: Project[]
  onSelect: (project: Project) => void
  onUpdate: (project: Project, fields: { name?: string; archived?: boolean }) => Promise<void>
  onCreate: () => void
  onClose: () => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')

  async function update(project: Project, fields: { name?: string; archived?: boolean }) {
    setBusy(true)
    setFailure('')
    try {
      await onUpdate(project, fields)
      setEditing(null)
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="Project library" onClose={onClose} wide>
    {failure && <Notice>{failure}</Notice>}
    <div className="manage-list">
      {projects.length === 0 && <p className="muted-copy">Your projects will appear here.</p>}
      {projects.map(project => <div className="manage-row" key={project.id}>
        <button className="project-open-button" type="button" onClick={() => onSelect(project)}>
          <strong>{project.name}</strong>
          <small>{project.archived ? 'Archived' : project.role}</small>
        </button>
        {project.role === 'owner' && <div className="manage-actions">
          {editing === project.id ? <form onSubmit={event => { event.preventDefault(); if (value.trim()) void update(project, { name: value.trim() }) }}>
            <input aria-label={`Rename ${project.name}`} autoFocus required maxLength={120} value={value} onChange={event => setValue(event.currentTarget.value)} />
            <button type="submit" className="icon-button" disabled={busy} aria-label="Save name"><Check size={15} /></button>
          </form> : <>
            <button type="button" className="text-button" disabled={busy} onClick={() => { setEditing(project.id); setValue(project.name) }}>Rename</button>
            <button type="button" className={`text-button${project.archived ? '' : ' danger'}`} disabled={busy} onClick={() => void update(project, { archived: !project.archived })}>{project.archived ? 'Restore' : 'Archive'}</button>
          </>}
        </div>}
      </div>)}
    </div>
    <button type="button" className="button primary library-create" onClick={onCreate}><Plus size={16} /> New project</button>
  </Dialog>
}

function Dropdown({ label, trigger, className, children }: {
  label: string
  trigger: ReactNode
  className: 'project' | 'user'
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function closeOnOutside(event: PointerEvent) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  return <div ref={wrapper} className={`${className}-menu-wrap`}>
    <button ref={button} type="button" className={`${className}-menu`} aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div className={`dropdown ${className}-dropdown`}>{children(() => setOpen(false))}</div>}
  </div>
}

export function App() {
  const [user, setUser] = useState<User | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [current, setCurrent] = useState<Project | null>(null)
  const [panel, setPanel] = useState<Panel>(null)
  const [loadingSession, setLoadingSession] = useState(true)
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [failure, setFailure] = useState('')
  const [sessionNotice, setSessionNotice] = useState('')
  const [lookupVersion, setLookupVersion] = useState(0)
  const canShare = Boolean(user?.is_root && current?.role === 'owner')

  useEffect(() => {
    let active = true
    api.me().then(currentUser => {
      if (active) setUser(currentUser)
    }).catch(error => {
      if (active && (!(error instanceof ApiError) || error.status !== 401)) setSessionNotice(errorMessage(error))
    }).finally(() => {
      if (active) setLoadingSession(false)
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    function expireSession() {
      clearWorkspace()
      setSessionNotice('Your session ended. Sign in again to continue.')
    }
    window.addEventListener(sessionExpiredEvent, expireSession)
    return () => window.removeEventListener(sessionExpiredEvent, expireSession)
  }, [])

  useEffect(() => {
    if (!user) return
    let active = true
    api.projects().then(projects => {
      if (!active) return
      setProjects(projects)
      setCurrent(current => projects.find(project => project.id === current?.id)
        ?? projects.find(project => !project.archived) ?? null)
      setFailure('')
    }).catch(error => {
      if (active) setFailure(errorMessage(error))
    }).finally(() => {
      if (active) setLoadingProjects(false)
    })
    return () => { active = false }
  }, [user, lookupVersion])

  async function createProject(name: string) {
    const project = await api.createProject(name)
    setProjects(previous => [project, ...previous])
    setCurrent(project)
    setPanel(null)
    setFailure('')
  }

  async function updateProject(project: Project, fields: { name?: string; archived?: boolean }) {
    const updated = await api.updateProject(project.id, fields)
    setProjects(previous => previous.map(item => item.id === project.id ? updated : item))
    setCurrent(previous => previous?.id === project.id ? updated : previous)
  }

  function completeLogin(currentUser: User) {
    setLoadingProjects(true)
    setUser(currentUser)
    setPanel(null)
    setFailure('')
    setSessionNotice('')
  }

  function clearWorkspace() {
    setUser(null)
    setProjects([])
    setCurrent(null)
    setPanel(null)
    setFailure('')
  }

  async function logout() {
    try {
      await api.logout()
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        setFailure(errorMessage(error))
        return
      }
    }
    clearWorkspace()
  }

  function openProject(project: Project) {
    setCurrent(project)
    setPanel(null)
  }

  if (loadingSession) return <div className="app-loading"><Spinner /><span>Opening Paperloom</span></div>
  if (!user) return <Login onSuccess={completeLogin} notice={sessionNotice} />
  return <div className="app-shell">
    <header className="topbar">
      <div className="topbar-start">
        <a className="brand" href="/" aria-label="Paperloom home"><span className="brand-mark"><Leaf size={19} /></span><span>paperloom</span></a>
      </div>
      <div className="topbar-actions">
          <Dropdown label="Switch project" className="project" trigger={<><span className="project-dot" /><span><strong title={current?.name}>{current?.name ?? 'Choose a project'}</strong></span><ChevronDown size={16} /></>}>
            {close => <>
              <div className="dropdown-label">Your projects</div>
              {projects.filter(project => !project.archived).map(project => <button key={project.id} type="button" className={project.id === current?.id ? 'active' : ''} onClick={() => { openProject(project); close() }}><span className="project-dot" /><span>{project.name}<small>{project.role}</small></span>{project.id === current?.id && <Check size={14} />}</button>)}
              <div className="dropdown-divider" />
              <button type="button" onClick={() => { setPanel('create'); close() }}><Plus size={15} /> New project</button>
              <button type="button" onClick={() => { setPanel('library'); close() }}><Settings2 size={15} /> Project library</button>
              {canShare && <button type="button" onClick={() => { setPanel('share'); close() }}><Share2 size={15} /> Share project</button>}
            </>}
          </Dropdown>
          <Dropdown label="Open account menu" className="user" trigger={<><span>{user.username.slice(0, 1).toUpperCase()}</span><ChevronDown size={14} /></>}>
            {close => <>
              <strong className="account-name">{user.username}</strong>
              <small>{user.is_root ? 'Root administrator' : 'Researcher'}</small>
              <div className="dropdown-divider" />
              {user.is_root && <button type="button" onClick={() => { setPanel('users'); close() }}><UsersRound size={15} /> Manage users</button>}
              <button type="button" onClick={() => { close(); void logout() }}><LogOut size={15} /> Sign out</button>
            </>}
          </Dropdown>
      </div>
    </header>
    {failure && <div className="global-error"><Notice>{failure}</Notice><button type="button" className="text-button" onClick={() => { setLoadingProjects(true); setLookupVersion(version => version + 1) }}>Reload projects</button></div>}
    {current ? <Workspace key={current.id} project={current} /> : <main className="empty-workspace">
      <div className="empty-workspace-card">
        <span className="empty-workspace-icon">{loadingProjects ? <Spinner /> : <Archive size={30} />}</span>
        <h1>{loadingProjects ? 'Opening your projects' : 'Start a research project'}</h1>
        {!loadingProjects && <>
          <p>Create a project to save seed papers and explore their citation network.</p>
          <button type="button" className="button primary" onClick={() => setPanel('create')}><Plus size={16} /> New project <ArrowRight size={15} /></button>
          {projects.length > 0 && <button type="button" className="button secondary" onClick={() => setPanel('library')}><Search size={15} /> Open library</button>}
        </>}
      </div>
    </main>}
    {panel === 'create' && user && <CreateProject onCreate={createProject} onClose={() => setPanel(null)} />}
    {panel === 'library' && user && <ManageProjects projects={projects} onSelect={openProject} onUpdate={updateProject} onCreate={() => setPanel('create')} onClose={() => setPanel(null)} />}
    {panel === 'users' && user?.is_root && <AccountAdmin currentUser={user} onClose={() => setPanel(null)} />}
    {panel === 'share' && canShare && current && <ProjectSharing project={current} onClose={() => setPanel(null)} />}
  </div>
}

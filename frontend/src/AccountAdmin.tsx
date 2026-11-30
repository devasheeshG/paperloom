import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Check, KeyRound, Share2, UserPlus, X } from 'lucide-react'
import { api, errorMessage } from './api'
import { Dialog, Notice, Spinner } from './ui'
import type { Project, Share, User } from './types'

export function AccountAdmin({ currentUser, onClose }: { currentUser: User; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([])
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [replacement, setReplacement] = useState('')

  useEffect(() => {
    let active = true
    api.users().then(result => { if (active) setUsers(result) }).catch(error => {
      if (active) setFailure(errorMessage(error))
    })
    return () => { active = false }
  }, [])

  async function create(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setFailure('')
    setMessage('')
    try {
      const created = await api.createUser(username.trim(), password)
      setUsers(previous => [...previous, created].sort((a, b) => a.username.localeCompare(b.username)))
      setUsername('')
      setPassword('')
      setMessage(created.username + ' can now sign in.')
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function update(user: User, fields: { disabled?: boolean; password?: string }) {
    setBusy(true)
    setFailure('')
    setMessage('')
    try {
      const updated = await api.updateUser(user.id, fields)
      setUsers(previous => previous.map(item => item.id === updated.id ? updated : item))
      if (fields.password) {
        setEditing(null)
        setReplacement('')
        setMessage('Password changed for ' + user.username + '.')
      }
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="Manage users" onClose={onClose} wide>
    {failure && <Notice>{failure}</Notice>}
    {message && <div className="success-message" role="status"><Check size={15} /> {message}</div>}
    <form className="admin-create-form" onSubmit={create}>
      <label>Username or email<input required maxLength={254} autoComplete="off" value={username} onChange={event => setUsername(event.currentTarget.value)} /></label>
      <label>Password<input required minLength={8} maxLength={256} type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.currentTarget.value)} /></label>
      <button type="submit" className="button primary" disabled={busy || !username.trim()}>{busy ? <Spinner /> : <UserPlus size={15} />} Add user</button>
    </form>
    <div className="admin-user-list">
      {users.map(user => <div className="admin-user-row" key={user.id}>
        <div><strong>{user.username}</strong><small>{user.id === currentUser.id ? 'Root administrator' : user.disabled ? 'Disabled' : 'Active'}</small></div>
        {user.id !== currentUser.id && <div className="manage-actions">
          {editing === user.id ? <form onSubmit={event => { event.preventDefault(); void update(user, { password: replacement }) }}>
            <input aria-label={'New password for ' + user.username} required minLength={8} maxLength={256} type="password" autoComplete="new-password" autoFocus value={replacement} onChange={event => setReplacement(event.currentTarget.value)} />
            <button type="submit" className="icon-button" disabled={busy} aria-label="Save password"><Check size={15} /></button>
            <button type="button" className="icon-button" aria-label="Cancel password reset" onClick={() => { setEditing(null); setReplacement('') }}><X size={15} /></button>
          </form> : <>
            <button className="text-button" type="button" disabled={busy} onClick={() => { setEditing(user.id); setReplacement('') }}><KeyRound size={13} /> Reset password</button>
            <button className="text-button" type="button" disabled={busy} onClick={() => void update(user, { disabled: !user.disabled })}>{user.disabled ? 'Enable' : 'Disable'}</button>
          </>}
        </div>}
      </div>)}
    </div>
  </Dialog>
}

export function ProjectSharing({ project, onClose }: { project: Project; onClose: () => void }) {
  const [users, setUsers] = useState<User[]>([])
  const [shares, setShares] = useState<Share[]>([])
  const [selected, setSelected] = useState('')
  const [role, setRole] = useState<Share['role']>('viewer')
  const [failure, setFailure] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    Promise.all([api.users(), api.shares(project.id)]).then(([allUsers, currentShares]) => {
      if (!active) return
      setUsers(allUsers.filter(user => !user.disabled && user.id !== project.owner_id))
      setShares(currentShares)
    }).catch(error => {
      if (active) setFailure(errorMessage(error))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [project.id, project.owner_id])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!selected) return
    setBusy(true)
    setFailure('')
    try {
      const result = await api.putShare(project.id, selected, role)
      const updated = { ...result, username: result.username ?? users.find(user => user.id === result.user_id)?.username }
      setShares(previous => [...previous.filter(share => share.user_id !== updated.user_id), updated])
      setSelected('')
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove(userId: string) {
    setBusy(true)
    setFailure('')
    try {
      await api.deleteShare(project.id, userId)
      setShares(previous => previous.filter(share => share.user_id !== userId))
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="Share project" subtitle={project.name} onClose={onClose} wide>
    {failure && <Notice>{failure}</Notice>}
    {loading ? <div className="detail-loading"><Spinner /> Loading access</div> : <>
      <form className="admin-create-form" onSubmit={save}>
        <label>Person<select aria-label="User to share with" required value={selected} onChange={event => {
          const id = event.currentTarget.value
          setSelected(id)
          setRole(shares.find(share => share.user_id === id)?.role ?? 'viewer')
        }}><option value="">Select a user</option>{users.map(user => <option value={user.id} key={user.id}>{user.username}</option>)}</select></label>
        <label>Permission<select aria-label="Share permission" value={role} onChange={event => setRole(event.currentTarget.value === 'editor' ? 'editor' : 'viewer')}><option value="viewer">Viewer · read and export</option><option value="editor">Editor · curate and expand</option></select></label>
        <button type="submit" className="button primary" disabled={busy || !selected}>{busy ? <Spinner /> : <Share2 size={15} />} Save access</button>
      </form>
      <div className="share-list">
        {shares.length === 0 && <p className="muted-copy">No users have been added.</p>}
        {shares.map(share => <div className="admin-user-row" key={share.user_id}>
          <div><strong>{share.username ?? share.user_id}</strong><small>{share.role === 'editor' ? 'Editor' : 'Viewer'}</small></div>
          <button type="button" disabled={busy} className="icon-button" aria-label={'Remove access for ' + (share.username ?? share.user_id)} onClick={() => void remove(share.user_id)}><X size={15} /></button>
        </div>)}
      </div>
    </>}
  </Dialog>
}

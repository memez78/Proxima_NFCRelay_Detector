import { useEffect, useState } from "react"
import { Button, EmptyState, Icon, Modal, PageHeader, useApp } from "./ui"
import { CONSOLE_URL, getJson, postJson } from "./real"

// The signed-in user, as the server sends it. The server checks every role; the page only follows it.
export type User = { email: string; name: string; role: string; role_label: string; org: string }
export const isProviderRole = (role: string) => role === "provider_admin" || role === "provider_analyst"

// what each role may do (the server enforces the same rules)
const ROLE_RIGHTS: [string, string][] = [
  ["MSP administrator", "Everything: all merchants, the detection pages, live detection, users, organizations and alert email."],
  ["Security analyst", "All merchants, the detection pages and live detection. Investigates incidents. No users or settings."],
  ["Merchant administrator", "Its own organization only. Can add and remove its own organization's users."],
  ["Merchant viewer", "Its own organization only, read-only."],
]

export function LoginPage({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const signIn = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true); setError("")
    try { const answer = await postJson<{ user: User }>(`${CONSOLE_URL}/api/auth/login`, { email, password }); setPassword(""); onSignedIn(answer.user) }
    catch (problem) { setError((problem as Error).message) }
    finally { setBusy(false) }
  }
  const [showPassword, setShowPassword] = useState(false)
  return (
    <main className="login-page">
      <div className="login-rings" aria-hidden="true"><i /><i /><i /></div>
      <form className="login-card" onSubmit={signIn}>
        <div className="brand"><img className="brand-icon" src="/favicon.svg" alt="" /><img className="logo" src="/proxima-wordmark-dark.svg" alt="Proxima" /></div>
        <h1>Welcome back</h1>
        <label className="field"><span>Email</span>
          <span className="input-icon"><Icon name="mail" size={16} /><input type="email" autoComplete="username" required value={email} placeholder="name@company.com" onChange={(e) => setEmail(e.target.value)} /></span>
        </label>
        <label className="field"><span>Password</span>
          <span className="input-icon"><Icon name="lock" size={16} /><input type={showPassword ? "text" : "password"} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            <button type="button" className="text-btn show-password" aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? "Hide" : "Show"}</button></span>
        </label>
        {error && <p className="p-error" role="alert">{error}</p>}
        <button type="submit" className="button primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        <p className="fine">Accounts are created by an administrator. After 5 wrong tries, sign-in is locked for 15 minutes.</p>
      </form>
    </main>
  )
}

type Tab = "account" | "people" | "alerts" | "activity"
type Outbox = { time: string; to: string; subject: string; body: string; status: string }
type Event = { time: string; who: string; action: string; detail: string }
type SettingsData = { alerts: { enabled: boolean; to: string }; sender: string; sender_ready: boolean; outbox: Outbox[]; events: Event[]; private_folder: string }

export function SettingsPage({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const admin = user.role === "provider_admin"
  // Settings are grouped by who they are for: the person, the organization, and security
  const groups: { title: string; items: [Tab, string][] }[] = [
    { title: "Personal", items: [["account", "My account"]] },
    { title: "Organization", items: [["people", "People and organizations"], ...(admin ? [["alerts", "Alert email"]] as [Tab, string][] : [])] },
    ...(admin ? [{ title: "Security", items: [["activity", "Activity log"]] as [Tab, string][] }] : []),
  ]
  const [tab, setTab] = useState<Tab>("account")
  return (
    <>
      <PageHeader title="Settings" description="Your own account, your organization, and for administrators the security log." />
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {groups.map((g) => (
            <div key={g.title}>
              <h2>{g.title}</h2>
              {g.items.map(([id, label]) => <button key={id} type="button" aria-current={tab === id ? "page" : undefined} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{label}</button>)}
            </div>
          ))}
        </nav>
        <div className="settings-body">
          {tab === "account" && <AccountTab user={user} onSignOut={onSignOut} />}
          {tab === "alerts" && <AlertsTab />}
          {tab === "people" && <>{(admin || user.role === "customer_admin") && <UsersTab user={user} />}<OrgsTab user={user} /></>}
          {tab === "activity" && <SecurityTab />}
        </div>
      </div>
    </>
  )
}

function AccountTab({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const { toast } = useApp()
  const [current, setCurrent] = useState(""), [next, setNext] = useState(""), [again, setAgain] = useState("")
  const [error, setError] = useState("")
  const change = async (event: React.FormEvent) => {
    event.preventDefault(); setError("")
    if (next !== again) return setError("The two new passwords are not the same.")
    try { await postJson(`${CONSOLE_URL}/api/auth/password`, { current, new: next }); setCurrent(""); setNext(""); setAgain(""); toast("Password changed. Other signed-in copies of your account were signed out.") }
    catch (problem) { setError((problem as Error).message) }
  }
  return (
    <div className="grid-2 even">
      <section className="panel panel-pad">
        <h2>Signed in as</h2>
        <dl className="kv settings-kv">
          <div><dt>Name</dt><dd>{user.name}</dd></div>
          <div><dt>Email</dt><dd>{user.email}</dd></div>
          <div><dt>Role</dt><dd>{user.role_label}</dd></div>
          <div><dt>Organization</dt><dd>{user.org}</dd></div>
        </dl>
        <div className="btn-row"><Button icon="back" onClick={onSignOut}>Sign out</Button></div>
        <p className="fine">You are signed out automatically after 8 hours, or when the console is restarted.</p>
      </section>
      <form className="panel panel-pad settings-form" onSubmit={change}>
        <h2>Change password</h2>
        <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <label className="field"><span>New password (at least 12 characters)</span><input type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} /></label>
        <label className="field"><span>New password again</span><input type="password" autoComplete="new-password" required minLength={12} value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        {error && <p className="p-error" role="alert">{error}</p>}
        <button type="submit" className="button primary">Change password</button>
      </form>
    </div>
  )
}

function AlertsTab() {
  const { toast } = useApp()
  const [data, setData] = useState<SettingsData | null>(null)
  const [enabled, setEnabled] = useState(false), [to, setTo] = useState("")
  const [error, setError] = useState(""), [busy, setBusy] = useState(false)
  const load = () => getJson<SettingsData>(`${CONSOLE_URL}/api/settings`).then((d) => { setData(d); setEnabled(d.alerts.enabled); setTo(d.alerts.to) }).catch((e: Error) => setError(e.message))
  useEffect(() => { void load() }, [])
  const save = async () => { setError(""); try { await postJson(`${CONSOLE_URL}/api/settings`, { enabled, to }); toast("Alert email settings saved"); void load() } catch (problem) { setError((problem as Error).message) } }
  const test = async () => { setBusy(true); setError(""); try { const r = await postJson<{ status: string }>(`${CONSOLE_URL}/api/alerts/test`, {}); toast(`Test email ${r.status}`) } catch (problem) { setError((problem as Error).message) } finally { setBusy(false); void load() } }
  if (!data) return error ? <section className="panel"><EmptyState icon="warning" title="Settings could not be read" text={error} /></section> : <p className="fine">Reading the settings…</p>
  // what is saved now, so the page never shows a ticked box that was not saved
  const live = data.alerts.enabled && data.sender_ready
  const changed = enabled !== data.alerts.enabled || to.trim() !== data.alerts.to
  return (
    <>
      <p className={`status-line ${live ? "green" : "amber"}`} role="status"><i aria-hidden="true" />{live ? `Alert emails are on: sent to ${data.alerts.to}` : data.alerts.enabled ? "Alert emails are on, but the Gmail account is missing on this laptop" : "Alert emails are off"}</p>
      <div className="grid-2 even">
        <section className="panel panel-pad settings-form">
          <h2>Alert email</h2>
          <p className="body">For each Suspected relay or Verify PIN, the console emails your team. A failed email never delays or changes a verdict.</p>
          <label className="rp-check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />Send alert emails</label>
          <label className="field"><span>Send alerts to (up to 5 addresses, separated by commas)</span><input type="text" inputMode="email" value={to} placeholder="analyst@example.com, team@example.com" onChange={(e) => setTo(e.target.value)} /></label>
          <p className={`fine ${data.sender_ready ? "" : "warn-text"}`}>{data.sender_ready ? `Sent from ${data.sender} through Gmail.` : "The sending Gmail account is not set on this laptop yet, so alerts cannot be turned on."}</p>
          {changed && <p className="fine warn-text">You have changes that are not saved yet.</p>}
          {error && <p className="p-error" role="alert">{error}</p>}
          <div className="btn-row"><Button primary onClick={save}>Save</Button><Button icon="mail" disabled={busy || !data.sender_ready || !data.alerts.to} reason={!data.sender_ready ? "Set the Gmail account on the laptop first." : "Save a recipient first."} onClick={test}>{busy ? "Sending…" : "Send test email"}</Button></div>
        </section>
        <section className="panel panel-pad">
          <h2>What each email contains</h2>
          <pre className="dg-pre">{"Subject: [Proxima] POS-001 (Sample Retail Co. / Main Store): Suspected relay · INC-1043 · 18 Oct 2026, 14:32\n\nTerminal: POS-001\nMerchant: Sample Retail Co.\nSite: Main Store\nVerdict: Suspected relay\nIncident: INC-1043\nTime: 18 Oct 2026, 14:32\nAdvice: ask for the card to be inserted (chip and PIN)\nA signal, not proof. Proxima did not stop or approve the payment.\n\nOpen the Proxima console for the details.\nThis email contains no card number, card name, amount or payment reference."}</pre>
          <p className="fine">The email leaves this laptop through Gmail, so it is kept to these lines.</p>
        </section>
      </div>
      <section className="panel table-panel">
        <div className="panel-head"><div><h2>Outbox</h2><p>The last emails, sent or not, with the reason.</p></div></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Time</th><th>To</th><th>Subject</th><th>Result</th></tr></thead>
          <tbody>{data.outbox.length ? data.outbox.map((m, k) => <tr key={k}><td className="mono nowrap">{m.time}</td><td>{m.to || "—"}</td><td>{m.subject}</td><td className={m.status === "sent" ? "" : "warn-text"}>{m.status}</td></tr>)
            : <tr><td colSpan={4}><EmptyState icon="mail" title="No emails yet" text="Flagged taps and test emails appear here." /></td></tr>}</tbody>
        </table></div>
      </section>
    </>
  )
}

type UserRow = { email: string; name: string; role: string; role_label: string; org: string }
function UsersTab({ user }: { user: User }) {
  const { toast } = useApp()
  const admin = user.role === "provider_admin"
  const [rows, setRows] = useState<UserRow[]>([]), [roles, setRoles] = useState<Record<string, string>>({})
  const [orgs, setOrgs] = useState<{ name: string; kind: string }[]>([])
  const [form, setForm] = useState({ name: "", email: "", role: admin ? "provider_analyst" : "customer_viewer", org: admin ? "VirtuThinko" : user.org, password: "" })
  const [error, setError] = useState("")
  const [resetFor, setResetFor] = useState<UserRow | null>(null), [newPassword, setNewPassword] = useState("")
  const load = () => {
    getJson<{ users: UserRow[]; roles: Record<string, string> }>(`${CONSOLE_URL}/api/users`).then((d) => { setRows(d.users); setRoles(d.roles) }).catch((e: Error) => setError(e.message))
    getJson<{ orgs: { name: string; kind: string }[] }>(`${CONSOLE_URL}/api/orgs`).then((d) => setOrgs(d.orgs)).catch(() => undefined)
  }
  useEffect(() => { load() }, [])
  const roleChoices = Object.entries(roles).filter(([id]) => admin || id.startsWith("customer"))
  const orgChoices = orgs.filter((o) => (form.role.startsWith("provider") ? o.kind === "provider" : o.kind === "customer") && (admin || o.name === user.org))
  const add = async (event: React.FormEvent) => {
    event.preventDefault(); setError("")
    try { await postJson(`${CONSOLE_URL}/api/users`, form); toast(`${form.email} added`); setForm({ ...form, name: "", email: "", password: "" }); load() } catch (problem) { setError((problem as Error).message) }
  }
  const remove = async (row: UserRow) => { try { await postJson(`${CONSOLE_URL}/api/users/remove`, { email: row.email }); toast(`${row.email} removed`); load() } catch (problem) { toast((problem as Error).message) } }
  const setPassword = async () => { try { await postJson(`${CONSOLE_URL}/api/users/password`, { email: resetFor?.email, password: newPassword }); toast(`New password set for ${resetFor?.email}`); setResetFor(null); setNewPassword("") } catch (problem) { toast((problem as Error).message) } }
  return (
    <>
      <section className="panel table-panel">
        <div className="panel-head"><div><h2>Users</h2><p>{admin ? "Everyone who can sign in." : `Users of ${user.org}.`}</p></div></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Organization</th><th></th></tr></thead>
          <tbody>{rows.map((row) => (
            <tr key={row.email}><td><b className="strong">{row.name}</b>{row.email === user.email && <small>you</small>}</td><td>{row.email}</td><td>{row.role_label}</td><td>{row.org}</td>
              <td className="nowrap">{row.email !== user.email && <><button type="button" className="text-btn" onClick={() => setResetFor(row)}>New password</button><button type="button" className="text-btn danger-text" onClick={() => remove(row)}>Remove</button></>}</td></tr>
          ))}</tbody>
        </table></div>
      </section>
      <div className="grid-2 even">
        <form className="panel panel-pad settings-form" onSubmit={add}>
          <h2>Add a user</h2>
          <label className="field"><span>Name</span><input required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field"><span>Email</span><input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className="field"><span>Role</span><select value={form.role} onChange={(e) => { const role = e.target.value; setForm({ ...form, role, org: role.startsWith("provider") ? "VirtuThinko" : (admin ? orgs.find((o) => o.kind === "customer")?.name ?? "" : user.org) }) }}>{roleChoices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label className="field"><span>Organization</span><select value={form.org} onChange={(e) => setForm({ ...form, org: e.target.value })}>{orgChoices.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}</select></label>
          <label className="field"><span>First password (at least 12 characters; tell them in person and ask them to change it)</span><input type="password" autoComplete="new-password" required minLength={12} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          {error && <p className="p-error" role="alert">{error}</p>}
          <button type="submit" className="button primary">Add user</button>
        </form>
        <section className="panel panel-pad">
          <h2>What each role can do</h2>
          <dl className="kv settings-kv">{ROLE_RIGHTS.map(([role, rights]) => <div key={role}><dt>{role}</dt><dd>{rights}</dd></div>)}</dl>
          <p className="fine">These rules are checked by the console server on every request, not only hidden on the page.</p>
        </section>
      </div>
      {resetFor && <Modal title={`New password for ${resetFor.name}`} onClose={() => setResetFor(null)} actions={<><Button onClick={() => setResetFor(null)}>Cancel</Button><Button primary disabled={newPassword.length < 12} onClick={setPassword}>Set password</Button></>}>
        <label className="field"><span>New password (at least 12 characters). They are signed out everywhere.</span><input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} /></label>
      </Modal>}
    </>
  )
}

function OrgsTab({ user }: { user: User }) {
  const { toast } = useApp()
  const [orgs, setOrgs] = useState<{ name: string; kind: string; users: number }[]>([])
  const [name, setName] = useState(""), [error, setError] = useState("")
  const load = () => getJson<{ orgs: { name: string; kind: string; users: number }[] }>(`${CONSOLE_URL}/api/orgs`).then((d) => setOrgs(d.orgs)).catch((e: Error) => setError(e.message))
  useEffect(() => { void load() }, [])
  const add = async (event: React.FormEvent) => { event.preventDefault(); setError(""); try { await postJson(`${CONSOLE_URL}/api/orgs`, { name }); toast(`${name} added`); setName(""); void load() } catch (problem) { setError((problem as Error).message) } }
  return (
    <div className="grid-2 even">
      <section className="panel table-panel">
        <div className="panel-head"><div><h2>Organizations</h2><p>The MSP and its merchants.</p></div></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Name</th><th>Type</th><th>Users</th></tr></thead>
          <tbody>{orgs.map((o) => <tr key={o.name}><td><b className="strong">{o.name}</b></td><td>{o.kind === "provider" ? "MSP" : "Merchant"}</td><td className="mono">{o.users}</td></tr>)}</tbody>
        </table></div>
      </section>
      {user.role === "provider_admin" && <form className="panel panel-pad settings-form" onSubmit={add}>
        <h2>Add a merchant organization</h2>
        <label className="field"><span>Name</span><input required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {error && <p className="p-error" role="alert">{error}</p>}
        <button type="submit" className="button primary">Add organization</button>
        <p className="fine">A new merchant has no terminals until terminals can report to the console (designed, not built). You can already add its users.</p>
      </form>}
    </div>
  )
}

function SecurityTab() {
  const [events, setEvents] = useState<Event[] | null>(null), [folder, setFolder] = useState("")
  useEffect(() => { getJson<SettingsData>(`${CONSOLE_URL}/api/settings`).then((d) => { setEvents(d.events); setFolder(d.private_folder) }).catch(() => setEvents([])) }, [])
  return (
    <section className="panel table-panel">
      <div className="panel-head"><div><h2>Security log</h2><p>Sign-ins, failed sign-ins and every change to users, organizations and settings. Newest first.</p></div></div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Time</th><th>Who</th><th>What</th><th>Detail</th></tr></thead>
        <tbody>{events?.length ? events.map((e, k) => <tr key={k}><td className="mono nowrap">{e.time}</td><td>{e.who}</td><td>{e.action}</td><td>{e.detail}</td></tr>)
          : <tr><td colSpan={4}><EmptyState icon="audit" title="Nothing yet" text="Sign-ins and changes appear here." /></td></tr>}</tbody>
      </table></div>
      {folder && <p className="fine settings-foot">Accounts, settings and this log are stored on this laptop only, outside the project folder: {folder}</p>}
    </section>
  )
}

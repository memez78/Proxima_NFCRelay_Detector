import { useState } from "react"
import { Button, Callout, Drawer, EmptyState, Icon, Modal, PageHeader, useApp } from "../ui"
import type { IconName } from "../ui"
import { SampleTag, TabBar } from "./common"
import { memberSamples, merchantNames, merchantRoles, mspName, mspRoles, roleMatrix, roleNames } from "./samples"
import type { MemberSample, MemberStatus } from "./samples"

const TABS = [
  { id: "msp", label: "MSP team" },
  { id: "merchants", label: "Merchants" },
  { id: "roles", label: "Roles" },
]

// Every status has an icon and a word, so colour is never the only signal.
const STATUS_ICON: Record<MemberStatus, IconName> = { Active: "check", Invited: "mail", Suspended: "lock" }
const STATUS_CLASS: Record<MemberStatus, string> = { Active: "ok", Invited: "setup", Suspended: "off" }

function MemberStatusTag({ value }: { value: MemberStatus }) {
  return <span className={`int-status ${STATUS_CLASS[value]}`}><Icon name={STATUS_ICON[value]} size={14} />{value}</span>
}

function rolesForOrg(org: string) {
  return org === mspName ? mspRoles : merchantRoles
}

// Invitations expire after 7 days. Same convention as GitHub organisation invitations.
function dateInSevenDays() {
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000
  return new Date(Date.now() + sevenDaysMs).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
}

function InviteModal({ startOrg, onSend, onClose }: { startOrg: string; onSend: (name: string, email: string, org: string, role: string) => void; onClose: () => void }) {
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [org, setOrg] = useState(startOrg)
  const [role, setRole] = useState(rolesForOrg(startOrg)[0])
  const [error, setError] = useState("")

  // The role list depends on the organisation, so reset the role when the organisation changes.
  function changeOrg(newOrg: string) {
    setOrg(newOrg)
    setRole(rolesForOrg(newOrg)[0])
  }

  function send() {
    if (name.trim() === "" || !email.includes("@")) {
      setError("Enter a name and an email address.")
      return
    }
    onSend(name.trim(), email.trim(), org, role)
  }

  return (
    <Modal title="Invite member" onClose={onClose} actions={<><Button onClick={onClose}>Cancel</Button><Button primary icon="mail" onClick={send}>Send invitation</Button></>}>
      <div className="future-form">
        <label className="field"><span>Name</span><input value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="field"><span>Email</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label className="field"><span>Organization</span>
          <select value={org} onChange={(event) => changeOrg(event.target.value)}>
            {[mspName, ...merchantNames].map((orgName) => <option key={orgName}>{orgName}</option>)}
          </select>
        </label>
        <label className="field"><span>Role</span>
          <select value={role} onChange={(event) => setRole(event.target.value)}>
            {rolesForOrg(org).map((roleName) => <option key={roleName}>{roleName}</option>)}
          </select>
        </label>
        {error && <p className="fine" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

interface MemberDrawerProps {
  member: MemberSample
  isLastAdmin: boolean
  onChangeRole: (role: string) => void
  onResend: () => void
  onCancelInvite: () => void
  onToggleSuspend: () => void
  onRemove: () => void
  onClose: () => void
}

function MemberDrawer({ member, isLastAdmin, onChangeRole, onResend, onCancelInvite, onToggleSuspend, onRemove, onClose }: MemberDrawerProps) {
  const [roleDraft, setRoleDraft] = useState(member.role)
  const lastAdminReason = "Cannot change the last MSP administrator. Add another one first."

  return (
    <Drawer eyebrow={<SampleTag />} title={member.name} onClose={onClose}>
      <div className="tab-body">
        <p><MemberStatusTag value={member.status} />{member.expires && <span className="fine"> Invitation expires {member.expires}</span>}</p>
        <dl className="detail-list">
          <div><dt>Email</dt><dd>{member.email}</dd></div>
          <div><dt>Organization</dt><dd>{member.org}</dd></div>
          <div><dt>Role</dt><dd>{member.role}</dd></div>
        </dl>

        <h3 className="sub-h">Change role</h3>
        <div className="btn-row">
          <label className="field"><span className="sr-only">New role</span>
            <select value={roleDraft} onChange={(event) => setRoleDraft(event.target.value)}>
              {rolesForOrg(member.org).map((roleName) => <option key={roleName}>{roleName}</option>)}
            </select>
          </label>
          <Button
            disabled={isLastAdmin || roleDraft === member.role}
            reason={isLastAdmin ? lastAdminReason : undefined}
            onClick={() => onChangeRole(roleDraft)}
          >Confirm role</Button>
        </div>

        <h3 className="sub-h">Actions</h3>
        <div className="btn-row">
          {member.status === "Invited" && <Button icon="mail" onClick={onResend}>Resend invitation</Button>}
          {member.status === "Invited" && <Button icon="close" onClick={onCancelInvite}>Cancel invitation</Button>}
          {member.status === "Active" && <Button icon="lock" disabled={isLastAdmin} reason={isLastAdmin ? lastAdminReason : undefined} onClick={onToggleSuspend}>Suspend</Button>}
          {member.status === "Suspended" && <Button icon="check" onClick={onToggleSuspend}>Reactivate</Button>}
          {member.status !== "Invited" && <Button danger icon="close" disabled={isLastAdmin} reason={isLastAdmin ? lastAdminReason : undefined} onClick={onRemove}>Remove</Button>}
        </div>
      </div>
    </Drawer>
  )
}

export function AccessPage() {
  const app = useApp()
  const [members, setMembers] = useState<MemberSample[]>(memberSamples)
  const [tab, setTab] = useState("msp")
  const [openId, setOpenId] = useState<number | null>(null)
  const [removeId, setRemoveId] = useState<number | null>(null)
  const [inviting, setInviting] = useState(false)

  const openMember = members.find((member) => member.id === openId) ?? null
  const removeMember = members.find((member) => member.id === removeId) ?? null
  const activeAdminCount = members.filter((member) => member.org === mspName && member.role === "MSP administrator" && member.status === "Active").length
  const isLastAdmin = (member: MemberSample) => member.org === mspName && member.role === "MSP administrator" && member.status === "Active" && activeAdminCount === 1

  const shownMembers = members.filter((member) => (tab === "msp" ? member.org === mspName : member.org !== mspName))

  // One small helper to change one member in state.
  function updateMember(id: number, changes: Partial<MemberSample>) {
    setMembers(members.map((member) => (member.id === id ? { ...member, ...changes } : member)))
  }

  function sendInvitation(name: string, email: string, org: string, role: string) {
    const newId = Math.max(...members.map((member) => member.id)) + 1
    setMembers([...members, { id: newId, name, email, org, role, status: "Invited", expires: dateInSevenDays() }])
    setInviting(false)
    app.toast("Prototype: no email was sent and no account was created")
  }

  function removeMemberById(id: number) {
    setMembers(members.filter((member) => member.id !== id))
    setOpenId(null)
    setRemoveId(null)
  }

  return (
    <div className="future-page">
      <PageHeader
        title="Users and access"
        description="Who can see and do what, for the MSP and for each merchant. Real accounts today are managed in Settings."
        actions={tab !== "roles" ? <Button primary icon="users" onClick={() => setInviting(true)}>Invite member</Button> : undefined}
      />

      <TabBar tabs={TABS} active={tab} onChange={setTab} label="Users and access sections" />

      <div className="tab-body" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab !== "roles" && <>
          <section className="panel">
            {shownMembers.length === 0
              ? <EmptyState icon="users" title="No members here" text="Use Invite member to add one." />
              : (
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Organization</th><th scope="col">Role</th><th scope="col">Status</th></tr></thead>
                    <tbody>
                      {shownMembers.map((member) => (
                        <tr key={member.id}>
                          <td><button type="button" className="int-name" onClick={() => setOpenId(member.id)}>{member.name}</button></td>
                          <td>{member.email}</td>
                          <td>{member.org}</td>
                          <td>{member.role}</td>
                          <td><MemberStatusTag value={member.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </section>
        </>}

        {tab === "roles" && (
          <section className="panel">
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th scope="col">Can the role...</th>{roleNames.map((name) => <th scope="col" key={name} className="matrix-cell">{name}</th>)}</tr></thead>
                <tbody>
                  {roleMatrix.map((row) => (
                    <tr key={row.action}>
                      <td>{row.action}</td>
                      {row.allowed.map((allowed, index) => <td key={roleNames[index]} className="matrix-cell">{allowed ? "Yes" : "No"}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      {inviting && <InviteModal startOrg={tab === "merchants" ? merchantNames[0] : mspName} onSend={sendInvitation} onClose={() => setInviting(false)} />}

      {openMember && (
        <MemberDrawer
          key={openMember.id}
          member={openMember}
          isLastAdmin={isLastAdmin(openMember)}
          onChangeRole={(role) => { updateMember(openMember.id, { role }); app.toast("Prototype: role changed in this page only") }}
          onResend={() => { updateMember(openMember.id, { expires: dateInSevenDays() }); app.toast("Prototype: no email was sent") }}
          onCancelInvite={() => { removeMemberById(openMember.id); app.toast("Invitation cancelled (sample)") }}
          onToggleSuspend={() => updateMember(openMember.id, { status: openMember.status === "Active" ? "Suspended" : "Active" })}
          onRemove={() => setRemoveId(openMember.id)}
          onClose={() => setOpenId(null)}
        />
      )}

      {removeMember && (
        <Modal title="Remove member" onClose={() => setRemoveId(null)} actions={<><Button onClick={() => setRemoveId(null)}>Keep member</Button><Button danger onClick={() => removeMemberById(removeMember.id)}>Remove</Button></>}>
          <p>Remove {removeMember.name} ({removeMember.org})? In this prototype the row only disappears from this page until you reload.</p>
        </Modal>
      )}
    </div>
  )
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Circle,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  Pencil,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  UserRoundCog,
  Users,
  X,
} from "lucide-react";
import type { FormEvent } from "react";
import type { PageSpec } from "@/lib/data";
import { ACCESS_FAMILIES, ACCESS_SECTION_KEYS } from "@/lib/access-modules";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import styles from "./add-user-view.module.css";

/**
 * Add User (admin sidebar).
 *
 * A colleague gets their own sign-in: name, email address and a password. The
 * account is stored with the password hashed, and a full-access administrator
 * is also attached to the admin-role registry with every permission switch on,
 * so the new sign-in opens admission, students, fees, finance, accounting,
 * reporting, LMS and settings — the same navigation the administrator sees.
 */

type Account = {
  staffId?: number | null;
  id: number;
  name: string;
  email: string;
  role: string;
  campusCount: number;
  campusScope?: string;
  restricted: boolean;
  modules: string[];
};

type Created = { id: number; name: string; email: string; role: string; campusScope: string; modules?: string[] };

type StaffOption = { id: number; employeeId: string; name: string; email: string; campus: string; hasAccount: boolean };
type Draft = { accountType: "staff" | "not_staff"; staffId: number | null; emailMode: "existing" | "new"; name: string; email: string; password: string; role: string; campusScope: string; modules: string[] };

const EMPTY: Draft = { accountType: "not_staff", staffId: null, emailMode: "existing", name: "", email: "", password: "", role: "admin", campusScope: "All Campuses", modules: [...ACCESS_SECTION_KEYS] };

const ACCESS_OPTIONS = [
  {
    value: "admin",
    label: "Full Access — Administrator",
    hint: "Opens the school platform. The modules below decide which parts this account sees.",
  },
  {
    value: "staff",
    label: "Staff — limited view",
    hint: "The staff portal: own classes, attendance, assignments and messages.",
  },
];

function randomPassword() {
  const words = ["School", "Class", "Board", "Result", "Uniform", "Library", "Teacher", "Campus"];
  const word = words[Math.floor(Math.random() * words.length)];
  const digits = String(Math.floor(1000 + Math.random() * 9000));
  return `${word}#${digits}`;
}

export default function AddUserView({ page }: { page: PageSpec }) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [staffOptions, setStaffOptions] = useState<StaffOption[]>([]);
  const selectedStaff = staffOptions.find(staff => staff.id === draft.staffId);
  const [campuses, setCampuses] = useState<string[]>([]);
  const [created, setCreated] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  // The account whose access is being re-edited, and the groups ticked for it.
  const [editing, setEditing] = useState<Account | null>(null);
  const [editingModules, setEditingModules] = useState<string[]>([]);
  const [savingAccess, setSavingAccess] = useState(false);
  // The account whose details are being updated.
  const [updating, setUpdating] = useState<Account | null>(null);
  const [accountDraft, setAccountDraft] = useState({ name: "", email: "", role: "admin", campusScope: "All Campuses" });
  const [savingAccount, setSavingAccount] = useState(false);
  // The account whose password is being set.
  const [passwordFor, setPasswordFor] = useState<Account | null>(null);
  const [passwordDraft, setPasswordDraft] = useState({ password: "", confirm: "" });
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((text: string) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast(text);
    toastTimer.current = window.setTimeout(() => setToast(""), 5000);
  }, []);

  const load = useCallback(async () => {
    try {
      const [usersResponse, campusesResponse] = await Promise.all([
        fetch("/api/users", { cache: "no-store" }),
        fetch("/api/campuses", { cache: "no-store" }),
      ]);
      if (usersResponse.ok) {
        const payload = (await usersResponse.json()) as { users?: Account[]; staffOptions?: StaffOption[] };
        setAccounts(payload.users ?? []);
        setStaffOptions(payload.staffOptions ?? []);
      }
      if (campusesResponse.ok) {
        const payload = (await campusesResponse.json()) as { campuses?: string[] };
        setCampuses(payload.campuses ?? []);
      }
    } catch {
      // The form still works without the reference lists.
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The initial request owns the account and campus lists.
    void load();
  }, [load]);

  // Escape closes the access editor and the account editor, and leaves the
  // new-account form as it was.
  useEffect(() => {
    if (!editing && !updating && !passwordFor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setEditing(null);
      setUpdating(null);
      setPasswordFor(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editing, updating, passwordFor]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; error?: string; user?: Created };
      if (!response.ok || !payload.user) throw new Error(payload.error || "The account could not be created.");
      setCreated(payload.user);
      setDraft(EMPTY);
      setShowPassword(false);
      notify(payload.message || "The account is ready.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The account could not be created.");
    } finally {
      setBusy(false);
    }
  };

  const accessHint = ACCESS_OPTIONS.find((option) => option.value === draft.role)?.hint ?? "";

  const toggleModule = (key: string, keys: string[], setKeys: (next: string[]) => void) => {
    setKeys(keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key]);
  };

  /**
   * The access list: one tick per sidebar section, grouped by family. Ticking
   * "Reporting Area" gives that section and nothing else.
   */
  const accessChecklist = (keys: string[], setKeys: (next: string[]) => void) => (
    <div className={styles.checklist}>
      {ACCESS_FAMILIES.map((family) => (
        <div className={styles.family} key={family.key}>
          <span className={styles.familyTitle} title={family.hint}>{family.label}</span>
          <ul className={styles.modules}>
            {family.menuLabels.map((label) => {
              const granted = keys.includes(label);
              return (
                <li key={label}>
                  <button
                    aria-pressed={granted}
                    className={granted ? styles.moduleOn : styles.moduleOff}
                    onClick={() => toggleModule(label, keys, setKeys)}
                    title={family.hint}
                    type="button"
                  >
                    {granted ? <CheckCircle2 size={15} /> : <Circle size={15} />}
                    <span><strong>{label}</strong></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );

  const startEdit = (account: Account) => {
    setEditing(account);
    // An account without stored grants still has everything: show it all
    // ticked so the administrator can narrow it down.
    setEditingModules(account.restricted ? account.modules : [...ACCESS_SECTION_KEYS]);
    setError("");
  };

  const startUpdate = (account: Account) => {
    setUpdating(account);
    setAccountDraft({
      name: account.name,
      email: account.email,
      role: account.role,
      campusScope: account.campusScope || "All Campuses",
    });
    setError("");
  };

  const startPassword = (account: Account) => {
    setPasswordFor(account);
    setPasswordDraft({ password: "", confirm: "" });
    setShowNewPassword(false);
    setError("");
  };

  const savePassword = async () => {
    if (!passwordFor) return;
    if (passwordDraft.password.length < 8) {
      setError("The password needs at least 8 characters.");
      return;
    }
    if (passwordDraft.password !== passwordDraft.confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setSavingPassword(true);
    setError("");
    try {
      const response = await fetch(`/api/users/${passwordFor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: passwordDraft.password }),
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "The password could not be changed.");
      notify(payload.message || "The password is changed.");
      setPasswordFor(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The password could not be changed.");
    } finally {
      setSavingPassword(false);
    }
  };

  const saveAccount = async () => {
    if (!updating) return;
    setSavingAccount(true);
    setError("");
    try {
      const response = await fetch(`/api/users/${updating.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accountDraft),
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "The account could not be updated.");
      notify(payload.message || "The account is updated.");
      setUpdating(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The account could not be updated.");
    } finally {
      setSavingAccount(false);
    }
  };

  const saveAccess = async () => {
    if (!editing) return;
    setSavingAccess(true);
    setError("");
    try {
      const response = await fetch(`/api/users/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modules: editingModules }),
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
      if (!response.ok) throw new Error(payload.error || "The access could not be saved.");
      notify(payload.message || "The access is saved.");
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The access could not be saved.");
    } finally {
      setSavingAccess(false);
    }
  };

  return (
    <div className={styles.page}>
      <header className={base.hero}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><UserPlus size={13} /> {page.module}</p>
          <h1>Add User</h1>
          <p className={base.lead}>
            Give a colleague their own login. A full-access account opens the whole school platform —
            admission, students, fees, finance, accounting, reporting and settings — and every
            permission switch in Admin Roles is switched on for it.
          </p>
          <div className={base.heroActions}>
            <button className={base.heroPrimary} disabled={busy} onClick={() => document.getElementById("add-user-form")?.scrollIntoView({ behavior: "smooth" })} type="button">
              <UserPlus size={15} /> {busy ? "Adding…" : "Add User"}
            </button>
            <button className={base.heroSecondary} disabled={busy} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div className={tabulation.orbit} />
          <div className={tabulation.paper}><i /><i /><i /></div>
          <div className={tabulation.artTile}><Users size={22} /></div>
        </div>
      </header>

      {toast ? (
        <div className={styles.toast} role="status">
          <CheckCircle2 size={15} /> {toast}
          <button aria-label="Dismiss" onClick={() => setToast("")} type="button"><X size={13} /></button>
        </div>
      ) : null}
      {error ? (
        <div className={styles.notice} role="alert">
          <span>{error}</span>
          <button aria-label="Dismiss" onClick={() => setError("")} type="button"><X size={13} /></button>
        </div>
      ) : null}

      {created ? (
        <section className={styles.created}>
          <ShieldCheck size={18} />
          <div>
            <strong>{created.name} is now a {created.role === "admin" ? "full-access administrator" : "staff member"}.</strong>
            <span>
              They sign in at the login screen with <b>{created.email}</b> and the password you set.
              {created.role === "admin"
                ? ` They will see ${created.modules?.length ?? ACCESS_SECTION_KEYS.length} of ${ACCESS_SECTION_KEYS.length} menu sections.`
                : " They will see the staff portal."}
            </span>
          </div>
          <button aria-label="Dismiss" onClick={() => setCreated(null)} type="button"><X size={13} /></button>
        </section>
      ) : null}

      <div className={styles.split}>
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>New account</h2>
                <p>Choose Staff to link an employee, or Not Staff to create a direct email login. Passwords are securely hashed.</p>
              </div>
            </div>
          </div>

          <form className={styles.form} id="add-user-form" onSubmit={submit}>
            <label>
              <span>Account type *</span>
              <select value={draft.accountType} disabled={busy} onChange={event => {
                const accountType = event.target.value as Draft["accountType"];
                setDraft(current => ({ ...current, accountType, staffId: null, emailMode: "existing", name: "", email: "" }));
                setError("");
              }}>
                <option value="not_staff">Not Staff — direct email login</option>
                <option value="staff">Staff — select an employee</option>
              </select>
            </label>
            {draft.accountType === "staff" && <>
              <label>
                <span>Select staff *</span>
                <select required disabled={busy} value={draft.staffId ?? ""} onChange={event => {
                  const staff = staffOptions.find(item => item.id === Number(event.target.value));
                  setDraft(current => ({ ...current, staffId: staff?.id ?? null, name: staff?.name ?? "", email: staff?.email ?? "", emailMode: staff?.email ? "existing" : "new" }));
                  setError("");
                }}>
                  <option value="">Select a staff member</option>
                  {staffOptions.map(staff => <option key={staff.id} value={staff.id} disabled={staff.hasAccount}>{staff.name} · {staff.employeeId} · {staff.campus}{staff.hasAccount ? " — login already exists" : ""}</option>)}
                </select>
                <small>Staff with an existing login are shown for reference. Edit their account in the list below.</small>
              </label>
              {selectedStaff && <label>
                <span>Staff login email *</span>
                <select disabled={busy} value={draft.emailMode} onChange={event => {
                  const emailMode = event.target.value as Draft["emailMode"];
                  setDraft(current => ({ ...current, emailMode, email: emailMode === "existing" ? selectedStaff.email : "" }));
                }}>
                  <option value="existing" disabled={!selectedStaff.email}>Existing Email{selectedStaff.email ? ` — ${selectedStaff.email}` : " — no email on staff record"}</option>
                  <option value="new">New Email</option>
                </select>
                <small>{draft.emailMode === "new" ? "The new email will be saved as this staff member’s profile email and login address." : "The staff member will sign in with the email already saved on their staff record."}</small>
              </label>}
            </>}
            <label>
              <span>Full name *</span>
              <input
                autoComplete="off"
                readOnly={draft.accountType === "staff"}
                maxLength={100}
                onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
                placeholder="e.g. Sana Khan"
                required
                value={draft.name}
              />
            </label>

            <label>
              <span>Email address *</span>
              <input
                autoComplete="off"
                readOnly={draft.accountType === "staff" && draft.emailMode === "existing"}
                maxLength={draft.accountType === "staff" ? 120 : 150}
                onChange={(event) => setDraft((current) => ({ ...current, email: event.target.value }))}
                placeholder="name@school.edu"
                required
                type="email"
                value={draft.email}
              />
            </label>

            <label>
              <span>Password * (min 8 characters)</span>
              <div className={styles.secret}>
                <input
                  autoComplete="new-password"
                  maxLength={120}
                  onChange={(event) => setDraft((current) => ({ ...current, password: event.target.value }))}
                  placeholder="Set a password"
                  required
                  type={showPassword ? "text" : "password"}
                  value={draft.password}
                />
                <button
                  aria-label={showPassword ? "Hide the password" : "Show the password"}
                  onClick={() => setShowPassword((value) => !value)}
                  type="button"
                >
                  {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </label>

            <div className={styles.hintRow}>
              <button
                className={styles.linkButton}
                onClick={() => {
                  setDraft((current) => ({ ...current, password: randomPassword() }));
                  setShowPassword(true);
                }}
                type="button"
              >
                <KeyRound size={13} /> Suggest a strong password
              </button>
            </div>

            <label>
              <span>Access level *</span>
              <select
                onChange={(event) => setDraft((current) => ({ ...current, role: event.target.value }))}
                value={draft.role}
              >
                {ACCESS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              <small className={styles.hint}>{accessHint}</small>
            </label>

            <label>
              <span>Campus</span>
              <select
                onChange={(event) => setDraft((current) => ({ ...current, campusScope: event.target.value }))}
                value={draft.campusScope}
              >
                <option value="All Campuses">All Campuses</option>
                {campuses.map((campus) => (
                  <option key={campus} value={campus}>{campus}</option>
                ))}
              </select>
            </label>

            <div className={styles.actions}>
              <button className={base.heroPrimary} disabled={busy} type="submit">
                <UserPlus size={15} /> {busy ? "Adding…" : "Add User"}
              </button>
              <button className={base.heroSecondary} onClick={() => setDraft(EMPTY)} type="button">
                Clear
              </button>
            </div>
          </form>
        </section>

        <aside className={styles.side}>
          <div className={styles.card}>
            <span className={styles.sideTitle}>
              <ShieldCheck size={14} />
              Who is getting access
            </span>
            <p className={styles.cardLead}>
              Tick the menu sections the new account may open. An unticked section stays out of the menu of
              that colleague and its pages send the account back to the dashboard.
            </p>
            {accessChecklist(draft.modules, (next) => setDraft((current) => ({ ...current, modules: next })))}
            <div className={styles.accessFoot}>
              <span>
                {draft.modules.length} of {ACCESS_SECTION_KEYS.length} menu sections ticked
              </span>
              <span className={styles.accessActions}>
                <button
                  className={styles.linkButton}
                  onClick={() => setDraft((current) => ({ ...current, modules: [...ACCESS_SECTION_KEYS] }))}
                  type="button"
                >
                  Tick all
                </button>
                <button
                  className={styles.linkButton}
                  onClick={() => setDraft((current) => ({ ...current, modules: [] }))}
                  type="button"
                >
                  Clear all
                </button>
              </span>
            </div>
            <p className={styles.note}>
              Every permission switch — View, Create, Edit, Approve, Publish, Export, Reverse and Delete —
              is switched on for this account in Admin Roles Management.
            </p>
          </div>

          <div className={styles.card}>
            <span className={styles.sideTitle}><Users size={14} /> Accounts ({accounts.length})</span>
            <p className={styles.cardLead}>
              Update the details of an account, or re-edit the modules it may open.
            </p>
            <ul className={styles.accounts}>
              {accounts.map((account) => (
                <li key={account.id}>
                  <div>
                    <strong>{account.name}</strong>
                    {account.staffId ? <small>Linked staff account</small> : null}
                    <small><Mail size={11} /> {account.email}</small>
                    <small className={styles.accessState}>
                      {account.restricted && account.modules.length < ACCESS_SECTION_KEYS.length
                        ? `${account.modules.length} of ${ACCESS_SECTION_KEYS.length} menu sections`
                        : "All sections"}
                    </small>
                  </div>
                  <span className={styles.rowActions}>
                    <span className={account.role === "admin" ? styles.adminTag : styles.staffTag}>
                      {account.role === "admin" ? "Full access" : "Staff"}
                    </span>
                    <span className={styles.rowButtons}>
                      <button className={styles.editButton} onClick={() => startUpdate(account)} type="button">
                        <UserRoundCog size={12} /> Update
                      </button>
                      <button className={styles.editButton} onClick={() => startPassword(account)} type="button">
                        <KeyRound size={12} /> Password
                      </button>
                      <button className={styles.editButton} onClick={() => startEdit(account)} type="button">
                        <Pencil size={12} /> Edit access
                      </button>
                    </span>
                  </span>
                </li>
              ))}
              {!accounts.length ? <li className={styles.empty}>No accounts loaded yet.</li> : null}
            </ul>
          </div>
        </aside>
      </div>

      {updating ? (
        <div
          className={styles.backdrop}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setUpdating(null);
          }}
        >
          <div aria-label={`Update ${updating.name}`} aria-modal="true" className={styles.modal} role="dialog">
            <div className={styles.modalHead}>
              <div>
                <h2>Update account</h2>
                <p>
                  <Mail size={11} /> {updating.email} — the account keeps its sign-in; only the details and
                  the access change.
                </p>
              </div>
              <button aria-label="Close" className={styles.modalClose} onClick={() => setUpdating(null)} type="button">
                <X size={16} />
              </button>
            </div>

            <div className={styles.accountForm}>
              <label>
                <span>Full name *</span>
                <input
                  maxLength={100}
                  onChange={(event) => setAccountDraft((current) => ({ ...current, name: event.target.value }))}
                  required
                  type="text"
                  value={accountDraft.name}
                />
              </label>
              <label>
                <span>Email address *</span>
                <input
                  maxLength={150}
                  onChange={(event) => setAccountDraft((current) => ({ ...current, email: event.target.value }))}
                  required
                  type="email"
                  value={accountDraft.email}
                />
              </label>
              <label>
                <span>Access level</span>
                <select
                  onChange={(event) => setAccountDraft((current) => ({ ...current, role: event.target.value }))}
                  value={accountDraft.role}
                >
                  {ACCESS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Campus</span>
                <select
                  onChange={(event) => setAccountDraft((current) => ({ ...current, campusScope: event.target.value }))}
                  value={accountDraft.campusScope}
                >
                  <option value="All Campuses">All Campuses</option>
                  {campuses.map((campus) => (
                    <option key={campus} value={campus}>{campus}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className={styles.accessFoot}>
              <span>The modules of this account are changed with “Edit access”.</span>
              <span className={styles.accessActions}>
                <button className={styles.linkButton} onClick={() => setUpdating(null)} type="button">Cancel</button>
                <button className={base.heroPrimary} disabled={savingAccount} onClick={() => void saveAccount()} type="button">
                  {savingAccount ? "Saving…" : "Save account"}
                </button>
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {passwordFor ? (
        <div
          className={styles.backdrop}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPasswordFor(null);
          }}
        >
          <div aria-label={`Password for ${passwordFor.name}`} aria-modal="true" className={styles.modal} role="dialog">
            <div className={styles.modalHead}>
              <div>
                <h2>Update password</h2>
                <p>
                  <Mail size={11} /> {passwordFor.email} — the new password is stored encrypted and can never be
                  read back. Share it with the colleague directly.
                </p>
              </div>
              <button aria-label="Close" className={styles.modalClose} onClick={() => setPasswordFor(null)} type="button">
                <X size={16} />
              </button>
            </div>

            <div className={styles.accountForm}>
              <label>
                <span>New password * (min 8 characters)</span>
                <div className={styles.secret}>
                  <input
                    autoComplete="new-password"
                    maxLength={120}
                    onChange={(event) => setPasswordDraft((current) => ({ ...current, password: event.target.value }))}
                    placeholder="Set a new password"
                    required
                    type={showNewPassword ? "text" : "password"}
                    value={passwordDraft.password}
                  />
                  <button
                    aria-label={showNewPassword ? "Hide the password" : "Show the password"}
                    onClick={() => setShowNewPassword((value) => !value)}
                    type="button"
                  >
                    {showNewPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </label>

              <label>
                <span>Repeat the new password *</span>
                <input
                  autoComplete="new-password"
                  maxLength={120}
                  onChange={(event) => setPasswordDraft((current) => ({ ...current, confirm: event.target.value }))}
                  placeholder="Repeat the new password"
                  required
                  type={showNewPassword ? "text" : "password"}
                  value={passwordDraft.confirm}
                />
              </label>

              <div className={styles.hintRow}>
                <button
                  className={styles.linkButton}
                  onClick={() => {
                    const password = randomPassword();
                    setPasswordDraft({ password, confirm: password });
                    setShowNewPassword(true);
                  }}
                  type="button"
                >
                  <KeyRound size={13} /> Suggest a strong password
                </button>
              </div>
            </div>

            <div className={styles.accessFoot}>
              <span>The account keeps its name, role and menu access.</span>
              <span className={styles.accessActions}>
                <button className={styles.linkButton} onClick={() => setPasswordFor(null)} type="button">Cancel</button>
                <button className={base.heroPrimary} disabled={savingPassword} onClick={() => void savePassword()} type="button">
                  {savingPassword ? "Saving…" : "Change password"}
                </button>
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {editing ? (
        <div
          className={styles.backdrop}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setEditing(null);
          }}
        >
          <div aria-label={`Access for ${editing.name}`} aria-modal="true" className={styles.modal} role="dialog">
            <div className={styles.modalHead}>
              <div>
                <h2>Access for {editing.name}</h2>
                <p>
                  <Mail size={11} /> {editing.email} — tick the modules this account may open. The account keeps
                  its sign-in; only the menu changes.
                </p>
              </div>
              <button aria-label="Close" className={styles.modalClose} onClick={() => setEditing(null)} type="button">
                <X size={16} />
              </button>
            </div>

            {accessChecklist(editingModules, setEditingModules)}

            <div className={styles.accessFoot}>
              <span>
                {editingModules.length} of {ACCESS_SECTION_KEYS.length} menu sections ticked
              </span>
              <span className={styles.accessActions}>
                <button className={styles.linkButton} onClick={() => setEditing(null)} type="button">Cancel</button>
                <button className={base.heroPrimary} disabled={savingAccess} onClick={() => void saveAccess()} type="button">
                  {savingAccess ? "Saving…" : "Save access"}
                </button>
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

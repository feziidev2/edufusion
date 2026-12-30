"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BadgeCheck,
  Check,
  ChevronRight,
  Download,
  Eye,
  KeyRound,
  Link2,
  Mail,
  Plus,
  RefreshCw,
  Search,
  ShieldOff,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  studentStyles,
} from "@/components/student-management-ui";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import {
  PERMISSION_MODULES,
  RELATIONSHIPS,
  type ChildPermissions,
  type ParentAccount,
  type ParentChild,
  type ParentLogEntry,
} from "@/lib/parent-accounts";

/* ------------------------------------------------------------------ types */

type Detail = ParentAccount & { log: ParentLogEntry[]; inviteToken: string };

type StudentOption = { admissionNo: string; name: string; grade: string; section: string };

type WizardChild = { admissionNo: string; permissions: ChildPermissions };

const EMPTY_PERMISSIONS: ChildPermissions = {
  canViewFees: true,
  canViewAttendance: true,
  canViewResults: false,
  canViewDocuments: false,
  note: "",
};

/** Statuses that can sign in. Anything else is shown as a distinct badge. */
const STATUS_TONE: Record<string, string> = {
  Active: "tone-green",
  Verified: "tone-blue",
  Pending: "tone-orange",
  Suspended: "tone-red",
  Inactive: "tone-grey",
};

const csvCell = (value: unknown) => {
  const raw = String(value ?? "");
  const safe = /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
};

function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ----------------------------------------------------------------- screen */

export default function ManageAccountsView({ page }: { page: PageSpec }) {
  const [accounts, setAccounts] = useState<ParentAccount[]>([]);
  const [students, setStudents] = useState<StudentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");

  // detail
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailBusy, setDetailBusy] = useState("");
  const [editingContact, setEditingContact] = useState(false);
  const [contact, setContact] = useState({ fullName: "", email: "", phone: "", cnic: "", occupation: "", address: "", relationship: "Father" });
  const [suspending, setSuspending] = useState(false);
  const [suspendReason, setSuspendReason] = useState("");
  const [unlinking, setUnlinking] = useState("");
  const [unlinkChild, setUnlinkChild] = useState<ParentChild | null>(null);
  const [noteChild, setNoteChild] = useState<ParentChild | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [inviteLink, setInviteLink] = useState("");
  const [linkingChild, setLinkingChild] = useState(false);
  const [childSearch, setChildSearch] = useState("");
  const [selectedChild, setSelectedChild] = useState("");

  // wizard
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [form, setForm] = useState({
    fullName: "", relationship: "Father", email: "", phone: "", cnic: "", occupation: "", address: "",
  });
  const [linkToFamily, setLinkToFamily] = useState(false);
  const [familyId, setFamilyId] = useState("");
  const [wizardChildren, setWizardChildren] = useState<WizardChild[]>([]);
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardError, setWizardError] = useState("");
  const [wizardChildSearch, setWizardChildSearch] = useState("");

  // preview
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);

  // Fetches without touching state, so the effect below can call it directly
  // without cascading a render on mount.
  // /api/students answers with a bare array; older revisions wrapped it in
  // { students }. Accept both so the child picker is never silently empty.
  const fetchAccounts = useCallback(async () => {
    const [list, pool] = await Promise.all([
      fetch("/api/parent-accounts").then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Parent accounts could not be loaded.");
        return data;
      }),
      fetch("/api/students").then((r) => (r.ok ? r.json() : [])),
    ]);
    const rows: Record<string, string>[] = Array.isArray(pool) ? pool : ((pool as { students?: unknown[] }).students ?? []);
    return {
      accounts: (list.accounts ?? []) as ParentAccount[],
      students: rows.map((s) => ({
        admissionNo: s.admissionNo ?? s.admission_no ?? s.id ?? "",
        name: s.name ?? s.fullName ?? s.full_name ?? "",
        grade: s.grade ?? s.className ?? "",
        section: s.section ?? "",
      })),
    };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const next = await fetchAccounts();
      setAccounts(next.accounts);
      setStudents(next.students);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Parent accounts could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [fetchAccounts]);

  useEffect(() => {
    let active = true;
    fetchAccounts()
      .then((next) => {
        if (!active) return;
        setAccounts(next.accounts);
        setStudents(next.students);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Parent accounts could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [fetchAccounts]);

  /* ---------------------------------------------------------- filtering */

  const families = useMemo(() => {
    const map = new Map<string, ParentAccount[]>();
    for (const account of accounts) {
      const key = account.familyId || "—";
      map.set(key, [...(map.get(key) ?? []), account]);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [accounts]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle && statusFilter === "All") return families;
    return families
      .map(([family, list]) => {
        const matched = list.filter((account) => {
          const haystack = [
            family,
            account.fullName,
            account.email,
            account.phone,
            account.status,
            ...account.children.map((child) => `${child.admissionNo} ${child.name} ${child.grade}`),
          ].join(" ").toLowerCase();
          const matchesStatus = statusFilter === "All"
            || (statusFilter === "Verified"
              ? account.identityVerified || account.status === "Verified"
              : account.status === statusFilter);
          return matchesStatus && haystack.includes(needle);
        });
        return [family, matched] as [string, ParentAccount[]];
      })
      .filter(([, list]) => list.length > 0);
  }, [families, search, statusFilter]);

  const availableChildren = useMemo(() => students.filter((student) =>
    !detail?.children.some((child) => child.admissionNo === student.admissionNo) &&
    `${student.name} ${student.admissionNo} ${student.grade}`.toLowerCase().includes(childSearch.toLowerCase().trim()),
  ), [students, detail, childSearch]);

  const metrics = useMemo(() => {
    const active = accounts.filter((a) => a.status === "Active").length;
    const linked = accounts.reduce((sum, a) => sum + a.children.length, 0);
    const unlinked = accounts.filter((a) => a.children.length === 0).length;
    const awaiting = accounts.filter((a) => a.status === "Pending" || a.status === "Verified").length;
    return { active, linked, unlinked, awaiting };
  }, [accounts]);

  /* ------------------------------------------------------------ actions */

  const openDetail = async (id: number) => {
    setDetailBusy("loading");
    setError("");
    setNoteChild(null);
    setUnlinkChild(null);
    try {
      const response = await fetch(`/api/parent-accounts/${id}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not open that guardian.");
      setDetail(data as Detail);
      setEditingContact(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open that guardian.");
    } finally {
      setDetailBusy("");
    }
  };

  const act = async (id: number, action: string, payload: Record<string, unknown> = {}) => {
    setDetailBusy(action);
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/parent-accounts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "That action could not be completed.");
      if (action === "send-invite" || action === "resend-invite") {
        // The token is shown, not emailed. Delivery is never claimed by code
        // that has not actually sent anything.
        const token = String(data.token ?? "");
        setInviteLink(`${window.location.origin}/parent-invite/${token}`);
        setMessage("Invite link issued. Share it with the guardian — no password has been created.");
      } else {
        setMessage(`${action.replace(/-/g, " ")} recorded.`);
      }
      await openDetail(id);
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "That action could not be completed.");
      return false;
    } finally {
      setDetailBusy("");
    }
  };

  const saveContact = async () => {
    if (!detail) return;
    setDetailBusy("update-contact");
    setError("");
    try {
      const response = await fetch(`/api/parent-accounts/${detail.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update-contact", ...contact }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Contact could not be saved.");
      setEditingContact(false);
      setMessage("Contact updated and logged.");
      await openDetail(detail.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Contact could not be saved.");
    } finally {
      setDetailBusy("");
    }
  };

  const togglePermission = async (child: ParentChild, key: keyof ChildPermissions) => {
    if (!detail) return;
    await act(detail.id, "set-permissions", {
      admissionNo: child.admissionNo,
      permissions: { ...child.permissions, [key]: !child.permissions[key] },
    });
  };

  const savePermissionNote = async () => {
    if (!detail || !noteChild) return;
    const saved = await act(detail.id, "set-permissions", {
      admissionNo: noteChild.admissionNo,
      permissions: { ...noteChild.permissions, note: noteDraft.trim() },
    });
    if (saved) setNoteChild(null);
  };

  const doUnlink = async () => {
    if (!detail || !unlinkChild) return;
    setUnlinking(unlinkChild.admissionNo);
    const removed = await act(detail.id, "unlink-child", { admissionNo: unlinkChild.admissionNo });
    if (removed) setUnlinkChild(null);
    setUnlinking("");
  };

  const doSuspend = async () => {
    if (!detail) return;
    if (!suspendReason.trim()) { setError("A reason is required to suspend an account."); return; }
    if (await act(detail.id, "suspend", { reason: suspendReason })) {
      setSuspending(false);
      setSuspendReason("");
    }
  };

  const addChild = async () => {
    if (!detail || !selectedChild) return;
    if (await act(detail.id, "link-child", { admissionNo: selectedChild })) {
      setLinkingChild(false);
      setSelectedChild("");
      setChildSearch("");
    }
  };

  const openPreview = async (id: number) => {
    setPreviewBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/guardian-access?parentId=${id}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Preview could not be loaded.");
      setPreview(data as Record<string, unknown>);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview could not be loaded.");
    } finally {
      setPreviewBusy(false);
    }
  };

  /* ------------------------------------------------------------ wizard */

  const openWizard = (presetFamily?: string) => {
    setForm({ fullName: "", relationship: "Father", email: "", phone: "", cnic: "", occupation: "", address: "" });
    setWizardChildren([]);
    setWizardChildSearch("");
    setWizardError("");
    setWizardStep(0);
    setLinkToFamily(Boolean(presetFamily));
    setFamilyId(presetFamily ?? "");
    setWizardOpen(true);
  };

  const toggleWizardChild = (option: StudentOption) => {
    setWizardChildren((current) =>
      current.some((child) => child.admissionNo === option.admissionNo)
        ? current.filter((child) => child.admissionNo !== option.admissionNo)
        : [...current, { admissionNo: option.admissionNo, permissions: { ...EMPTY_PERMISSIONS } }],
    );
  };

  const toggleWizardPermission = (admissionNo: string, key: keyof ChildPermissions) => {
    setWizardChildren((current) =>
      current.map((child) =>
        child.admissionNo === admissionNo
          ? { ...child, permissions: { ...child.permissions, [key]: !child.permissions[key] } }
          : child,
      ),
    );
  };

  const submitWizard = async () => {
    setWizardBusy(true);
    setWizardError("");
    try {
      const permissions = Object.fromEntries(wizardChildren.map((child) => [child.admissionNo, child.permissions]));
      const response = await fetch("/api/parent-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          linkToFamily,
          familyId: linkToFamily ? familyId : "",
          children: wizardChildren.map((child) => child.admissionNo),
          permissions,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "The guardian could not be created.");
      setWizardOpen(false);
      setMessage(`Guardian created in family ${data.familyId}. Status is Pending — send the invite to activate.`);
      await load();
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : "The guardian could not be created.");
    } finally {
      setWizardBusy(false);
    }
  };

  const exportCsv = () => {
    const header = ["Family ID", "Guardian", "Relation", "Mobile", "Email", "Login Status", "Identity Verified", "Children", "Last Login"];
    const lines = visible.flatMap(([, list]) => list).map((account) =>
      [
        account.familyId, account.fullName, account.relationship, account.phone, account.email,
        account.status, account.identityVerified ? "Yes" : "No",
        account.children.map((child) => `${child.name} (${child.grade})`).join(" | "),
        account.lastLoginAt || "Never",
      ].map(csvCell).join(","),
    );
    downloadFile("parent-accounts.csv", [header.map(csvCell).join(","), ...lines].join("\r\n"));
  };

  /* ------------------------------------------------------------- render */

  const canAdvance = form.fullName.trim() && RELATIONSHIPS.includes(form.relationship) && form.phone.trim() && /\S+@\S+\.\S+/.test(form.email.trim()) && (!linkToFamily || familyId);

  return (
    <section className={`${staffStyles.page} ma-page`}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} onClick={() => openWizard()} type="button"><UserPlus size={15} />New Guardian</button>
          <button className={staffStyles.btn} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={15} />Refresh</button>
          <button
            className={staffStyles.heroLink}
            disabled={!visible.length}
            onClick={exportCsv}
            style={{ border: 0, cursor: !visible.length ? "not-allowed" : "pointer", opacity: !visible.length ? 0.55 : 1 }}
            type="button"
          >
            <Download size={15} />Export CSV
          </button>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<Users size={17} />}
        tag={`${families.length} Families`}
        title="Parent portal access overview"
      >
        {accounts.length
          ? `${accounts.length} guardian accounts across ${families.length} families · ${metrics.active} active logins · ${metrics.linked} linked children.`
          : "No guardian accounts created yet. Search first so existing families are reused."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Guardian Accounts", value: accounts.length, icon: <Users size={18} /> },
        { label: "Active Logins", value: metrics.active, icon: <KeyRound size={18} /> },
        { label: "Children Linked", value: metrics.linked, icon: <Link2 size={18} /> },
        { label: "Awaiting Invite", value: metrics.awaiting, icon: <BadgeCheck size={18} /> },
      ]} />

      <StaffRail active={visible.length ? 1 : 0} steps={["Find family", "Accounts", "Manage access"]} />

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}
      {inviteLink ? (
        <div className="form-message saved">
          Invite link: <code className="inline-code">{inviteLink}</code>
          <button className="btn secondary" onClick={() => void navigator.clipboard?.writeText(inviteLink)} type="button">Copy</button>
        </div>
      ) : null}

      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{visible.length} / {families.length} Families</span>}
        step="01"
        subtitle="Search before creating an account so an existing family is found first. Each guardian has their own login and child access."
        title="Find an existing family"
      >
        <div className="ma-search-layout">
          <label className="ma-search-field">
            <span>Family ID, guardian name, mobile, email or child</span>
            <input onChange={(event) => setSearch(event.target.value)} placeholder="e.g. FAM-2026-0001, 0332…, faizan@gmail.com" value={search} />
          </label>
          <div className="ma-search-tip"><Users size={18} /><span>Search by family ID, guardian name, mobile, email or a linked child name.</span></div>
        </div>
        <div className="ma-status-filters" aria-label="Filter by account status or identity verification">{["All", "Active", "Pending", "Verified", "Suspended", "Inactive"].map((status) => <button aria-pressed={statusFilter === status} className={statusFilter === status ? "active" : ""} key={status} onClick={() => setStatusFilter(status)} title={status === "Verified" ? "Identity verified, including active accounts" : undefined} type="button">{status}</button>)}</div>
      </StaffPanel>

      <StaffPanel
        controls={<>
          <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{visible.length} Families</span>
          <span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{accounts.length} Guardians</span>
        </>}
        step="02"
        subtitle="Grouped by family. Open an account to manage access and invitations."
        title="Guardian accounts"
      >
        <div className="ma-family-list">
          {visible.map(([family, list]) => <section className="ma-family-group" key={family}>
            <div className="ma-family-heading"><div><span className="ma-family-icon"><Users size={18} /></span><div><strong>{family}</strong><small>{list.length} guardian{list.length === 1 ? "" : "s"} · Child links: {Array.from(new Set(list.flatMap((account) => account.children.map((child) => child.admissionNo)))).length}</small></div></div><button className="btn secondary" onClick={() => openWizard(family)} type="button"><UserPlus size={14} />Add guardian</button></div>
            <div className="ma-account-grid">{list.map((account) => <article className="ma-account-card" key={account.id}>
              <div className="ma-card-top"><span className="ma-avatar" aria-hidden="true">{account.fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("")}</span><div className="ma-card-identity"><h3>{account.fullName}<BadgeCheck aria-hidden="true" className={account.identityVerified ? "ma-verification-check verified" : "ma-verification-check unverified"} size={17} /></h3><span>{account.relationship} · {account.identityVerified ? "Identity verified" : "Identity unverified"}</span></div><span className={`status-pill ${STATUS_TONE[account.status] ?? "tone-grey"}`}>{account.status}</span></div>
              <div className="ma-card-contact"><span><Mail size={14} />{account.email}</span><span><span aria-hidden="true">☎</span>{account.phone}</span></div>
              <div className="ma-card-children"><small>Linked children</small><div>{account.children.length ? account.children.map((child) => <span className="ma-child-chip" key={child.admissionNo}>{child.name} <small>· {child.grade}</small></span>) : <span className="ma-no-children">No child linked</span>}</div></div>
              <div className="ma-card-foot"><span>Last login: {account.lastLoginAt || "Never"}</span><button className="btn secondary" disabled={detailBusy === "loading"} onClick={() => { setInviteLink(""); void openDetail(account.id); }} type="button">Manage account <ChevronRight size={15} /></button></div>
            </article>)}</div>
          </section>)}
          {!visible.length ? <div className="ma-empty-state"><Search size={25} /><strong>{loading ? "Loading accounts..." : "No guardians found"}</strong><span>Try another name, family ID, or status.</span><button className="btn secondary" onClick={() => { setSearch(""); setStatusFilter("All"); }} type="button">Clear filters</button></div> : null}
        </div>
      </StaffPanel>

      {/* ------------------------------------------------------- detail */}
      {detail ? (
        <div className="xml-modal-backdrop" onClick={() => setDetail(null)}>
          <div className="xml-modal form-modal wide" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Guardian ${detail.fullName}`}>
            <div className="xml-modal-head">
              <div>
                <h2>{detail.fullName}</h2>
                <p>{detail.familyId} · {detail.relationship} · <span className={`status-pill ${STATUS_TONE[detail.status] ?? "tone-grey"}`}>{detail.status}</span></p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setDetail(null)} type="button"><X size={18} /></button>
            </div>

            <div className="form-modal-body">
              {error ? <div className="form-message error">{error}</div> : null}
              <section className="student-form-section">
                <h3>Login Lifecycle</h3>
                <ol className="lifecycle">
                  {["Pending", "Verified", "Active"].map((step) => {
                    const order = { Pending: 0, Verified: 1, Active: 2 } as Record<string, number>;
                    const currentOrder = detail.status === "Inactive" ? 2 : (order[detail.status] ?? -1);
                    const stepOrder = order[step];
                    const done = stepOrder <= currentOrder;
                    return (
                      <li className={done ? "done" : ""} key={step}>
                        <span className="dot">{done ? <Check size={12} /> : null}</span>
                        {step}
                        {step === "Verified" ? <small>identity confirmed</small> : null}
                        {step === "Active" ? <small>own password set</small> : null}
                      </li>
                    );
                  })}
                </ol>
                <div className="btn-row">
                  {!detail.identityVerified ? (
                    <button className="btn secondary" disabled={!!detailBusy} onClick={() => void act(detail.id, "verify-identity")} type="button">
                      <BadgeCheck size={15} />Verify identity
                    </button>
                  ) : null}
                  {detail.status !== "Active" && detail.status !== "Suspended" ? <button className="btn primary" disabled={!!detailBusy} onClick={() => void act(detail.id, detail.invitedAt ? "resend-invite" : "send-invite")} type="button">
                    <Link2 size={15} />{detail.invitedAt ? "Renew invite link" : "Create invite link"}
                  </button> : null}
                  <button className="btn secondary" onClick={() => void openPreview(detail.id)} type="button">
                    <Eye size={15} />Guardian view
                  </button>
                  {detail.status === "Suspended" ? (
                    <button className="btn secondary" disabled={!!detailBusy} onClick={() => void act(detail.id, "reactivate")} type="button">Reactivate</button>
                  ) : (
                    <button className="btn danger" onClick={() => setSuspending(true)} type="button"><ShieldOff size={15} />Suspend</button>
                  )}
                </div>
                {inviteLink ? <div className="ma-invite-box"><strong>Invite link ready to share</strong><code>{inviteLink}</code><button className="btn secondary" onClick={() => void navigator.clipboard?.writeText(inviteLink)} type="button">Copy link</button></div> : null}
                {detail.status === "Suspended" ? (
                  <p className="form-hint">Suspended accounts are refused at sign-in. A session already in progress lasts until it expires.</p>
                ) : null}
              </section>

              <section className="student-form-section">
                <h3>Contact Details</h3>
                {editingContact ? (
                  <>
                    <div className="student-form">
                      <label><span>Account holder name</span><input onChange={(e) => setContact({ ...contact, fullName: e.target.value })} value={contact.fullName} /></label>
                      <label><span>Email (login)</span><input onChange={(e) => setContact({ ...contact, email: e.target.value })} value={contact.email} /></label>
                      <label><span>Mobile</span><input onChange={(e) => setContact({ ...contact, phone: e.target.value })} value={contact.phone} /></label>
                      <label><span>CNIC</span><input onChange={(e) => setContact({ ...contact, cnic: e.target.value })} value={contact.cnic} /></label>
                      <label><span>Occupation</span><input onChange={(e) => setContact({ ...contact, occupation: e.target.value })} value={contact.occupation} /></label>
                      <label><span>Address</span><input onChange={(e) => setContact({ ...contact, address: e.target.value })} value={contact.address} /></label>
                      <label><span>Relationship</span>
                        <select onChange={(e) => setContact({ ...contact, relationship: e.target.value })} value={contact.relationship}>
                          {RELATIONSHIPS.map((r) => <option key={r}>{r}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="btn-row">
                      <button className="btn primary" disabled={detailBusy === "update-contact"} onClick={() => void saveContact()} type="button">Save and log</button>
                      <button className="btn secondary" onClick={() => setEditingContact(false)} type="button">Cancel</button>
                    </div>
                  </>
                ) : (
                  <>
                    <dl className="detail-grid">
                      <div><dt>Email</dt><dd>{detail.email}</dd></div>
                      <div><dt>Mobile</dt><dd>{detail.phone}</dd></div>
                      <div><dt>CNIC</dt><dd>{detail.cnic || "—"}</dd></div>
                      <div><dt>Occupation</dt><dd>{detail.occupation || "—"}</dd></div>
                      <div><dt>Address</dt><dd>{detail.address || "—"}</dd></div>
                      <div><dt>Last login</dt><dd>{detail.lastLoginAt || "Never"}</dd></div>
                    </dl>
                    <button className="btn secondary" onClick={() => {
                      setContact({
                        fullName: detail.fullName, email: detail.email, phone: detail.phone,
                        cnic: detail.cnic, occupation: detail.occupation, address: detail.address,
                        relationship: detail.relationship,
                      });
                      setEditingContact(true);
                    }} type="button">Edit contact</button>
                  </>
                )}
              </section>

              <section className="student-form-section">
                <div className="ma-section-title"><h3>Linked Children &amp; Permissions</h3><button className="btn secondary" disabled={!!detailBusy} onClick={() => { setChildSearch(""); setSelectedChild(""); setLinkingChild(true); }} type="button"><Plus size={14} />Link child</button></div>
                <p className="form-hint">Permissions are per child. This guardian sees only the children linked here, and only the modules ticked.</p>
                {detail.children.length === 0 ? <p className="form-hint">No children linked yet.</p> : null}
                {detail.children.map((child) => (
                  <div className="perm-row" key={child.admissionNo}>
                    <div className="perm-child">
                      <strong>{child.name}</strong>
                      <small>{child.admissionNo} · {child.grade} {child.section} · {child.relation}</small>
                    </div>
                    <div className="perm-toggles">
                      {PERMISSION_MODULES.map((module) => (
                        <label className="checkbox-field" key={module.key}>
                          <input
                            checked={child.permissions[module.key]}
                            disabled={!!detailBusy}
                            onChange={() => void togglePermission(child, module.key)}
                            type="checkbox"
                          />
                          <span>{module.label}</span>
                        </label>
                      ))}
                      <button className="btn secondary" disabled={!!detailBusy} onClick={() => { setError(""); setNoteChild(child); setNoteDraft(child.permissions.note); }} type="button">Note</button>
                      <button className="btn danger" disabled={!!detailBusy || unlinking === child.admissionNo} onClick={() => { setError(""); setUnlinkChild(child); }} type="button">
                        <Trash2 size={14} />Unlink
                      </button>
                    </div>
                    {child.permissions.note ? <small className="perm-note">Note: {child.permissions.note}</small> : null}
                  </div>
                ))}
              </section>

              <section className="student-form-section">
                <h3>Account Log</h3>
                <div className="log-list">
                  {detail.log.length === 0 ? <p className="form-hint">No actions logged yet.</p> : null}
                  {detail.log.map((entry) => (
                    <div className="log-row" key={entry.id}>
                      <span className="log-when">{entry.createdAt}</span>
                      <span className="log-action">{entry.action}</span>
                      <span className="log-detail">
                        {entry.admissionNo ? <code className="inline-code">{entry.admissionNo}</code> : null}
                        {entry.detail}
                      </span>
                      <span className="log-actor">{entry.actor}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </div>
      ) : null}

      {noteChild && detail ? (
        <div className="xml-modal-backdrop" onClick={() => setNoteChild(null)}>
          <div className="xml-modal form-modal ma-note-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Access note for ${noteChild.name}`}>
            <div className="xml-modal-head"><div><h2>Access note</h2><p>{noteChild.name} · {noteChild.admissionNo}</p></div><button className="icon-btn" aria-label="Close" onClick={() => setNoteChild(null)} type="button"><X size={18} /></button></div>
            <div className="form-modal-body">
              {error ? <div className="form-message error">{error}</div> : null}
              <label className="ma-note-field"><span>Staff-only note</span><textarea autoFocus maxLength={255} onChange={(event) => setNoteDraft(event.target.value)} placeholder="Add context for this guardian's access" rows={5} value={noteDraft} /><small>{noteDraft.length}/255 characters</small></label>
            </div>
            <div className="form-modal-foot student-form-actions"><button className="btn secondary" onClick={() => setNoteChild(null)} type="button">Cancel</button><button className="btn primary" disabled={!!detailBusy} onClick={() => void savePermissionNote()} type="button">{detailBusy === "set-permissions" ? "Saving..." : "Save note"}</button></div>
          </div>
        </div>
      ) : null}

      {unlinkChild && detail ? (
        <div className="xml-modal-backdrop" onClick={() => setUnlinkChild(null)}>
          <div className="xml-modal form-modal ma-note-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Unlink ${unlinkChild.name}`}>
            <div className="xml-modal-head"><div><h2>Unlink child</h2><p>{unlinkChild.name} · {unlinkChild.admissionNo}</p></div><button className="icon-btn" aria-label="Close" onClick={() => setUnlinkChild(null)} type="button"><X size={18} /></button></div>
            <div className="form-modal-body">{error ? <div className="form-message error">{error}</div> : null}<p className="ma-unlink-message">Remove this guardian&apos;s access to {unlinkChild.name}? The student remains enrolled, and the change is recorded in the account log.</p></div>
            <div className="form-modal-foot student-form-actions"><button className="btn secondary" onClick={() => setUnlinkChild(null)} type="button">Keep linked</button><button className="btn danger" disabled={!!detailBusy || !!unlinking} onClick={() => void doUnlink()} type="button">{unlinking ? "Unlinking..." : "Unlink child"}</button></div>
          </div>
        </div>
      ) : null}

      {linkingChild && detail ? <div className="xml-modal-backdrop" onClick={() => setLinkingChild(false)}><div className="xml-modal form-modal ma-link-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Link child to guardian"><div className="xml-modal-head"><div><h2>Link a child</h2><p>Give {detail.fullName} access to one more student.</p></div><button className="icon-btn" aria-label="Close" onClick={() => setLinkingChild(false)} type="button"><X size={18} /></button></div><div className="form-modal-body">{error ? <div className="form-message error">{error}</div> : null}<label className="ma-link-search"><span>Find student</span><input autoFocus placeholder="Student name, admission number, class" value={childSearch} onChange={(event) => setChildSearch(event.target.value)} /></label><div className="ma-link-options">{availableChildren.map((student) => <label className="ma-link-option" key={student.admissionNo}><input checked={selectedChild === student.admissionNo} name="linkChild" onChange={() => setSelectedChild(student.admissionNo)} type="radio" /><span><strong>{student.name}</strong><small>{student.admissionNo} · {student.grade} {student.section}</small></span></label>)}{!availableChildren.length ? <p>No unlinked student matches your search.</p> : null}</div><p className="form-hint">New links start with Fees and Attendance access. You can change the permissions after linking.</p></div><div className="form-modal-foot student-form-actions"><button className="btn secondary" onClick={() => setLinkingChild(false)} type="button">Cancel</button><button className="btn primary" disabled={!selectedChild || !!detailBusy} onClick={() => void addChild()} type="button">{detailBusy === "link-child" ? "Linking..." : "Link child"}</button></div></div></div> : null}

      {/* ------------------------------------------------------ suspend */}
      {suspending && detail ? (
        <div className="xml-modal-backdrop" onClick={() => setSuspending(false)}>
          <div className="xml-modal form-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Suspend account">
            <div className="xml-modal-head">
              <div><h2>Suspend {detail.fullName}</h2><p>The guardian will be refused at sign-in. The account and its history are kept.</p></div>
              <button aria-label="Close" className="icon-btn" onClick={() => setSuspending(false)} type="button"><X size={18} /></button>
            </div>
            <div className="form-modal-body">
              {error ? <div className="form-message error">{error}</div> : null}
              <label><span>Reason (required)</span><textarea onChange={(e) => setSuspendReason(e.target.value)} rows={3} value={suspendReason} /></label>
            </div>
            <div className="form-modal-foot student-form-actions">
              <button className="btn danger" onClick={() => void doSuspend()} type="button">Suspend account</button>
              <button className="btn secondary" onClick={() => setSuspending(false)} type="button">Cancel</button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ------------------------------------------------------ preview */}
      {preview ? (
        <div className="xml-modal-backdrop" onClick={() => setPreview(null)}>
          <div className="xml-modal form-modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Guardian view">
            <div className="xml-modal-head">
              <div><h2>What this guardian can see</h2><p>Filtered server-side by the same permission rows you set above.</p></div>
              <button aria-label="Close" className="icon-btn" onClick={() => setPreview(null)} type="button"><X size={18} /></button>
            </div>
            <div className="form-modal-body">
              <div className="records-table">
                <div className="records-row promotion-row records-row-head">
                  <span>Child</span><span>Class</span><span>Fees</span><span>Attendance</span><span>Results</span><span>Documents</span>
                </div>
                {((preview.children as Record<string, unknown>[]) ?? []).map((child) => {
                  const permissions = child.permissions as ChildPermissions;
                  return (
                    <div className="records-row promotion-row" key={String(child.admissionNo)}>
                      <span>{String(child.name)}<small>{String(child.admissionNo)}</small></span>
                      <span>{String(child.className)} {String(child.section)}</span>
                      {PERMISSION_MODULES.map((module) => (
                        <span key={module.key}>{permissions[module.key] ? "Visible" : "Hidden"}</span>
                      ))}
                    </div>
                  );
                })}
              </div>
              <p className="form-hint">
                {((preview.hiddenFromFees as string[]) ?? []).length
                  ? `${(preview.hiddenFromFees as string[]).length} child(ren) hidden from invoices by permission.`
                  : "Every linked child can see invoices."}{" "}
                {preview.resultsAvailable === false ? "Results are not published in this schema yet, so that tab shows nothing yet." : ""}
              </p>
            </div>
          </div>
        </div>
      ) : null}
      {previewBusy ? <div className="loading-overlay">Building guardian view…</div> : null}

      {/* ------------------------------------------------------- wizard */}
      {wizardOpen ? (
        <div className="xml-modal-backdrop" onClick={() => setWizardOpen(false)}>
          <div className="xml-modal form-modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Create guardian">
            <div className="xml-modal-head">
              <div>
                <h2>Create Guardian Account</h2>
                <p>Step {wizardStep + 1} of 3 — {["Identity & relationship", "Select children", "Review & save"][wizardStep]}</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setWizardOpen(false)} type="button"><X size={18} /></button>
            </div>

            <div className="form-modal-body">
              {wizardError ? <div className="form-message error">{wizardError}</div> : null}

              {wizardStep === 0 ? (
                <>
                  <section className="student-form-section">
                    <h3>Identity</h3>
                    <div className="student-form">
                      <label><span>Account holder name *</span><input onChange={(e) => setForm({ ...form, fullName: e.target.value })} value={form.fullName} /></label>
                      <label><span>Relationship *</span>
                        <select onChange={(e) => setForm({ ...form, relationship: e.target.value })} value={form.relationship}>
                          {RELATIONSHIPS.map((r) => <option key={r}>{r}</option>)}
                        </select>
                      </label>
                      <label><span>Mobile *</span><input onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="03xx…" type="tel" value={form.phone} /></label>
                      <label><span>Email * (used to sign in)</span><input onChange={(e) => setForm({ ...form, email: e.target.value })} type="email" value={form.email} /></label>
                      <label><span>CNIC</span><input onChange={(e) => setForm({ ...form, cnic: e.target.value })} value={form.cnic} /></label>
                      <label><span>Occupation</span><input onChange={(e) => setForm({ ...form, occupation: e.target.value })} value={form.occupation} /></label>
                      <label className="span-2"><span>Address</span><input onChange={(e) => setForm({ ...form, address: e.target.value })} value={form.address} /></label>
                    </div>
                  </section>
                  <section className="student-form-section">
                    <h3>Family</h3>
                    <label className="checkbox-field">
                      <input checked={linkToFamily} onChange={(e) => { setLinkToFamily(e.target.checked); if (!e.target.checked) setFamilyId(""); }} type="checkbox" />
                      <span>Add to an existing family (second guardian)</span>
                    </label>
                    {linkToFamily ? (
                      <>
                        <label><span>Family ID</span>
                          <select onChange={(e) => setFamilyId(e.target.value)} value={familyId}>
                            <option value="">Select a family…</option>
                            {families.map(([family]) => <option key={family} value={family}>{family}</option>)}
                          </select>
                        </label>
                        <p className="form-hint">The guardian gets their own login and their own children. No family password is shared between guardians.</p>
                      </>
                    ) : (
                      <p className="form-hint">A Family ID is generated automatically, e.g. FAM-2026-0004.</p>
                    )}
                  </section>
                </>
              ) : null}

              {wizardStep === 1 ? (
                <section className="student-form-section">
                  <h3>Select the children this guardian may access</h3>
                  <p className="form-hint">Only these children will appear in the guardian portal, and only for the modules you tick.</p>
                  <label className="ma-link-search"><span>Search students</span><input placeholder="Name, admission number, or class" value={wizardChildSearch} onChange={(event) => setWizardChildSearch(event.target.value)} /></label>
                  <div className="checkbox-list">
                    {students.length === 0 ? <p className="form-hint">No students on record yet.</p> : null}
                    {students.filter((option) => `${option.name} ${option.admissionNo} ${option.grade}`.toLowerCase().includes(wizardChildSearch.toLowerCase().trim())).map((option) => (
                      <label className="checkbox-field" key={option.admissionNo}>
                        <input
                          checked={wizardChildren.some((child) => child.admissionNo === option.admissionNo)}
                          onChange={() => toggleWizardChild(option)}
                          type="checkbox"
                        />
                        <span>{option.name} — {option.admissionNo} ({option.grade} {option.section})</span>
                      </label>
                    ))}
                    {students.length > 0 && !students.some((option) => `${option.name} ${option.admissionNo} ${option.grade}`.toLowerCase().includes(wizardChildSearch.toLowerCase().trim())) ? <p className="form-hint">No students match this search.</p> : null}
                  </div>
                </section>
              ) : null}

              {wizardStep === 2 ? (
                <>
                  <section className="student-form-section">
                    <h3>Child-wise permissions</h3>
                    {wizardChildren.length === 0 ? <p className="form-hint">No children selected — you can link them later.</p> : null}
                    {wizardChildren.map((child) => {
                      const option = students.find((s) => s.admissionNo === child.admissionNo);
                      return (
                        <div className="perm-row" key={child.admissionNo}>
                          <div className="perm-child"><strong>{option?.name}</strong><small>{child.admissionNo}</small></div>
                          <div className="perm-toggles">
                            {PERMISSION_MODULES.map((module) => (
                              <label className="checkbox-field" key={module.key}>
                                <input
                                  checked={child.permissions[module.key]}
                                  onChange={() => toggleWizardPermission(child.admissionNo, module.key)}
                                  type="checkbox"
                                />
                                <span>{module.label}</span>
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </section>
                  <section className="student-form-section">
                    <h3>Review</h3>
                    <dl className="detail-grid">
                      <div><dt>Name</dt><dd>{form.fullName || "—"}</dd></div>
                      <div><dt>Relationship</dt><dd>{form.relationship}</dd></div>
                      <div><dt>Mobile</dt><dd>{form.phone || "—"}</dd></div>
                      <div><dt>Email</dt><dd>{form.email || "—"}</dd></div>
                      <div><dt>Family</dt><dd>{linkToFamily ? familyId || "—" : "New family (auto)"}</dd></div>
                      <div><dt>Children</dt><dd>{wizardChildren.length}</dd></div>
                    </dl>
                    <p className="form-hint">The account starts at <strong>Pending</strong> with no password. Send an invite, the guardian verifies their contact and sets their own password, then the account becomes Active.</p>
                  </section>
                </>
              ) : null}
            </div>

            <div className="form-modal-foot student-form-actions">
              <button className="btn secondary" disabled={wizardStep === 0} onClick={() => setWizardStep(wizardStep - 1)} type="button">Back</button>
              {wizardStep < 2 ? (
                <button className="btn primary" disabled={wizardStep === 0 && !canAdvance} onClick={() => setWizardStep(wizardStep + 1)} type="button">
                  {wizardStep === 0 ? <><Plus size={15} />Next: children</> : "Next: review"}
                </button>
              ) : (
                <button className="btn primary" disabled={wizardBusy} onClick={() => void submitWizard()} type="button">
                  {wizardBusy ? "Saving…" : "Create account"}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

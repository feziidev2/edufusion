"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { ChevronDown, Download, Pencil, Plus, Trash2, User, Users, X } from "lucide-react";
import type { PageSpec } from "@/lib/data";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";

type ParentChild = {
  admissionNo: string;
  name: string;
  grade: string;
  section: string;
  status: string;
  relation: string;
  isPrimary: boolean;
  profilePhoto: string;
};

type ParentAccount = {
  id: number;
  fullName: string;
  email: string;
  phone: string;
  cnic: string;
  occupation: string;
  address: string;
  relationship: string;
  status: string;
  lastLoginAt: string;
  createdAt: string;
  children: ParentChild[];
};

type LinkableStudent = {
  id: string;
  name: string;
  grade: string;
  section: string;
  status: string;
  father: string;
};

type ParentDraft = {
  fullName: string;
  email: string;
  phone: string;
  cnic: string;
  occupation: string;
  address: string;
  relationship: string;
  status: string;
  admissionNos: string[];
};

const RELATIONSHIPS = ["Father", "Mother", "Guardian", "Other"];
const STATUSES = ["Active", "Inactive", "Pending"];

const emptyDraft: ParentDraft = {
  fullName: "",
  email: "",
  phone: "",
  cnic: "",
  occupation: "",
  address: "",
  relationship: "Father",
  status: "Active",
  admissionNos: [],
};

/** Wraps fetch so every caller surfaces the server's error message. */
async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as Promise<unknown>;
}

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Escapes quotes so a name containing a comma can't break the CSV columns. */
const csvCell = (value: string | number) => `"${String(value ?? "").replaceAll('"', '""')}"`;

const statusClass = (value: string) => {
  const clean = String(value).toLowerCase();
  if (clean.includes("active")) return "ok";
  if (clean.includes("pending")) return "warn";
  if (clean.includes("inactive")) return "bad";
  return "info";
};

export default function ParentAccountsView({ page }: { page: PageSpec }) {
  const [accounts, setAccounts] = useState<ParentAccount[]>([]);
  const [students, setStudents] = useState<LinkableStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [relationshipFilter, setRelationshipFilter] = useState("All");

  // Form state. `editing` null means "creating a new parent account".
  const [editing, setEditing] = useState<number | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<ParentDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [credentials, setCredentials] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [parentPayload, studentRows] = await Promise.all([api("/api/parent-accounts"), api("/api/students")]);
      const parentRows = Array.isArray(parentPayload)
        ? parentPayload
        : (parentPayload as { accounts?: ParentAccount[] })?.accounts ?? [];
      setAccounts(parentRows as ParentAccount[]);
      setStudents(Array.isArray(studentRows) ? (studentRows as LinkableStudent[]) : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Parent accounts could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial mount fetch. `loading` already starts true, so this only sets state
  // once the request settles, avoiding a synchronous setState in the effect.
  useEffect(() => {
    let active = true;
    Promise.all([api("/api/parent-accounts"), api("/api/students")])
      .then(([parentPayload, studentRows]) => {
        if (!active) return;
        const parentRows = Array.isArray(parentPayload)
          ? parentPayload
          : (parentPayload as { accounts?: ParentAccount[] })?.accounts ?? [];
        setAccounts(parentRows as ParentAccount[]);
        setStudents(Array.isArray(studentRows) ? (studentRows as LinkableStudent[]) : []);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Parent accounts could not be loaded.");
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const openCreate = () => {
    setEditing(null);
    setDraft(emptyDraft);
    setFormError("");
    setFormOpen(true);
  };

  const closeForm = useCallback(() => {
    if (saving) return;
    setFormOpen(false);
    setFormError("");
  }, [saving]);

  // Escape closes the add/edit form and the page behind it cannot scroll while it is open.
  useEffect(() => {
    if (!formOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeForm();
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
    };
    // `closeForm` already depends on `saving`, so Escape stays disabled mid-save.
  }, [formOpen, closeForm]);

  const openEdit = (account: ParentAccount) => {
    setEditing(account.id);
    setDraft({
      fullName: account.fullName,
      email: account.email,
      phone: account.phone,
      cnic: account.cnic,
      occupation: account.occupation,
      address: account.address,
      relationship: account.relationship,
      status: account.status,
      admissionNos: account.children.map((child) => child.admissionNo),
    });
    setFormError("");
    setFormOpen(true);
  };

  const update = (key: keyof ParentDraft, value: string | string[]) => setDraft((current) => ({ ...current, [key]: value }));

  const toggleStudent = (admissionNo: string) => setDraft((current) => ({
    ...current,
    admissionNos: current.admissionNos.includes(admissionNo)
      ? current.admissionNos.filter((item) => item !== admissionNo)
      : [...current.admissionNos, admissionNo],
  }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.fullName.trim()) {
      setFormError("Parent name is required.");
      return;
    }
    if (!draft.email.trim()) {
      setFormError("A login email is required so the guardian can sign in.");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      if (editing === null) {
        const result = await api("/api/parent-accounts", { method: "POST", body: JSON.stringify(draft) }) as { email: string; temporaryPassword: string };
        // Shown once so the admin can hand it over; the server never keeps it in plain text.
        setCredentials({ email: result.email, temporaryPassword: result.temporaryPassword });
        setMessage(`Parent account created for ${result.email}.`);
      } else {
        await api(`/api/parent-accounts/${editing}`, { method: "PATCH", body: JSON.stringify(draft) });
        setMessage(`${draft.fullName} updated successfully.`);
      }
      setFormOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "The parent account could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (account: ParentAccount) => {
    const next = account.status === "Active" ? "Inactive" : "Active";
    setMessage("");
    try {
      await api(`/api/parent-accounts/${account.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
      setMessage(`${account.fullName} is now ${next}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status could not be updated.");
    }
  };

  const remove = async (account: ParentAccount) => {
    setMessage("");
    try {
      await api(`/api/parent-accounts/${account.id}`, { method: "DELETE" });
      setMessage(`${account.fullName} deleted.`);
      setConfirmDelete(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The parent account could not be deleted.");
    }
  };

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return accounts.filter((account) => {
      const haystack = `${account.fullName} ${account.email} ${account.phone} ${account.children.map((child) => `${child.name} ${child.admissionNo}`).join(" ")}`.toLowerCase();
      const matchesSearch = !term || haystack.includes(term);
      const matchesStatus = statusFilter === "All" || account.status === statusFilter;
      const matchesRelationship = relationshipFilter === "All" || account.relationship === relationshipFilter;
      return matchesSearch && matchesStatus && matchesRelationship;
    });
  }, [accounts, search, statusFilter, relationshipFilter]);

  const linkedStudents = accounts.reduce((total, account) => total + account.children.length, 0);
  const unlinkedCount = accounts.filter((account) => !account.children.length).length;
  const activeCount = accounts.filter((account) => account.status === "Active").length;

  const exportCsv = () => {
    const header = ["Parent", "Email", "Phone", "CNIC", "Relationship", "Occupation", "Status", "Children", "Classes", "Created"];
    const rows = filtered.map((account) => [
      account.fullName,
      account.email,
      account.phone,
      account.cnic,
      account.relationship,
      account.occupation,
      account.status,
      account.children.map((child) => child.name).join("; "),
      [...new Set(account.children.map((child) => `${child.grade} - ${child.section}`))].join("; "),
      account.createdAt,
    ].map(csvCell).join(","));
    downloadFile("parent-accounts.csv", "text/csv", [header.join(","), ...rows].join("\n"));
  };

  return (
    <section className={`${staffStyles.page} promotion-page`}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} onClick={openCreate} type="button"><Plus size={15} />Add Parent</button>
          <button
            className={staffStyles.btn}
            disabled={loading || !filtered.length}
            onClick={exportCsv}
            type="button"
          >
            <Download size={15} />Export CSV
          </button>
          <Link className={staffStyles.heroLink} href="/students/all"><ChevronDown size={15} />Back to Students</Link>
        </>}
        eyebrow={page.title === "Page Not Found" ? "Parent Accounts" : page.module}
        lead={page.title === "Page Not Found" ? "Manage guardian login accounts and linked student profiles." : page.subtitle}
        title={page.title === "Page Not Found" ? "Parent Accounts" : page.title}
      />

      <StaffChannel
        icon={<Users size={17} />}
        tag={`${activeCount} Active`}
        tagOn={activeCount > 0}
        title="Parent accounts summary"
      >
        {accounts.length
          ? `${accounts.length} guardian accounts · ${linkedStudents} linked children · ${unlinkedCount} unlinked account${unlinkedCount === 1 ? "" : "s"}.`
          : "No parent accounts yet. Use Add Parent to create the first guardian login."}
      </StaffChannel>

      <StaffMetrics
        metrics={[
          { label: page.metrics[0]?.label ?? "Parent Accounts", value: accounts.length, icon: <Users size={18} /> },
          { label: page.metrics[1]?.label ?? "Active Accounts", value: activeCount, icon: <Users size={18} /> },
          { label: page.metrics[2]?.label ?? "Linked Students", value: linkedStudents, icon: <Users size={18} /> },
          { label: page.metrics[3]?.label ?? "Unlinked Accounts", value: unlinkedCount, icon: <Users size={18} /> },
        ]}
      />

      <StaffRail active={filtered.length ? 1 : 0} steps={["Search & filter", "Guardian accounts", "Link students"]} />

      <div className="promotion-workspace">
        <StaffPanel
          controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>Showing: {filtered.length}</span>}
          step="01"
          subtitle="Filter guardian accounts by name, email, child, status or relationship."
          title="Search & filter"
        >
          {error ? <div className="form-message error">{error}</div> : null}
          {message ? <div className="form-message saved">{message}</div> : null}
          {credentials ? (
            <div className="form-message saved">
              Temporary password for <strong>{credentials.email}</strong>: <code>{credentials.temporaryPassword}</code>. Share it once — it is not stored in plain text and will not be shown again.
              <button className="icon-btn" onClick={() => setCredentials(null)} type="button"><X size={14} /></button>
            </div>
          ) : null}
          <div className="records-filter-grid">
            <label><span>Search</span><input onChange={(event) => setSearch(event.target.value)} placeholder="Search by parent, email, child or admission no..." value={search} /></label>
            <label><span>Status</span><select onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}><option>All</option>{STATUSES.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label><span>Relationship</span><select onChange={(event) => setRelationshipFilter(event.target.value)} value={relationshipFilter}><option>All</option>{RELATIONSHIPS.map((value) => <option key={value}>{value}</option>)}</select></label>
          </div>
        </StaffPanel>

        <StaffPanel
          controls={<span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{filtered.length} Accounts</span>}
          step="02"
          subtitle="Each account signs in to the parent portal to view its own children only."
          title="Guardian Login Accounts"
        >
          <div className="records-table parent-accounts-table">
            <div className="records-row promotion-row records-row-head">
              <span>#</span><span>Parent / Guardian</span><span>Children</span><span>Relationship</span><span>Last Login</span><span>Status</span><span>Actions</span>
            </div>
            {loading ? (
              <div className="records-row promotion-row"><span>1</span><span>Loading parent accounts...</span><span /><span /><span /><span /><span /></div>
            ) : filtered.length ? (
              filtered.map((account, index) => (
                <div className="records-row promotion-row" key={account.id}>
                  <span>{index + 1}</span>
                  <span className="record-student">
                    <span className="student-avatar"><User size={18} /></span>
                    <span>
                      <strong>{account.fullName}</strong>
                      <small>{account.email}</small>
                    </span>
                  </span>
                  <span>{account.children.length ? `${account.children.length} linked` : "No children"}</span>
                  <span>{account.relationship}</span>
                  <span>{account.lastLoginAt || "Never"}</span>
                  <span><b className={`status ${statusClass(account.status)}`}>{account.status}</b></span>
                  <span className="record-actions">
                    <button aria-label={`Edit ${account.fullName}`} onClick={() => openEdit(account)} title="Edit" type="button"><Pencil size={15} /></button>
                    <button aria-label={`${account.status === "Active" ? "Deactivate" : "Activate"} ${account.fullName}`} onClick={() => toggleStatus(account)} title={account.status === "Active" ? "Deactivate" : "Activate"} type="button">
                      {account.status === "Active" ? "Inactive" : "Active"}
                    </button>
                    <button aria-label={`Delete ${account.fullName}`} onClick={() => setConfirmDelete(account.id)} title="Delete" type="button"><Trash2 size={15} /></button>
                  </span>
                </div>
              ))
            ) : (
              <div className="records-row promotion-row"><span>1</span><span>No parent accounts found. Use &quot;Add Parent&quot; to create the first guardian login.</span><span /><span /><span /><span /><span /></div>
            )}
          </div>
        </StaffPanel>
{formOpen ? (
          <div className="xml-modal-backdrop" onClick={closeForm}>
            <div className="xml-modal form-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={editing === null ? "Add Parent Account" : "Edit Parent Account"}>
            <div className="xml-modal-head">
              <div>
                <h2><User size={18} />{editing === null ? "Add Parent Account" : "Edit Parent Account"}</h2>
                <p>{editing === null ? "Create a guardian login and link their children." : `Editing ${draft.fullName}.`}</p>
              </div>
              <button aria-label="Close form" className="icon-btn" onClick={closeForm} type="button"><X size={18} /></button>
            </div>
            <form className="student-form form-modal-body" id="parent-account-form" onSubmit={submit}>
              {formError ? <div className="form-message error">{formError}</div> : null}
              <section className="student-form-section">
              <h3><User size={16} />Personal Details</h3>
              <div className="student-field-grid">
                <label><span>Parent Name<b>*</b></span><input onChange={(event) => update("fullName", event.target.value)} value={draft.fullName} placeholder="e.g. Rajesh Sharma" /></label>
                <label><span>Login Email<b>*</b></span><input onChange={(event) => update("email", event.target.value)} type="email" value={draft.email} placeholder="parent@example.com" /></label>
                <label><span>Mobile Number</span><input onChange={(event) => update("phone", event.target.value)} value={draft.phone} placeholder="+92 300 1234567" /></label>
                <label><span>CNIC / ID Number</span><input onChange={(event) => update("cnic", event.target.value)} value={draft.cnic} /></label>
                <label><span>Occupation</span><input onChange={(event) => update("occupation", event.target.value)} value={draft.occupation} /></label>
                <label><span>Relationship</span><select onChange={(event) => update("relationship", event.target.value)} value={draft.relationship}>{RELATIONSHIPS.map((value) => <option key={value}>{value}</option>)}</select></label>
                <label><span>Account Status</span><select onChange={(event) => update("status", event.target.value)} value={draft.status}>{STATUSES.map((value) => <option key={value}>{value}</option>)}</select></label>
                <label className="wide-field"><span>Residential Address</span><input onChange={(event) => update("address", event.target.value)} value={draft.address} /></label>
              </div>
              </section>

              <section className="student-form-section">
              <h3><Users size={16} />Link Students <em className="form-counter">{draft.admissionNos.length} selected</em></h3>
              <div className="parent-student-picker">
                {students.length ? students.map((student) => (
                  <label className="parent-student-option" key={student.id}>
                    <input
                      checked={draft.admissionNos.includes(student.id)}
                      onChange={() => toggleStudent(student.id)}
                      type="checkbox"
                    />
                    <span>
                      <strong>{student.name}</strong>
                      <small>{student.id} | {student.grade} - {student.section} | Guardian: {student.father || "—"}</small>
                    </span>
                  </label>
                )) : <p className="issued-note">No students available to link. Add students from Admissions first.</p>}
              </div>
              </section>

            </form>
            <div className="student-form-actions form-modal-foot">
              <button className="btn secondary" onClick={closeForm} type="button">Cancel</button>
              <button className="btn primary" disabled={saving} type="submit" form="parent-account-form">{saving ? "Saving..." : editing === null ? "Create Account" : "Save Changes"}</button>
            </div>
            </div>
          </div>
        ) : null}

        {confirmDelete !== null ? (
          <article className="advanced-search promotion-controls">
            <div className="advanced-search-head">
              <h2><Trash2 size={23} />Delete Parent Account</h2>
            </div>
            <p className="issued-note">
              This removes <strong>{accounts.find((item) => item.id === confirmDelete)?.fullName}</strong> and detaches all linked students. Student records themselves are kept. This cannot be undone.
            </p>
            <div className="student-form-actions">
              <button className="btn secondary" onClick={() => setConfirmDelete(null)} type="button">Cancel</button>
              <button
                className="btn primary"
                onClick={() => {
                  const target = accounts.find((item) => item.id === confirmDelete);
                  if (target) remove(target);
                }}
                type="button"
              >
                Delete Permanently
              </button>
            </div>
          </article>
        ) : null}
      </div>
    </section>
  );
}
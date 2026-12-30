"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  BadgeCheck,
  ChevronRight,
  Download,
  Filter,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
  XCircle,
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

type RequestRow = {
  id: number;
  admissionNo: string;
  childName: string;
  relationship: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  contactCnic: string;
  status: "Pending" | "Approved" | "Rejected";
  rejectionReason: string;
  approvedParentId: number | null;
  reviewedBy: string;
  reviewedAt: string;
  submittedAt: string;
  studentName: string;
  grade: string;
  section: string;
  campus: string;
  className: string;
  sectionName: string;
  existingGuardianName: string;
  existingGuardianEmail: string;
  existingGuardianStatus: string;
};

type Filters = {
  status: string;
  campus: string;
  admissionNo: string;
  email: string;
  from: string;
  to: string;
};

type ParentAccountRow = {
  id: number;
  familyId: string;
  fullName: string;
  email: string;
  phone: string;
  status: string;
  identityVerified: boolean;
  createdAt: string;
  children: { admissionNo: string; name: string; campus: string }[];
};

const emptyFilters: Filters = { status: "", campus: "", admissionNo: "", email: "", from: "", to: "" };
const filterLabels: Record<keyof Filters, string> = {
  status: "Status",
  campus: "Campus",
  admissionNo: "Admission No / Family ID",
  email: "Parent Email",
  from: "From",
  to: "To",
};

const STATUS_TONE: Record<string, string> = {
  Pending: "tone-orange",
  Approved: "tone-green",
  Rejected: "tone-red",
};

const csvCell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
function downloadFile(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

export default function AccountRequestsView({ page }: { page: PageSpec }) {
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [parentAccounts, setParentAccounts] = useState<ParentAccountRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [appliedFilters, setAppliedFilters] = useState<Filters>(emptyFilters);
  const [searchPerformed, setSearchPerformed] = useState(false);
  const [showParentAccounts, setShowParentAccounts] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [detail, setDetail] = useState<RequestRow | null>(null);
  const [reviewBusy, setReviewBusy] = useState<false | "approve" | "reject">(false);
  const [rejectReason, setRejectReason] = useState("");
  const [campuses, setCampuses] = useState<string[]>([]);
  const [existingGuardians, setExistingGuardians] = useState<{ id: number; name: string; email: string }[]>([]);
  const [linkToExisting, setLinkToExisting] = useState(false);
  const [selectedGuardian, setSelectedGuardian] = useState<number | null>(null);
  const [issuedLink, setIssuedLink] = useState("");
  const [needsVerification, setNeedsVerification] = useState<string>("");
  const [staffVerified, setStaffVerified] = useState(false);
  const [verificationNote, setVerificationNote] = useState("");

  // Fetches without touching state, so the effect below can call it directly
  // without cascading a render on mount.
  const fetchRequests = useCallback(async () => {
    const params = new URLSearchParams();
    Object.entries(appliedFilters).forEach(([key, value]) => { if (value) params.set(key, value); });
    const [reqRes, campusRes, guardianRes] = await Promise.all([
      fetch(`/api/parent-account-requests?${params}`).then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Requests could not be loaded.");
        return data;
      }),
      fetch("/api/campuses").then((r) => (r.ok ? r.json() : { campuses: [] })),
      fetch("/api/parent-accounts").then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Parent accounts could not be loaded.");
        return data;
      }),
    ]);
    const accounts = (guardianRes.accounts ?? []) as ParentAccountRow[];
    return {
      requests: (reqRes.requests ?? []) as RequestRow[],
      parentAccounts: accounts,
      totalCount: Number(reqRes.totalCount ?? 0),
      campuses: (campusRes.campuses ?? []) as string[],
      guardians: (accounts as unknown as Record<string, unknown>[])
        .filter((g) => g.status === "Active" || g.status === "Verified")
        .map((g) => ({ id: Number(g.id), name: String(g.fullName ?? ""), email: String(g.email ?? "") })),
    };
  }, [appliedFilters]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const next = await fetchRequests();
      setRequests(next.requests);
      setParentAccounts(next.parentAccounts);
      setTotalCount(next.totalCount);
      setCampuses(next.campuses);
      setExistingGuardians(next.guardians);
    } catch (err) {
      setRequests([]);
      setParentAccounts([]);
      setTotalCount(0);
      setError(err instanceof Error ? err.message : "Requests could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [fetchRequests]);

  useEffect(() => {
    let active = true;
    fetchRequests()
      .then((next) => {
        if (!active) return;
        setRequests(next.requests);
        setParentAccounts(next.parentAccounts);
        setTotalCount(next.totalCount);
        setCampuses(next.campuses);
        setExistingGuardians(next.guardians);
      })
      .catch((err: unknown) => {
        if (active) {
          setRequests([]);
          setParentAccounts([]);
          setTotalCount(0);
          setError(err instanceof Error ? err.message : "Requests could not be loaded.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [fetchRequests]);

  const visible = requests;
  const hasAppliedFilters = Object.values(appliedFilters).some(Boolean);
  const appliedFilterSummary = (Object.entries(appliedFilters) as [keyof Filters, string][])
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => `${filterLabels[key]}: ${value}`)
    .join(" · ");
  const filteredParentAccounts = parentAccounts.filter((account) => {
    const status = appliedFilters.status;
    if (status) {
      if (status === "Verified") {
        if (!account.identityVerified && account.status !== "Verified") return false;
      } else {
        const accountStatus = status === "Approved" ? "Active" : status === "Rejected" ? "Inactive" : status;
        if (account.status !== accountStatus) return false;
      }
    }
    if (appliedFilters.campus && !account.children.some((child) => child.campus === appliedFilters.campus)) return false;
    if (appliedFilters.admissionNo) {
      const number = appliedFilters.admissionNo.trim().toLowerCase();
      if (!account.familyId.toLowerCase().includes(number) && !account.children.some((child) => child.admissionNo.toLowerCase().includes(number))) return false;
    }
    if (appliedFilters.email && !account.email.toLowerCase().includes(appliedFilters.email.trim().toLowerCase())) return false;
    if (appliedFilters.from && account.createdAt < appliedFilters.from) return false;
    if (appliedFilters.to && account.createdAt > appliedFilters.to) return false;
    return true;
  });
  const shownCount = showParentAccounts ? filteredParentAccounts.length : visible.length;
  const shownTotal = showParentAccounts ? parentAccounts.length : totalCount;

  const pendingCount = requests.filter((r) => r.status === "Pending").length;
  const approvedToday = requests.filter((r) => r.status === "Approved" && r.reviewedAt?.startsWith(new Date().toISOString().slice(0, 10))).length;
  const rejectedToday = requests.filter((r) => r.status === "Rejected" && r.reviewedAt?.startsWith(new Date().toISOString().slice(0, 10))).length;

  const openDetail = (row: RequestRow) => {
    setDetail(row);
    setRejectReason("");
    setLinkToExisting(false);
    setSelectedGuardian(null);
    setNeedsVerification("");
    setStaffVerified(false);
    setVerificationNote("");
  };

  const doApprove = async () => {
    if (!detail) return;
    setReviewBusy("approve");
    setError("");
    setMessage("");
    try {
      const payload: Record<string, unknown> = {
        id: detail.id,
        action: "approve",
        staffVerified,
        verificationNote,
      };
      if (linkToExisting && selectedGuardian) payload.linkToExistingParentId = selectedGuardian;
      const response = await fetch("/api/parent-account-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        // The API refuses when the contact matches no guardian on file. Surface
        // that as a confirmation step rather than a dead end.
        if (response.status === 409 && data.needsVerification) {
          setNeedsVerification(String(data.error));
          return;
        }
        throw new Error(data.error || "Could not approve.");
      }
      // The server issues the invite and returns the link. Nothing is emailed
      // here, so the screen offers the link instead of claiming a send.
      if (data.inviteToken) {
        setIssuedLink(`${window.location.origin}/parent-invite/${data.inviteToken}`);
      }
      setMessage(`${data.proof} Invite ${String(data.inviteStatus ?? "issued").toLowerCase()}.`);
      setDetail(null);
      setNeedsVerification("");
      setStaffVerified(false);
      setVerificationNote("");
      window.dispatchEvent(new Event("account-requests-updated"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not approve.");
    } finally {
      setReviewBusy(false);
    }
  };

  const doReject = async () => {
    if (!detail) return;
    if (!rejectReason.trim()) { setError("A rejection reason is required."); return; }
    setReviewBusy("reject");
    setError("");
    try {
      const response = await fetch("/api/parent-account-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: detail.id, action: "reject", rejectionReason: rejectReason }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not reject.");
      setMessage("Request rejected with reason.");
      setDetail(null);
      window.dispatchEvent(new Event("account-requests-updated"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reject.");
    } finally {
      setReviewBusy(false);
    }
  };

  const exportCsv = () => {
    if (showParentAccounts) {
      const header = ["ID", "Family ID", "Parent", "Email", "Phone", "Linked Children", "Status", "Verification"];
      const lines = filteredParentAccounts.map((account) => [
        account.id, account.familyId, account.fullName, account.email, account.phone,
        account.children.map((child) => `${child.name} (${child.admissionNo})`).join(", "), account.status,
        account.identityVerified || account.status === "Verified" ? "Verified" : "Not verified",
      ].map(csvCell).join(","));
      downloadFile("parent-accounts.csv", [header.join(","), ...lines].join("\n"));
      return;
    }
    const header = [
      "ID", "Submitted", "Admission No", "Child Name", "Grade", "Section", "Campus",
      "Relationship", "Contact Name", "Contact Phone", "Contact Email", "Contact CNIC",
      "Status", "Reviewed By", "Reviewed At", "Rejection Reason", "Approved Parent ID",
    ];
    const lines = requests.map((r) => [
      r.id, r.submittedAt, r.admissionNo, r.childName, r.grade, r.section, r.campus,
      r.relationship, r.contactName, r.contactPhone, r.contactEmail, r.contactCnic,
      r.status, r.reviewedBy, r.reviewedAt, r.rejectionReason, r.approvedParentId ?? "",
    ].map(csvCell).join(","));
    downloadFile("account-requests.csv", [header.join(","), ...lines].join("\n"));
  };

  const setFilter = (key: keyof Filters, value: string) => setFilters((c) => ({ ...c, [key]: value }));

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={15} />Refresh</button>
          <button
            className={staffStyles.heroLink}
            disabled={loading || !(showParentAccounts ? filteredParentAccounts.length : requests.length)}
            onClick={exportCsv}
            style={{ border: 0, cursor: loading || !(showParentAccounts ? filteredParentAccounts.length : requests.length) ? "not-allowed" : "pointer", opacity: loading || !(showParentAccounts ? filteredParentAccounts.length : requests.length) ? 0.55 : 1 }}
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
        icon={<ShieldAlert size={17} />}
        tag={pendingCount ? `${pendingCount} Pending` : "All Clear"}
        tagOn={pendingCount === 0}
        title="Parent verification queue"
      >
        {pendingCount
          ? `${pendingCount} account request${pendingCount === 1 ? "" : "s"} awaiting staff verification before invite link issuance.`
          : "No parent account requests waiting for review right now."}
      </StaffChannel>

      <StaffMetrics metrics={[
        { label: "Pending Requests", value: pendingCount, icon: <ShieldAlert size={18} /> },
        { label: "Approved Today", value: approvedToday, icon: <BadgeCheck size={18} /> },
        { label: "Rejected Today", value: rejectedToday, icon: <XCircle size={18} /> },
        { label: "Showing", value: shownCount, icon: <Filter size={18} /> },
      ]} />

      <StaffRail active={searchPerformed ? 2 : 1} steps={["Filters", "Results", "Review"]} />

      {error ? <div className="form-message error">{error}</div> : null}
      {message ? <div className="form-message saved">{message}</div> : null}
      {issuedLink ? (
        <div className="form-message saved">
          Invite link: <code className="inline-code">{issuedLink}</code>
          <button
            className="btn secondary"
            onClick={() => void navigator.clipboard?.writeText(issuedLink)}
            type="button"
          >Copy</button>
        </div>
      ) : null}

      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{shownCount} / {shownTotal}</span>}
        step="01"
        subtitle="A student Admission No starts with EF; a Family ID starts with FAM. Use any one filter or combine them."
        title="Filters"
      >
        <form onSubmit={(event) => { event.preventDefault(); setSearchPerformed(true); setShowParentAccounts(true); setAppliedFilters({ ...filters }); }}>
        <div className="records-filter-grid">
          <label><span>Status</span>
            <select onChange={(e) => setFilter("status", e.target.value)} value={filters.status}>
              <option value="">All</option>
              <option value="Pending">Pending</option>
              <option value="Verified">Verified</option>
              <option value="Approved">Approved (Active)</option>
              <option value="Rejected">Rejected (Inactive)</option>
            </select>
          </label>
          <label><span>Campus</span>
            <select onChange={(e) => setFilter("campus", e.target.value)} value={filters.campus}>
              <option value="">All</option>
              {campuses.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label><span>Admission No / Family ID</span><input onChange={(e) => setFilter("admissionNo", e.target.value)} placeholder="EF-2026-0001 or FAM-2026-0001" value={filters.admissionNo} /></label>
          <label><span>Parent Email</span><input onChange={(e) => setFilter("email", e.target.value)} placeholder="parent@example.com" value={filters.email} /></label>
          <label><span>From</span><input onChange={(e) => setFilter("from", e.target.value)} type="date" value={filters.from} /></label>
          <label><span>To</span><input onChange={(e) => setFilter("to", e.target.value)} type="date" value={filters.to} /></label>
        </div>
        <p className="account-requests-filter-hint">A student Admission No starts with EF; a Family ID starts with FAM. Both work in the number search. Use any one filter or combine them.</p>
        <div className="account-requests-filter-actions">
          {hasAppliedFilters ? <button className="btn secondary" disabled={loading} onClick={() => { setFilters(emptyFilters); setAppliedFilters({ ...emptyFilters }); setSearchPerformed(true); setShowParentAccounts(true); }} type="button">Clear filters</button> : null}
          <button className="btn primary" disabled={loading} type="submit"><Search size={16} />Search</button>
        </div>
        </form>
        {searchPerformed && hasAppliedFilters ? <p className="account-requests-applied" role="status">Applied filter{Object.values(appliedFilters).filter(Boolean).length === 1 ? "" : "s"}: {appliedFilterSummary}</p> : null}
      </StaffPanel>

      <StaffPanel
        controls={<>
          <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{shownCount} {showParentAccounts ? "Accounts" : "Requests"}</span>
          {showParentAccounts ? <Link className={staffStyles.btn} href="/parent-accounts/manage-accounts">Manage Accounts</Link> : null}
        </>}
        step="02"
        subtitle={showParentAccounts ? "Matching parent accounts in the selected campus. Account status is shown as stored." : "Grouped by status: Pending first. Click a row to review."}
        title={showParentAccounts ? "Parent Accounts" : "Account Requests"}
      >
        <div className="records-table">
          {showParentAccounts ? (
            <>
              <div className="records-row promotion-row records-row-head account-requests-parent-row">
                <span>ID</span><span>Family ID</span><span>Parent</span><span>Contact</span><span>Linked Children</span><span>Status</span><span>Verification</span>
              </div>
              {filteredParentAccounts.map((account) => (
                <div className="records-row promotion-row account-requests-parent-row" key={account.id}>
                  <span>{account.id}</span>
                  <span>{account.familyId || "—"}</span>
                  <span><strong>{account.fullName}</strong></span>
                  <span className="cell-stacked"><span>{account.email || "—"}</span><small>{account.phone}</small></span>
                  <span className="account-requests-children">{account.children.length ? account.children.map((child) => <span key={child.admissionNo}><strong>{child.name}</strong><small>Admission No: {child.admissionNo}</small></span>) : "—"}</span>
                  <span><span className={`status-pill ${account.status === "Active" ? "tone-green" : "tone-grey"}`}>{account.status}</span></span>
                  <span><span className={`status-pill ${account.identityVerified || account.status === "Verified" ? "tone-green" : "tone-grey"}`}>{account.identityVerified || account.status === "Verified" ? "Verified" : "Not verified"}</span></span>
                </div>
              ))}
              {filteredParentAccounts.length === 0 ? <div className="records-row promotion-row"><span></span><span>{loading ? "Loading..." : "No parent accounts match these filters."}</span></div> : null}
            </>
          ) : (
            <>
          <div className="records-row promotion-row records-row-head">
            <span>ID</span><span>Submitted</span><span>Admission No</span><span>Child</span>
            <span>Contact</span><span>Campus</span><span>Status</span><span>Actions</span>
          </div>
          {visible.map((row) => (
            <div className="records-row promotion-row" key={row.id} onClick={() => openDetail(row)}>
              <span>{row.id}</span>
              <span><small>{row.submittedAt}</small></span>
              <span>{row.admissionNo}</span>
              <span className="cell-stacked">
                <strong>{row.childName}</strong>
                <small>{row.className} {row.sectionName}</small>
              </span>
              <span className="cell-stacked">
                <strong>{row.contactName}</strong>
                <small>{row.contactPhone} · {row.contactEmail}</small>
              </span>
              <span>{row.campus}</span>
              <span><span className={`status-pill ${STATUS_TONE[row.status] ?? "tone-grey"}`}>{row.status}</span></span>
              <span className="row-actions">
                <button className="icon-btn" onClick={(e) => { e.stopPropagation(); openDetail(row); }} title="Review" type="button"><ChevronRight size={16} /></button>
              </span>
            </div>
          ))}
          {visible.length === 0 ? (
            <div className="records-row promotion-row"><span></span><span>{loading ? "Loading..." : totalCount === 0 && hasAppliedFilters ? "No account requests have been submitted yet, so this filter has no matching requests." : totalCount === 0 ? "No account requests have been submitted yet." : "No requests match these filters."}</span></div>
          ) : null}
            </>
          )}
        </div>
      </StaffPanel>

      {/* ---- Detail / Review Modal ---- */}
      {detail ? (
        <div className="xml-modal-backdrop" onClick={() => setDetail(null)}>
          <div className="xml-modal form-modal wide" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Review request ${detail.id}`}>
            <div className="xml-modal-head">
              <div>
                <h2>Review Request #{detail.id}</h2>
                <p>Submitted {detail.submittedAt} · {detail.status}</p>
              </div>
              <button aria-label="Close" className="icon-btn" onClick={() => setDetail(null)} type="button"><X size={18} /></button>
            </div>

            <div className="form-modal-body">
              <section className="student-form-section">
                <h3>Child (from school records)</h3>
                <dl className="detail-grid">
                  <div><dt>Admission No</dt><dd>{detail.admissionNo}</dd></div>
                  <div><dt>Student Name</dt><dd>{detail.studentName || detail.childName}</dd></div>
                  <div><dt>Class / Section</dt><dd>{detail.className} {detail.sectionName}</dd></div>
                  <div><dt>Campus</dt><dd>{detail.campus}</dd></div>
                </dl>
              </section>

              <section className="student-form-section">
                <h3>Parent Submission</h3>
                <dl className="detail-grid">
                  <div><dt>Relationship Claimed</dt><dd>{detail.relationship}</dd></div>
                  <div><dt>Your Name</dt><dd>{detail.contactName}</dd></div>
                  <div><dt>Your Phone</dt><dd>{detail.contactPhone}</dd></div>
                  <div><dt>Your Email</dt><dd>{detail.contactEmail}</dd></div>
                  <div><dt>Your CNIC</dt><dd>{detail.contactCnic || "—"}</dd></div>
                </dl>
              </section>

              {detail.existingGuardianName ? (
                <section className="student-form-section">
                  <h3>Existing Guardian Link</h3>
                  <p className="form-hint">This child is already linked to a guardian account.</p>
                  <dl className="detail-grid">
                    <div><dt>Guardian</dt><dd>{detail.existingGuardianName}</dd></div>
                    <div><dt>Email</dt><dd>{detail.existingGuardianEmail}</dd></div>
                    <div><dt>Status</dt><dd><span className={`status-pill ${STATUS_TONE[detail.existingGuardianStatus] ?? "tone-grey"}`}>{detail.existingGuardianStatus}</span></dd></div>
                  </dl>
                </section>
              ) : null}

              {/* Admission number is not proof: flag every field staff must confirm before
                  approving, rather than leaving the check to memory. */}
              <section className="student-form-section">
                <h3>Verification Checklist</h3>
                <ul className="verify-list">
                  <li className={detail.studentName?.toLowerCase() === detail.childName?.toLowerCase() ? "ok" : "warn"}>
                    {detail.studentName?.toLowerCase() === detail.childName?.toLowerCase() ? "✓" : "!"}{" "}
                    Child name {detail.studentName?.toLowerCase() === detail.childName?.toLowerCase() ? "matches school records" : `differs — school has "${detail.studentName}", request says "${detail.childName}"`}
                  </li>
                  <li className={detail.existingGuardianEmail?.toLowerCase() === detail.contactEmail?.toLowerCase() ? "ok" : "warn"}>
                    {detail.existingGuardianEmail?.toLowerCase() === detail.contactEmail?.toLowerCase() ? "✓" : "!"}{" "}
                    {detail.existingGuardianName
                      ? `Contact ${detail.existingGuardianEmail?.toLowerCase() === detail.contactEmail?.toLowerCase() ? "matches" : "does not match"} the guardian on file (${detail.existingGuardianName})`
                      : "No guardian is on file for this child yet — this would be the first one."}
                  </li>
                  <li className={detail.contactPhone ? "ok" : "warn"}>
                    {detail.contactPhone ? "✓" : "!"} Contact number {detail.contactPhone ? "supplied" : "missing"} — confirming it reaches the family is what proves the request.
                  </li>
                </ul>
                <p className="form-hint">Knowing the admission number gets a request into this queue. It does not get it approved.</p>
              </section>

              {detail.status === "Pending" ? (
                <>
                  <section className="student-form-section">
                    <h3>Action</h3>
                    <label className="checkbox-field">
                      <input checked={linkToExisting} onChange={(e) => setLinkToExisting(e.target.checked)} type="checkbox" />
                      <span>Link to existing guardian account (must have matching email)</span>
                    </label>
                    {linkToExisting ? (
                      <label><span>Select Guardian</span>
                        <select onChange={(e) => setSelectedGuardian(e.target.value ? Number(e.target.value) : null)} value={selectedGuardian ?? ""}>
                          <option value="">Choose an active/verified guardian…</option>
                          {existingGuardians.map((g) => <option key={g.id} value={g.id}>{g.name} — {g.email}</option>)}
                        </select>
                      </label>
                    ) : (
                      <p className="form-hint">A new guardian account will be created (Pending, no password). An invite will be sent after approval.</p>
                    )}
                  </section>

                  <section className="student-form-section">
                    <h3>Reject Reason (if rejecting)</h3>
                    <label><span>Reason *</span><textarea onChange={(e) => setRejectReason(e.target.value)} rows={3} value={rejectReason} placeholder="Explain why this request cannot be approved…" /></label>
                  </section>

                  {needsVerification ? (
                    <div className="form-message error">
                      {needsVerification}
                      <label className="checkbox-field">
                        <input checked={staffVerified} onChange={(e) => setStaffVerified(e.target.checked)} type="checkbox" />
                        <span>I verified this another way (called the family, checked records)</span>
                      </label>
                      <input
                        onChange={(e) => setVerificationNote(e.target.value)}
                        placeholder="How did you verify? (recorded in the account log)"
                        value={verificationNote}
                      />
                    </div>
                  ) : null}

                  <div className="btn-row">
                    <button className="btn primary" disabled={reviewBusy !== false} onClick={() => void doApprove()} type="button">
                      {reviewBusy === "approve" ? "Approving…" : "Approve & Send Invite"}
                    </button>
                    <button className="btn danger" disabled={reviewBusy !== false} onClick={() => void doReject()} type="button">
                      {reviewBusy === "reject" ? "Rejecting…" : "Reject"}
                    </button>
                  </div>
                </>
              ) : detail.status === "Approved" ? (
                <section className="student-form-section">
                  <h3>Approved</h3>
                  <dl className="detail-grid">
                    <div><dt>Approved By</dt><dd>{detail.reviewedBy}</dd></div>
                    <div><dt>Approved At</dt><dd>{detail.reviewedAt}</dd></div>
                    <div><dt>Guardian Account ID</dt><dd>{detail.approvedParentId}</dd></div>
                  </dl>
                  <p className="form-hint">The guardian account has been created/linked. Send the invite from the Manage Accounts screen.</p>
                </section>
              ) : (
                <section className="student-form-section">
                  <h3>Rejected</h3>
                  <dl className="detail-grid">
                    <div><dt>Rejected By</dt><dd>{detail.reviewedBy}</dd></div>
                    <div><dt>Rejected At</dt><dd>{detail.reviewedAt}</dd></div>
                    <div><dt>Reason</dt><dd>{detail.rejectionReason}</dd></div>
                  </dl>
                </section>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BadgeCheck,
  Calculator,
  CircleAlert,
  Eye,
  Gift,
  Layers,
  ListChecks,
  Send,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";

/**
 * Family Fee Calculator (PRD: accounting > family fee calculator).
 *
 *   "Family select > active children/class fees load > sibling discount
 *    rule, eligible heads aur priority order choose > before/after
 *    totals preview > Save Quote ya Submit Discount Approval.
 *    Calculation apne aap ledger/payment create na kare. Approval ke
 *    baad student fee plans par effective date se discount attach;
 *    family discount do baar apply na ho."
 *
 * The screen keeps the rules of the game visible:
 *
 *   - every number is a calculation, nothing it does writes a ledger or
 *     a payment row,
 *   - a quote stays a quote until someone submits it for approval,
 *   - on approval it takes an effective date, and the billing engine
 *     then carries the discount from that date,
 *   - the discount is taken once: saved rules of one family never stack.
 */

type Family = {
  familyCode: string;
  campus: string;
  students: { admissionNo: string; studentName: string; className: string; sectionName: string; campus: string }[];
  payableHeads: { headCode: string; headName: string }[];
};

type CalcLine = {
  headName: string;
  headCode: string;
  amount: number;
  discount: number;
  priority: number | null;
};

type ChildFees = {
  admissionNo: string;
  studentName: string;
  className: string;
  sectionName: string;
  beforeMonthly: number;
  afterMonthly: number;
  lines: CalcLine[];
};

type Rule = {
  id: number;
  familyCode: string;
  campus: string;
  sessionName: string;
  ruleName: string;
  discountType: string;
  discountValue: number;
  effectiveFrom: string;
  effectiveTo: string;
  status: string;
  notes: string;
  isDemo: boolean;
  requestedBy: string;
  submittedAt: string;
  approvedAt: string;
  approvedBy: string;
  heads: { headCode: string; headName: string; priority: number }[];
};

type DraftHead = { headCode: string; headName: string };

const STATUS_TONE: Record<string, string> = {
  Quote: "ffc-chip-grey",
  "Pending Approval": "ffc-chip-amber",
  Approved: "ffc-chip-green",
  Rejected: "ffc-chip-red",
};

function money(value: number) {
  return value.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function api(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "Request failed.");
  return data as unknown;
}

const defaultDate = () => {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return next.toISOString().slice(0, 10);
};

export default function FamilyFeeCalculatorView({ page }: { page: PageSpec }) {
  const [tab, setTab] = useState<"calc" | "rules">("calc");
  const [families, setFamilies] = useState<Family[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);

  const [selectedFamily, setSelectedFamily] = useState<string>("");
  const [beforeFees, setBeforeFees] = useState<ChildFees[] | null>(null);
  const [previewFees, setPreviewFees] = useState<ChildFees[] | null>(null);
  const [previewMeta, setPreviewMeta] = useState<{ note: string } | null>(null);

  // the rule being composed: an unsaved draft until saved or submitted
  const [ruleName, setRuleName] = useState("");
  const [discountType, setDiscountType] = useState<"Percent" | "Fixed">("Percent");
  const [discountValue, setDiscountValue] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(defaultDate);
  const [ruleNotes, setRuleNotes] = useState("");
  const [eligibleHeads, setEligibleHeads] = useState<DraftHead[]>([]);
  const [editingRuleId, setEditingRuleId] = useState<number | null>(null);

  const [approveDrafts, setApproveDrafts] = useState<Record<number, string>>({});
  const [showRulePreview, setShowRulePreview] = useState<Rule | null>(null);
  const [calculating, setCalculating] = useState(false);

  const notify = useCallback((text: string, type = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4200);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = (await api("/api/family-fee-calculator")) as { families: Family[]; rules: Rule[] };
      setFamilies(data.families);
      setRules(data.rules);
      setError("");
      return data;
    } catch (err) {
      setError(err instanceof Error ? err.message : "The family fee data could not be loaded.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api("/api/family-fee-calculator")
      .then((data) => {
        if (!active) return;
        setFamilies((data as { families: Family[] }).families);
        setRules((data as { rules: Rule[] }).rules);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "The family fee data could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const family = families.find((entry) => entry.familyCode === selectedFamily) ?? null;

  /* the children's fees as they stand today, the moment a family is picked */
  const pickFamily = async (familyCode: string) => {
    setSelectedFamily(familyCode);
    setBeforeFees(null);
    setPreviewFees(null);
    setPreviewMeta(null);
    if (!familyCode) return;
    try {
      const data = (await api("/api/family-fee-calculator", {
        method: "POST",
        body: JSON.stringify({ kind: "before", familyCode }),
      })) as { preview: { children: ChildFees[] } };
      setBeforeFees(data.preview.children);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The family's fees could not be loaded.", "error");
    }
  };

  const resetBuilder = () => {
    setRuleName("");
    setDiscountType("Percent");
    setDiscountValue("");
    setRuleNotes("");
    setEligibleHeads([]);
    setEditingRuleId(null);
    setPreviewFees(null);
    setPreviewMeta(null);
  };

  const runPreview = async () => {
    if (!family) {
      notify("Choose the family first.", "error");
      return;
    }
    if (!eligibleHeads.length) {
      notify("Add the eligible heads in priority order before previewing.", "error");
      return;
    }
    setCalculating(true);
    try {
      const data = (await api("/api/family-fee-calculator", {
        method: "POST",
        body: JSON.stringify({
          kind: "calc",
          familyCode: family.familyCode,
          discountType,
          discountValue: Number(discountValue),
          heads: eligibleHeads,
        }),
      })) as { preview: { children: ChildFees[]; beforeTotal: number; afterTotal: number }, note: string };
      setPreviewFees(data.preview.children);
      setPreviewMeta({ note: data.note });
    } catch (err) {
      notify(err instanceof Error ? err.message : "The calculation could not run.", "error");
    } finally {
      setCalculating(false);
    }
  };

  const saveQuote = async () => {
    if (!family) {
      notify("Choose the family first.", "error");
      return;
    }
    try {
      const payload = {
        kind: "rule",
        id: editingRuleId ?? undefined,
        familyCode: family.familyCode,
        campus: family.campus,
        ruleName,
        discountType,
        discountValue: Number(discountValue),
        heads: eligibleHeads,
        notes: ruleNotes,
      };
      const result = (await api("/api/family-fee-calculator", { method: "POST", body: JSON.stringify(payload) })) as { message: string };
      notify(result.message);
      resetBuilder();
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The quote could not be saved.", "error");
    }
  };

  const submitApproval = async () => {
    if (!family) {
      notify("Choose the family first.", "error");
      return;
    }
    try {
      if (editingRuleId !== null) {
        const result = (await api("/api/family-fee-calculator", {
          method: "PUT",
          body: JSON.stringify({ kind: "submit", id: editingRuleId }),
        })) as { message: string };
        notify(result.message);
      } else {
        const result = (await api("/api/family-fee-calculator", {
          method: "POST",
          body: JSON.stringify({
            kind: "submit",
            familyCode: family.familyCode,
            campus: family.campus,
            ruleName,
            discountType,
            discountValue: Number(discountValue),
            heads: eligibleHeads,
            effectiveFrom,
            notes: ruleNotes,
          }),
        })) as { message: string };
        notify(result.message);
      }
      resetBuilder();
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The submission could not be sent.", "error");
    }
  };

  const approve = async (rule: Rule) => {
    const effectiveFrom = approveDrafts[rule.id] || defaultDate();
    try {
      const result = (await api("/api/family-fee-calculator", {
        method: "PUT",
        body: JSON.stringify({ kind: "approve", id: rule.id, effectiveFrom }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The approval could not be saved.", "error");
    }
  };

  const reject = async (rule: Rule) => {
    if (!window.confirm(`Reject "${rule.ruleName}"? The family keeps its standard fees.`)) return;
    try {
      const result = (await api("/api/family-fee-calculator", {
        method: "PUT",
        body: JSON.stringify({ kind: "reject", id: rule.id }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The decision could not be saved.", "error");
    }
  };

  const submitExisting = async (rule: Rule) => {
    try {
      const result = (await api("/api/family-fee-calculator", {
        method: "PUT",
        body: JSON.stringify({ kind: "submit", id: rule.id }),
      })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The submission could not be sent.", "error");
    }
  };

  const deleteRule = async (rule: Rule) => {
    if (!window.confirm(`Delete "${rule.ruleName}"?`)) return;
    try {
      const result = (await api(`/api/family-fee-calculator?id=${rule.id}`, { method: "DELETE" })) as { message: string };
      notify(result.message);
      refresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : "The rule could not be deleted.", "error");
    }
  };

  const loadIntoBuilder = (rule: Rule) => {
    if (rule.status !== "Quote") {
      // a rejected rule re-quotes as a fresh draft
      setEditingRuleId(null);
    } else {
      setEditingRuleId(rule.id);
    }
    const target = families.find((entry) => entry.familyCode === rule.familyCode);
    if (target) {
      setSelectedFamily(rule.familyCode);
      pickFamily(rule.familyCode);
    }
    setRuleName(rule.ruleName);
    setDiscountType(rule.discountType === "Fixed" ? "Fixed" : "Percent");
    setDiscountValue(String(rule.discountValue));
    setRuleNotes(rule.notes);
    setEligibleHeads(rule.heads.map((head) => ({ headCode: head.headCode, headName: head.headName })));
    setPreviewFees(null);
    setPreviewMeta(null);
    setTab("calc");
  };

  const openRulePreview = async (rule: Rule) => {
    setShowRulePreview(rule);
    try {
      const data = (await api("/api/family-fee-calculator", {
        method: "POST",
        body: JSON.stringify({ kind: "calc", ruleId: rule.id }),
      })) as { preview: { children: ChildFees[] } };
      const updated = { ...rule, preview: data.preview.children } as Rule & { preview?: ChildFees[] };
      setShowRulePreview(updated);
    } catch (err) {
      notify(err instanceof Error ? err.message : "The calculation could not run.", "error");
    }
  };

  const moveHead = (index: number, direction: -1 | 1) => {
    setEligibleHeads((current) => {
      const at = index + direction;
      if (at < 0 || at >= current.length) return current;
      const copy = [...current];
      [copy[index], copy[at]] = [copy[at], copy[index]];
      return copy;
    });
  };

  const beforeTotal = (beforeFees ?? []).reduce((sum, child) => sum + child.beforeMonthly, 0);
  const previewBeforeTotal = (previewFees ?? []).reduce((sum, child) => sum + child.beforeMonthly, 0);
  const previewAfterTotal = (previewFees ?? []).reduce((sum, child) => sum + child.afterMonthly, 0);

  const counts = {
    quotes: rules.filter((rule) => rule.status === "Quote").length,
    pending: rules.filter((rule) => rule.status === "Pending Approval").length,
    approved: rules.filter((rule) => rule.status === "Approved").length,
  };

  return (
    <section className="ffc-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
      </section>

      <section className="metric-grid" aria-label="Family fee calculator summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon">
              {index === 0 ? <Users size={18} /> : index === 1 ? <Layers size={18} /> : index === 2 ? <Calculator size={18} /> : <BadgeCheck size={18} />}
            </div>
            <span>{metric.label}</span>
            <strong>
              {index === 0 ? families.length : index === 1 ? counts.quotes : index === 2 ? counts.pending : counts.approved}
            </strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      {error && !loading ? <div className="form-message error">{error}</div> : null}

      <div className="tabs" role="tablist" aria-label="Family fee calculator sections">
        <button className={tab === "calc" ? "active" : ""} onClick={() => setTab("calc")} type="button">
          <Calculator size={14} /> Calculator
        </button>
        <button className={tab === "rules" ? "active" : ""} onClick={() => setTab("rules")} type="button">
          <ListChecks size={14} /> Quotes &amp; Rules {counts.pending ? `(${counts.pending})` : ""}
        </button>
      </div>

      {tab === "calc" ? (
        <section className="ffc-calc">
          <div className="advanced-search ffc-family">
            <div className="advanced-search-head">
              <h2>Pick a family</h2>
            </div>
            <div className="ffc-family-row">
              <label>
                <span>Family <b>*</b></span>
                <select onChange={(event) => pickFamily(event.target.value)} value={selectedFamily}>
                  <option value="">Select a family</option>
                  {families.map((entry) => (
                    <option key={entry.familyCode} value={entry.familyCode}>
                      {`${entry.familyCode} - ${entry.students.length} active child(ren)`}
                    </option>
                  ))}
                </select>
              </label>
              {family ? (
                <div className="ffc-family-meta">
                  <span className="ffc-family-tag"><Users size={13} />{family.familyCode}</span>
                  <span className="ffc-family-tag"><Layers size={13} />{`${family.campus}`}</span>
                </div>
              ) : null}
            </div>

            {family ? (
              <div className="ffc-children">
                {family.students.map((student) => {
                  const before = beforeFees?.find((child) => child.admissionNo === student.admissionNo);
                  return (
                    <div className="ffc-child" key={student.admissionNo}>
                      <b>{student.studentName}</b>
                      <small>{`${student.className} - ${student.sectionName} · ${student.admissionNo}`}</small>
                      <span className="ffc-child-fee">{before ? `Monthly ${money(before.beforeMonthly)}` : "..."}</span>
                    </div>
                  );
                })}
                {beforeFees?.length ? (
                  <div className="ffc-child fcc-total">
                    <b>Family before</b>
                    <small>no discount</small>
                    <span className="ffc-child-fee">{money(beforeTotal)}</span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {family ? (
            <div className="advanced-search ffc-builder">
              <div className="advanced-search-head">
                <h2>{editingRuleId !== null ? `Edit quote #${editingRuleId}` : "Compose the sibling discount rule"}</h2>
                {editingRuleId !== null ? (
                  <button className="btn secondary" onClick={resetBuilder} type="button"><X size={14} />New quote</button>
                ) : null}
              </div>

              <div className="ffc-grid">
                <label>
                  <span>Rule name <b>*</b></span>
                  <input onChange={(event) => setRuleName(event.target.value)} placeholder="e.g. Sibling discount 2027" value={ruleName} />
                </label>
                <label>
                  <span>Discount type <b>*</b></span>
                  <select onChange={(event) => setDiscountType(event.target.value === "Fixed" ? "Fixed" : "Percent")} value={discountType}>
                    <option value="Percent">Percent off the eligible heads</option>
                    <option value="Fixed">Fixed amount, consumed in priority order</option>
                  </select>
                </label>
                <label>
                  <span>{discountType === "Percent" ? "Percent (%)" : "Fixed amount"} <b>*</b></span>
                  <input
                    min="0"
                    max={discountType === "Percent" ? "100" : undefined}
                    onChange={(event) => setDiscountValue(event.target.value)}
                    placeholder={discountType === "Percent" ? "e.g. 10" : "e.g. 2000"}
                    step="0.01"
                    type="number"
                    value={discountValue}
                  />
                </label>
                <label>
                  <span>Effective from (on approval)</span>
                  <input onChange={(event) => setEffectiveFrom(event.target.value)} type="date" value={effectiveFrom} />
                </label>
                <label className="ffc-wide">
                  <span>Notes</span>
                  <input onChange={(event) => setRuleNotes(event.target.value)} placeholder="e.g. two siblings studying together" value={ruleNotes} />
                </label>
              </div>

              <div className="ffc-heads">
                <div className="ffc-heads-head">
                  <h3>Eligible heads &amp; priority order</h3>
                  <small>The family discount walks this list top to bottom - and never lands on a head twice.</small>
                </div>
                <div className="ffc-head-add">
                  <select
                    onChange={(event) => {
                      const option = event.target.value;
                      if (!option) return;
                      const [headCode, headName] = option.split("|");
                      setEligibleHeads((current) =>
                        current.some((head) => head.headCode === headCode) ? current : [...current, { headCode, headName }],
                      );
                      event.target.value = "";
                    }}
                    value=""
                  >
                    <option value="">Add a payable head...</option>
                    {family.payableHeads.map((head) => (
                      <option key={head.headCode || head.headName} value={`${head.headCode}|${head.headName}`}>
                        {`${head.headName}${head.headCode ? ` (${head.headCode})` : ""}`}
                      </option>
                    ))}
                  </select>
                </div>
                {eligibleHeads.length ? (
                  <ol className="ffc-priority">
                    {eligibleHeads.map((head, index) => (
                      <li key={head.headCode || head.headName}>
                        <span className="ffc-priority-no">{index + 1}</span>
                        <b>{head.headName}</b>
                        <small>{head.headCode}</small>
                        <span className="ffc-priority-actions">
                          <button className="btn secondary" disabled={index === 0} onClick={() => moveHead(index, -1)} type="button"><ArrowUp size={12} /></button>
                          <button className="btn secondary" disabled={index === eligibleHeads.length - 1} onClick={() => moveHead(index, 1)} type="button"><ArrowDown size={12} /></button>
                          <button
                            className="btn secondary"
                            onClick={() => setEligibleHeads((current) => current.filter((_, at) => at !== index))}
                            type="button"
                          >
                            <Trash2 size={12} />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="ffc-hint">No heads selected yet - add the heads the discount may touch.</p>
                )}
              </div>

              <div className="student-form-actions ffc-actions">
                <button className="btn secondary" disabled={calculating} onClick={runPreview} type="button">
                  <Eye size={14} />{calculating ? "Calculating..." : "Preview before / after"}
                </button>
                <button className="btn secondary" onClick={saveQuote} type="button">Save Quote</button>
                <button className="btn primary" onClick={submitApproval} type="button">
                  <Send size={14} />Submit Discount Approval
                </button>
              </div>

              {previewFees?.length ? (
                <div className="ffc-preview">
                  <h3>Before / after - {family.familyCode}</h3>
                  <div className="ffc-table-wrap">
                    <table className="ffc-table">
                      <thead>
                        <tr>
                          <th>Child</th>
                          <th>Head (priority)</th>
                          <th>Before</th>
                          <th>Discount</th>
                          <th>After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previewFees.map((child) => (
                          <Fragment key={child.admissionNo}>
                            {child.lines.length ? (
                              child.lines.map((line, index) => (
                                <tr key={`${child.admissionNo}-${line.headName}`}>
                                  {index === 0 ? (
                                    <td rowSpan={child.lines.length}>
                                      <b>{child.studentName}</b>
                                      <small>{`${child.className} - ${child.sectionName}`}</small>
                                    </td>
                                  ) : null}
                                  <td>{`${line.headName}${line.headCode ? ` (${line.headCode})` : ""}${line.priority ? ` · #${line.priority}` : " · not eligible"}`}</td>
                                  <td>{money(line.amount)}</td>
                                  <td className={line.discount ? "ffc-discount" : ""}>{line.discount ? `- ${money(line.discount)}` : "-"}</td>
                                  <td><b>{money(line.amount - line.discount)}</b></td>
                                </tr>
                              ))
                            ) : (
                              <tr key={child.admissionNo}>
                                <td><b>{child.studentName}</b><small>{child.className}</small></td>
                                <td colSpan={4}>No monthly fee plan for the class yet.</td>
                              </tr>
                            )}
                          </Fragment>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={2}><b>Family monthly</b></td>
                          <td><b>{money(previewBeforeTotal)}</b></td>
                          <td className="ffc-discount"><b>- {money(previewBeforeTotal - previewAfterTotal)}</b></td>
                          <td><b>{money(previewAfterTotal)}</b></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  {previewMeta ? <p className="ffc-hint">{previewMeta.note}</p> : null}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="ffc-empty-hint">Pick a family on top - its active children and their class fees load here.</p>
          )}
        </section>
      ) : (
        <article className="records-table-card">
          <div className="ffc-rules">
            {loading ? (
              <p className="ffc-empty-hint">Loading quotes and rules...</p>
            ) : rules.length ? (
              rules.map((rule) => (
                <div className={`ffc-rule ${rule.status === "Rejected" ? "ffc-dim" : ""}`} key={rule.id}>
                  <div className="ffc-rule-head">
                    <div>
                      <b>{rule.ruleName}</b>
                      <small>
                        {`${rule.familyCode} · ${rule.sessionName}${rule.isDemo ? " · sample" : ""}`}
                      </small>
                    </div>
                    <div className="ffc-rule-meta">
                      <Gift size={13} />
                      <span>{rule.discountType === "Percent" ? `${rule.discountValue}% off` : `${money(rule.discountValue)} fixed`}</span>
                    </div>
                    <span className={`ffc-chip ${STATUS_TONE[rule.status] ?? "ffc-chip-grey"}`}>{rule.status}</span>
                    {rule.status === "Approved" ? <small className="ffc-eff">bills from {rule.effectiveFrom}</small> : null}
                  </div>

                  <ul className="ffc-rule-heads">
                    {rule.heads.map((head, index) => (
                      <li key={head.headCode || head.headName}>
                        <span className="ffc-priority-no">{index + 1}</span>
                        {`${head.headName}${head.headCode ? ` (${head.headCode})` : ""}`}
                      </li>
                    ))}
                  </ul>
                  {rule.notes ? <p className="ffc-hint">{rule.notes}</p> : null}

                  <div className="ffc-rule-foot">
                    {rule.status === "Pending Approval" ? (
                      <label className="ffc-eff-input">
                        <span>Effective from</span>
                        <input
                          onChange={(event) => setApproveDrafts((current) => ({ ...current, [rule.id]: event.target.value }))}
                          type="date"
                          value={approveDrafts[rule.id] || rule.effectiveFrom || defaultDate()}
                        />
                      </label>
                    ) : null}
                    <span className="student-form-actions">
                      <button className="btn secondary" onClick={() => openRulePreview(rule)} type="button"><Eye size={13} />Preview before / after</button>
                      {rule.status === "Quote" ? (
                        <>
                          <button className="btn secondary" onClick={() => loadIntoBuilder(rule)} type="button">Edit</button>
                          <button className="btn primary" onClick={() => submitExisting(rule)} type="button"><Send size={13} />Submit for approval</button>
                          <button className="btn secondary" disabled={false} onClick={() => deleteRule(rule)} type="button"><Trash2 size={13} /></button>
                        </>
                      ) : null}
                      {rule.status === "Pending Approval" ? (
                        <>
                          <button className="btn primary" onClick={() => approve(rule)} type="button">Approve</button>
                          <button className="btn secondary" onClick={() => reject(rule)} type="button">Reject</button>
                        </>
                      ) : null}
                      {rule.status === "Rejected" ? (
                        <>
                          <button className="btn secondary" onClick={() => loadIntoBuilder(rule)} type="button">Quote again</button>
                          <button className="btn secondary" onClick={() => deleteRule(rule)} type="button"><Trash2 size={13} /></button>
                        </>
                      ) : null}
                    </span>
                  </div>
                </div>
              ))
            ) : (
              <p className="ffc-empty-hint">No quotes yet. Compose one in the Calculator tab.</p>
            )}
          </div>
        </article>
      )}

      {/* the saved-rule preview */}
      {showRulePreview ? (
        <div className="ffc-modal" onClick={(event) => event.target === event.currentTarget && setShowRulePreview(null)} role="presentation">
          <div className="ffc-modal-card">
            <div className="ffc-modal-head">
              <div>
                <h3>{`${showRulePreview.ruleName} - before / after`}</h3>
                <small>
                  {`${showRulePreview.familyCode} · ${showRulePreview.discountType === "Percent" ? `${showRulePreview.discountValue}% off` : `${money(showRulePreview.discountValue)} fixed`} · ${showRulePreview.status}`}
                </small>
              </div>
              <button className="btn secondary" onClick={() => setShowRulePreview(null)} type="button"><X size={14} />Close</button>
            </div>
            {(showRulePreview as Rule & { preview?: ChildFees[] }).preview?.length ? (
              <div className="ffc-table-wrap">
                <table className="ffc-table">
                  <thead>
                    <tr>
                      <th>Child</th>
                      <th>Head (priority)</th>
                      <th>Before</th>
                      <th>Discount</th>
                      <th>After</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(showRulePreview as Rule & { preview?: ChildFees[] }).preview!.map((child) => (
                      <Fragment key={child.admissionNo}>
                        {child.lines.map((line, index) => (
                          <tr key={`${child.admissionNo}-${line.headName}`}>
                            {index === 0 ? (
                              <td rowSpan={child.lines.length}>
                                <b>{child.studentName}</b>
                                <small>{`${child.className} - ${child.sectionName}`}</small>
                              </td>
                            ) : null}
                            <td>{`${line.headName}${line.priority ? ` · #${line.priority}` : " · not eligible"}`}</td>
                            <td>{money(line.amount)}</td>
                            <td className={line.discount ? "ffc-discount" : ""}>{line.discount ? `- ${money(line.discount)}` : "-"}</td>
                            <td><b>{money(line.amount - line.discount)}</b></td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="ffc-hint">Calculating...</p>
            )}
            <p className="ffc-hint">
              {showRulePreview.status === "Approved"
                ? "Approved: the children's bills carry this discount from its effective date; already-issued invoices are unchanged."
                : "A preview only - the calculation never creates a ledger entry or a payment."}
            </p>
          </div>
        </div>
      ) : null}

      {toast ? <div className={`toast ${toast.type}`}>{toast.text}</div> : null}

      <p className="ffc-footnote">
        <CircleAlert size={13} />
        The calculator never writes a ledger entry or a payment. An approved rule attaches to the
        children&apos;s billing from its effective date, and a family&apos;s discount is taken once -
        never stacked, never repeated on the same head.
      </p>
    </section>
  );
}

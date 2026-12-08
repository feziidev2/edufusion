"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardList,
  Globe,
  GraduationCap,
  Image as ImageIcon,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  Undo2,
  X,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import { api } from "@/lib/biometric-devices";
import styles from "./exam-marksheets-wa-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";
import local from "./website-management-view.module.css";

/**
 * Website Management — public site content.
 *
 * Two PRD screens share this view:
 *   General & Gallery Settings  (classes = false) — profile + gallery
 *   Classes To Show             (classes = true)  — public class cards
 *
 * Everything is backed by /api/website-management. Nothing here reads or
 * writes student records: the public site only ever renders what was
 * reviewed and published here.
 */

const ENDPOINT = "/api/website-management";

type Settings = { publicName: string; contactLine: string; address: string; admissionLink: string; bannerText: string; updatedBy: string; updatedAt: string };
type GalleryItem = { id: number; name: string; caption: string; sortOrder: number; status: string; consent: boolean; imageUrl: string; imageMeta: string; createdAt: string };
type ClassCard = { id: number; className: string; campus: string; ageGuidance: string; description: string; sortOrder: number; status: string };
type Payload = { settings: Settings; gallery: GalleryItem[]; cards: ClassCard[]; options: { classes: string[]; campuses: string[] }; canManage: boolean };

type ModalState =
  | { kind: "gallery"; item?: GalleryItem }
  | { kind: "card"; card?: ClassCard }
  | null;

function statusTone(status: string) {
  if (status === "Published") return styles.tagGreen;
  if (status === "Review") return styles.tagAmber;
  return styles.tagSlate;
}

/** The status buttons offered from each state. */
function nextStatuses(status: string): { label: string; value: string; icon: ReactNode }[] {
  if (status === "Published") return [{ label: "Unpublish", value: "Draft", icon: <Undo2 size={12} /> }];
  if (status === "Review") return [
    { label: "Publish", value: "Published", icon: <Check size={12} /> },
    { label: "Back to draft", value: "Draft", icon: <Undo2 size={12} /> },
  ];
  return [{ label: "Send to review", value: "Review", icon: <Send size={12} /> }];
}

function Field({ label, children, span = false }: { label: string; children: ReactNode; span?: boolean }) {
  return (
    <label className={local.field} style={span ? { gridColumn: "1 / -1" } : undefined}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function Dialog({ title, subtitle, onClose, children, footer }: { title: string; subtitle: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className={local.modalBackdrop} onClick={onClose}>
      <div className={local.modal} role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <div className={local.modalHead}>
          <div><h2>{title}</h2><p>{subtitle}</p></div>
          <button className={local.closeBtn} onClick={onClose} type="button" aria-label="Close"><X size={16} /></button>
        </div>
        <div className={local.modalBody}>{children}</div>
        {footer ? <div className={local.modalFoot}>{footer}</div> : null}
      </div>
    </div>
  );
}

export default function WebsiteManagementView({ page, classes }: { page: PageSpec; classes: boolean }) {
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const [draft, setDraft] = useState<Settings>({ publicName: "", contactLine: "", address: "", admissionLink: "", bannerText: "", updatedBy: "", updatedAt: "" });
  const [modal, setModal] = useState<ModalState>(null);
  const [formError, setFormError] = useState("");
  const [galleryDraft, setGalleryDraft] = useState({ name: "", caption: "", sortOrder: "0", consent: false, imageUrl: "", imageMeta: "" });
  const [cardDraft, setCardDraft] = useState({ className: "", campus: "", ageGuidance: "", description: "", sortOrder: "0" });

  const notify = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 6000);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const payload = (await api(ENDPOINT)) as Payload;
      setData(payload);
      setDraft(payload.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Website content could not be loaded.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (payload: Record<string, unknown>, close = false) => {
    setBusy(true);
    setError("");
    try {
      const response = (await api(ENDPOINT, { method: "POST", body: JSON.stringify(payload) })) as Payload & { message?: string };
      // POST responses carry the registries but not canManage — keep the
      // value from the last GET so the admin gate does not flip off.
      setData((prev) => ({ ...response, canManage: response.canManage ?? prev?.canManage ?? false }));
      setDraft(response.settings);
      if (response.message) notify(response.message);
      if (close) setModal(null);
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : "The action could not be completed.";
      setError(message);
      notify(message, "bad");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const counts = useMemo(() => {
    if (classes) {
      const cards = data?.cards ?? [];
      return [
        { label: "Public cards", value: cards.length },
        { label: "Published", value: cards.filter((c) => c.status === "Published").length },
        { label: "In review", value: cards.filter((c) => c.status === "Review").length },
        { label: "Draft", value: cards.filter((c) => c.status === "Draft").length },
      ];
    }
    const gallery = data?.gallery ?? [];
    return [
      { label: "Gallery items", value: gallery.length },
      { label: "Published", value: gallery.filter((g) => g.status === "Published").length },
      { label: "In review", value: gallery.filter((g) => g.status === "Review").length },
      { label: "Consent pending", value: gallery.filter((g) => !g.consent).length },
    ];
  }, [data, classes]);

  const openGallery = (item?: GalleryItem) => {
    setFormError("");
    setGalleryDraft(item
      ? { name: item.name, caption: item.caption, sortOrder: String(item.sortOrder), consent: item.consent, imageUrl: item.imageUrl, imageMeta: item.imageMeta }
      : { name: "", caption: "", sortOrder: "0", consent: false, imageUrl: "", imageMeta: "" });
    setModal({ kind: "gallery", item });
  };

  const openCard = (card?: ClassCard) => {
    setFormError("");
    setCardDraft(card
      ? { className: card.className, campus: card.campus, ageGuidance: card.ageGuidance, description: card.description, sortOrder: String(card.sortOrder) }
      : { className: "", campus: "", ageGuidance: "", description: "", sortOrder: "0" });
    setModal({ kind: "card", card });
  };

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.publicName.trim()) return setError("Public school name is required.");
    await run({ kind: "save-settings", ...draft });
  };

  const saveGallery = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!galleryDraft.name.trim()) return setFormError("Gallery item name is required.");
    const item = modal && modal.kind === "gallery" ? modal.item : undefined;
    await run({ kind: "save-gallery", id: item?.id ?? 0, ...galleryDraft, sortOrder: Number(galleryDraft.sortOrder) || 0 }, true);
  };

  const saveCard = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError("");
    if (!cardDraft.className) return setFormError("Choose a class for the public card.");
    if (!cardDraft.campus) return setFormError("Choose the campus for this card.");
    const card = modal && modal.kind === "card" ? modal.card : undefined;
    await run({ kind: "save-card", id: card?.id ?? 0, ...cardDraft, sortOrder: Number(cardDraft.sortOrder) || 0 }, true);
  };

  const setStatus = (kind: "gallery-status" | "card-status", id: number, status: string) => {
    void run({ kind, id, status });
  };

  const canManage = data?.canManage ?? false;
  const settings = data?.settings;

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace} ${local.page}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Globe size={16} /> {page.module}</p>
          <h1 className={base.heading}>{page.title}</h1>
          <p className={styles.lead}>{page.subtitle}</p>
          <div className={base.heroActions}>
            <button className={base.secondary} disabled={loading} onClick={() => void load()} type="button">
              <RefreshCw size={15} /> Refresh
            </button>
            <button className={base.primary} disabled={!canManage || loading} onClick={() => (classes ? openCard() : openGallery())} type="button">
              <Plus size={15} /> {classes ? "Add Class Card" : "Add Gallery Item"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true"><div>{classes ? <GraduationCap size={44} /> : <ImageIcon size={44} />}</div><span><ClipboardList size={25} /></span></div>
      </header>

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "bad" ? styles.toastBad : ""}`} role="status">
          <span>{toast.tone === "bad" ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />} {toast.text}</span>
          <button className={styles.toastX} onClick={() => setToast(null)} type="button" aria-label="Dismiss">×</button>
        </div>
      ) : null}
      {error ? <div className={styles.notice} role="alert">{error}</div> : null}

      <div className={tabulation.metrics} aria-label="Content summary">
        {counts.map((metric) => (
          <div key={metric.label}><span>{classes ? <GraduationCap size={17} /> : <ImageIcon size={17} />}</span><div><small>{metric.label}</small><strong>{metric.value}</strong></div></div>
        ))}
      </div>

      {!canManage && data ? (
        <div className={local.docNote}>
          <ShieldAlert size={15} />
          <span>You can read this content, but publishing is admin-only. School-private records never publish automatically.</span>
        </div>
      ) : null}

      {!classes ? (
        <section className={styles.panel}>
          <div className={styles.panelHead}>
            <div className={styles.panelTitle}>
              <span className={styles.step}>01</span>
              <div>
                <h2>School profile</h2>
                <p>What the public website shows about the school. Last saved by {settings?.updatedBy || "—"}{settings?.updatedAt ? ` · ${settings.updatedAt}` : ""}</p>
              </div>
            </div>
          </div>
          <form onSubmit={saveSettings}>
            <div className={local.formGrid}>
              <Field label="Public name / contact">
                <input onChange={(e) => setDraft((c) => ({ ...c, publicName: e.target.value }))} placeholder="EduFusion School • +92 300 5550000" value={draft.publicName} />
              </Field>
              <Field label="Address / admission link">
                <input onChange={(e) => setDraft((c) => ({ ...c, admissionLink: e.target.value }))} placeholder="Main Campus • /apply" value={draft.admissionLink} />
              </Field>
              <Field label="Contact line">
                <input onChange={(e) => setDraft((c) => ({ ...c, contactLine: e.target.value }))} placeholder="+92 300 5550000" value={draft.contactLine} />
              </Field>
              <Field label="Address">
                <input onChange={(e) => setDraft((c) => ({ ...c, address: e.target.value }))} placeholder="12 Garden Town, Lahore" value={draft.address} />
              </Field>
              <Field label="Introductory text / banner" span>
                <textarea onChange={(e) => setDraft((c) => ({ ...c, bannerText: e.target.value }))} placeholder="A brighter future for every learner. Admissions are now open." value={draft.bannerText} />
              </Field>
            </div>
            <div className={local.formFoot}>
              <button className={styles.btnPrimary} disabled={!canManage || busy} type="submit"><Save size={15} /> Save profile</button>
            </div>
          </form>
        </section>
      ) : null}

      <section className={styles.panel}>
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>{classes ? "Public class cards" : "Gallery items"}</h2>
              <p>{classes
                ? "Cards show age guidance and an inquiry action — never rosters or enrollment numbers."
                : "Photos publish only with confirmed consent and an accessible caption."}</p>
            </div>
          </div>
          <div className={styles.controls}>
            <button className={styles.btn} disabled={!canManage || loading} onClick={() => (classes ? openCard() : openGallery())} type="button">
              <Plus size={14} /> {classes ? "Add card" : "Add item"}
            </button>
          </div>
        </div>

        {loading ? (
          <p className={styles.empty}>Loading website content…</p>
        ) : classes ? (
          data?.cards.length ? (
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead><tr><th>Card</th><th>Campus</th><th>Age guidance</th><th>Order</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  {data.cards.map((card) => (
                    <tr key={card.id}>
                      <td><b>{card.className}</b><small>{card.description || "No description"}</small></td>
                      <td>{card.campus}</td>
                      <td>{card.ageGuidance || "—"}</td>
                      <td>{card.sortOrder}</td>
                      <td><span className={`${styles.tag} ${statusTone(card.status)}`}>{card.status}</span></td>
                      <td>
                        <div className={local.rowActions}>
                          <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => openCard(card)} type="button"><Pencil size={12} /> Edit</button>
                          {nextStatuses(card.status).map((next) => (
                            <button key={next.value} className={styles.miniBtn} disabled={!canManage || busy} onClick={() => setStatus("card-status", card.id, next.value)} type="button">{next.icon} {next.label}</button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={styles.empty}>No public class cards yet. Add a card for each class the website should show.</p>
          )
        ) : (
          data?.gallery.length ? (
            <div className={local.tableWrap}>
              <table className={local.table}>
                <thead><tr><th>Item</th><th>Caption</th><th>Order</th><th>Consent</th><th>Image</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  {data.gallery.map((item) => (
                    <tr key={item.id}>
                      <td><b>{item.name}</b>{item.imageUrl ? <small className={local.mono}>{item.imageUrl}</small> : null}</td>
                      <td>{item.caption || <span className={local.warn}>Missing — required to publish</span>}</td>
                      <td>{item.sortOrder}</td>
                      <td>{item.consent ? <span className={`${styles.tag} ${styles.tagGreen}`}>Confirmed</span> : <span className={`${styles.tag} ${styles.tagAmber}`}>Pending</span>}</td>
                      <td>{item.imageMeta || "—"}</td>
                      <td><span className={`${styles.tag} ${statusTone(item.status)}`}>{item.status}</span></td>
                      <td>
                        <div className={local.rowActions}>
                          <button className={styles.miniBtn} disabled={!canManage || busy} onClick={() => openGallery(item)} type="button"><Pencil size={12} /> Edit</button>
                          {nextStatuses(item.status).map((next) => (
                            <button key={next.value} className={styles.miniBtn} disabled={!canManage || busy} onClick={() => setStatus("gallery-status", item.id, next.value)} type="button">{next.icon} {next.label}</button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={styles.empty}>No gallery items yet. Add a photo with its caption and consent status.</p>
          )
        )}
      </section>

      <div className={local.docNote}>
        <AlertTriangle size={15} />
        <span>Public-content protection: school-private records never publish automatically. Public images require consent, review, size/type validation and accessible captions.</span>
      </div>

      {modal?.kind === "gallery" ? (
        <Dialog
          title={modal.item ? `Edit ${modal.item.name}` : "Add gallery item"}
          subtitle="A photo publishes only with confirmed consent and an accessible caption."
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} form="wm-gallery-form" type="submit"><Save size={14} /> Save item</button>
            </>
          )}
        >
          <form id="wm-gallery-form" className={local.formGrid} onSubmit={saveGallery}>
            <Field label="Item name *"><input autoFocus onChange={(e) => setGalleryDraft((c) => ({ ...c, name: e.target.value }))} placeholder="Science Fair" value={galleryDraft.name} /></Field>
            <Field label="Sort order"><input inputMode="numeric" onChange={(e) => setGalleryDraft((c) => ({ ...c, sortOrder: e.target.value }))} type="number" value={galleryDraft.sortOrder} /></Field>
            <Field label="Caption (required to publish)" span><input onChange={(e) => setGalleryDraft((c) => ({ ...c, caption: e.target.value }))} placeholder="Students presenting projects" value={galleryDraft.caption} /></Field>
            <Field label="Image reference"><input onChange={(e) => setGalleryDraft((c) => ({ ...c, imageUrl: e.target.value }))} placeholder="https://… or /uploads/science-fair.jpg" value={galleryDraft.imageUrl} /></Field>
            <Field label="Image check (type / size)"><input onChange={(e) => setGalleryDraft((c) => ({ ...c, imageMeta: e.target.value }))} placeholder="JPG • 1.2 MB • valid" value={galleryDraft.imageMeta} /></Field>
            <label className={local.checkRow} style={{ gridColumn: "1 / -1" }}>
              <input checked={galleryDraft.consent} onChange={(e) => setGalleryDraft((c) => ({ ...c, consent: e.target.checked }))} type="checkbox" />
              <span>Photo consent confirmed for every identifiable person in this image.</span>
            </label>
          </form>
          {formError ? <p className={local.formError}>{formError}</p> : null}
        </Dialog>
      ) : null}

      {modal?.kind === "card" ? (
        <Dialog
          title={modal.card ? `Edit ${modal.card.className} card` : "Add class card"}
          subtitle="Cards show age guidance and an inquiry action — never rosters or enrollment numbers."
          onClose={() => setModal(null)}
          footer={(
            <>
              <button className={local.actionBtn} onClick={() => setModal(null)} type="button">Cancel</button>
              <button className={`${local.actionBtn} ${local.actionPrimary}`} disabled={busy} form="wm-card-form" type="submit"><Save size={14} /> Save card</button>
            </>
          )}
        >
          <form id="wm-card-form" className={local.formGrid} onSubmit={saveCard}>
            <Field label="Class *">
              <select onChange={(e) => setCardDraft((c) => ({ ...c, className: e.target.value }))} value={cardDraft.className}>
                <option value="">Choose a class…</option>
                {(data?.options.classes ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </Field>
            <Field label="Campus *">
              <select onChange={(e) => setCardDraft((c) => ({ ...c, campus: e.target.value }))} value={cardDraft.campus}>
                <option value="">Choose a campus…</option>
                {(data?.options.campuses ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </Field>
            <Field label="Age guidance / availability"><input onChange={(e) => setCardDraft((c) => ({ ...c, ageGuidance: e.target.value }))} placeholder="13–14 years • Admissions open" value={cardDraft.ageGuidance} /></Field>
            <Field label="Sort order"><input inputMode="numeric" onChange={(e) => setCardDraft((c) => ({ ...c, sortOrder: e.target.value }))} type="number" value={cardDraft.sortOrder} /></Field>
            <Field label="Description / inquiry button" span><textarea onChange={(e) => setCardDraft((c) => ({ ...c, description: e.target.value }))} placeholder="A supportive middle-school program. Show ‘Send inquiry’ linked to the selected campus/class application." value={cardDraft.description} /></Field>
          </form>
          {formError ? <p className={local.formError}>{formError}</p> : null}
        </Dialog>
      ) : null}
    </section>
  );
}

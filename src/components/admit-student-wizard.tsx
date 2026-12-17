"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowRight, BadgeCheck, BookOpen, Camera, Check, ClipboardCheck, FileUp, ReceiptText, Sparkles, UserRound, Users } from "lucide-react";
import type { FeePlan } from "@/lib/admissions";
import { isEditableStatus, isTerminalStatus } from "@/lib/admission-status";
import CameraCapture from "@/components/camera-capture";

const STEP_ICONS = [UserRound, Users, BookOpen, FileUp, ReceiptText, ClipboardCheck, BadgeCheck];

type Boot = {
  settings: Record<string, string>;
  campuses: string[];
  genderOptions: string[];
  classes: { name: string; sections: { id: number; name: string; capacity: number; enrolled: number; roomNumber: string | null }[] }[];
  feeStructures: Record<string, { feeType: string; amount: number; frequency: string; refundable: boolean; optional: boolean }[]>;
  admissionTypes: string[];
  admissionSources: string[];
  docTypes: string[];
  requiredDocTypes: string[];
  shifts: string[];
  sessions: string[];
  activeSession: string;
  nextApplicationNo: string;
};

type Document = {
  id: number;
  docType: string;
  isRequired: boolean;
  fileName?: string;
  fileType?: string;
  fileSize?: number;
  verification?: string;
  reviewNote?: string;
  exceptionReason?: string;
  uploadedAt?: string;
};

type ReviewDuplicate = {
  applicationNo: string;
  admissionNo: string | null;
  fullName: string;
  dateOfBirth?: string;
  bFormNo?: string;
  guardianMobile?: string;
  className: string;
  status: string;
  matchType: "B-Form" | "Name + DOB" | "Name + Guardian Mobile";
};

type SaveResult = { id?: number; applicationNo?: string; admissionNo?: string; status?: string; requestId?: number; requestNo?: string } | { error?: string; validationErrors?: { step: number; field: string; message: string }[]; duplicates?: ReviewDuplicate[]; requiresAck?: boolean };

type StepPanel = {
  title: string;
  subtitle: string;
  render: (ctx: WizardContext) => React.ReactNode;
};

type WizardContext = {
  boot: Boot | null;
  application: Record<string, unknown>;
  documents: Document[];
  status: string;
  userRole: string;
  loading: boolean;
  saving: boolean;
  submitError: string | null;
  actionError: string | null;
  actionOk: boolean;
  duplicateAck: boolean;
  duplicates: ReviewDuplicate[];
  duplicateError: string | null;
  submittingForReview: boolean;
  refresh: () => void;
  setField: (key: string, value: unknown) => void;
  setDocumentFile: (docType: string, file: File | null) => void;
  updateFileMapHandler: (fileMap: Record<string, File | null>) => void;
  step: number;
  setStep: (step: number) => void;
  feePlan: FeePlan;
  setFeePlan: (feePlan: FeePlan) => void;
  setDuplicateAck: (value: boolean) => void;
  action: (name: string, extra?: Record<string, unknown>) => Promise<void>;
  fileMap: Record<string, File | null>;
  cameraOpen: boolean;
  setCameraOpen: (open: boolean) => void;
};

function emptyApplication(): Record<string, unknown> {
  return {
    firstName: "", lastName: "", fullName: "",
    gender: "Male", dateOfBirth: "", bFormNo: "", nationality: "", birthplace: "", religion: "", bloodGroup: "O+",
    photo: "", medicalConditions: "", assistanceNotes: "",
    fatherName: "", fatherCnic: "", fatherOccupation: "", fatherMobile: "",
    motherName: "", motherCnic: "", motherOccupation: "", motherMobile: "",
    guardianName: "", guardianRelationship: "Guardian", guardianMobile: "", guardianEmail: "",
    residentialAddress: "", city: "", emergencyName: "", emergencyPhone: "",
    primaryContact: "Father", smsAlerts: "1", whatsappAlerts: "0", emailAlerts: "1",
    pickupAuthorization: "", custodyRestrictions: "", familyCode: "", familyLinkMode: "New", familyVerifiedBy: "",
    campus: "Main Campus", sessionName: "", admissionDate: "", className: "", sectionName: "A",
    shift: "Morning", admissionType: "New", previousSchool: "", lastCompletedClass: "", previousResult: "", leavingCertificateRef: "", admissionSource: "Walk-In",
    feePlan: null,
    transportOptIn: "0", transportRoute: "", transportStop: "", transportFee: "0",
    discountType: "", discountValue: "0", discountReason: "", discountApprovedBy: "", discountExpiry: "",
    dueDate: "", portalInvite: "1", studentLogin: "0",
  };
}

/** School-local date (the browser runs in the school's timezone). */
function todayIso() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * A brand new application, seeded with the setup data. Used whenever no
 * application is bound — a fresh entry, or a bound draft that was cleared.
 */
function freshApplication(boot: Boot | null): Record<string, unknown> {
  const fresh = emptyApplication();
  fresh.campus = boot?.campuses[0] ?? "Main Campus";
  fresh.sessionName = boot?.activeSession ?? "";
  fresh.admissionDate = todayIso();
  fresh.nextApplicationNo = boot?.nextApplicationNo ?? "";
  return fresh;
}

/** Clean wizard state for an unbound draft — never inherits a loaded row. */
function freshState(boot: Boot | null) {
  const bootData: Boot | null = boot;
  return {
    application: freshApplication(bootData),
    documents: emptyDocuments(bootData ? bootData.docTypes : [], bootData ? bootData.requiredDocTypes : []),
    feePlan: defaultFeePlan(bootData ? bootData.feeStructures : {}, ""),
  };
}

function emptyDocuments(docTypes: string[], requiredDocTypes: string[]): Document[] {
  const seen = new Set<string>();
  const docs: Document[] = [];
  for (const docType of docTypes) {
    if (seen.has(docType)) continue;
    seen.add(docType);
    docs.push({
      // Placeholder rows are not persisted yet, so they carry no database id.
      // Use unique negative ids so React keys and input/label ids never collide
      // (real rows always have id > 0, which also gates the review actions).
      id: -(docs.length + 1),
      docType,
      isRequired: requiredDocTypes.includes(docType),
      fileName: "",
      fileType: "",
      fileSize: 0,
      verification: "Pending",
    });
  }
  return docs;
}

/**
 * The server only stores a row once a file is uploaded, so a draft that was
 * submitted without attachments comes back with zero documents. Overlay those
 * rows on the setup list, otherwise the Documents step renders empty and there
 * is no way to upload or waive a required document — which permanently blocks
 * approval behind "Required documents pending".
 */
function mergeDocuments(boot: Boot | null, saved: Document[]): Document[] {
  const skeleton = emptyDocuments(boot?.docTypes ?? [], boot?.requiredDocTypes ?? []);
  const byType = new Map(saved.map((doc) => [doc.docType, doc]));
  const extras = saved.filter((doc) => !skeleton.some((row) => row.docType === doc.docType));
  return [...skeleton.map((row) => byType.get(row.docType) ?? row), ...extras];
}

function defaultFeePlan(feeStructures: Record<string, { feeType: string; amount: number; frequency: string; refundable: boolean; optional: boolean }[]>, className: string): FeePlan {
  const items = (feeStructures[className] ?? []).map((fee) => ({
    feeType: fee.feeType,
    amount: fee.amount,
    frequency: fee.frequency,
    refundable: fee.refundable,
    selected: fee.frequency === "Monthly" || fee.frequency === "One-Time" ? true : false,
  }));
  // Deliberately NO placeholder row when the structure is empty: an empty plan
  // is the signal the className guards (setField + effect) use to load the real
  // structure later, and a 0-amount row would silently bill a 0.00 invoice.
  // Default the due date to 30 days out so an admin who never touches the
  // field (a common cause of "Approve failed — Fee due date is required")
  // still gets a valid, payable invoice. Admins can override it on Step 5.
  const defaultDueDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return {
    items,
    dueDate: defaultDueDate,
    transport: { optIn: false, route: "", stop: "", fee: 0 },
    discount: null,
  };
}

export default function AdmitStudentWizard({ draftId, profileEdit = false }: { draftId?: string; profileEdit?: boolean }) {
  const router = useRouter();
  const [boot, setBoot] = useState<Boot | null>(null);
  const [application, setApplication] = useState<Record<string, unknown>>(emptyApplication());
  const [documents, setDocuments] = useState<Document[]>([]);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [profileReason, setProfileReason] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionOk, setActionOk] = useState(false);
  const [duplicateAck, setDuplicateAck] = useState(false);
  const [duplicates, setDuplicates] = useState<ReviewDuplicate[]>([]);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [submittedRequestNo, setSubmittedRequestNo] = useState<string | null>(null);
  const [feePlan, setFeePlan] = useState<FeePlan>({
    items: [],
    dueDate: "",
    transport: { optIn: false, route: "", stop: "", fee: 0 },
    discount: null,
  });
  const [step, setStep] = useState<number>(0);
  const [userRole, setUserRole] = useState<string>("");
  const [fileMap, setFileMap] = useState<Record<string, File | null>>({});
  const [cameraOpen, setCameraOpen] = useState(false);
  /** docType → base64 data URL, filled the moment a document file is picked. */
  const [documentData, setDocumentData] = useState<Record<string, string>>({});
  const mountedRef = useRef(true);
  const wizardRef = useRef<HTMLDivElement>(null);

  const applicationId = useMemo(() => {
    const n = Number(draftId);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [draftId]);

  const className = String(application.className ?? "");
  const currentFeeStructure = useMemo(() => boot?.feeStructures[className] ?? [], [boot, className]);
  const classSections = useMemo(() => (boot ? (boot.classes.find((c) => c.name === className) ?? { sections: [] }).sections : []), [boot, className]);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    let bootLocal: Boot | null = null;
    let savedDocuments: Document[] | null = null;

    const bootstrap = async () => {
      try {
        const b = await fetch("/api/admission-applications/boot").then((r) => r.json());
        if (!cancelled) {
          bootLocal = b as Boot;
          setBoot(b as Boot);
        }
      } catch {
        if (!cancelled) setSubmitError("Application setup data could not be loaded.");
      }
      try {
        const me = await fetch("/api/auth/me").then((r) => r.json());
        if (!cancelled && me?.user?.role) setUserRole(String(me.user.role));
      } catch {
        /* session check is best-effort; non-admins just see fewer actions */
      }
    };

    const loadExisting = async () => {
      if (!applicationId) return;
      try {
        const response = await fetch(`/api/admission-applications/${applicationId}`);
        const data = await response.json();
        if (!response.ok || !data.application) throw new Error("Saved application could not be reloaded.");
        if (!cancelled) {
          if (data && typeof data.application === "object" && data.application !== null) {
            let existingPhoto = "";
            if (profileEdit && data.application.admissionNo) {
              const profileResponse = await fetch(`/api/students/${encodeURIComponent(String(data.application.admissionNo))}`);
              if (profileResponse.ok) existingPhoto = String((await profileResponse.json()).student?.photo ?? "");
            }
            if (cancelled) return;
            setApplication({
              ...emptyApplication(),
              ...data.application,
              id: data.application.id ?? null,
              photo: profileEdit ? existingPhoto : undefined,
              feePlan: (data.application as Record<string, unknown>).feePlan ?? null,
            });
            // Merged after bootstrap below: the setup list is what guarantees
            // every required document still renders when no file was uploaded.
            savedDocuments = (data.documents as Document[]) ?? [];
            setStatus(String(data.application.status ?? ""));
            if (profileEdit) setStep(0);
            // Restore the saved fee selections — without this the className
            // guard would replace the admin's choices with fresh defaults.
            const savedPlan = (data.application as Record<string, unknown>).feePlan as FeePlan | null;
            if (savedPlan && Array.isArray(savedPlan.items) && savedPlan.items.length) {
              if (!savedPlan.dueDate) savedPlan.dueDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
              setFeePlan(savedPlan);
            }
          }
        }
      } catch {
        if (!cancelled && applicationId) setSubmitError("Saved application could not be reloaded.");
      }
    };

    (async () => {
      await Promise.all([bootstrap(), loadExisting()]);
      if (cancelled || !mountedRef.current) return;
      if (!applicationId) {
        // Nothing is bound: a clean form. This branch also runs when the bound
        // draft is dropped (re-entering "Admit Student" from the sidebar while
        // the wizard stays mounted), so a finished application can never be
        // carried over and resubmitted under a new admission.
        const state = freshState(bootLocal);
        setApplication(state.application);
        setDocuments(state.documents);
        setFeePlan(state.feePlan);
        setStatus("");
        setSubmittedRequestNo(null);
        setDuplicates([]);
        setDuplicateAck(false);
        setDuplicateError(null);
        setActionError(null);
        setActionOk(false);
        setStep(0);
      } else if (savedDocuments) {
        setDocuments(mergeDocuments(bootLocal, savedDocuments));
      }
      setLoading(false);
    })();

    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
    // Re-runs whenever the bound draft changes: the wizard keeps its mount
    // while the pathname stays the same, so a stale application id would
    // otherwise survive the switch and be submitted as somebody else's row.
  }, [applicationId, profileEdit]);

  useEffect(() => {
    if (!boot || !application) return;
    const effectiveClass = String(application.className ?? "");
    if (effectiveClass && boot.feeStructures[effectiveClass] && feePlan.items.length === 0) {
      setFeePlan(defaultFeePlan(boot.feeStructures, effectiveClass));
    }
  }, [className]);

  const refresh = async () => {
    if (!applicationId) return;
    try {
      const data = await fetch(`/api/admission-applications/${applicationId}`).then((r) => r.json());
      if (data && typeof data.application === "object" && data.application !== null) {
        setApplication({ ...data.application });
        setDocuments(mergeDocuments(boot, (data.documents as Document[]) ?? []));
        setStatus(String(data.application.status ?? ""));
        setActionOk(true);
      }
    } catch {
      setActionError("Application could not be refreshed.");
    }
  };

  const setField = (key: string, value: unknown) => {
    setApplication((current) => ({ ...current, [key]: value }));
    if (key === "className" && boot && boot.feeStructures[String(value)] && feePlan.items.length === 0) {
      setFeePlan(defaultFeePlan(boot.feeStructures, String(value)));
    }
  };

  const updateFileMapHandler = (newFileMap: Record<string, File | null>) => {
    setFileMap(newFileMap);
  };

  /** Base64 data URL of any file — what the server stores in the DB. */
  const readFileData = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("The file could not be read."));
      reader.readAsDataURL(file);
    });

  /**
   * Compresses an image to a JPEG data URL (max 900px on the long side) so a
   * camera shot or phone photo fits comfortably in the admissions.photo
   * column instead of a multi-megabyte raw upload.
   */
  const imageToDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new window.Image();
        img.onload = () => {
          const scale = Math.min(1, 900 / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        };
        img.onerror = () => reject(new Error("The image could not be read."));
        img.src = String(reader.result ?? "");
      };
      reader.onerror = () => reject(new Error("The file could not be read."));
      reader.readAsDataURL(file);
    });

  /**
   * The student photo is stored inside the application (admissions.photo and,
   * after activation, students.profile_photo) as a data URL — both the file
   * picker and the camera capture land here.
   */
  const setPhotoFile = async (file: File | null) => {
    if (!file) return;
    try {
      const dataUrl = await imageToDataUrl(file);
      if (!mountedRef.current) return;
      setApplication((current) => ({ ...current, photo: dataUrl }));
      setFileMap((current) => ({ ...current, photo: file }));
    } catch {
      if (mountedRef.current) setActionError("The photo could not be processed — try another image.");
    }
  };

  const setDocumentFile = (docType: string, file: File | null) => {
    setFileMap((current) => ({ ...current, [docType]: file }));
    if (!file) {
      setDocumentData((current) => {
        const next = { ...current };
        delete next[docType];
        return next;
      });
    } else {
      // The bytes must be in the payload as a data URL — the server stores
      // exactly what it receives, so they are read the moment the file is
      // picked, never at save time.
      void readFileData(file)
        .then((data) => { if (mountedRef.current) setDocumentData((current) => ({ ...current, [docType]: data })); })
        .catch(() => { if (mountedRef.current) setActionError(`${file.name} could not be read — pick it again before saving.`); });
    }
    setDocuments((current) =>
      current.map((doc) => {
        if (doc.docType !== docType) return doc;
        const next: Document = { ...doc };
        if (!file) {
          next.fileName = "";
          next.fileType = "";
          next.fileSize = 0;
        } else {
          next.fileName = file.name.slice(0, 255);
          next.fileType = file.type || "";
          next.fileSize = file.size;
          next.verification = "Pending";
          next.exceptionReason = undefined;
        }
        return next;
      }),
    );
  };

  const composePayload = (includeDocumentFiles: boolean) => {
    const payload: Record<string, unknown> = { ...application };
    const transport: Record<string, unknown> = { optIn: feePlan.transport.optIn ? "1" : "0" };
    if (feePlan.transport.optIn) {
      transport.route = feePlan.transport.route;
      transport.stop = feePlan.transport.stop;
      transport.fee = String(feePlan.transport.fee);
    }
    payload.transportOptIn = transport.optIn;
    payload.transportRoute = transport.route;
    payload.transportStop = transport.stop;
    payload.transportFee = transport.fee;
    payload.feePlan = {
      items: feePlan.items.map((item) => ({
        feeType: item.feeType,
        amount: item.amount,
        frequency: item.frequency,
        refundable: item.refundable ? "1" : "0",
        selected: item.selected ? "1" : "0",
      })),
      dueDate: feePlan.dueDate,
      transport: transport,
      discount: feePlan.discount
        ? {
            type: feePlan.discount.type,
            value: String(feePlan.discount.value),
            reason: feePlan.discount.reason,
            approvedBy: feePlan.discount.approvedBy,
            expiry: feePlan.discount.expiry,
          }
        : null,
    };
    if (includeDocumentFiles) {
      payload.documents = documents.map((doc) => {
        const file = fileMap[doc.docType];
        return {
          docType: doc.docType,
          // Base64 captured at pick time — blob URLs never leave the browser.
          fileData: documentData[doc.docType] ?? "",
          fileName: file ? file.name : doc.fileName ?? "",
          fileType: file ? file.type : doc.fileType ?? "",
          fileSize: file ? file.size : doc.fileSize ?? 0,
        };
      });
    }
    return payload;
  };

  const saveProfile = async () => {
    if (!applicationId) return;
    setSaving(true);
    setSubmitError(null);
    setActionOk(false);
    try {
      const response = await fetch(`/api/admission-applications/${applicationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...composePayload(false), action: "profile-save", reason: profileReason }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Profile could not be saved.");
      setActionOk(true);
      setProfileReason("");
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Profile could not be saved.");
    } finally { setSaving(false); }
  };

  const save = async (submit: boolean) => {
    if (!mountedRef.current) return;
    setSaving(true);
    setSubmitError(null);
    setActionError(null);
    setActionOk(false);
    try {
      const payload = composePayload(submit);
      const create = !applicationId;
      const cleanPayload: Record<string, unknown> = create
        ? Object.fromEntries(
            Object.entries(payload).filter(
              ([key]) => key !== "id" && key !== "applicationNo" && key !== "admissionNo" && key !== "status",
            ),
          )
        : payload;
      const body: Record<string, unknown> = {
        action: submit ? "submit" : "save",
        application: cleanPayload,
      };
      if (submit && duplicates.length && duplicateAck) {
        body.duplicateAck = true;
      }
      const saveUrl = applicationId ? `/api/admission-applications/${applicationId}` : "/api/admission-applications";
      const result = await fetch(saveUrl, {
        method: applicationId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(applicationId ? { ...payload, action: submit ? "submit" : "save" } : body),
      });
      const data = await result.json();
      if (result.ok) {
        if ("id" in data && typeof data.id === "number") {
          setApplication((prev) => ({ ...prev, id: data.id }));
        }
        if (data.applicationNo) setApplication((prev) => ({ ...prev, applicationNo: data.applicationNo }));
        setStatus(data.status ?? status);
        if (applicationId) {
          setApplication((prev) => ({ ...prev, id: applicationId }));
        } else if ("id" in data && typeof data.id === "number") {
          setApplication((prev) => ({ ...prev, id: data.id }));
        }
        if (!applicationId && data.id) {
          // A first submit already created the application and queued it, so
          // keep the confirmation on screen and just sync the URL. A plain
          // draft save still reloads so the wizard reloads the saved draft.
          if (submit && typeof data.requestNo === "string" && data.requestNo) {
            router.replace(`/admissions/new?id=${data.id}`);
          } else {
            window.location.assign(`/admissions/new?id=${data.id}`);
            return;
          }
        }
        setActionOk(true);
        if (submit) {
          setStatus(typeof data.status === "string" && data.status ? data.status : "Submitted");
          // The application is now in the Admission Requests queue for
          // officer triage — surface the link and refresh the menu badge.
          if (typeof data.requestNo === "string" && data.requestNo) {
            setSubmittedRequestNo(data.requestNo);
            window.dispatchEvent(new Event("admission-requests-updated"));
          }
          setStep(6);
        }
      } else {
        if (data.duplicates && Array.isArray(data.duplicates) && data.requiresAck !== false) {
          setDuplicates(data.duplicates as ReviewDuplicate[]);
          setDuplicateAck(false);
          setDuplicateError(null);
          setSubmitError(data.error ?? "Similar applications found.");
          setActionOk(false);
          return;
        }
        const firstValidationError = Array.isArray(data.validationErrors) && data.validationErrors[0];
        if (firstValidationError) {
          setSubmitError(firstValidationError.message);
          setActionOk(false);
          return;
        }
        setSubmitError(data.error ?? "Could not save this application.");
        setActionOk(false);
      }
    } catch {
      setSubmitError("Network error while saving. Please try again.");
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const action = async (name: string, extra?: Record<string, unknown>) => {
    if (!applicationId || !mountedRef.current) return;
    setSaving(true);
    setActionError(null);
    setActionOk(false);
    try {
      const result = await fetch(`/api/admission-applications/${applicationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: name, ...extra }),
      });
      const data = await result.json();
      if (result.ok) {
        setActionOk(true);
        if (data.application) setApplication(data.application);
        if (data.documents) setDocuments(mergeDocuments(boot, data.documents as Document[]));
        if (data.status) setStatus(data.status);
        if (name === "approve" || name === "activate") {
          // The activation endpoint replies with ids, not the full row — merge
          // them so the completion screen can show the reserved student id and
          // the invoice the server actually issued.
          setApplication((prev) => ({
            ...prev,
            admissionNo: data.admissionNo ?? prev.admissionNo,
            rollNumber: data.rollNumber ?? prev.rollNumber,
            familyCode: data.familyCode ?? prev.familyCode,
            invoiceNo: data.invoiceNo ?? prev.invoiceNo,
            invoiceAmount: data.invoiceAmount ?? prev.invoiceAmount,
          }));
        }
        if (name === "approve") {
          setStep(6);
          window.dispatchEvent(new Event("students-updated"));
        }
        if (name === "activate") {
          setStep(7);
          window.dispatchEvent(new Event("students-updated"));
        }
      } else {
        setActionError(data.error ?? "The action could not be completed.");
        setActionOk(false);
      }
    } catch {
      setActionError("Network error while performing the action.");
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const stepLabel = (n: number) => {
    const labels = [
      "Student Details",
      "Parents & Guardian",
      "Academic Details",
      "Documents",
      "Fee & Services",
      "Review & Submit",
      "Approval & Activation",
    ];
    return labels[n] ?? `Step ${n + 1}`;
  };

  const stepPanels: StepPanel[] = [
    {
      title: "Student Details",
      subtitle: "Basic student information, identity and photo.",
      render: (ctx) => (
        <div className="student-details">
          <div className="student-details-grid">
            <label>
              <span>First Name<b>*</b></span>
              <input
                value={String(ctx.application.firstName ?? "")}
                name="firstName"
                required
                onChange={(e) => ctx.setField("firstName", e.currentTarget.value)}
              />
            </label>
            <label>
              <span>Last Name</span>
              <input
                value={String(ctx.application.lastName ?? "")}
                name="lastName"
                onChange={(e) => ctx.setField("lastName", e.currentTarget.value)}
              />
            </label>
            <label>
              <span>Date of Birth<b>*</b></span>
              <input
                type="date"
                value={String(ctx.application.dateOfBirth ?? "")}
                name="dateOfBirth"
                required
                onChange={(e) => ctx.setField("dateOfBirth", e.currentTarget.value)}
              />
              {Boolean(ctx.application.dateOfBirth) && (
                <small className="muted">
                  Age: {(() => {
                    const dob = new Date(String(ctx.application.dateOfBirth));
                    const today = new Date();
                    let age = today.getFullYear() - dob.getFullYear();
                    const monthDiff = today.getMonth() - dob.getMonth();
                    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
                      age--;
                    }
                    return age;
                  })()} years
                </small>
              )}
            </label>
            <label>
              <span>Gender<b>*</b></span>
              <select
                value={String(ctx.application.gender ?? "Male")}
                name="gender"
                onChange={(e) => ctx.setField("gender", e.currentTarget.value)}
              >
                {ctx.boot?.genderOptions.map((g) => <option key={g}>{g}</option>)}
              </select>
            </label>
            <label>
              <span>Blood Group</span>
              <select
                value={String(ctx.application.bloodGroup ?? "O+")}
                name="bloodGroup"
                onChange={(e) => ctx.setField("bloodGroup", e.currentTarget.value)}
              >
                {["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"].map((g) => <option key={g}>{g}</option>)}
              </select>
            </label>
          </div>
          <details className="student-details-more">
            <summary>Show additional details</summary>
            <div className="student-details-grid">
              <label>
                <span>B-Form / Birth Certificate No</span>
                <input
                  value={String(ctx.application.bFormNo ?? "")}
                  name="bFormNo"
                  onChange={(e) => ctx.setField("bFormNo", e.currentTarget.value)}
                  placeholder="Recorded for duplicate check"
                />
              </label>
              <label>
                <span>Nationality<b>*</b></span>
                <input
                  value={String(ctx.application.nationality ?? "")}
                  name="nationality"
                  required
                  onChange={(e) => ctx.setField("nationality", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Place of Birth</span>
                <input
                  value={String(ctx.application.birthplace ?? "")}
                  name="birthplace"
                  onChange={(e) => ctx.setField("birthplace", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Religion</span>
                <input
                  value={String(ctx.application.religion ?? "")}
                  name="religion"
                  onChange={(e) => ctx.setField("religion", e.currentTarget.value)}
                />
              </label>
            </div>
          </details>
          <details className="student-details-more">
            <summary>Health & Special Assistance</summary>
            <div className="student-details-grid">
              <label className="wide-field">
                <span>Medical Conditions / Allergies</span>
                <textarea
                  value={String(ctx.application.medicalConditions ?? "")}
                  name="medicalConditions"
                  rows={3}
                  onChange={(e) => ctx.setField("medicalConditions", e.currentTarget.value)}
                  placeholder="Any known allergies, medical conditions, or health concerns"
                />
              </label>
              <label className="wide-field">
                <span>Special Assistance Notes</span>
                <textarea
                  value={String(ctx.application.assistanceNotes ?? "")}
                  name="assistanceNotes"
                  rows={3}
                  onChange={(e) => ctx.setField("assistanceNotes", e.currentTarget.value)}
                  placeholder="Any special assistance or accommodations required"
                />
              </label>
            </div>
          </details>
          <details className="student-details-more">
            <summary>Student Photo</summary>
            <div className="student-details-grid">
              <label className="wide-field">
                <span>Upload Photo</span>
                <input
                  type="file"
                  accept="image/*"
                  name="photo"
                  onChange={(e) => { void setPhotoFile(e.currentTarget.files?.[0] ?? null); }}
                />
                {fileMap.photo
                  ? <small className="muted">Selected: {fileMap.photo.name} — saved with the application.</small>
                  : null}
              </label>
              <button
                className="btn secondary"
                onClick={() => ctx.setCameraOpen(true)}
                type="button"
              >
                <Camera size={15} />Take Photo
              </button>
            </div>
          </details>
          <CameraCapture
            open={ctx.cameraOpen}
            onClose={() => ctx.setCameraOpen(false)}
            onCapture={(file) => { void setPhotoFile(file); }}
          />
        </div>
      ),
    },
    {
      title: "Parents & Guardian",
      subtitle: "At least one responsible adult with name and mobile is required.",
      render: (ctx) => (
        <div className="student-details">
          <section className="student-form-section">
            <h3>Father / Guardian Information</h3>
            <div className="student-details-grid">
              <label>
                <span>First Name<b>*</b></span>
                <input
                  value={String(ctx.application.fatherName ?? "")}
                  name="fatherName"
                  required
                  onChange={(e) => ctx.setField("fatherName", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>CNIC Number</span>
                <input
                  value={String(ctx.application.fatherCnic ?? "")}
                  name="fatherCnic"
                  onChange={(e) => ctx.setField("fatherCnic", e.currentTarget.value)}
                  placeholder="42101-..."
                />
              </label>
              <label>
                <span>Mobile Number</span>
                <input
                  value={String(ctx.application.fatherMobile ?? "")}
                  name="fatherMobile"
                  onChange={(e) => ctx.setField("fatherMobile", e.currentTarget.value)}
                  placeholder="0300-..."
                />
              </label>
              <label>
                <span>Occupation</span>
                <input
                  value={String(ctx.application.fatherOccupation ?? "")}
                  name="fatherOccupation"
                  onChange={(e) => ctx.setField("fatherOccupation", e.currentTarget.value)}
                />
              </label>
            </div>
          </section>
          <section className="student-form-section">
            <h3>Mother Information</h3>
            <div className="student-details-grid">
              <label>
                <span>First Name</span>
                <input
                  value={String(ctx.application.motherName ?? "")}
                  name="motherName"
                  onChange={(e) => ctx.setField("motherName", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>CNIC Number</span>
                <input
                  value={String(ctx.application.motherCnic ?? "")}
                  name="motherCnic"
                  onChange={(e) => ctx.setField("motherCnic", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Mobile Number</span>
                <input
                  value={String(ctx.application.motherMobile ?? "")}
                  name="motherMobile"
                  onChange={(e) => ctx.setField("motherMobile", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Occupation</span>
                <input
                  value={String(ctx.application.motherOccupation ?? "")}
                  name="motherOccupation"
                  onChange={(e) => ctx.setField("motherOccupation", e.currentTarget.value)}
                />
              </label>
            </div>
          </section>
          <section className="student-form-section">
            <h3>Guardian Information</h3>
            <div className="student-details-grid">
              <label>
                <span>Guardian Name</span>
                <input
                  value={String(ctx.application.guardianName ?? "")}
                  name="guardianName"
                  onChange={(e) => ctx.setField("guardianName", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Relationship</span>
                <select
                  value={String(ctx.application.guardianRelationship ?? "Guardian")}
                  name="guardianRelationship"
                  onChange={(e) => ctx.setField("guardianRelationship", e.currentTarget.value)}
                >
                  <option>Father</option>
                  <option>Mother</option>
                  <option>Guardian</option>
                </select>
              </label>
              <label>
                <span>Mobile Number</span>
                <input
                  value={String(ctx.application.guardianMobile ?? "")}
                  name="guardianMobile"
                  onChange={(e) => ctx.setField("guardianMobile", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Email</span>
                <input
                  type="email"
                  value={String(ctx.application.guardianEmail ?? "")}
                  name="guardianEmail"
                  onChange={(e) => ctx.setField("guardianEmail", e.currentTarget.value)}
                  placeholder="parent@example.com"
                />
              </label>
            </div>
          </section>
          <section className="student-form-section">
            <h3>Contact Details</h3>
            <div className="student-details-grid">
              <label className="wide-field">
                <span>Residential Address<b>*</b></span>
                <textarea
                  value={String(ctx.application.residentialAddress ?? "")}
                  name="residentialAddress"
                  required
                  rows={3}
                  onChange={(e) => ctx.setField("residentialAddress", e.currentTarget.value)}
                  placeholder="House no, street, city"
                />
              </label>
              <label>
                <span>City</span>
                <input
                  value={String(ctx.application.city ?? "")}
                  name="city"
                  onChange={(e) => ctx.setField("city", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Emergency Contact Name<b>*</b></span>
                <input
                  value={String(ctx.application.emergencyName ?? "")}
                  name="emergencyName"
                  required
                  onChange={(e) => ctx.setField("emergencyName", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Emergency Contact Phone<b>*</b></span>
                <input
                  value={String(ctx.application.emergencyPhone ?? "")}
                  name="emergencyPhone"
                  required
                  onChange={(e) => ctx.setField("emergencyPhone", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Primary Contact</span>
                <select
                  value={String(ctx.application.primaryContact ?? "Father")}
                  name="primaryContact"
                  onChange={(e) => ctx.setField("primaryContact", e.currentTarget.value)}
                >
                  <option>Father</option>
                  <option>Mother</option>
                  <option>Guardian</option>
                </select>
              </label>
            </div>
          </section>
          <section className="student-form-section">
            <h3>Communication Preferences</h3>
            <div className="student-details-grid">
              <label>
                <span>SMS Alerts</span>
                <select
                  value={String(ctx.application.smsAlerts ?? "1")}
                  name="smsAlerts"
                  onChange={(e) => ctx.setField("smsAlerts", e.currentTarget.value)}
                >
                  <option value="1">Yes</option>
                  <option value="0">No</option>
                </select>
              </label>
              <label>
                <span>WhatsApp Alerts</span>
                <select
                  value={String(ctx.application.whatsappAlerts ?? "0")}
                  name="whatsappAlerts"
                  onChange={(e) => ctx.setField("whatsappAlerts", e.currentTarget.value)}
                >
                  <option value="1">Yes</option>
                  <option value="0">No</option>
                </select>
              </label>
              <label>
                <span>Email Alerts</span>
                <select
                  value={String(ctx.application.emailAlerts ?? "1")}
                  name="emailAlerts"
                  onChange={(e) => ctx.setField("emailAlerts", e.currentTarget.value)}
                >
                  <option value="1">Yes</option>
                  <option value="0">No</option>
                </select>
              </label>
            </div>
          </section>
          <details className="student-details-more">
            <summary>Pickup & Custody Information</summary>
            <div className="student-details-grid">
              <label className="wide-field">
                <span>Pickup Authorization</span>
                <textarea
                  value={String(ctx.application.pickupAuthorization ?? "")}
                  name="pickupAuthorization"
                  rows={3}
                  onChange={(e) => ctx.setField("pickupAuthorization", e.currentTarget.value)}
                  placeholder="List authorized adults for student pickup"
                />
              </label>
              <label className="wide-field">
                <span>Custody / Access Restrictions</span>
                <textarea
                  value={String(ctx.application.custodyRestrictions ?? "")}
                  name="custodyRestrictions"
                  rows={3}
                  onChange={(e) => ctx.setField("custodyRestrictions", e.currentTarget.value)}
                  placeholder="Any custody restrictions or access limitations"
                />
              </label>
            </div>
          </details>
        </div>
      ),
    },
    {
      title: "Academic Details",
      subtitle: "Campus, session, class, section and admission source.",
      render: (ctx) => {
        const classNameValue = String(ctx.application.className ?? "");
        const sections = ctx.boot?.classes.find((c) => c.name === classNameValue)?.sections ?? [];
        return (
          <div className="student-details">
            <div className="student-details-grid">
              <label>
                <span>Campus<b>*</b></span>
                <select
                  value={String(ctx.application.campus ?? "Main Campus")}
                  name="campus"
                  onChange={(e) => ctx.setField("campus", e.currentTarget.value)}
                >
                  {ctx.boot?.campuses.map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <label>
                <span>Academic Session<b>*</b></span>
                {ctx.boot?.sessions.length ? (
                  <select
                    value={String(ctx.application.sessionName ?? "")}
                    name="sessionName"
                    required
                    onChange={(e) => ctx.setField("sessionName", e.currentTarget.value)}
                  >
                    {ctx.boot.sessions.map((session) => (
                      <option key={session} value={session}>{session}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={String(ctx.application.sessionName ?? "")}
                    name="sessionName"
                    required
                    onChange={(e) => ctx.setField("sessionName", e.currentTarget.value)}
                  />
                )}
              </label>
              <label>
                <span>Admission Type<b>*</b></span>
                <select
                  value={String(ctx.application.admissionType ?? "New")}
                  name="admissionType"
                  onChange={(e) => ctx.setField("admissionType", e.currentTarget.value)}
                >
                  {ctx.boot?.admissionTypes.map((t) => <option key={t}>{t}</option>)}
                </select>
              </label>
              <label>
                <span>Admission Source</span>
                <select
                  value={String(ctx.application.admissionSource ?? "Walk-In")}
                  name="admissionSource"
                  onChange={(e) => ctx.setField("admissionSource", e.currentTarget.value)}
                >
                  {ctx.boot?.admissionSources.map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
              <label>
                <span>Admission Date<b>*</b></span>
                <input
                  type="date"
                  value={String(ctx.application.admissionDate ?? "")}
                  name="admissionDate"
                  required
                  onChange={(e) => ctx.setField("admissionDate", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Previous School</span>
                <input
                  value={String(ctx.application.previousSchool ?? "")}
                  name="previousSchool"
                  onChange={(e) => ctx.setField("previousSchool", e.currentTarget.value)}
                  placeholder="Previous school name"
                />
              </label>
            </div>
            <div className="student-details-grid">
              <label>
                <span>Class<b>*</b></span>
                <select
                  value={classNameValue}
                  name="className"
                  required
                  onChange={(e) => ctx.setField("className", e.currentTarget.value)}
                >
                  <option value="">Select Class</option>
                  {ctx.boot?.classes.map((c) => <option key={c.name}>{c.name}</option>)}
                </select>
              </label>
              <label>
                <span>Section<b>*</b></span>
                <select
                  value={String(ctx.application.sectionName ?? "A")}
                  name="sectionName"
                  required
                  onChange={(e) => ctx.setField("sectionName", e.currentTarget.value)}
                  disabled={!classNameValue}
                >
                  <option value="">Select Section</option>
                  {sections.map((s) => <option key={s.id}>{s.name}</option>)}
                </select>
                {classNameValue && String(ctx.application.sectionName) && (
                  <small className="muted">
                    Roll number will be auto-assigned upon activation
                  </small>
                )}
              </label>
              <label>
                <span>Shift</span>
                <select
                  value={String(ctx.application.shift ?? "Morning")}
                  name="shift"
                  onChange={(e) => ctx.setField("shift", e.currentTarget.value)}
                >
                  {ctx.boot?.shifts.map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
              <label>
                <span>Last Completed Class</span>
                <input
                  value={String(ctx.application.lastCompletedClass ?? "")}
                  name="lastCompletedClass"
                  onChange={(e) => ctx.setField("lastCompletedClass", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Previous Result</span>
                <input
                  value={String(ctx.application.previousResult ?? "")}
                  name="previousResult"
                  onChange={(e) => ctx.setField("previousResult", e.currentTarget.value)}
                />
              </label>
              <label>
                <span>Leaving Certificate Ref</span>
                <input
                  value={String(ctx.application.leavingCertificateRef ?? "")}
                  name="leavingCertificateRef"
                  onChange={(e) => ctx.setField("leavingCertificateRef", e.currentTarget.value)}
                />
              </label>
            </div>
          </div>
        );
      },
    },
    {
      title: "Documents",
      subtitle: "Attach required documents. Missing required docs keep the application in Pending Documents.",
      render: (ctx) => {
        const isAdmin = ctx.userRole === "admin";
        const inReview = ["Submitted", "Under Review", "Pending Documents"].includes(ctx.status);
        const canVerify = isAdmin && inReview;
        return (
        <div className="student-details">
          {ctx.documents.map((doc) => {
            const file = ctx.fileMap[doc.docType];
            return (
              <div key={doc.id} className="student-details-grid document-field">
                <span className="document-type-badge">
                  {doc.isRequired ? "Required" : "Optional"}
                </span>
                <div className="document-field-body">
                  <div className="document-field-head">
                    <span>{doc.docType}</span>
                    {doc.isRequired ? <small>Required</small> : <small>Optional</small>}
                    <span className={`doc-status-badge ${doc.verification?.toLowerCase() ?? "pending"}`}>
                      {doc.verification ?? "Pending"}
                    </span>
                  </div>
                  {doc.fileName ? (
                    <div className="document-file">
                      <span className="document-file-name">{doc.fileName}</span>
                      <span className="document-file-meta">
                        {(doc.fileSize ?? 0) > 1024 * 1024
                          ? `${((doc.fileSize ?? 0) / 1024 / 1024).toFixed(2)} MB`
                          : `${((doc.fileSize ?? 0) / 1024).toFixed(1)} KB`}
                        {doc.fileType ? ` · ${doc.fileType}` : ""}
                      </span>
                      <input
                        className="sr-only"
                        type="file"
                        accept="image/*,application/pdf"
                        id={`doc-${doc.id}`}
                        onChange={(e) => {
                          const next = e.currentTarget.files?.[0] ?? null;
                          ctx.setDocumentFile(doc.docType, next);
                        }}
                      />
                      <label htmlFor={`doc-${doc.id}`} className="btn secondary small">
                        Replace
                      </label>
                    </div>
                  ) : (
                    <>
                      <input
                        className="sr-only"
                        type="file"
                        accept="image/*,application/pdf"
                        id={`doc-${doc.id}`}
                        onChange={(e) => {
                          const next = e.currentTarget.files?.[0] ?? null;
                          ctx.setDocumentFile(doc.docType, next);
                        }}
                      />
                      <label htmlFor={`doc-${doc.id}`} className="btn secondary small">
                        Upload Document
                      </label>
                    </>
                  )}
                  {canVerify && doc.id > 0 && doc.fileName && (
                    <div className="document-review-actions">
                      <button
                        className="btn secondary small"
                        type="button"
                        disabled={ctx.saving || doc.verification === "Verified"}
                        onClick={() => ctx.action("verify-document", { docId: doc.id, verification: "Verified" })}
                      >
                        Verify
                      </button>
                      <button
                        className="btn secondary small"
                        type="button"
                        disabled={ctx.saving || doc.verification === "Rejected"}
                        onClick={() => {
                          const note = window.prompt("Why is this document rejected?");
                          if (note) ctx.action("verify-document", { docId: doc.id, verification: "Rejected", note });
                        }}
                      >
                        Reject
                      </button>
                    </div>
                  )}
                  {/* An exception is the documented way to clear a required
                      document that was never uploaded, so it must be offered on
                      placeholder rows too — the server upserts the row by type. */}
                  {canVerify && !doc.exceptionReason && (
                    <div className="document-review-actions">
                      <button
                        className="btn secondary small"
                        type="button"
                        disabled={ctx.saving}
                        onClick={() => {
                          const exceptionReason = window.prompt("Authorized exception reason:");
                          if (exceptionReason) {
                            const expiry = window.prompt("Exception expiry date (YYYY-MM-DD, optional):") ?? "";
                            const ref = doc.id > 0 ? { docId: doc.id } : { docType: doc.docType };
                            ctx.action("document-exception", { ...ref, exceptionReason, expiry });
                          }
                        }}
                      >
                        Record Exception
                      </button>
                    </div>
                  )}
                  {doc.reviewNote && <small className="muted">Reviewer note: {doc.reviewNote}</small>}
                  {doc.exceptionReason && <small className="muted">Exception: {doc.exceptionReason}</small>}
                </div>
              </div>
            );
          })}
        </div>
        );
      },
    },
    {
      title: "Fee & Services",
      subtitle: "Auto-loaded from the class fee structure. Select the charges for the initial invoice.",
      render: (ctx) => {
        const classNameValue = String(ctx.application.className ?? "");
        const structures = ctx.boot?.feeStructures[classNameValue] ?? [];
        const items = ctx.feePlan.items.length ? ctx.feePlan.items : structures.map((fee) => ({
          feeType: fee.feeType,
          amount: fee.amount,
          frequency: fee.frequency,
          refundable: fee.refundable,
          selected: fee.frequency === "Monthly" || fee.frequency === "One-Time",
        }));
        const subtotal = items.reduce((sum, item) => sum + (item.selected ? item.amount : 0), 0) + (ctx.feePlan.transport.optIn ? ctx.feePlan.transport.fee : 0);
        const discount = ctx.feePlan.discount
          ? ctx.feePlan.discount.type.toLowerCase().includes("percent")
            ? Math.min(subtotal, (subtotal * ctx.feePlan.discount.value) / 100)
            : Math.min(subtotal, ctx.feePlan.discount.value)
          : 0;
        const total = Math.max(0, subtotal - discount);

        return (
          <div className="student-details">
            <div className="fee-summary">
              <div className="fee-summary-row"><span>Subtotal</span><strong>{subtotal.toFixed(2)}</strong></div>
              {ctx.feePlan.discount && (
                <div className="fee-summary-row discount">
                  <span>{ctx.feePlan.discount.type} — {ctx.feePlan.discount.value} {ctx.feePlan.discount.type.toLowerCase().includes("percent") ? "%" : ""}</span>
                  <strong>-{discount.toFixed(2)}</strong>
                </div>
              )}
              <div className="fee-summary-row total"><span>Total</span><strong>{total.toFixed(2)}</strong></div>
            </div>
            <div className="student-details-grid fee-items">
              {items.map((item, index) => (
                <label key={index} className="fee-item">
                  <input
                    type="checkbox"
                    checked={item.selected}
                    onChange={(e) => {
                      const checked = e.currentTarget.checked;
                      // Build from the rendered list: when feePlan.items is
                      // still empty the fallback rows are shown, and writing
                      // into an empty array would create a sparse plan.
                      ctx.setFeePlan({
                        ...ctx.feePlan,
                        items: items.map((row, i) => (i === index ? { ...row, selected: checked } : row)),
                      });
                    }}
                  />
                  <span>
                    <span className="fee-item-name">{item.feeType}</span>
                    <small>{item.frequency}{item.refundable ? " · Refundable" : ""}</small>
                  </span>
                  <strong>{(item.selected ? item.amount : 0).toFixed(2)}</strong>
                </label>
              ))}
            </div>
            <div className="student-details-grid">
              <label className="wide-field">
                <span>Fee Due Date</span>
                <input
                  type="date"
                  value={ctx.feePlan.dueDate ?? ""}
                  onChange={(e) => ctx.setFeePlan({ ...ctx.feePlan, dueDate: e.currentTarget.value })}
                />
              </label>
              <label>
                <span>Discount Type</span>
                <select
                  value={ctx.feePlan.discount?.type && ctx.feePlan.discount?.type !== "" ? ctx.feePlan.discount.type : ""}
                  onChange={(e) =>
                    ctx.setFeePlan({
                      ...ctx.feePlan,
                      discount: e.currentTarget.value ? { type: e.currentTarget.value, value: 0, reason: "", approvedBy: "", expiry: "" } : null,
                    })
                  }
                >
                  <option value="">No discount</option>
                  <option>Scholarship (Amount)</option>
                  <option>Tuition Discount (%)</option>
                  <option>Sibling Discount (%)</option>
                </select>
              </label>
              {ctx.feePlan.discount && (
                <>
                  <label>
                    <span>Discount Value</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={String(ctx.feePlan.discount.value)}
                      onChange={(e) =>
                        ctx.setFeePlan({
                          ...ctx.feePlan,
                          discount: { ...ctx.feePlan.discount!, value: Math.max(0, Number(e.currentTarget.value) || 0) },
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>Discount Reason</span>
                    <input
                      value={ctx.feePlan.discount.reason}
                      onChange={(e) =>
                        ctx.setFeePlan({
                          ...ctx.feePlan,
                          discount: { ...ctx.feePlan.discount!, reason: e.currentTarget.value },
                        })
                      }
                      placeholder="E.g. sibling discount, merit scholarship"
                    />
                  </label>
                  <label>
                    <span>Approved By</span>
                    <input
                      value={ctx.feePlan.discount.approvedBy}
                      onChange={(e) =>
                        ctx.setFeePlan({
                          ...ctx.feePlan,
                          discount: { ...ctx.feePlan.discount!, approvedBy: e.currentTarget.value },
                        })
                      }
                    />
                  </label>
                </>
              )}
            </div>
            <details className="student-details-more">
              <summary>Transport & Additional Charges</summary>
              <div className="student-details-grid">
                <label>
                  <span>Include Transport</span>
                  <select
                    value={ctx.feePlan.transport.optIn ? "Yes" : "No"}
                    onChange={(e) =>
                      ctx.setFeePlan({
                        ...ctx.feePlan,
                        transport: { ...ctx.feePlan.transport, optIn: e.currentTarget.value === "Yes" },
                      })
                    }
                  >
                    <option value="No">No</option>
                    <option value="Yes">Yes</option>
                  </select>
                </label>
                {ctx.feePlan.transport.optIn && (
                  <>
                    <label>
                      <span>Route</span>
                      <input
                        value={ctx.feePlan.transport.route}
                        onChange={(e) => ctx.setFeePlan({ ...ctx.feePlan, transport: { ...ctx.feePlan.transport, route: e.currentTarget.value } })}
                        placeholder="Route name or code"
                      />
                    </label>
                    <label>
                      <span>Stop</span>
                      <input
                        value={ctx.feePlan.transport.stop}
                        onChange={(e) => ctx.setFeePlan({ ...ctx.feePlan, transport: { ...ctx.feePlan.transport, stop: e.currentTarget.value } })}
                        placeholder="Pickup stop"
                      />
                    </label>
                    <label>
                      <span>Transport Fee</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={String(ctx.feePlan.transport.fee)}
                        onChange={(e) => ctx.setFeePlan({ ...ctx.feePlan, transport: { ...ctx.feePlan.transport, fee: Math.max(0, Number(e.currentTarget.value) || 0) } })}
                      />
                    </label>
                  </>
                )}
              </div>
            </details>
            <details className="student-details-more">
              <summary>Portal & Login Setup</summary>
              <div className="student-details-grid">
                <label>
                  <span>Parent Portal Invite</span>
                  <select
                    value={String(ctx.application.portalInvite ?? "1")}
                    name="portalInvite"
                    onChange={(e) => ctx.setField("portalInvite", e.currentTarget.value)}
                  >
                    <option value="1">Yes - Send invitation</option>
                    <option value="0">No - Don't send</option>
                  </select>
                  <small className="muted">Send secure activation link to parent</small>
                </label>
                <label>
                  <span>Student Login Creation</span>
                  <select
                    value={String(ctx.application.studentLogin ?? "0")}
                    name="studentLogin"
                    onChange={(e) => ctx.setField("studentLogin", e.currentTarget.value)}
                  >
                    <option value="1">Yes - Create login</option>
                    <option value="0">No - Don't create</option>
                  </select>
                  <small className="muted">Create student account for LMS access</small>
                </label>
              </div>
            </details>
          </div>
        );
      },
    },
    {
      title: "Review & Submit",
      subtitle: "Confirm the application summary, acknowledge duplicates if any, then submit.",
      render: (ctx) => {
        const classNameValue = String(ctx.application.className ?? "");
        const sections = ctx.boot?.classes.find((c) => c.name === classNameValue)?.sections ?? [];
        const section = sections.find((s) => s.name === ctx.application.sectionName) ?? null;
        const enrolled = section?.enrolled ?? 0;
        const capacity = section?.capacity ?? 0;
        const seat = capacity > 0 ? `${enrolled} / ${capacity}` : "No capacity set";
        return (
          <div className="student-details review-step">
            <div className="review-blocks">
              <section className="review-block">
                <h3>Student</h3>
                <dl className="review-grid">
                  <dt>Full Name</dt><dd>{[ctx.application.firstName, ctx.application.lastName].filter(Boolean).join(" ") || "—"}</dd>
                  <dt>Date of Birth</dt><dd>{ctx.application.dateOfBirth ? new Date(String(ctx.application.dateOfBirth)).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) : "—"}</dd>
                  <dt>Gender</dt><dd>{String(ctx.application.gender ?? "—")}</dd>
                  <dt>Blood Group</dt><dd>{String(ctx.application.bloodGroup ?? "—")}</dd>
                  <dt>B-Form / Birth Certificate</dt><dd>{String(ctx.application.bFormNo ?? "—")}</dd>
                  <dt>Nationality</dt><dd>{String(ctx.application.nationality ?? "—")}</dd>
                </dl>
              </section>
              <section className="review-block">
                <h3>Contact</h3>
                <dl className="review-grid">
                  <dt>Residential Address</dt><dd>{String(ctx.application.residentialAddress ?? "—")}</dd>
                  <dt>City</dt><dd>{String(ctx.application.city ?? "—")}</dd>
                  <dt>Primary Contact</dt><dd>{String(ctx.application.primaryContact ?? "Father")}</dd>
                  <dt>Emergency Contact</dt><dd>{[ctx.application.emergencyName, ctx.application.emergencyPhone].filter(Boolean).join(" — ") || "—"}</dd>
                </dl>
              </section>
              <section className="review-block">
                <h3>Parents / Guardian</h3>
                <dl className="review-grid">
                  <dt>Father</dt><dd>{[ctx.application.fatherName, ctx.application.fatherMobile].filter(Boolean).join(" — ") || "—"}</dd>
                  <dt>Mother</dt><dd>{[ctx.application.motherName, ctx.application.motherMobile].filter(Boolean).join(" — ") || "—"}</dd>
                  <dt>Guardian</dt><dd>{[ctx.application.guardianName, ctx.application.guardianRelationship, ctx.application.guardianMobile].filter(Boolean).join(" — ") || "—"}</dd>
                  <dt>Guardian Email</dt><dd>{String(ctx.application.guardianEmail ?? "—")}</dd>
                </dl>
              </section>
              <section className="review-block">
                <h3>Academic</h3>
                <dl className="review-grid">
                  <dt>Campus</dt><dd>{String(ctx.application.campus ?? "—")}</dd>
                  <dt>Session</dt><dd>{String(ctx.application.sessionName ?? "—")}</dd>
                  <dt>Class</dt><dd>{String(ctx.application.className ?? "—")}</dd>
                  <dt>Section</dt><dd>{[ctx.application.sectionName, section ? ` (${seat})` : ""].join("")}</dd>
                  <dt>Admission Type</dt><dd>{String(ctx.application.admissionType ?? "New")}</dd>
                  <dt>Admission Date</dt><dd>{String(ctx.application.admissionDate ?? "—")}</dd>
                </dl>
              </section>
              <section className="review-block">
                <h3>Fee & Services</h3>
                <div className="review-fee-list">
                  {(ctx.feePlan.items ?? []).filter((item) => item.selected).map((item, index) => (
                    <div key={index} className="review-fee-item">
                      <span>{item.feeType}</span>
                      <strong>{item.amount.toFixed(2)}</strong>
                      <small>{item.frequency}{item.refundable ? " · Refundable" : ""}</small>
                    </div>
                  ))}
                  {ctx.feePlan.transport.optIn && (
                    <div className="review-fee-item">
                      <span>Transport Fee</span>
                      <strong>{ctx.feePlan.transport.fee.toFixed(2)}</strong>
                      <small>{ctx.feePlan.transport.route ? `Route ${ctx.feePlan.transport.route}` : ""}{ctx.feePlan.transport.stop ? ` · Stop ${ctx.feePlan.transport.stop}` : ""}</small>
                    </div>
                  )}
                  {ctx.feePlan.discount && (
                    <div className="review-fee-item discount">
                      <span>{ctx.feePlan.discount.type}</span>
                      <strong>-{ctx.feePlan.discount.value} {ctx.feePlan.discount.type.toLowerCase().includes("percent") ? "%" : ""}</strong>
                      <small>{ctx.feePlan.discount.reason || "Approved"}</small>
                    </div>
                  )}
                  <div className="review-fee-item total">
                    <span>Total</span>
                    <strong>{((ctx.feePlan.items ?? []).reduce((sum, item) => sum + (item.selected ? item.amount : 0), 0) + (ctx.feePlan.transport.optIn ? ctx.feePlan.transport.fee : 0) - (ctx.feePlan.discount ? (ctx.feePlan.discount.type.toLowerCase().includes("percent") ? Math.min(((ctx.feePlan.items ?? []).reduce((sum, item) => sum + (item.selected ? item.amount : 0), 0) + (ctx.feePlan.transport.optIn ? ctx.feePlan.transport.fee : 0)) * ctx.feePlan.discount.value / 100, (ctx.feePlan.items ?? []).reduce((sum, item) => sum + (item.selected ? item.amount : 0), 0) + (ctx.feePlan.transport.optIn ? ctx.feePlan.transport.fee : 0)) : ctx.feePlan.discount.value) : 0)).toFixed(2)}</strong>
                  </div>
                </div>
              </section>
              <section className="review-block">
                <h3>Documents</h3>
                <div className="review-doc-list">
                  {ctx.documents.map((doc) => (
                    <div key={doc.id} className="review-doc-item">
                      <span className="doc-name">{doc.docType}</span>
                      <span className={`doc-status ${doc.verification?.toLowerCase() ?? "pending"}`}>
                        {doc.verification ?? "Pending"}
                      </span>
                      {doc.fileName && <small className="doc-file">{doc.fileName}</small>}
                      {doc.exceptionReason && <small className="doc-exception">Exception: {doc.exceptionReason}</small>}
                    </div>
                  ))}
                </div>
              </section>
            </div>
            {ctx.duplicates.length ? (
              <section className="duplicate-review">
                <h3>Similar Applications Found</h3>
                <p className="muted">{ctx.duplicateError ?? "A reviewer must decide how to handle these before this application can be submitted."}</p>
                <ul className="duplicate-list">
                  {ctx.duplicates.map((d) => (
                    <li key={d.applicationNo} className={`duplicate-item ${d.matchType.toLowerCase().includes("b-form") ? "hard" : "soft"}`}>
                      <span className="duplicate-match">{d.matchType}</span>
                      <span className="duplicate-detail">
                        {d.fullName} · {d.className}
                        {d.admissionNo ? ` · ${d.admissionNo}` : ""}
                        {d.bFormNo ? ` · B-Form ${d.bFormNo}` : ""}
                        {d.guardianMobile ? ` · ${d.guardianMobile}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
                <label className="duplicate-ack">
                  <input
                    type="checkbox"
                    checked={ctx.duplicateAck}
                    onChange={(e) => ctx.setDuplicateAck(e.currentTarget.checked)}
                  />
                  I have reviewed the similar applications and confirm how to proceed.
                </label>
              </section>
            ) : null}
          </div>
        );
      },
    },
    {
      title: "Approval & Activation",
      subtitle: "Admin/Principal approves the application; activation creates the student ID, enrollment, family link, invoice and portal invite.",
      render: (ctx) => {
        const isAdmin = ctx.userRole === "admin";
        const isEditable = ["Draft", "Submitted", "Under Review", "Changes Requested", "Pending Documents"].includes(ctx.status);
        const isApproved = ctx.status === "Approved Awaiting Payment" || ctx.status === "Active";
        const awaitingPayment = ctx.status === "Approved Awaiting Payment";
        const active = ctx.status === "Active";
        const canApprove = isAdmin && ["Draft", "Submitted", "Under Review", "Pending Documents", "Changes Requested"].includes(ctx.status);
        const canDecide = isAdmin && ["Submitted", "Under Review", "Pending Documents", "Changes Requested"].includes(ctx.status);
        const feeTotal = (plan: typeof ctx.feePlan) => {
          const subtotal = plan.items.reduce((sum, item) => sum + (item.selected ? item.amount : 0), 0) + (plan.transport.optIn ? plan.transport.fee : 0);
          const discount = plan.discount
            ? plan.discount.type.toLowerCase().includes("percent")
              ? Math.min(subtotal, (subtotal * plan.discount.value) / 100)
              : Math.min(subtotal, plan.discount.value)
            : 0;
          return Math.max(0, subtotal - discount);
        };

        const printApplication = () => window.print();
        // The server's issued invoice is authoritative; the local fee plan is
        // only a fallback for screens rendered before activation returns.
        const issuedAmount = ctx.application.invoiceAmount;
        const invoiceDisplay = issuedAmount !== undefined && issuedAmount !== null
          ? Number(issuedAmount).toFixed(2)
          : feeTotal(ctx.feePlan).toFixed(2);

        const receivePayment = async () => {
          const amount = Number(window.prompt("Payment amount received:"));
          if (!Number.isFinite(amount) || amount <= 0) return;
          const method = window.prompt("Payment method (Cash, Bank Transfer, Card, Cheque, Online):", "Cash") ?? "Cash";
          await ctx.action("record-payment", { amount, method });
        };

        return (
          <div className="student-details review-step">
            {active ? (
              <div className="completion-screen">
                <div className="completion-header">
                  <h2>Admission Complete!</h2>
                  <p className="muted">Student has been successfully activated</p>
                </div>
                <div className="completion-summary">
                  <div className="completion-item">
                    <span>Admission Number</span>
                    <strong>{String(ctx.application.admissionNo ?? "—")}</strong>
                  </div>
                  <div className="completion-item">
                    <span>Class / Section</span>
                    <strong>{[String(ctx.application.className ?? ""), String(ctx.application.sectionName ?? "")].filter(Boolean).join(" - ") || "—"}</strong>
                  </div>
                  <div className="completion-item">
                    <span>Linked Parent</span>
                    <strong>{[String(ctx.application.fatherName ?? ""), String(ctx.application.motherName ?? ""), String(ctx.application.guardianName ?? "")].filter(Boolean)[0] ?? String(ctx.application.primaryContact ?? "—")}</strong>
                  </div>
                  <div className="completion-item">
                    <span>Initial Invoice Amount</span>
                    <strong>{invoiceDisplay}</strong>
                  </div>
                  <div className="completion-item">
                    <span>Status</span>
                    <strong className="status-badge active">Active</strong>
                  </div>
                </div>
                <div className="completion-actions">
                  <button className="btn secondary" type="button" onClick={printApplication}>
                    Print Admission Form
                  </button>
                  <button className="btn secondary" type="button" onClick={() => window.location.assign(`/students?admissionNo=${encodeURIComponent(String(ctx.application.admissionNo ?? ""))}`)}>
                    Open Student Profile
                  </button>
                  <button className="btn secondary" type="button" onClick={printApplication}>
                    Print Voucher
                  </button>
                  <button className="btn secondary" type="button" onClick={receivePayment}>
                    Receive Payment
                  </button>
                  <button className="btn secondary" type="button" onClick={() => ctx.action("send-invite")}>
                    Send Welcome Invite
                  </button>
                  <button className="btn primary" type="button" onClick={() => window.location.assign("/admissions/new")}>
                    Admit Another
                  </button>
                </div>
              </div>
            ) : ctx.application.id ? (
              <>
                <div className="approval-status">
                  <span className={`status-badge ${ctx.status}`}>{ctx.status}</span>
                  {ctx.application.applicationNo ? <span className="application-no">Application No: {String(ctx.application.applicationNo)}</span> : null}
                  {ctx.application.admissionNo ? <span className="application-no">Student ID: {String(ctx.application.admissionNo)}</span> : null}
                  {ctx.application.decisionReason ? <p className="muted">Decision note: {String(ctx.application.decisionReason)}</p> : null}
                </div>
                {ctx.actionError ? (
                  <div className="approval-note">
                    <span className="status-badge rejected">Approval failed — {ctx.actionError}</span>
                  </div>
                ) : null}
                {ctx.actionOk && ctx.status === "Active" && ctx.application.admissionNo ? (
                  <div className="approval-note">
                    <span className="status-badge info">Approved & activated — Student ID {String(ctx.application.admissionNo)} created. Open Student Information to view.</span>
                  </div>
                ) : null}
                {isApproved && (
                  <div className="approval-note">
                    <span className="status-badge info">Initial invoice is created and the fee account is live.</span>
                  </div>
                )}
                <div className="approval-actions">
                  {canApprove && (
                    <button
                      className="btn primary"
                      type="button"
                      disabled={ctx.saving}
                      onClick={async () => {
                        const required = ["Birth Certificate / B-Form"];
                        const missing = required.filter((type) => {
                          const doc = (ctx.documents ?? []).find((d: { docType?: string; verification?: string; exceptionReason?: string }) => d.docType === type);
                          return !doc || !(doc.verification === "Verified" || doc.exceptionReason);
                        });
                        if (missing.length) {
                          const reason = window.prompt(`Required document "${missing[0]}" is not verified. Record an authorized exception? Enter reason (Cancel to abort):`);
                          if (!reason) return;
                          const expiry = window.prompt("Exception expiry date (YYYY-MM-DD, optional):") ?? "";
                          const doc = (ctx.documents ?? []).find((d: { docType?: string; id?: number }) => d.docType === missing[0]);
                          const ref = doc && Number(doc.id) > 0 ? { docId: doc.id } : { docType: missing[0] };
                          await ctx.action("document-exception", { ...ref, exceptionReason: reason, expiry });
                        }
                        const __payload = composePayload(false) as { feePlan?: { dueDate?: string; items?: unknown[] } };
                        await ctx.action("approve", __payload);
                        // Show the newly created student directly in Student Information.
                        try {
                          const res = await fetch(`/api/admission-applications/${applicationId}`);
                          const data = await res.json();
                          const admissionNo = data?.application?.admissionNo ?? data?.application?.admission_no;
                          if (admissionNo) {
                            window.location.assign(`/students/all`);
                          }
                        } catch {
                          /* navigation is best-effort; the completion screen still shows the result */
                        }
                      }}
                    >
                      {ctx.saving ? "Approving..." : "Approve"}
                    </button>
                  )}
                  {awaitingPayment && isAdmin && (
                    <>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={ctx.saving}
                        onClick={receivePayment}
                      >
                        Record Payment
                      </button>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={ctx.saving}
                        onClick={() => ctx.action("activate")}
                      >
                        {ctx.saving ? "Activating..." : "Activate"}
                      </button>
                    </>
                  )}
                  {canDecide && (
                    <>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={ctx.saving}
                        onClick={() => {
                          const reason = window.prompt("What should the admission officer correct?");
                          if (reason) ctx.action("request-changes", { reason });
                        }}
                      >
                        Request Changes
                      </button>
                      <button
                        className="btn secondary"
                        type="button"
                        disabled={ctx.saving}
                        onClick={() => {
                          const reason = window.prompt("Reason for rejection:");
                          if (reason) ctx.action("reject", { reason });
                        }}
                      >
                        Reject
                      </button>
                    </>
                  )}
                  {ctx.status === "Submitted" && !isAdmin && (
                    <button
                      className="btn secondary"
                      type="button"
                      disabled={ctx.saving}
                      onClick={() => ctx.action("review")}
                    >
                      Move to Under Review
                    </button>
                  )}
                  {Boolean(ctx.application.inviteToken) && (
                    <div className="invite-token">
                      <span className="invite-label">Portal invite token</span>
                      <code className="invite-code">{String(ctx.application.inviteToken ?? "")}</code>
                      <span className="invite-note">Use this token in the parent/student activation link. Never send it as a password.</span>
                    </div>
                  )}
                </div>
                {ctx.submittingForReview && (
                  <div className="approval-note">
                    <span className="status-badge info">Submitting for review</span>
                  </div>
                )}
              </>
            ) : (
              <div className="approval-status">
                <span className="status-badge draft">Draft</span>
                <p className="muted">Save the application first, then submit it for review.</p>
              </div>
            )}
          </div>
        );
      },
    },
  ];
  const visiblePanels = profileEdit ? stepPanels.slice(0, 2) : stepPanels;
  const progressPercent = Math.round(((step + 1) / visiblePanels.length) * 100);

  return (
    <div className="admit-wizard" ref={wizardRef}>
      {loading ? (
        <div className="wizard-loading">
          <div className="wizard-spinner" />
          <p>Loading admission setup data…</p>
        </div>
      ) : submitError && !application.id ? (
        <div className="wizard-error">
          <p className="wizard-error-text">{submitError}</p>
          {boot ? <button className="btn secondary" type="button" onClick={() => { setSubmitError(null); setStep(0); }}>Back to form</button> : null}
        </div>
      ) : (
        <>
          <div className="wizard-header">
            <div className="wizard-hero">
            <div className="wizard-heading">
              <span className="wizard-badge" aria-hidden="true"><Sparkles size={17} /></span>
              <div className="wizard-title">
              <p className="wizard-eyebrow">{profileEdit ? "Student profile" : "Admission Management"}</p>
              <h1>{profileEdit ? `Edit Profile · ${String(application.fullName || application.admissionNo || "Student")}` : "New Admission"}</h1>
              <p className="wizard-step-line">Step {step + 1} of {visiblePanels.length} · {visiblePanels[step]?.title}</p>
              {visiblePanels[step]?.subtitle ? <p className="wizard-subtitle">{visiblePanels[step]?.subtitle}</p> : null}
            </div>
            </div>
            <div className="wizard-hero-side">
            <span
              className="wizard-ring"
              aria-label={`${progressPercent}% of the admission form completed`}
              style={{ background: `conic-gradient(#5eead4 ${progressPercent}%, rgba(255,255,255,0.16) 0)` }}
            >
              <span className="wizard-ring-inner">{step + 1}<small>/{visiblePanels.length}</small></span>
            </span>
            <p className="wizard-percent">{progressPercent}<small>% complete</small></p>
            </div>
          </div>
          <div className="wizard-progress" aria-hidden="true">
            <span style={{ transform: `scaleX(${progressPercent / 100})` }} />
          </div>
          <ol className="wizard-steps" aria-label="Admission steps">
              {visiblePanels.map((panel, index) => {
                const StepIcon = STEP_ICONS[index] ?? Sparkles;
                return (
                <li
                key={index}
                className={index === step ? "current" : index < step ? "done" : ""}
                aria-current={index === step ? "step" : undefined}
                style={{ "--i": index } as CSSProperties}
              >
                  <span className="step-no">{index < step ? <Check size={15} strokeWidth={3} aria-hidden="true" /> : <StepIcon size={15} strokeWidth={2} aria-hidden="true" />}</span>
                  <span className="step-label" title={panel.title}>{panel.title}</span>
                </li>
                );
              })}
            </ol>
          </div>

          <div className="wizard-body">
            {status && isTerminalStatus(status) && !profileEdit ? (
              <div className="approval-note">
                <span className="status-badge rejected">This application is {status}</span>
                <p className="muted">
                  This application is closed — it can no longer be edited or approved. Start a new admission instead.
                </p>
                <button className="btn primary" type="button" onClick={() => router.replace("/admissions/new")}>
                  Start New Admission
                </button>
              </div>
            ) : null}
            {status && !profileEdit && !submittedRequestNo && !isEditableStatus(status) && !isTerminalStatus(status) ? (
              <div className="approval-note">
                <span className="status-badge info">In review — {status}</span>
                <p className="muted">
                  Drafting is closed, but this application is still live: an admin approves it from Step 7 (Approval &amp; Activation).
                </p>
              </div>
            ) : null}
            {profileEdit ? <div className="approval-note profile-edit-note"><span className="status-badge info">Editing active student profile</span><p className="muted">Update student and guardian details, then save with a reason. Class, section and fee records are managed in their own workflows.</p><label>Reason for change <input value={profileReason} onChange={(event) => setProfileReason(event.target.value)} maxLength={255} placeholder="Why is this profile changing?" /></label></div> : null}
            {!profileEdit && submittedRequestNo ? (
              <div className="approval-note">
                <span className="status-badge info">Submitted for approval — now in Admission Requests ({submittedRequestNo}).</span>
                <Link className="btn primary" href="/admissions/requests">Open Admission Requests</Link>
              </div>
            ) : null}
            <div className="wizard-panel" key={step}>
            {visiblePanels[step]?.render({
              boot,
              application,
              documents,
              status: profileEdit ? "" : status,
              userRole,
              loading: false,
              saving,
              submitError,
              actionError,
              actionOk,
              duplicateAck,
              duplicates,
              duplicateError,
              submittingForReview: false,
              refresh,
              setField,
              setDocumentFile,
              updateFileMapHandler,
              step,
              setStep,
              feePlan,
              setFeePlan,
              setDuplicateAck,
              action,
              fileMap,
              cameraOpen,
              setCameraOpen,
            })}
            </div>

            <div className="wizard-footer">
              <div className="wizard-status-line">
              {!saving && !submitError && !actionError && !actionOk ? (
                <span className="wizard-step-hint">
                  Step {step + 1} of {visiblePanels.length} · {progressPercent}% complete
                </span>
              ) : null}
                {saving ? <span className="wizard-saving">Saving…</span> : null}
                {submitError ? <span className="wizard-error-inline">{submitError}</span> : null}
                {actionError ? <span className="wizard-error-inline">{actionError}</span> : null}
                {actionOk ? <span className="wizard-ok">{step === 6 && submittedRequestNo ? `Submitted for approval (${submittedRequestNo}).` : "Saved."}</span> : null}
              </div>
              <div className="wizard-actions">
                {profileEdit ? <Link className="btn secondary" href="/students/all">Back to Students</Link> : null}
                {step > 0 && (
                  <button
                    className="btn secondary"
                    type="button"
                    disabled={saving}
                    onClick={() => setStep(step - 1)}
                  >
                    Previous
                  </button>
                )}
                {!profileEdit && step < visiblePanels.length - 1 && (
                  <button
                    className="btn secondary"
                    type="button"
                    disabled={saving}
                    onClick={() => save(false)}
                  >
                    {saving ? "Saving…" : "Save Draft"}
                  </button>
                )}
                {step < visiblePanels.length - 1 && (
                  <button
                    className="btn primary"
                    type="button"
                    disabled={saving}
                    onClick={() => setStep(step + 1)}
                  >
                    Next: {visiblePanels[step + 1]?.title} <ArrowRight className="wizard-arrow" size={16} aria-hidden="true" />
                  </button>
                )}
                {profileEdit ? <button className="btn primary" type="button" disabled={saving || !profileReason.trim()} onClick={() => void saveProfile()}>{saving ? "Saving..." : "Save Profile"}</button> : null}
                {!profileEdit && step === 5 && (
                  <button
                    className="btn primary"
                    type="button"
                    disabled={saving || (!!status && !submittedRequestNo && !isEditableStatus(status))}
                    onClick={() => save(true)}
                  >
                    {saving ? "Submitting…" : "Submit for Approval"} <ArrowRight className="wizard-arrow" size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

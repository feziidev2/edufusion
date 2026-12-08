"use client";

import { useCallback, useId, useState, type FormEvent } from "react";

export default function FeeIncrementExclusionDialog({ studentName, onCancel, onSave }: {
  studentName: string;
  onCancel: () => void;
  onSave: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const titleId = useId();
  const showDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = reason.trim();
    if (trimmed) onSave(trimmed);
  }

  return (
    <dialog aria-labelledby={titleId} className="fee-increment-exclusion-dialog" onClose={onCancel} ref={showDialog}>
      <form className="xml-modal form-modal" onSubmit={submit}>
        <div className="xml-modal-head">
          <div><h2 id={titleId}>Exclude student from increment</h2><p>{studentName}</p></div>
        </div>
        <div className="form-modal-body student-form">
          <label>
            Reason for exclusion
            <textarea maxLength={255} onChange={(event) => setReason(event.target.value)} required rows={3} value={reason} />
          </label>
        </div>
        <div className="xml-modal-foot">
          <button className="btn secondary" onClick={(event) => event.currentTarget.closest("dialog")?.close()} type="button">Cancel</button>
          <button className="btn primary" disabled={!reason.trim()} type="submit">Exclude student</button>
        </div>
      </form>
    </dialog>
  );
}

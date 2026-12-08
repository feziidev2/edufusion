"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, RefreshCw, X } from "lucide-react";

/**
 * Camera capture viewport — opens the device camera in a modal, shows the
 * live feed and hands the captured frame to the caller as a File, so any
 * upload field (student photo, admission documents) can accept a camera
 * shot alongside a picked file. The stream is always stopped on close.
 */
export default function CameraCapture({
  open,
  onClose,
  onCapture,
}: {
  open: boolean;
  onClose: () => void;
  onCapture: (file: File) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState("");
  const [facing, setFacing] = useState<"user" | "environment">("user");

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  const startStream = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 960 } },
      audio: false,
    });
    streamRef.current = stream;
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      await videoRef.current.play().catch(() => undefined);
    }
  }, [facing]);

  useEffect(() => {
    if (!open) return stopStream();
    let cancelled = false;
    startStream().then(
      () => { if (!cancelled) setError(""); },
      () => { if (!cancelled) setError("Camera is not available — allow camera permission, or use the Upload Photo button instead."); },
    );
    return () => { cancelled = true; stopStream(); };
  }, [open, startStream, stopStream]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  /** Flip between the front and rear camera. */
  const flip = () => setFacing((current) => (current === "user" ? "environment" : "user"));

  /** Freeze the current frame into a PNG and hand it to the caller. */
  const capture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = canvasRef.current ?? document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    canvas.toBlob((blob) => {
      if (!blob) return;
      onCapture(new File([blob], "camera-photo.png", { type: "image/png" }));
      onClose();
    }, "image/png");
  };

  if (!open) return null;

  return (
    <div className="xml-modal-backdrop doc-preview-backdrop" onClick={onClose}>
      <div
        className="doc-preview-modal camera-modal"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Camera capture"
      >
        <div className="xml-modal-head">
          <div>
            <h2><Camera size={18} />Camera</h2>
            <p>Center the student in the frame, then press Capture.</p>
          </div>
          <button aria-label="Close camera" className="icon-btn" onClick={onClose} type="button"><X size={18} /></button>
        </div>
        <div className="doc-preview-body camera-body">
          <video autoPlay muted playsInline ref={videoRef} />
          <canvas hidden ref={canvasRef} />
          {error ? <p className="form-message error">{error}</p> : null}
        </div>
        <div className="camera-actions">
          <button className="btn secondary" onClick={flip} type="button"><RefreshCw size={15} />Flip</button>
          <button className="btn primary" disabled={Boolean(error)} onClick={capture} type="button"><Camera size={15} />Capture</button>
        </div>
      </div>
    </div>
  );
}

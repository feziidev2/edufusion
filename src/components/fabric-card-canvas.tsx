"use client";

import { useEffect, useRef } from "react";
import QRCode from "qrcode";
import { CARD_FIELDS, cardFieldText, type CardDesignLayout, type CardField } from "@/lib/student-card-design";
import type { CardPrintSettings } from "@/components/student-card-designer";

type Props = {
  layout: CardDesignLayout;
  frontAssetId: string | null;
  settings: CardPrintSettings;
  campus: string;
  editable: boolean;
  onChange: (layout: CardDesignLayout) => void;
  onSelect: (field: CardField) => void;
  cardType?: "student" | "staff";
};

export function FabricCardCanvas({ layout, frontAssetId, settings, campus, editable, onChange, onSelect, cardType = "student" }: Props) {
  const element = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const onChangeRef = useRef(onChange);
  const onSelectRef = useRef(onSelect);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);

  useEffect(() => {
    if (!element.current || !frame.current) return;
    let disposed = false;
    let canvas: import("fabric").Canvas | undefined;
    let observer: ResizeObserver | undefined;

    async function setup() {
      const { Canvas, FabricImage, Rect, Circle, Text } = await import("fabric");
      if (disposed || !element.current || !frame.current) return;
      canvas = new Canvas(element.current, {
        width: layout.canvasWidth, height: layout.canvasHeight,
        selection: false, preserveObjectStacking: true,
        backgroundColor: layout.backgroundColor,
      });
      const current = canvas;
      const fit = () => {
        if (!frame.current) return;
        const scale = Math.min(1, frame.current.clientWidth / layout.canvasWidth);
        current.setDimensions({ width: Math.round(layout.canvasWidth * scale), height: Math.round(layout.canvasHeight * scale) });
        current.setZoom(scale);
        current.requestRenderAll();
      };
      observer = new ResizeObserver(fit);
      observer.observe(frame.current);
      fit();

      if (frontAssetId) {
        try {
          const image = await FabricImage.fromURL(`/api/student-id-card-designs?asset=${encodeURIComponent(frontAssetId)}`);
          if (disposed) return;
          image.set({ left: 0, top: 0, scaleX: layout.canvasWidth / (image.width || 1), scaleY: layout.canvasHeight / (image.height || 1), selectable: false, evented: false });
          current.add(image);
        } catch { /* The editable fields remain available if the background cannot load. */ }
      } else {
        current.add(new Rect({ left: 0, top: 0, width: layout.canvasWidth, height: 118, fill: layout.accentColor, selectable: false, evented: false }));
      }

      const qrUrl = await QRCode.toDataURL("EFCARD:PREVIEW", { width: 180, margin: 0 }).catch(() => "");
      if (disposed) return;
      const values: Record<Exclude<CardField, "photo" | "qr">, string> = {
        school: settings.school, name: cardType === "staff" ? "Staff Name" : "Student Name", admission: cardType === "staff" ? "Employee ID: EF-ST-001" : "Admission: EF-2026-0001",
        className: cardType === "staff" ? "Teacher" : "Grade 1 / A", campus: campus || "Main Campus", session: cardType === "staff" ? "Academic Department" : settings.session,
        expiry: `Valid until ${settings.expiry}`,
      };
      for (const key of CARD_FIELDS) {
        const field = layout.fields[key];
        if (!field.visible) continue;
        let object: import("fabric").FabricObject;
        if (key === "photo") {
          object = layout.photoShape === "circle"
            ? new Circle({ left: field.x, top: field.y, radius: field.size / 2, fill: "#e7eff1", stroke: "#ffffff", strokeWidth: 3 })
            : new Rect({ left: field.x, top: field.y, width: field.size, height: field.size * 1.2, rx: 14, ry: 14, fill: "#e7eff1", stroke: "#ffffff", strokeWidth: 6 });
        } else if (key === "qr") {
          if (qrUrl) {
            const image = await FabricImage.fromURL(qrUrl);
            if (disposed) return;
            image.set({ left: field.x, top: field.y, scaleX: field.size / (image.width || 1), scaleY: field.size / (image.height || 1) });
            object = image;
          } else {
            object = new Rect({ left: field.x, top: field.y, width: field.size, height: field.size, fill: "#ffffff" });
          }
        } else {
          object = new Text(cardFieldText(values[key], field, layout.canvasWidth), {
            left: field.x, top: field.y - field.size * .9, fontSize: field.size,
            fontFamily: "Arial", fontWeight: key === "school" || key === "name" ? "bold" : "normal",
            fill: key === "school" && !frontAssetId ? "#ffffff" : layout.textColor,
          });
        }
        object.set({ selectable: editable, evented: editable, lockRotation: true, lockUniScaling: true, lockScalingFlip: true, cornerColor: "#078f87", borderColor: "#078f87", transparentCorners: false });
        (object as typeof object & { cardField: CardField }).cardField = key;
        current.add(object);
      }
      current.on("selection:created", (event) => {
        const key = (event.selected?.[0] as typeof event.selected[0] & { cardField?: CardField } | undefined)?.cardField;
        if (key) onSelectRef.current(key);
      });
      current.on("selection:updated", (event) => {
        const key = (event.selected?.[0] as typeof event.selected[0] & { cardField?: CardField } | undefined)?.cardField;
        if (key) onSelectRef.current(key);
      });
      current.on("object:modified", (event) => {
        const object = event.target as typeof event.target & { cardField?: CardField };
        const key = object?.cardField;
        if (!key) return;
        const old = layout.fields[key];
        const size = Math.max(14, Math.min(key === "photo" || key === "qr" ? 300 : 72,
          Math.round(key === "photo" || key === "qr" ? object.getScaledWidth() : old.size * (object.scaleX || 1))));
        const x = Math.max(0, Math.min(layout.canvasWidth, Math.round(object.left || 0)));
        const y = Math.max(0, Math.min(layout.canvasHeight, Math.round((object.top || 0) + (key === "photo" || key === "qr" ? 0 : size * .9))));
        onChangeRef.current({ ...layout, fields: { ...layout.fields, [key]: { ...old, x, y, size } } });
      });
      current.requestRenderAll();
    }
    void setup();
    return () => { disposed = true; observer?.disconnect(); canvas?.dispose(); };
  }, [layout, frontAssetId, settings.school, settings.session, settings.expiry, campus, editable, cardType]);

  return <div ref={frame} className="fabric-card-frame"><canvas ref={element} aria-label={`Fabric.js ${cardType} card editor`} /></div>;
}

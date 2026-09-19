"use client";

import { Printer } from "lucide-react";

export default function PrintButton({ label = "Create / Print" }: { label?: string }) {
  return (
    <button className="btn primary no-print" type="button" onClick={() => window.print()}>
      <Printer size={15} />
      {label}
    </button>
  );
}

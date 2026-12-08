"use client";

import FeeIncrementView from "@/components/fee-increment-view";
import type { PageSpec } from "@/lib/data";

export default function FeeIncrementAmountView({ page }: { page: PageSpec }) {
  return <FeeIncrementView mode="amount" page={page} />;
}

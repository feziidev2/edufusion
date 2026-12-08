"use client";

import { use } from "react";
import LiveJoinPanel from "@/components/live-join-panel";

/** Student entry point with a class code in the link. */
export default function JoinLiveClass({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return <LiveJoinPanel initialCode={(code || "").toUpperCase()} />;
}

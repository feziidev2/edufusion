"use client";

import Link from "next/link";
import { ArrowRight, ShieldCheck, Users } from "lucide-react";
import { HR_WORKFLOWS } from "@/lib/hr-navigation";
import { canAccessPath } from "@/lib/access-menu";
import styles from "./hr-management-view.module.css";

export default function HrManagementView({ modules }: { modules?: string[] | null }) {
  const workflows=HR_WORKFLOWS.filter(item=>canAccessPath(item.href,modules ?? null));
  const groups=[...new Set(workflows.map(item=>item.group))];
  return <div className={styles.page}>
    <header className={styles.hero}>
      <div><p className="eyebrow">People &amp; approvals</p><h1>HR Management</h1>
        <p>Manage staff and move attendance, leave and payroll through review.</p></div>
      <Users size={48} aria-hidden="true" />
    </header>
    <div className={styles.approvals}><ShieldCheck size={22} aria-hidden="true"/><p>Finalize attendance before HR payroll approval. Review salary drafts before finance approval.</p></div>
    <div className={styles.groups}>{groups.map(group=><section key={group} className={styles.group}>
      <h2>{group}</h2><div>{workflows.filter(item=>item.group===group).map(item=><Link key={item.href} href={item.href} className={styles.link}>
        <span>{item.label}</span><ArrowRight size={17} aria-hidden="true"/>
      </Link>)}</div>
    </section>)}</div>
  </div>;
}

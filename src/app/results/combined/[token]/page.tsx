import { notFound } from "next/navigation";
import { readSentCombinedResult } from "@/lib/test-result-link";
import styles from "./result.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Combined test result · EduFusion Suite", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function CombinedResultPage({ params }: { params: Promise<{ token: string }> }) {
  const result = await readSentCombinedResult((await params).token);
  if (!result) notFound();

  return (
    <main className={styles.page}>
      <article>
        <strong>EduFusion Suite · Combined test result</strong>
        <h1>{result.scheme}</h1>
        <p>{result.studentName}</p>
        <dl>
          <div><dt>Percentage</dt><dd>{result.percentage === null ? "—" : `${result.percentage}%`}</dd></div>
          <div><dt>Grade</dt><dd>{result.grade || "—"}</dd></div>
        </dl>
      </article>
    </main>
  );
}

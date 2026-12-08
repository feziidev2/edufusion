import type { Metadata } from "next";
import VerifyStudentCertificateView from "@/components/verify-student-certificate-view";

export const metadata: Metadata = { title: "Verify a certificate", robots: { index: false, follow: false } };

export default function VerifyCertificatePage() {
  return <VerifyStudentCertificateView />;
}


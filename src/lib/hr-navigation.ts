/** HR entry points reuse existing records and APIs. Access keys remain stable. */
export const HR_WORKFLOWS = [
  { label: "Staff Directory", href: "/hr", accessSection: "Staff Management", group: "People" },
  { label: "Departments", href: "/hr/departments", accessSection: "Staff Management", group: "People" },
  { label: "Recruitment & CV Bank", href: "/staff-management/job-inquiries-cv-bank", accessSection: "Staff Management", group: "People" },
  { label: "Staff Birthdays", href: "/staff-management/staff-birthdays", accessSection: "Staff Management", group: "People" },
  { label: "Staff Attendance", href: "/manage-attendance/staff-attendance", accessSection: "Manage Attendance", group: "Attendance & Leave" },
  { label: "Attendance HR Approval", href: "/hr-management/attendance-approval", sourcePath: "/manage-attendance/staff-attendance", accessSection: "Manage Attendance", group: "Attendance & Leave" },
  { label: "Staff Leave Approval", href: "/hr-management/staff-leave-approval", sourcePath: "/leave-management", accessSection: "Leave Management", group: "Attendance & Leave" },
  { label: "Staff Attendance Reports", href: "/hr-management/attendance-reports", sourcePath: "/manage-attendance/attendance-reports", accessSection: "Manage Attendance", group: "Attendance & Leave" },
  { label: "Payroll HR Review", href: "/hr-management/payroll-approval", sourcePath: "/salary-and-loan-management/generate-salary", accessSection: "Salary & Loan Management", group: "Salary & Loans" },
  { label: "Generate Salary", href: "/salary-and-loan-management/generate-salary", accessSection: "Salary & Loan Management", group: "Salary & Loans" },
  { label: "Manage Salaries & Payments", href: "/salary-and-loan-management/manage-salaries", accessSection: "Salary & Loan Management", group: "Salary & Loans" },
  { label: "Loan Management", href: "/salary-and-loan-management/loan-management", accessSection: "Salary & Loan Management", group: "Salary & Loans" },
  { label: "Salary Increment — Percentage", href: "/salary-and-loan-management/generate-salary-increment/by-percentage", accessSection: "Salary & Loan Management", group: "Salary Changes" },
  { label: "Salary Increment — Amount", href: "/salary-and-loan-management/generate-salary-increment/by-amount", accessSection: "Salary & Loan Management", group: "Salary Changes" },
  { label: "Salary Decrement — Percentage", href: "/salary-and-loan-management/generate-salary-decrement/by-percentage", accessSection: "Salary & Loan Management", group: "Salary Changes" },
  { label: "Salary Decrement — Amount", href: "/salary-and-loan-management/generate-salary-decrement/by-amount", accessSection: "Salary & Loan Management", group: "Salary Changes" },
  { label: "Salary Settings", href: "/salary-and-loan-management/salary-settings", accessSection: "Salary & Loan Management", group: "Salary & Loans" },
  { label: "Salary & Loan Reports", href: "/salary-and-loan-management/salary-and-loan-reports", accessSection: "Salary & Loan Management", group: "Reports & Documents" },
  { label: "Staff Salary Report", href: "/reports/staff-salary-report", accessSection: "Reporting Area", group: "Reports & Documents" },
  { label: "Staff Certificates", href: "/certification/staff-certificates", accessSection: "Certification", group: "Reports & Documents" },
  { label: "Print Staff ID Cards", href: "/id-card-printing/print-staff-cards", accessSection: "ID Card Printing", group: "Reports & Documents" },
  { label: "SMS to Staff", href: "/sms-management/sms-to-staff", accessSection: "SMS Management", group: "Staff Communication" },
  { label: "Staff App Notifications", href: "/mobile-app-notifications/notification-to-staff", accessSection: "Mobile App Notifications", group: "Staff Communication" },
  { label: "WhatsApp to Staff", href: "/whatsapp-notifications/message-to-staff", accessSection: "WhatsApp Notifications", group: "Staff Communication" },
] as const;

export const HR_ACCESS_SECTIONS = [...new Set(HR_WORKFLOWS.map(item => item.accessSection))];

export function hrWorkflowForPath(path: string) {
  return HR_WORKFLOWS.find(item => item.href === path);
}

/**
 * Who may be given access to what.
 *
 * The administrator picks the parts of the school a colleague may open on the
 * "Add User" screen — each pick is a check mark. A tick is one sidebar
 * section, so ticking "Reporting Area" gives exactly that section and nothing
 * else.
 *
 * The sections are grouped into families (admission, finance, reporting …) so
 * the list stays readable. The family key is kept for the grants that were
 * stored before the list worked per section: those are expanded on read, so no
 * account loses the access it already had.
 *
 * This file holds no imports on purpose: it is read by the server, the browser
 * and the plain-node tests alike.
 */

export type AccessFamily = {
  key: string;
  label: string;
  hint: string;
  /** The sidebar sections this family covers. */
  menuLabels: string[];
};

export type AccessSection = {
  /** The stored key of the section: the sidebar label itself. */
  key: string;
  label: string;
  family: string;
  hint: string;
};

export const ACCESS_FAMILIES: AccessFamily[] = [
  {
    key: "admission",
    label: "Admission",
    hint: "Admit students, drafts, bulk import, inquiries and admission reports.",
    menuLabels: ["Admission Management"],
  },
  {
    key: "students",
    label: "Students",
    hint: "Student information, promotion, birthdays and transfer certificate.",
    menuLabels: ["Student Management"],
  },
  {
    key: "parents",
    label: "Parents",
    hint: "Family accounts, account requests, gate passes and parent complaints.",
    menuLabels: ["Parent Accounts", "Parent Complaints"],
  },
  {
    key: "staff",
    label: "Staff",
    hint: "Staff records, departments, birthdays and job inquiries.",
    menuLabels: ["Staff Management"],
  },
  {
    key: "academics",
    label: "Academics",
    hint: "Classes, sections, subjects, timetable, calendar and ID card printing.",
    menuLabels: ["Classes & Sections", "Manage Subjects", "Syllabus", "Timetable Management", "Academic/Holiday Calendar", "ID Card Printing"],
  },
  {
    key: "hr",
    label: "HR Management",
    hint: "Staff, recruitment, attendance approval, staff leave, payroll review, salary changes and staff documents.",
    menuLabels: ["HR Management"],
  },
  {
    key: "attendance",
    label: "Attendance",
    hint: "Daily attendance, biometric devices, analytics and leave management.",
    menuLabels: ["Manage Attendance", "Attendance & Analytics", "Leave Management"],
  },
  {
    key: "fees",
    label: "Fees",
    hint: "Fee payment, fee structure, accountants, collection accounts and the card wallet.",
    menuLabels: ["Fee Payment", "Accountants", "Cards & Wallet"],
  },
  {
    key: "accounting",
    label: "Accounting",
    hint: "Accounting, expense management and salary with loans.",
    menuLabels: ["Accounting", "Expense Management", "Salary & Loan Management"],
  },
  {
    key: "reporting",
    label: "Reporting",
    hint: "Every report of the school, including grades and reports.",
    menuLabels: ["Reporting Area", "Grades & Reports"],
  },
  {
    key: "exams",
    label: "Exams",
    hint: "Test management, exam management and certificates.",
    menuLabels: ["Test Management", "Exam Management", "Certification"],
  },
  {
    key: "lms",
    label: "LMS",
    hint: "Learning management, courses, video tutorials and homework.",
    menuLabels: ["LMS Online", "Academics & Courses", "Video Tutorials"],
  },
  {
    key: "whatsapp",
    label: "WhatsApp",
    hint: "WhatsApp Cloud API settings, parent and staff messages, templates and the RoboBuddy bot.",
    menuLabels: ["WhatsApp API Settings", "WhatsApp Notifications", "RoboBuddy – Whatsapp Bot"],
  },
  {
    key: "communication",
    label: "Communication",
    hint: "SMS, mobile notifications, email alerts, noticeboard and messages.",
    menuLabels: [
      "SMS Management",
      "Mobile App Notifications",
      "Email Alerts",
      "SMS/WhatsApp Templates",
      "School Noticeboard",
      "Notifications",
      "Messages & Chat",
    ],
  },
  {
    key: "logistics",
    label: "Transport & Inventory",
    hint: "Vehicles, routes, passengers, products and stock.",
    menuLabels: ["Transport", "Stock & Inventory"],
  },
  {
    key: "tasks",
    label: "Tasks & Behaviour",
    hint: "Task management and student behaviour records.",
    menuLabels: ["Task Management", "Manage Student Behavior"],
  },
  {
    key: "system",
    label: "System Setup",
    hint: "Settings, campuses, roles, users, backups, recycle bin and login logs.",
    menuLabels: [
      "Settings",
      "Change Password",
      "Manage Campuses",
      "Admin Roles Management",
      "Add User",
      "Manage Biometric Devices",
      "Website Management",
      "Database Backups",
      "Recycle Bin",
      "Super Admin Tasks",
      "Login Logs",
      "Install Software As An App",
    ],
  },
];

/** The family that covers a sidebar section. */
export function familyForSection(label: string): AccessFamily | null {
  return ACCESS_FAMILIES.find((family) => family.menuLabels.includes(label)) ?? null;
}

/** Every sidebar section as a tick of the access list. */
export const ACCESS_SECTIONS: AccessSection[] = ACCESS_FAMILIES.flatMap((family) =>
  family.menuLabels.map((label) => ({
    key: label,
    label,
    family: family.label,
    hint: family.hint,
  })),
);

export const ACCESS_SECTION_KEYS = ACCESS_SECTIONS.map((section) => section.key);

/**
 * The grants that were stored per family are expanded to their sections.
 *
 * The WhatsApp sections used to live inside the "communication" family, so
 * an account that was granted the whole communication family before the split
 * keeps its WhatsApp access as well.
 */
const LEGACY_FAMILY_SECTIONS = new Map<string, string[]>([
  ...ACCESS_FAMILIES.map((family) => [family.key, family.menuLabels] as [string, string[]]),
  [
    "communication",
    [
      "SMS Management",
      "WhatsApp Notifications",
      "Mobile App Notifications",
      "Email Alerts",
      "RoboBuddy – Whatsapp Bot",
      "SMS/WhatsApp Templates",
      "School Noticeboard",
      "Notifications",
      "Messages & Chat",
    ],
  ],
]);

export function expandAccessKeys(keys: unknown): string[] {
  if (!Array.isArray(keys)) return [];
  const expanded = new Set<string>();
  for (const key of keys) {
    if (typeof key !== "string") continue;
    const legacy = LEGACY_FAMILY_SECTIONS.get(key);
    if (legacy) for (const label of legacy) expanded.add(label);
    else expanded.add(key);
  }
  return [...expanded];
}

/** Keep the known sections of a list, in the order of the access list. */
export function normaliseModuleKeys(keys: unknown): string[] {
  const wanted = new Set(expandAccessKeys(keys));
  return ACCESS_SECTION_KEYS.filter((key) => wanted.has(key));
}

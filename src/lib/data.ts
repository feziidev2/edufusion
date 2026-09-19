import {
  Activity,
  BarChart3,
  BookOpen,
  Bus,
  ClipboardCheck,
  GraduationCap,
  HeartPulse,
  Home,
  Library,
  Megaphone,
  Package,
  ReceiptText,
  School,
  ShieldCheck,
  Users,
  WalletCards,
} from "lucide-react";

export type Tone = "teal" | "blue" | "green" | "purple" | "orange" | "red";

export type Metric = {
  label: string;
  value: string;
  detail: string;
  tone: Tone;
};

export type Row = Record<string, string>;

export type Panel = {
  title: string;
  kind: "table" | "bars" | "line" | "cards" | "form" | "timeline" | "schedule";
  rows?: Row[];
  items?: string[];
};

export type PageSpec = {
  path: string;
  module: string;
  title: string;
  subtitle: string;
  action?: string;
  active: string;
  role: "admin" | "teacher" | "student" | "parent";
  metrics: Metric[];
  tabs?: string[];
  panels: Panel[];
};

export const navItems = [
  { href: "/dashboard", label: "Dashboard", icon: Home },
  { href: "/students", label: "Students", icon: Users },
  { href: "/admissions/new", label: "Admissions", icon: School },
  { href: "/academics", label: "Academics", icon: GraduationCap },
  { href: "/lms", label: "LMS", icon: BookOpen },
  { href: "/attendance", label: "Attendance", icon: ClipboardCheck },
  { href: "/examinations", label: "Examinations", icon: ShieldCheck },
  { href: "/finance", label: "Finance & Fees", icon: WalletCards },
  { href: "/hr", label: "Staff & HR", icon: Users },
  { href: "/communication", label: "Communication", icon: Megaphone },
  { href: "/transport", label: "Transport", icon: Bus },
  { href: "/inventory", label: "Inventory", icon: Package },
  { href: "/reports", label: "Reports", icon: BarChart3 },
];

export const portalNav = {
  teacher: ["Dashboard", "My Classes", "Student Performance", "Attendance", "Assignments", "Assessments", "Teaching Resources", "Communications", "Calendar", "Reports"],
  student: ["Dashboard", "My Classes", "Assignments", "Exams", "My Progress", "Certificates", "Learning Resources", "Messages", "Calendar"],
  parent: ["Dashboard", "My Children", "Attendance", "Fees & Payments", "Timetable", "Academic Progress", "Communications", "Notices", "Gallery", "Settings"],
};

const commonMetrics: Metric[] = [
  { label: "Total Students", value: "1,248", detail: "+12% this year", tone: "blue" },
  { label: "Attendance Today", value: "92%", detail: "1,152 present", tone: "green" },
  { label: "Pending Fees", value: "Rs 3,42,000", detail: "+8% from last month", tone: "orange" },
  { label: "Active Courses", value: "42", detail: "78% completion", tone: "purple" },
];

const students: Row[] = [
  { name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" },
  { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" },
  { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" },
  { name: "Diya Singh", id: "EF2026004", grade: "Grade 7", section: "A", status: "On Leave" },
  { name: "Kabir Khan", id: "EF2026005", grade: "Grade 8", section: "C", status: "Active" },
  { name: "Mira Jacob", id: "EF2026006", grade: "Grade 8", section: "B", status: "Transferred" },
];

const courses: Row[] = [
  { course: "Mathematics Fundamentals", grade: "Grade 5", teacher: "Ms. Sarah Wilson", progress: "92%", status: "Published" },
  { course: "Science Explorers", grade: "Grade 5", teacher: "Mr. Alan Chen", progress: "88%", status: "Published" },
  { course: "English Language Arts", grade: "Grade 5", teacher: "Ms. Priya Patel", progress: "84%", status: "Published" },
  { course: "World Around Us", grade: "Grade 5", teacher: "Mr. Robert Brown", progress: "80%", status: "Draft" },
];

const staff: Row[] = [
  { name: "Priya Nair", id: "EMP001", department: "Mathematics", role: "Teacher", status: "Active" },
  { name: "Rahul Verma", id: "EMP002", department: "Science", role: "Teacher", status: "Active" },
  { name: "Sneha Iyer", id: "EMP003", department: "English", role: "HOD", status: "Active" },
  { name: "Amit Singh", id: "EMP004", department: "Administration", role: "Admin Staff", status: "On Leave" },
];

const fees: Row[] = [
  { invoice: "INV-2025-041", date: "01 Aug 2025", item: "Term 1 Tuition Fee", amount: "Rs 25,000", status: "Paid" },
  { invoice: "INV-2025-012", date: "05 Apr 2025", item: "Exam Fee", amount: "Rs 5,000", status: "Paid" },
  { invoice: "INV-2024-069", date: "10 Jan 2025", item: "Term 2 Tuition Fee", amount: "Rs 25,000", status: "Overdue" },
];

const basePanels: Panel[] = [
  { title: "Student Enrollment Trend", kind: "line" },
  { title: "Class-wise Distribution", kind: "bars", items: ["KG 120", "1-5 280", "6-8 260", "9-10 210", "11-12 178"] },
  { title: "Recent Activities", kind: "timeline", items: ["New admission application - 10 min ago", "Fee payment received - 1 hour ago", "Assignment submitted - 2 hours ago", "Leave request approved - 3 hours ago"] },
];

const pageSpecs: PageSpec[] = [
  {
    path: "/dashboard",
    module: "School Management",
    title: "Welcome back, Admin!",
    subtitle: "Here's what's happening across your school today.",
    action: "Refresh",
    active: "Dashboard",
    role: "admin",
    metrics: commonMetrics,
    panels: [
      { title: "Quick Actions", kind: "cards", items: ["Admissions", "Classes & Sections", "Examinations", "Fee Collection", "LMS", "Reports"] },
      ...basePanels,
    ],
  },
  {
    path: "/students",
    module: "Student Information",
    title: "Students",
    subtitle: "Manage and view all students across your school.",
    action: "+ Add Student",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Total Students", value: "1,248", detail: "+12% from last term", tone: "blue" },
      { label: "Active", value: "1,205", detail: "+96%", tone: "green" },
      { label: "New Admissions", value: "96", detail: "+18%", tone: "purple" },
      { label: "Transferred", value: "27", detail: "+5%", tone: "red" },
    ],
    panels: [
      { title: "Student Actions", kind: "cards", items: ["All Students", "New Admission", "Student Promotion", "Transfer / TC", "Student Profiles", "ID Cards", "Bulk Operations", "Alumni"] },
      { title: "Class-wise Student Count", kind: "bars", items: ["Kindergarten 120", "Grades 1 - 5 280", "Grades 6 - 8 260", "Grades 9 - 10 210", "Grades 11 - 12 178"] },
    ],
  },
  {
    path: "/students/all",
    module: "Student Information",
    title: "All Students",
    subtitle: "View, search and manage every student record across your school.",
    action: "+ Add Student",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Total Students", value: "1,248", detail: "+12% from last term", tone: "blue" },
      { label: "Active", value: "1,205", detail: "Currently enrolled", tone: "green" },
      { label: "On Leave", value: "16", detail: "Temporarily away", tone: "orange" },
      { label: "Transferred", value: "27", detail: "+5%", tone: "red" },
    ],
    panels: [
      { title: "Student Filters", kind: "cards", items: ["All Grades", "All Sections", "Active", "Transferred", "Bulk Operations", "Export Data"] },
      { title: "All Student Records", kind: "table", rows: students },
    ],
  },
  {
    path: "/students/promotion",
    module: "Student Information",
    title: "Student Promotion",
    subtitle: "Promote eligible students to the next academic year and class.",
    action: "Promote Selected",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Eligible Students", value: "1,118", detail: "Ready for promotion", tone: "green" },
      { label: "Review Needed", value: "62", detail: "Attendance or fee checks", tone: "orange" },
      { label: "Promoted", value: "0", detail: "This session", tone: "blue" },
      { label: "Target Year", value: "2027 - 2028", detail: "Next academic year", tone: "purple" },
    ],
    panels: [],
  },
  {
    path: "/students/transfer-tc",
    module: "Student Information",
    title: "Transfer / TC",
    subtitle: "Select students, choose transfer or TC, and submit the action.",
    action: "Submit Action",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Active Students", value: "1,205", detail: "Available for action", tone: "green" },
      { label: "Transfers", value: "27", detail: "This academic year", tone: "blue" },
      { label: "TC Issued", value: "12", detail: "Certificates processed", tone: "purple" },
      { label: "Pending Review", value: "4", detail: "Awaiting documents", tone: "orange" },
    ],
    panels: [],
  },
  {
    path: "/students/id-cards",
    module: "Student Information",
    title: "ID Cards",
    subtitle: "Create, preview, and print student ID cards.",
    action: "Create ID Cards",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Students", value: "1,248", detail: "Available records", tone: "blue" },
      { label: "Ready Cards", value: "0", detail: "Selected for print", tone: "green" },
      { label: "Designs", value: "3", detail: "Card templates", tone: "purple" },
      { label: "Session", value: "2026 - 2027", detail: "Academic year", tone: "teal" },
    ],
    panels: [],
  },
  {
    path: "/students/aarav-sharma",
    module: "Student Profile",
    title: "Aarav Sharma",
    subtitle: "Grade 6 - Section A. Admission No. EF2026001.",
    action: "Edit Profile",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Status", value: "Active", detail: "Day Scholar", tone: "green" },
      { label: "Attendance", value: "92%", detail: "This month", tone: "teal" },
      { label: "Fee Balance", value: "Rs 23,000", detail: "Outstanding", tone: "red" },
      { label: "Overall Grade", value: "A", detail: "Current term", tone: "blue" },
    ],
    tabs: ["Personal Info", "Guardians", "Documents", "Attendance", "Fees", "Academic History"],
    panels: [
      { title: "Personal Information", kind: "table", rows: [{ fullName: "Aarav Sharma", dateOfBirth: "12 Mar 2014", gender: "Male", nationality: "Indian", religion: "Hindu" }] },
      { title: "Contact Information", kind: "table", rows: [{ email: "aarav.sharma@example.com", phone: "+91 98765 43210", address: "123 Green Park, Mumbai" }] },
      { title: "School Information", kind: "table", rows: [{ grade: "Grade 6", section: "A", rollNo: "12", admissionDate: "01 Apr 2023" }] },
    ],
  },
  {
    path: "/students/aarav-sharma/health",
    module: "Health Records",
    title: "Health / Medical Records",
    subtitle: "Manage health records, vaccinations, allergies and emergency contacts.",
    action: "Edit Record",
    active: "Students",
    role: "admin",
    metrics: [
      { label: "Health Status", value: "Good", detail: "Last checkup 12 Jan 2026", tone: "green" },
      { label: "Height", value: "145 cm", detail: "Recorded", tone: "blue" },
      { label: "Weight", value: "38 kg", detail: "Recorded", tone: "purple" },
      { label: "Emergency Contact", value: "Neha Sharma", detail: "Mother", tone: "orange" },
    ],
    panels: [
      { title: "Allergies & Medical Conditions", kind: "cards", items: ["Peanuts", "Dust", "Mild Asthma", "Keep inhaler during sports"] },
      { title: "Vaccination History", kind: "table", rows: [{ vaccine: "MMR", date: "12 Jan 2018", status: "Completed" }, { vaccine: "DPT", date: "10 Feb 2018", status: "Completed" }, { vaccine: "Varicella", date: "20 Apr 2019", status: "Completed" }] },
      { title: "Additional Notes", kind: "form" },
    ],
  },
  {
    path: "/admissions/new",
    module: "Admissions",
    title: "New Admission",
    subtitle: "Add a new student to your school. Complete all steps to finish the admission process.",
    action: "Save & Continue",
    active: "Admissions",
    role: "admin",
    metrics: [
      { label: "Step 1", value: "Student Details", detail: "Basic information", tone: "teal" },
      { label: "Step 2", value: "Parent", detail: "Contact details", tone: "blue" },
      { label: "Step 3", value: "Documents", detail: "Upload files", tone: "purple" },
      { label: "Step 4", value: "Review", detail: "Confirm admission", tone: "green" },
    ],
    panels: [{ title: "Student Details", kind: "form" }],
  },
  {
    path: "/attendance",
    module: "Attendance",
    title: "Class Attendance",
    subtitle: "Mark attendance for your classes quickly and easily.",
    action: "Save Attendance",
    active: "Attendance",
    role: "admin",
    metrics: [
      { label: "Total Students", value: "32", detail: "Grade 6 - A", tone: "blue" },
      { label: "Present", value: "28", detail: "88%", tone: "green" },
      { label: "Absent", value: "3", detail: "9%", tone: "red" },
      { label: "On Leave", value: "1", detail: "3%", tone: "purple" },
    ],
    panels: [{ title: "Attendance Sheet", kind: "table", rows: students.slice(0, 5).map((row, index) => ({ ...row, rollNo: String(index + 12), status: index === 2 ? "Absent" : "Present" })) }],
  },
  {
    path: "/academics",
    module: "Academics",
    title: "Curriculum & Classes",
    subtitle: "Organize your academic structure, manage classes, subjects and curriculum content.",
    action: "+ Add Class/Section",
    active: "Academics",
    role: "admin",
    tabs: ["Academic Structure", "Classes & Sections", "Subjects", "Curriculum", "Academic Calendar"],
    metrics: commonMetrics,
    panels: [
      { title: "Academic Structure", kind: "cards", items: ["Elementary School", "Middle School", "High School", "Grade 5 selected"] },
      { title: "Grade 5 Sections", kind: "cards", items: ["Section A - 32 students", "Section B - 30 students", "Section C - 29 students", "Section D - 31 students"] },
      { title: "Subjects", kind: "cards", items: ["Mathematics", "English Language", "Science", "Social Studies", "Arts", "Physical Education"] },
    ],
  },
  {
    path: "/academics/timetable",
    module: "Academics",
    title: "Timetable Planner",
    subtitle: "Create, manage and optimize class schedules.",
    action: "Generate Schedule",
    active: "Academics",
    role: "admin",
    metrics: commonMetrics,
    panels: [{ title: "Aug 11 - Aug 17, 2026", kind: "schedule" }],
  },
  {
    path: "/lms",
    module: "Learning Management",
    title: "Learning Management System",
    subtitle: "Engage. Learn. Grow. Anytime, Anywhere.",
    action: "+ Create Course",
    active: "LMS",
    role: "admin",
    tabs: ["Overview", "Courses", "Live Classes", "Assignments", "Quizzes", "Gradebook", "Certificates"],
    metrics: [
      { label: "Active Courses", value: "42", detail: "+12%", tone: "purple" },
      { label: "Enrolled Learners", value: "1,186", detail: "+8%", tone: "blue" },
      { label: "Assignments Submitted", value: "892", detail: "+15%", tone: "red" },
      { label: "Average Completion", value: "78%", detail: "+6%", tone: "green" },
    ],
    panels: [
      { title: "Learning Activity", kind: "line" },
      { title: "Top Performing Courses", kind: "table", rows: courses },
      { title: "Recent LMS Activity", kind: "timeline", items: ["New assignment submitted - 5 min ago", "Quiz completed - 28 min ago", "New discussion post - 1 hour ago", "Course completed - 3 hours ago"] },
    ],
  },
  {
    path: "/lms/courses",
    module: "Learning Management",
    title: "LMS Courses",
    subtitle: "Discover and manage your learning journey.",
    action: "+ Create Course",
    active: "LMS",
    role: "admin",
    metrics: [
      { label: "Total Courses", value: "24", detail: "All courses", tone: "blue" },
      { label: "Published", value: "18", detail: "Live", tone: "green" },
      { label: "In Progress", value: "4", detail: "Drafting", tone: "purple" },
      { label: "Drafts", value: "2", detail: "Needs review", tone: "orange" },
    ],
    panels: [{ title: "Course Catalog", kind: "table", rows: courses }],
  },
  {
    path: "/lms/courses/mathematics-fundamentals",
    module: "Learning Management",
    title: "Mathematics Fundamentals",
    subtitle: "Grade 5 mathematics with lessons, resources and progress tracking.",
    action: "Continue Learning",
    active: "LMS",
    role: "admin",
    metrics: commonMetrics,
    tabs: ["Content", "Discussion", "Assignments", "Quizzes", "Resources", "Students"],
    panels: [
      { title: "Module: Numbers & Place Value", kind: "cards", items: ["Whole numbers", "Place Value and Expanded Form", "Comparing Numbers", "Quiz - 10 questions"] },
      { title: "Lesson Notes", kind: "timeline", items: ["Understand place value up to 100,000", "Write numbers in expanded form", "Identify the value of each digit"] },
    ],
  },
  {
    path: "/lms/assignments/new",
    module: "Learning Management",
    title: "Assignment & Quiz Builder",
    subtitle: "Create assignments and quizzes with flexible options and auto-grading.",
    action: "Publish",
    active: "LMS",
    role: "admin",
    tabs: ["Assignment", "Quiz"],
    metrics: commonMetrics,
    panels: [{ title: "Create Assignment / Quiz", kind: "form" }, { title: "Questions", kind: "table", rows: [{ question: "What is the value of digit 7 in 3,742?", type: "Multiple Choice", points: "2 pts" }, { question: "Write 5,400 in expanded form.", type: "Short Answer", points: "3 pts" }] }],
  },
  {
    path: "/lms/gradebook",
    module: "Learning Management",
    title: "Gradebook",
    subtitle: "Track student performance with detailed marks and analytics.",
    active: "LMS",
    role: "admin",
    metrics: [
      { label: "Class Average", value: "85.8", detail: "+3% from last term", tone: "green" },
      { label: "Highest Score", value: "93", detail: "Emma Wilson", tone: "blue" },
      { label: "Lowest Score", value: "68", detail: "Needs support", tone: "red" },
      { label: "Pass Rate", value: "87%", detail: "Current term", tone: "teal" },
    ],
    panels: [{ title: "Gradebook", kind: "table", rows: students.slice(0, 5).map((s, i) => ({ student: s.name, assignments: `${80 + i * 3}`, quizzes: `${76 + i * 2}`, total: `${82 + i}`, grade: i > 3 ? "B" : "A" })) }],
  },
  {
    path: "/library",
    module: "Digital Library",
    title: "Digital Library",
    subtitle: "Access books, PDFs, videos and more learning resources.",
    action: "Upload",
    active: "LMS",
    role: "admin",
    metrics: commonMetrics,
    tabs: ["All Resources", "E-Books", "PDFs", "Videos", "Audio", "Links"],
    panels: [{ title: "Library Resources", kind: "cards", items: ["The Solar System", "Fractions Made Easy", "World History", "Creative Drawing", "English Grammar Guide", "Healthy Living"] }],
  },
  {
    path: "/finance",
    module: "Finance",
    title: "Finance & Fees",
    subtitle: "Monitor collections, dues and all financial operations.",
    action: "Export Report",
    active: "Finance & Fees",
    role: "admin",
    metrics: [
      { label: "Total Fee Collected", value: "Rs 3,42,00,000", detail: "+12% vs last year", tone: "blue" },
      { label: "Pending Fees", value: "Rs 42,30,000", detail: "-8% vs last month", tone: "orange" },
      { label: "Collection Rate", value: "92%", detail: "+6% vs last term", tone: "green" },
      { label: "Outstanding", value: "Rs 28,75,000", detail: "-5% vs last month", tone: "red" },
    ],
    panels: [{ title: "Monthly Fee Collection Trend", kind: "line" }, { title: "Recent Fee Transactions", kind: "table", rows: fees }],
  },
  {
    path: "/finance/students/aarav-sharma",
    module: "Finance",
    title: "Student Fee Ledger",
    subtitle: "View fee structure, invoices, receipts and payment status.",
    action: "Pay Now",
    active: "Finance & Fees",
    role: "admin",
    metrics: [
      { label: "Annual Fee", value: "Rs 78,000", detail: "2025 - 2026", tone: "blue" },
      { label: "Paid", value: "Rs 55,000", detail: "71%", tone: "green" },
      { label: "Pending", value: "Rs 18,000", detail: "Due soon", tone: "orange" },
      { label: "Overdue", value: "Rs 5,000", detail: "Needs action", tone: "red" },
    ],
    tabs: ["Fee Ledger", "Invoices", "Receipts", "Fee Structure", "Arrears", "Payment History"],
    panels: [{ title: "Recent Invoices & Receipts", kind: "table", rows: fees }],
  },
  {
    path: "/hr",
    module: "Staff",
    title: "Staff & HR",
    subtitle: "Manage employees, attendance, roles and HR operations.",
    action: "+ Add Staff",
    active: "Staff & HR",
    role: "admin",
    metrics: [
      { label: "Total Staff", value: "186", detail: "+6% vs last year", tone: "blue" },
      { label: "Teaching Staff", value: "124", detail: "67% of total", tone: "green" },
      { label: "Non-Teaching", value: "62", detail: "33% of total", tone: "purple" },
      { label: "On Leave Today", value: "8", detail: "+2% vs yesterday", tone: "red" },
    ],
    tabs: ["Staff Directory", "Attendance", "Roles & Permissions", "Contracts", "Documents", "Leaves"],
    panels: [{ title: "Staff Directory", kind: "table", rows: staff }],
  },
  {
    path: "/hr/payroll",
    module: "Staff",
    title: "Payroll Management",
    subtitle: "Process salaries, manage deductions and track payouts.",
    action: "Process Payroll",
    active: "Staff & HR",
    role: "admin",
    metrics: [
      { label: "Total Payroll Cost", value: "Rs 24,80,000", detail: "+5% vs last month", tone: "blue" },
      { label: "Employees Paid", value: "176", detail: "95% of total", tone: "green" },
      { label: "Pending Payments", value: "10", detail: "5% of total", tone: "red" },
      { label: "Total Deductions", value: "Rs 3,42,000", detail: "14% of payroll", tone: "orange" },
    ],
    panels: [{ title: "Salary Sheets", kind: "table", rows: staff.map((s, i) => ({ employee: s.name, department: s.department, basicPay: `Rs ${75 - i * 6},000`, deductions: `Rs ${8500 - i * 700}`, netPay: `Rs ${66500 - i * 5300}`, status: i === 3 ? "Pending" : "Paid" })) }],
  },
  {
    path: "/transport",
    module: "Operations",
    title: "Transport Management",
    subtitle: "Track routes, vehicles, drivers and student assignments.",
    action: "+ Add Route",
    active: "Transport",
    role: "admin",
    metrics: [
      { label: "Total Vehicles", value: "18", detail: "All operational", tone: "blue" },
      { label: "Active Routes", value: "12", detail: "+2 new this term", tone: "green" },
      { label: "Students Using Transport", value: "620", detail: "50% of total", tone: "purple" },
      { label: "Drivers", value: "18", detail: "All active", tone: "teal" },
    ],
    panels: [{ title: "Live Vehicle Tracking", kind: "cards", items: ["VH-01 - In Transit", "VH-02 - At School", "VH-03 - Delayed", "Route A - North Zone"] }, { title: "Assigned Students", kind: "table", rows: students.slice(0, 3) }],
  },
  {
    path: "/inventory",
    module: "Operations",
    title: "Inventory Management",
    subtitle: "Monitor stock levels, manage supplies and set reorder alerts.",
    action: "+ Add Item",
    active: "Inventory",
    role: "admin",
    metrics: [
      { label: "Total Items", value: "1,248", detail: "Across categories", tone: "blue" },
      { label: "Low Stock Items", value: "24", detail: "Need attention", tone: "orange" },
      { label: "Total Value", value: "Rs 18,42,000", detail: "Current stock value", tone: "green" },
      { label: "Pending POs", value: "6", detail: "Worth Rs 2,30,000", tone: "red" },
    ],
    panels: [{ title: "Stock Overview", kind: "table", rows: [{ item: "Notebooks", category: "Stationery", stock: "450", reorder: "100", status: "In Stock" }, { item: "Whiteboard Markers", category: "Stationery", stock: "45", reorder: "50", status: "Low Stock" }, { item: "Science Lab Kit", category: "Laboratory", stock: "12", reorder: "20", status: "Low Stock" }] }],
  },
  {
    path: "/canteen",
    module: "Operations",
    title: "Canteen Management",
    subtitle: "Manage meal plans, student subscriptions and daily operations.",
    active: "Dashboard",
    role: "admin",
    metrics: [
      { label: "Active Students", value: "635", detail: "Meal subscribers", tone: "blue" },
      { label: "Meal Plans", value: "4", detail: "Breakfast, lunch, snacks", tone: "green" },
      { label: "Meals Served", value: "612", detail: "+5% vs yesterday", tone: "teal" },
      { label: "Daily Revenue", value: "Rs 1,85,000", detail: "+12% vs last month", tone: "orange" },
    ],
    panels: [{ title: "Today's Menu", kind: "cards", items: ["Breakfast - Idli, Sambar, Fruits", "Lunch - Veg Biryani, Raita, Salad", "Snacks - Sandwich, Juice"] }, { title: "Meal History", kind: "table", rows: students.slice(0, 3).map((s) => ({ student: s.name, plan: "Monthly", meal: "Lunch", status: "Served" })) }],
  },
  {
    path: "/hostel",
    module: "Operations",
    title: "Hostel Management",
    subtitle: "Manage room allocation, occupancy and hostel operations.",
    active: "Dashboard",
    role: "admin",
    metrics: [
      { label: "Total Rooms", value: "120", detail: "All hostels", tone: "blue" },
      { label: "Occupied", value: "98", detail: "87% occupancy", tone: "orange" },
      { label: "Vacant", value: "22", detail: "15 available", tone: "green" },
      { label: "Facilities", value: "4", detail: "Wi-Fi, laundry, security", tone: "purple" },
    ],
    panels: [{ title: "Recent Allocations", kind: "table", rows: [{ student: "Ayush Nair", room: "B-101", hostel: "Boys Hostel", date: "07 Aug 2025" }, { student: "Emma Shah", room: "G-205", hostel: "Girls Hostel", date: "06 Aug 2025" }] }, { title: "Hostel Facilities", kind: "cards", items: ["Wi-Fi", "Laundry", "24/7 Security", "Housekeeping"] }],
  },
  {
    path: "/communication",
    module: "Communication",
    title: "Communication Center",
    subtitle: "Connect. Collaborate. Keep Everyone Informed.",
    action: "+ New Message",
    active: "Communication",
    role: "admin",
    tabs: ["Announcements", "Circulars", "Templates", "WhatsApp", "SMS", "Email", "History"],
    metrics: commonMetrics,
    panels: [
      { title: "Announcements", kind: "table", rows: [{ message: "Parent-Teacher Meeting", audience: "All Parents", status: "Sent" }, { message: "Annual Day Registrations", audience: "Events", status: "Sent" }, { message: "School Holiday Notice", audience: "All", status: "Sent" }] },
      { title: "Message Details", kind: "timeline", items: ["Recipients: 1,248", "Email: 1,248", "SMS: 1,180", "WhatsApp: 1,102"] },
      { title: "Quick Templates", kind: "cards", items: ["Leave Application Response", "Fee Reminder", "Event Invitation", "Holiday Notice", "Custom Template"] },
    ],
  },
  {
    path: "/reports",
    module: "Reports",
    title: "Reports & Analytics",
    subtitle: "Insights Today. A Better Tomorrow.",
    action: "Export",
    active: "Reports",
    role: "admin",
    metrics: [
      { label: "Total Students", value: "1,248", detail: "+12% from last year", tone: "blue" },
      { label: "Overall Attendance", value: "92%", detail: "+7% from last term", tone: "green" },
      { label: "Fee Collection", value: "Rs 3,42,000", detail: "+8% from last term", tone: "orange" },
      { label: "Academic Pass Rate", value: "96%", detail: "+5% from last term", tone: "purple" },
    ],
    tabs: ["Attendance Trends", "Fee Analytics", "Academic Performance", "Class Comparison"],
    panels: [{ title: "Monthly Attendance Trends", kind: "line" }, { title: "Attendance by Class", kind: "bars", items: ["Grade 6 94", "Grade 7 91", "Grade 8 89", "Grade 9 92", "Grade 10 88", "Grade 11 95", "Grade 12 93"] }, { title: "Collection Summary", kind: "table", rows: [{ collected: "Rs 3,42,000", pending: "Rs 48,000", rate: "88%" }] }],
  },
  {
    path: "/portal/teacher",
    module: "Teacher Portal",
    title: "Welcome back, Ms. Sharma!",
    subtitle: "Today is a great day to make a difference.",
    action: "+ Create",
    active: "Dashboard",
    role: "teacher",
    metrics: [
      { label: "My Classes", value: "6", detail: "View classes", tone: "blue" },
      { label: "Pending Tasks", value: "12", detail: "Assignments & grading", tone: "red" },
      { label: "Today's Attendance", value: "92%", detail: "166/202 present", tone: "green" },
      { label: "Announcements", value: "3", detail: "From administration", tone: "orange" },
    ],
    panels: [{ title: "My Classes", kind: "table", rows: courses.slice(0, 3) }, { title: "Quick Actions", kind: "cards", items: ["Mark Attendance", "Create Assignment", "Grade Submissions", "Create Quiz"] }, { title: "Today's Tasks", kind: "timeline", items: ["Grade Maths Quiz - Due 10:00 AM", "Review Science Projects - Due 12:00 PM", "Prepare Lesson Plan - Due 2:00 PM"] }],
  },
  {
    path: "/portal/student",
    module: "Student Portal",
    title: "Welcome back, Arjun!",
    subtitle: "Great learners make a brighter tomorrow.",
    active: "Dashboard",
    role: "student",
    metrics: [
      { label: "My Classes", value: "6", detail: "View timetable", tone: "blue" },
      { label: "Pending Assignments", value: "4", detail: "Due this week", tone: "green" },
      { label: "Upcoming Exams", value: "2", detail: "Next: 18 Aug", tone: "purple" },
      { label: "My Progress", value: "88%", detail: "Overall average", tone: "teal" },
    ],
    panels: [{ title: "My Classes", kind: "table", rows: courses.slice(0, 4) }, { title: "Learning Progress", kind: "bars", items: ["Mathematics 90", "Science 85", "English 82", "Social Studies 80"] }, { title: "My Certificates", kind: "cards", items: ["Mathematics Excellence", "Science Project Participation"] }],
  },
  {
    path: "/portal/parent",
    module: "Parent Portal",
    title: "Welcome back, Mr. Patel!",
    subtitle: "Here's how your children are doing today.",
    action: "+ Make a Payment",
    active: "Dashboard",
    role: "parent",
    metrics: [
      { label: "Ananya Patel", value: "92%", detail: "Attendance. Grade A", tone: "green" },
      { label: "Vivaan Patel", value: "88%", detail: "Attendance. Grade A-", tone: "blue" },
      { label: "Fee Reminders", value: "2", detail: "Pending", tone: "orange" },
      { label: "Notices", value: "3", detail: "Latest school updates", tone: "purple" },
    ],
    panels: [{ title: "Attendance Overview", kind: "bars", items: ["Ananya - Grade 6 92", "Vivaan - Grade 8 88"] }, { title: "Fee Reminders", kind: "table", rows: [{ fee: "Term 2 Fees", due: "20 Aug 2026", status: "Pending" }, { fee: "Transport Fees", due: "25 Aug 2026", status: "Pending" }] }, { title: "Latest Notices", kind: "timeline", items: ["Parent-Teacher Meeting - 2 hours ago", "Annual Day Registrations - 1 day ago", "School Holiday - 2 days ago"] }],
  },
];

const aliases = new Map<string, string>([
  ["/students/overview", "/students"],
  ["/examinations", "/lms/gradebook"],
]);

const generic = new Map<string, Partial<PageSpec>>([
  ["/finance/students", { path: "/finance/students/aarav-sharma" }],
]);

export function pageForPath(path: string): PageSpec {
  const normalized = aliases.get(path) ?? path;
  const exact = pageSpecs.find((page) => page.path === normalized);
  if (exact) return exact;
  if (generic.has(normalized)) return pageForPath(generic.get(normalized)!.path!);
  return {
    ...pageSpecs[0],
    path,
    module: "EduFusion Suite",
    title: "Page Not Found",
    subtitle: "This route is ready for navigation, but no PRD screen is mapped to it yet.",
    action: "Back to Dashboard",
  };
}

export const chartData = [
  { name: "Jan", students: 460, attendance: 70, fees: 20 },
  { name: "Feb", students: 680, attendance: 78, fees: 42 },
  { name: "Mar", students: 860, attendance: 82, fees: 58 },
  { name: "Apr", students: 820, attendance: 85, fees: 64 },
  { name: "May", students: 1040, attendance: 90, fees: 70 },
  { name: "Jun", students: 1130, attendance: 91, fees: 62 },
  { name: "Jul", students: 1180, attendance: 96, fees: 78 },
  { name: "Aug", students: 1205, attendance: 92, fees: 90 },
];

export const moduleIcon = {
  Dashboard: Activity,
  Students: Users,
  Admissions: School,
  Academics: GraduationCap,
  LMS: BookOpen,
  Attendance: ClipboardCheck,
  "Finance & Fees": ReceiptText,
  "Staff & HR": Users,
  Communication: Megaphone,
  Transport: Bus,
  Inventory: Package,
  Reports: BarChart3,
  Library,
  Health: HeartPulse,
  default: BookOpen,
};

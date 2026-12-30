"use client";

import Image from "next/image";
import Link from "next/link";
import type { ChangeEvent, FormEvent } from "react";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BookOpen,
  Camera,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  Filter,
  GraduationCap,
  Hash,
  LayoutGrid,
  LogOut,
  Menu,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Rows3,
  Search,
  ShieldCheck,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  chartData,
  menuAncestors,
  menuContainsPath,
  menuItems,
  menuTrailForPath,
  type MenuItem,
  pageForPath,
  PageSpec,
  Panel,
  portalNav,
  Row,
  Tone,
} from "@/lib/data";
import { api, nextGrade } from "@/lib/students";
import {
  Chip,
  Empty,
  FilterButton,
  MetricStrip,
  Panel as StudentPanel,
  PersonCard,
  RosterRibbon,
  StepRail,
  StudentHero,
  ViewToggle,
  studentStyles,
} from "@/components/student-management-ui";
import {
  StaffChannel,
  StaffHead,
  StaffMetrics,
  StaffPanel,
  StaffRail,
  staffStyles,
} from "@/components/staff-console-ui";
import { useCampus, useCampusValue } from "@/lib/campus-context";
import SchoolIdCard, { type IdCardStudent } from "@/components/school-id-card";
import PrintButton from "@/components/print-button";
import AdmitStudentWizard from "@/components/admit-student-wizard";
import AdmissionsBulkView from "@/components/admissions-bulk-view";
import AdmissionRequestsView from "@/components/admission-requests-view";
import AdmissionDraftsView from "@/components/admission-drafts-view";
import InquiriesView from "@/components/inquiries-view";
import InquiriesSmsView from "@/components/inquiries-sms-view";
import AdmissionReportsView from "@/components/admission-reports-view";
import StudentsView from "@/components/students-view";
import StudentBirthdaysView from "@/components/student-birthdays-view";
import StudentInfoReportsView from "@/components/student-info-reports-view";
import CampusesView from "@/components/campuses-view";
import StaffView from "@/components/staff-view";
import DepartmentsView from "@/components/departments-view";
import StaffBirthdaysView from "@/components/staff-birthdays-view";
import JobInquiriesView from "@/components/job-inquiries-view";
import TaskManagementView from "@/components/task-management-view";
import StudentIdCardsView from "@/components/student-id-cards-view";
import StaffIdCardsView from "@/components/staff-id-cards-view";
import ParentAccountsView from "@/components/parent-accounts-view";
import ParentAppLoginView from "@/components/parent-app-login-view";
import ManageAccountsView from "@/components/manage-accounts-view";
import AccountRequestsView from "@/components/account-requests-view";
import GatePassesView from "@/components/gate-passes-view";
import DuesReportView from "@/components/dues-report-view";
import ParentInfoReportsView from "@/components/parent-info-reports-view";
import FeeTypesView from "@/components/fee-types-view";
import FeeStructureView from "@/components/fee-structure-view";
import FamilyFeeCalculatorView from "@/components/family-fee-calculator-view";
import ManageAdvanceFeeView from "@/components/manage-advance-fee-view";
import DirectPaymentView from "@/components/direct-payment-view";
import CustomPaymentView from "@/components/custom-payment-view";
import FeeInstallmentsView from "@/components/fee-installments-view";
import SmsToFeeDefaultersView from "@/components/sms-fee-defaulters-view";
import PrintBalanceSheetView from "@/components/print-balance-sheet-view";
import DeletedFeesView from "@/components/deleted-fees-view";
import FeeIncrementView from "@/components/fee-increment-view";
import FeeIncrementAmountView from "@/components/fee-increment-amount-view";
import FeeDecrementView from "@/components/fee-decrement-view";
import BulkFeePaymentView from "@/components/bulk-fee-payment-view";
import DiscountedStudentsView from "@/components/discounted-students-view";
import AccountsSettlementView from "@/components/accounts-settlement-view";
import OnlineRejectedPaymentsView from "@/components/online-rejected-payments-view";
import AddManageExpenseView from "@/components/add-manage-expense-view";
import ExpenseCategoriesView from "@/components/expense-categories-view";
import GenerateSalaryView from "@/components/generate-salary-view";
import ManageSalariesView from "@/components/manage-salaries-view";
import LoanManagementView from "@/components/loan-management-view";
import ClassWiseBasicReportsView from "@/components/class-wise-basic-reports-view";
import FeeDefaultersReportView from "@/components/fee-defaulters-report-view";
import HeadWiseDuesSummaryView from "@/components/head-wise-dues-summary-view";
import UnpaidInvoicesView from "@/components/unpaid-invoices-view";
import AdmissionDateReportView from "@/components/admission-date-report-view";
import FeeDiscountReportView from "@/components/fee-discount-report-view";
import AccountsSummaryReportView from "@/components/accounts-summary-report-view";
import StaffSalaryReportView from "@/components/staff-salary-report-view";
import IncomeExpenseReportView from "@/components/income-expense-report-view";
import DetailedExpenseReportView from "@/components/detailed-expense-report-view";
import FindBalanceSheetView from "@/components/find-balance-sheet-view";
import DetailedIncomeReportView from "@/components/detailed-income-report-view";
import DebitCreditStatementView from "@/components/debit-credit-statement-view";
import PointOfSaleView from "@/components/point-of-sale-view";
import ManageCategoriesView from "@/components/manage-categories-view";
import ProductsStockView from "@/components/products-stock-view";
import BulkProductsView from "@/components/bulk-products-view";
import ManageSalesRecordView from "@/components/manage-sales-record-view";
import StockSalesReportsView from "@/components/stock-sales-reports-view";
import BehaviorRecordingView from "@/components/behavior-recording-view";
import BehaviorCategoriesView from "@/components/behavior-categories-view";
import ProgressTrackingView from "@/components/progress-tracking-view";
import ReportingAnalyticsView from "@/components/reporting-analytics-view";
import TestListView from "@/components/test-list-view";
import AssignGradesParticularView from "@/components/assign-grades-particular-view";
import AssignGradesCombinedView from "@/components/assign-grades-combined-view";
import MarksEntryView from "@/components/marks-entry-view";
import TeacherRemarksView from "@/components/teacher-remarks-particular-view";
import TeacherRemarksCombinedView from "@/components/teacher-remarks-combined-view";
import TestScheduleView from "@/components/test-schedule-view";
import TabulationParticularView from "@/components/tabulation-sheet-particular-view";
import TabulationCombinedView from "@/components/combined-tabulation-view";
import PositionHoldersView from "@/components/position-holders-view";
import PositionHoldersCombinedView from "@/components/position-holders-combined-view";
import SendMarksParentsView from "@/components/send-marks-parents-view";
import SendMarksParentsCombinedView from "@/components/send-marks-parents-combined-view";
import SendMarksWaView from "@/components/send-marks-wa-view";
import SendMarksWaCombinedView from "@/components/send-marks-wa-combined-view";
import PrintMarksheetsView from "@/components/print-marksheets-view";
import PrintMarksheetsCombinedView from "@/components/print-marksheets-combined-view";
import ExamListView from "@/components/exam-list-view";
import ExamGradesParticularView from "@/components/exam-grades-particular-view";
import ExamFinalResultView from "@/components/exam-final-result-view";
import ExamMarksEntryView from "@/components/exam-marks-entry-view";
import ExamTeacherRemarksView from "@/components/exam-teacher-remarks-view";
import ExamFinalRemarksView from "@/components/exam-final-remarks-view";
import ExamTimetableCreateView from "@/components/exam-timetable-create-view";
import ExamTimetableManageView from "@/components/exam-timetable-manage-view";
import ExamTabulationView from "@/components/exam-tabulation-view";
import ExamFinalTabulationView from "@/components/exam-final-tabulation-view";
import ExamPositionHoldersView from "@/components/exam-position-holders-view";
import ExamFinalPositionHoldersView from "@/components/exam-final-position-holders-view";
import ExamSendMarksParentsView from "@/components/exam-send-marks-parents-view";
import ExamSendMarksFinalView from "@/components/exam-send-marks-final-view";
import ExamMarksheetsWaView from "@/components/exam-marksheets-wa-view";
import ExamPrintMarksheetsView from "@/components/exam-print-marksheets-view";
import ExamFinalPrintMarksheetsView from "@/components/exam-final-print-marksheets-view";
import ExamReportsView from "@/components/exam-reports-view";
import QuizCertificationView from "@/components/quiz-certification-view";
import StaffCertificatesView from "@/components/staff-certificates-view";
import StudentCertificatesView from "@/components/student-certificates-view";
import ManageQuizzesView from "@/components/manage-quizzes-view";
import DiaryManageView from "@/components/diary-manage-view";
import DiarySmsView from "@/components/diary-sms-view";
import LeaveManagementView from "@/components/leave-management-view";
import LmsCoursesView from "@/components/lms-courses-view";
import LmsPortalRegisterView from "@/components/lms-portal-register-view";
import LiveClassesView from "@/components/live-classes-view";
import VideoCallClassView from "@/components/video-call-class-view";
import SmsWorkflowView from "@/components/sms-workflow-view";
import SmsToParentsView from "@/components/sms-to-parents-view";
import SmsToStaffView from "@/components/sms-to-staff-view";
import SmsToSpecificNumberView from "@/components/sms-to-specific-number-view";
import SentSmsHistoryView from "@/components/sent-sms-history-view";
import NotificationToParentsView from "@/components/notification-to-parents-view";
import NotificationToStudentsView from "@/components/notification-to-students-view";
import NotificationHistoryView from "@/components/notification-history-view";
import NotificationToStaffView from "@/components/notification-to-staff-view";
import NotificationWorkflowView from "@/components/notification-workflow-view";
import WhatsappMessageToParentsView from "@/components/whatsapp-message-to-parents-view";
import WhatsappMessageToStaffView from "@/components/whatsapp-message-to-staff-view";
import WhatsappSentHistoryView from "@/components/whatsapp-sent-history-view";
import WhatsappWorkflowView from "@/components/whatsapp-workflow-view";
import RoboBuddyBotView from "@/components/robobuddy-bot-view";
import MessageTemplatesView from "@/components/message-templates-view";
import EmailAlertsView from "@/components/email-alerts-view";
import NoticeboardView from "@/components/noticeboard-view";
import AdminRolesView from "@/components/admin-roles-view";
import AddUserView from "@/components/add-user-view";
import { filterMenuByAccess } from "@/lib/access-menu";
import TransportManagementView from "@/components/transport-management-view";
import TransportReportsView from "@/components/transport-reports-view";
import BiometricDevicesView from "@/components/biometric-devices-view";
import WebsiteManagementView from "@/components/website-management-view";
import AcademicsCoursesView from "@/components/academics-courses-view";
import CardsWalletView from "@/components/cards-wallet-view";
import AttendanceAnalyticsView from "@/components/attendance-analytics-view";
import ExamAdmitCardsView from "@/components/exam-admit-cards-view";
import ExamAdmitCardsWaView from "@/components/exam-admit-cards-wa-view";
import TestReportsView from "@/components/test-reports-view";
import IncrementPercentageView from "@/components/increment-percentage-view";
import IncrementAmountView from "@/components/increment-amount-view";
import DecrementPercentageView from "@/components/decrement-percentage-view";
import DecrementAmountView from "@/components/decrement-amount-view";
import SalarySettingsView from "@/components/salary-settings-view";
import SalaryLoanReportsView from "@/components/salary-loan-reports-view";
import StudentVouchersView from "@/components/student-vouchers-view";
import FamilyVouchersView from "@/components/family-vouchers-view";
import StudentVoucherReportView from "@/components/student-voucher-report-view";
import FamilyVoucherReportView from "@/components/family-voucher-report-view";
import AccountantsView from "@/components/accountants-view";
import ParentComplaintsView from "@/components/parent-complaints-view";
import MessagesChatView from "@/components/messages-chat-view";
import GeneralSettingsView from "@/components/general-settings-view";
import WhatsAppApiSettingsView from "@/components/whatsapp-api-settings-view";
import PaymentSettingsView from "@/components/payment-settings-view";
import ExamSettingsView from "@/components/exam-settings-view";
import ThermalPrinterSettingsView from "@/components/thermal-printer-settings-view";
import BiometricAttSettingsView from "@/components/biometric-att-settings-view";
import InstallAppView from "@/components/install-software-as-an-app-view";
import ChangePasswordView from "@/components/change-password-view";
import VideoTutorialsView from "@/components/video-tutorials-view";
import DatabaseBackupsView from "@/components/database-backups-view";
import RecycleBinView from "@/components/recycle-bin-view";
import SuperAdminTasksView from "@/components/super-admin-tasks-view";
import LoginLogsView from "@/components/login-logs-view";
import GradesAndReportsView from "@/components/grades-and-reports-view";
import DashboardView from "@/components/dashboard-view";
import SmsSettingsView from "@/components/sms-settings-view";
import EmailSettingsView from "@/components/email-settings-view";
import AutomationSettingsView from "@/components/automation-settings-view";
import NotificationsView from "@/components/notifications-view";
import ClassesView from "@/components/classes-view";
import SectionsView from "@/components/sections-view";
import SubjectsManagementView from "@/components/subjects-management-view";
import SyllabusManagementView from "@/components/syllabus-management-view";
import AttendanceView from "@/components/attendance-view";
import StaffAttendanceView from "@/components/staff-attendance-view";
import HrManagementView from "@/components/hr-management-view";
import BarcodeAttendanceView from "@/components/barcode-attendance-view";
import BiometricAttendanceView from "@/components/biometric-attendance-view";
import FacialRecognitionAttendanceView from "@/components/facial-recognition-attendance-view";
import AttendanceAwardsView from "@/components/attendance-awards-view";
import AttendanceReportsView from "@/components/attendance-reports-view";
import TimetableCreateView from "@/components/timetable-create-view";
import TimetableManageView from "@/components/timetable-manage-view";
import AcademicEventsView from "@/components/academic-events-view";
import CalendarView from "@/components/calendar-view";
import FeePaymentView from "@/components/fee-payment-view";
import GenerateMonthlyFeeView from "@/components/generate-monthly-fee-view";
import GenerateCustomFeeView from "@/components/generate-custom-fee-view";
import GenerateTransportFeeView from "@/components/generate-transport-fee-view";

const tones: Tone[] = ["teal", "blue", "green", "purple", "orange", "red"];

type StudentRecord = { name: string; id: string; grade: string; section: string; status: string; father: string; profilePhoto?: string; session?: string };
type TransferTcRecord = { id: number; admissionNo: string; studentName: string; grade: string; section: string; actionType: "Transfer" | "TC"; actionDate: string; destinationSchool: string | null; reason: string | null };

const admissionDefaults = {
  admissionNo: "",
  applicationNo: "",
  firstName: "John",
  profilePhoto: "",
  lastName: "Doe",
  dateOfBirth: "2015-01-01",
  gender: "Male",
  bloodGroup: "O+",
  grNumber: "",
  nationality: "Pakistan",
  placeOfBirth: "Karachi",
  religion: "Islam",
  maritalStatus: "Single",
  status: "Active",
  medium: "English",
  shift: "First",
  startDate: "2026-09-18",
  className: "",
  section: "A",
  admissionDate: "2026-09-18",
  admissionType: "Regular",
  previousSchool: "",
  rollNumber: "",
  address: "",
  birthCertificate: "",
  previousResult: "",
  fatherFirstName: "",
  fatherMiddleName: "",
  fatherLastName: "",
  cnicNumber: "",
  mobileNumber: "",
  parentEmail: "",
  motherFirstName: "",
  motherMobileNumber: "",
  motherOccupation: "",
  residentialAddress: "",
  emergencyContact: "",
  relationship: "Father",
};

/** The signed-in account behind the session cookie. */
type SessionUserLike = { id: number; name: string; email: string; role: string };

const ROLE_LABELS: Record<string, string> = {
  admin: "Administrator",
  staff: "Staff",
  teacher: "Teacher",
  student: "Student",
  parent: "Parent",
};

function roleLabel(role?: string) {
  if (!role) return "Signed in";
  return ROLE_LABELS[role] ?? role;
}

/** Two-letter initials for the avatar, e.g. "Sana Khan" -> "SK". */
function userInitials(name?: string) {
  const parts = (name ?? "").split(/\s+/).filter(Boolean);
  if (!parts.length) return "AU";
  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "AU";
}

export default function EduFusionApp({ page, sessionRole, sessionUser, modules }: { page: PageSpec; sessionRole?: "admin" | "teacher" | "student" | "parent"; sessionUser?: SessionUserLike; modules?: string[] | null }) {
  const searchParams = useSearchParams();
  // The signed-in user's role drives the sidebar; the page spec's role is only
  // a fallback for preview contexts with no session.
  const role = sessionRole ?? page.role;
  // Switching campus remounts the screen below so every cookie-scoped API
  // refetches for the newly selected campus.
  const activeCampus = useCampusValue();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rail, setRail] = useState(false);
  const [menuSearch, setMenuSearch] = useState("");
  const menuSearchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const filteredPage = useMemo(() => filterPage(page, query), [page, query]);
  const actionHref = getActionHref(page);
  const toggleRail = () => {
    setMenuSearch("");
    setRail((value) => !value);
  };

  return (
    <div className="min-h-screen bg-[var(--app-bg)] text-[var(--navy)]">
      <div className="brand-strip">
        <div className="brand-lockup">
          <Logo />
          <div className="brand-name">EduFusion <span>Suite</span></div>
          <div className="tagline">One Platform. Every Learner. A Brighter Tomorrow.</div>
        </div>
        <div className="desktop-only top-links">
          <span>School Management</span>
          <span>Learning Management</span>
          <span>A Smarter Future</span>
        </div>
        <div className="script-mark">Education<br />Without Limits</div>
      </div>

      <div className={`app-shell ${rail ? "rail" : ""}`}>
        <aside className={`sidebar ${drawerOpen ? "is-open" : ""}`}>
          <div className="sidebar-head">
            <Logo compact />
            <strong>EduFusion Suite</strong>
            <button aria-label="Close navigation" className="icon-btn mobile-only" onClick={() => setDrawerOpen(false)}>
              <X size={18} />
            </button>
            <button aria-label="Toggle sidebar" className="icon-btn rail-toggle desktop-only" onClick={toggleRail} type="button">
              <Menu size={18} />
            </button>
          </div>
          {role === "admin" ? (
            <div className="sidebar-menu-search">
              <label className="sidebar-menu-search-field">
                <Search size={16} aria-hidden="true" />
                <input
                  ref={menuSearchRef}
                  aria-label="Search menu"
                  placeholder="Search menu..."
                  type="search"
                  value={menuSearch}
                  onChange={(event) => setMenuSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setMenuSearch("");
                  }}
                />
              </label>
              <button
                aria-label="Search menu"
                className="sidebar-menu-search-rail"
                onClick={() => {
                  setRail(false);
                  requestAnimationFrame(() => menuSearchRef.current?.focus());
                }}
                type="button"
              >
                <Search size={18} />
              </button>
            </div>
          ) : null}
          <nav className="nav-list" aria-label="Primary navigation" id="primary-sidebar-nav">
            {role === "admin" ? (
              <SidebarNav rail={rail} search={menuSearch} granted={modules ?? null} onNavigate={() => { setDrawerOpen(false); setMenuSearch(""); }} />
            ) : (
              portalNav[role as "teacher" | "student" | "parent"]?.map((label) => (
                <Link
                  aria-label={rail ? label : undefined}
                  className={`nav-item ${label === page.active ? "active" : ""}`}
                  href={page.path}
                  key={label}
                  onMouseDown={(e) => e.preventDefault()}
                  scroll={false}
                  title={rail ? label : undefined}
                >
                  <BookOpen size={16} />
                  <span className="nav-label">{label}</span>
                </Link>
              ))
            )}
          </nav>
          <div className="sidebar-user">
            <div className="avatar">{userInitials(sessionUser?.name)}</div>
            <div>
              <span>Good morning,</span>
              <strong>{sessionUser?.name ?? (role === "admin" ? "Admin User" : role === "teacher" ? "Teacher User" : role === "student" ? "Student User" : "Parent User")}</strong>
            </div>
          </div>
        </aside>

        <main className="main-area">
          <Topbar query={query} setQuery={setQuery} onMenu={() => setDrawerOpen(true)} onToggleRail={toggleRail} user={sessionUser} />
          <Fragment key={activeCampus}>
          {page.path === "/hr-management" || page.path === "/hr-management/overview" ? (
            <HrManagementView modules={modules} />
          ) : page.path === "/hr-management/attendance-approval" ? (
            <StaffAttendanceView key={page.path} page={page} initialTab="Approval" />
          ) : page.path === "/hr-management/payroll-approval" ? (
            <GenerateSalaryView key={page.path} page={page} reviewOnly />
          ) : page.path === "/hr-management/staff-leave-approval" ? (
            <LeaveManagementView key={page.path} page={page} staffOnly />
          ) : page.path === "/hr-management/attendance-reports" ? (
            <AttendanceReportsView key={page.path} page={page} staffOnly />
          ) : page.path === "/dashboard" ? (
            <DashboardView page={page} />
          ) : page.path === "/students/all" ? (
            <StudentsView page={page} />
          ) : page.path === "/student-management/student-birthdays" ? (
            <StudentBirthdaysView page={page} />
          ) : page.path === "/student-management/student-info-reports" ? (
            <StudentInfoReportsView page={page} />
          ) : page.path === "/students/promotion" ? (
            <StudentPromotionView page={page} />
          ) : page.path === "/students/transfer-tc" ? (
            <StudentTransferTcView page={page} />
          ) : page.path === "/students/id-cards" ? (
            <StudentIdCardsView page={page} />
          ) : page.path === "/id-card-printing/print-staff-cards" ? (
            <StaffIdCardsView page={page} />
          ) : page.path === "/students/aarav-sharma" ? (
            <StudentProfileView page={page} />
          ) : page.path === "/admissions/new" ? (
            <AdmitStudentWizard draftId={searchParams.get("id") ?? undefined} profileEdit={searchParams.get("profile") === "1"} />
          ) : page.path === "/admissions/bulk" ? (
            <AdmissionsBulkView page={page} />
          ) : page.path === "/admissions/drafts" ? (
            <AdmissionDraftsView page={page} />
          ) : page.path === "/admissions/requests" ? (
            <AdmissionRequestsView page={page} />
          ) : page.path === "/admissions/inquiries" ? (
            <InquiriesView page={page} />
          ) : page.path === "/admissions/inquiries/sms" ? (
            <InquiriesSmsView page={page} />
          ) : page.path === "/admission-management/admission-reports" ? (
            <AdmissionReportsView page={page} />
          ) : page.path === "/manage-attendance/attendance-reports" ? (
            <AttendanceReportsView page={page} />
          ) : page.path === "/academics/timetable/new" ? (
            <TimetableCreateView page={page} />
          ) : page.path === "/academics/timetable" ? (
            <TimetableManageView page={page} />
          ) : page.path === "/academics/calendar/new" ? (
            <AcademicEventsView page={page} />
          ) : page.path === "/academics/calendar" ? (
            <CalendarView page={page} />
          ) : page.path === "/finance" ? (
            <FeePaymentView page={page} />
          ) : page.path === "/accounting/generate-monthly-fee" ? (
            <GenerateMonthlyFeeView page={page} reviewJobId={Number(searchParams.get("reviewJob"))} />
          ) : page.path === "/accounting/generate-custom-fee" ? (
            <GenerateCustomFeeView page={page} />
          ) : page.path === "/accounting/generate-transport-fee" ? (
            <GenerateTransportFeeView page={page} />
          ) : page.path === "/manage-campuses" ? (
            <CampusesView page={page} />
          ) : page.path === "/hr" ? (
            <StaffView page={page} />
          ) : page.path === "/hr/departments" ? (
            <DepartmentsView page={page} />
          ) : page.path === "/staff-management/staff-birthdays" ? (
            <StaffBirthdaysView page={page} />
          ) : page.path === "/staff-management/job-inquiries-cv-bank" ? (
            <JobInquiriesView page={page} />
          ) : page.path === "/task-management" ? (
            <TaskManagementView page={page} />
          ) : page.path === "/parent-accounts" ? (
            <ParentAccountsView page={page} />
          ) : page.path === "/parent-accounts/mobile-app-login" ? (
            <ParentAppLoginView />
          ) : page.path === "/parent-accounts/manage-accounts" ? (
            <ManageAccountsView page={page} />
          ) : page.path === "/parent-accounts/account-requests" ? (
            <AccountRequestsView page={page} />
          ) : page.path === "/parent-accounts/print-gate-passes" ? (
            <GatePassesView page={page} />
          ) : page.path === "/parent-accounts/print-dues-report" ? (
            <DuesReportView page={page} />
          ) : page.path === "/parent-accounts/parent-info-reports" ? (
            <ParentInfoReportsView page={page} />
          ) : page.path === "/accounting/fee-types-fee-heads" ? (
            <FeeTypesView page={page} />
          ) : page.path === "/accounting/fee-structure" ? (
            <FeeStructureView page={page} />
          ) : page.path === "/accounting/family-fee-calculator" ? (
            <FamilyFeeCalculatorView page={page} />
          ) : page.path === "/accounting/manage-advance-fee" ? (
            <ManageAdvanceFeeView page={page} />
          ) : page.path === "/accounting/direct-payment/student-payment" ? (
            <DirectPaymentView page={page} />
          ) : page.path === "/accounting/direct-payment/custom-payment" ? (
            <CustomPaymentView page={page} />
          ) : page.path === "/accounting/fee-installments" ? (
            <FeeInstallmentsView page={page} />
          ) : page.path === "/accounting/sms-to-fee-defaulters" ? (
            <SmsToFeeDefaultersView page={page} />
          ) : page.path === "/accounting/print-balance-sheet" ? (
            <PrintBalanceSheetView page={page} />
          ) : page.path === "/accounting/deleted-fees" ? (
            <DeletedFeesView page={page} />
          ) : page.path === "/accounting/generate-fee-increment/increment-by-percentage" ? (
            <FeeIncrementView page={page} />
          ) : page.path === "/accounting/generate-fee-increment/increment-by-amount" ? (
            <FeeIncrementAmountView page={page} />
          ) : page.path === "/accounting/generate-fee-decrement" ? (
            <FeeDecrementView page={page} />
          ) : page.path === "/accounting/bulk-fee-payment" ? (
            <BulkFeePaymentView page={page} />
          ) : page.path === "/accounting/discounted-students" ? (
            <DiscountedStudentsView page={page} />
          ) : page.path === "/accounting/accounts-settlement" ? (
            <AccountsSettlementView page={page} />
          ) : page.path === "/accounting/online-rejected-payments" ? (
            <OnlineRejectedPaymentsView page={page} />
          ) : page.path === "/expense-management/add-manage-expense" ? (
            <AddManageExpenseView page={page} />
          ) : page.path === "/expense-management/expense-categories" ? (
            <ExpenseCategoriesView page={page} />
          ) : page.path === "/salary-and-loan-management/generate-salary" ? (
            <GenerateSalaryView page={page} />
          ) : page.path === "/salary-and-loan-management/manage-salaries" ? (
            <ManageSalariesView page={page} />
          ) : page.path === "/salary-and-loan-management/loan-management" ? (
            <LoanManagementView page={page} />
          ) : page.path === "/salary-and-loan-management/generate-salary-increment/by-percentage" ? (
            <IncrementPercentageView page={page} />
          ) : page.path === "/salary-and-loan-management/generate-salary-increment/by-amount" ? (
            <IncrementAmountView page={page} />
          ) : page.path === "/salary-and-loan-management/generate-salary-decrement/by-percentage" ? (
            <DecrementPercentageView page={page} />
          ) : page.path === "/salary-and-loan-management/generate-salary-decrement/by-amount" ? (
            <DecrementAmountView page={page} />
          ) : page.path === "/salary-and-loan-management/salary-settings" ? (
            <SalarySettingsView page={page} />
          ) : page.path === "/salary-and-loan-management/salary-and-loan-reports" ? (
            <SalaryLoanReportsView page={page} />
          ) : page.path === "/reports/class-wise-basic-reports" ? (
            <ClassWiseBasicReportsView page={page} />
          ) : page.path === "/reports/fee-defaulters-report" ? (
            <FeeDefaultersReportView page={page} />
          ) : page.path === "/reports/head-wise-dues-summary" ? (
            <HeadWiseDuesSummaryView page={page} />
          ) : page.path === "/reports/list-of-unpaid-invoices" ? (
            <UnpaidInvoicesView page={page} />
          ) : page.path === "/reports/admission-date-report" ? (
            <AdmissionDateReportView page={page} />
          ) : page.path === "/reports/fee-discount-report" ? (
            <FeeDiscountReportView page={page} />
          ) : page.path === "/reports/accounts-summary-report" ? (
            <AccountsSummaryReportView page={page} />
          ) : page.path === "/reports/staff-salary-report" ? (
            <StaffSalaryReportView page={page} />
          ) : page.path === "/reports/income-and-expense-report" ? (
            <IncomeExpenseReportView page={page} />
          ) : page.path === "/reports/detailed-expense-report" ? (
            <DetailedExpenseReportView page={page} />
          ) : page.path === "/reports/find-a-balance-sheet" ? (
            <FindBalanceSheetView page={page} />
          ) : page.path === "/reports/detailed-income-report" ? (
            <DetailedIncomeReportView page={page} />
          ) : page.path === "/reports/debit-and-credit-statement" ? (
            <DebitCreditStatementView page={page} />
          ) : page.path === "/inventory/point-of-sale" ? (
            <PointOfSaleView page={page} />
          ) : page.path === "/inventory/manage-categories" ? (
            <ManageCategoriesView page={page} />
          ) : page.path === "/inventory/products-and-stock" ? (
            <ProductsStockView page={page} />
          ) : page.path === "/inventory/add-bulk-products" ? (
            <BulkProductsView page={page} />
          ) : page.path === "/inventory/manage-sales-record" ? (
            <ManageSalesRecordView page={page} />
          ) : page.path === "/inventory/stock-and-sales-reports" ? (
            <StockSalesReportsView page={page} />
          ) : page.path === "/manage-student-behavior/behavior-recording" ? (
            <BehaviorRecordingView page={page} />
          ) : page.path === "/manage-student-behavior/behavior-categories" ? (
            <BehaviorCategoriesView page={page} />
          ) : page.path === "/manage-student-behavior/progress-tracking" ? (
            <ProgressTrackingView page={page} />
          ) : page.path === "/manage-student-behavior/reporting-and-analytics" ? (
            <ReportingAnalyticsView page={page} />
          ) : page.path === "/test-management/test-list" ? (
            <TestListView page={page} />
          ) : page.path === "/test-management/assign-grades/for-particular-test" ? (
            <AssignGradesParticularView page={page} />
          ) : page.path === "/test-management/assign-grades/for-combined-result" ? (
            <AssignGradesCombinedView page={page} />
          ) : page.path === "/test-management/marks-entry" ? (
            <MarksEntryView page={page} />
          ) : page.path === "/test-management/teacher-remarks/for-particular-test" ? (
            <TeacherRemarksView page={page} />
          ) : page.path === "/test-management/teacher-remarks/for-combined-result" ? (
            <TeacherRemarksCombinedView page={page} />
          ) : page.path === "/test-management/test-schedule" ? (
            <TestScheduleView page={page} />
          ) : page.path === "/test-management/tabulation-sheet/for-particular-test" ? (
            <TabulationParticularView />
          ) : page.path === "/test-management/tabulation-sheet/for-combined-result" ? (
            <TabulationCombinedView />
          ) : page.path === "/test-management/position-holders/for-particular-test" ? (
            <PositionHoldersView />
          ) : page.path === "/test-management/position-holders/for-combined-result" ? (
            <PositionHoldersCombinedView />
          ) : page.path === "/test-management/send-marks-to-parents/for-particular-test" ? (
            <SendMarksParentsView />
          ) : page.path === "/test-management/send-marks-to-parents/combined-result" ? (
            <SendMarksParentsCombinedView />
          ) : page.path === "/test-management/send-marksmarks-via-wa/for-particular-test" ? (
            <SendMarksWaView page={page} />
          ) : page.path === "/test-management/send-marksmarks-via-wa/combined-test-result" ? (
            <SendMarksWaCombinedView page={page} />
          ) : page.path === "/test-management/print-marksheets/for-particular-test" ? (
            <PrintMarksheetsView />
          ) : page.path === "/test-management/print-marksheets/combined-test-result" ? (
            <PrintMarksheetsCombinedView />
          ) : page.path === "/exam-management/exam-list" ? (
            <ExamListView />
          ) : page.path === "/exam-management/exam-grades/for-particular-exam" ? (
            <ExamGradesParticularView />
          ) : page.path === "/exam-management/exam-grades/for-final-result" ? (
            <ExamFinalResultView />
          ) : page.path === "/exam-management/marks-entry" ? (
            <ExamMarksEntryView />
          ) : page.path === "/exam-management/teacher-remarks/for-particular-exam" ? (
            <ExamTeacherRemarksView />
          ) : page.path === "/exam-management/teacher-remarks/for-final-result" ? (
            <ExamFinalRemarksView />
          ) : page.path === "/exam-management/exam-timetable/add-timetable" ? (
            <ExamTimetableCreateView />
          ) : page.path === "/exam-management/exam-timetable/manage-timetable" ? (
            <ExamTimetableManageView />
          ) : page.path === "/exam-management/tabulation-sheet/for-particular-exam" ? (
            <ExamTabulationView />
          ) : page.path === "/exam-management/tabulation-sheet/for-final-result" ? (
            <ExamFinalTabulationView page={page} />
          ) : page.path === "/exam-management/position-holders/for-particular-exam" ? (
            <ExamPositionHoldersView page={page} />
          ) : page.path === "/exam-management/position-holders/for-final-result" ? (
            <ExamFinalPositionHoldersView page={page} />
          ) : page.path === "/exam-management/send-marks-to-parents/for-particular-exam" ? (
            <ExamSendMarksParentsView page={page} />
          ) : page.path === "/exam-management/send-marks-to-parents/for-final-result" ? (
            <ExamSendMarksFinalView page={page} />
          ) : page.path === "/exam-management/send-marksheets-via-wa/for-particular-exam" ? (
            <ExamMarksheetsWaView finalResult={false} page={page} />
          ) : page.path === "/exam-management/send-marksheets-via-wa/for-final-result" ? (
            <ExamMarksheetsWaView finalResult page={page} />
          ) : page.path === "/exam-management/print-marksheets/for-particular-exam" ? (
            <ExamPrintMarksheetsView />
          ) : page.path === "/exam-management/print-marksheets/for-final-result" ? (
            <ExamFinalPrintMarksheetsView />
          ) : page.path === "/exam-management/exam-reports" ? (
            <ExamReportsView />
          ) : page.path === "/quiz-management/manage-quizzes" ? (
            <ManageQuizzesView />
          ) : page.path === "/certification/student-certificates" ? (
            <StudentCertificatesView />
          ) : page.path === "/certification/staff-certificates" ? (
            <StaffCertificatesView />
          ) : page.path === "/daily-homework-diary/add-and-manage-diaries" ? (
            <DiaryManageView page={page} />
          ) : page.path === "/daily-homework-diary/send-diary-via-sms" ? (
            <DiarySmsView page={page} />
          ) : page.path === "/lms" ? (
            <LmsCoursesView page={page} />
          ) : page.path === "/lms/student-portal" ? (
            <LmsPortalRegisterView page={page} />
          ) : page.path === "/lms/live-class" ? (
            <LiveClassesView page={page} />
          ) : page.path === "/lms/video-call-class" ? (
            <VideoCallClassView page={page} />
          ) : page.path === "/leave-management" ? (
            <LeaveManagementView page={page} />
          ) : page.path === "/sms-management/sms-to-parents" ? (
            <SmsToParentsView page={page} />
          ) : page.path === "/sms-management/sms-to-staff" ? (
            <SmsToStaffView page={page} />
          ) : page.path === "/sms-management/sms-to-specific-number" ? (
            <SmsToSpecificNumberView page={page} />
          ) : page.path === "/sms-management/sent-sms-history" ? (
            <SentSmsHistoryView page={page} />
          ) : page.path.startsWith("/sms-management/") ? (
            <SmsWorkflowView kind={page.path.includes("parents")?"parents":page.path.includes("staff")?"staff":page.path.includes("specific")?"specific":"history"} page={page} />
          ) : page.path === "/mobile-app-notifications/notification-to-staff" ? (
            <NotificationToStaffView page={page} />
          ) : page.path === "/mobile-app-notifications/notification-to-parents" ? (
            <NotificationToParentsView page={page} />
          ) : page.path === "/mobile-app-notifications/notification-to-students" ? (
            <NotificationToStudentsView page={page} />
          ) : page.path === "/mobile-app-notifications/sent-notifications-history" ? (
            <NotificationHistoryView page={page} />
          ) : page.path.startsWith("/mobile-app-notifications/") ? (
            <NotificationWorkflowView kind={page.path.includes("parents") ? "parents" : page.path.includes("staff") ? "staff" : page.path.includes("students") ? "students" : "history"} page={page} />
          ) : page.path === "/whatsapp-notifications/message-to-parents" ? (
            <WhatsappMessageToParentsView page={page} />
          ) : page.path === "/whatsapp-notifications/sent-messages-history" ? (
            <WhatsappSentHistoryView page={page} />
          ) : page.path === "/whatsapp-notifications/message-to-staff" ? (
            <WhatsappMessageToStaffView page={page} />
          ) : page.path.startsWith("/whatsapp-notifications/") ? (
            <WhatsappWorkflowView kind={page.path.includes("parents") ? "parents" : page.path.includes("staff") ? "staff" : "history"} page={page} />
          ) : page.path === "/robobuddy-whatsapp-bot" ? (
            <RoboBuddyBotView page={page} />
          ) : page.path === "/sms-whatsapp-templates" ? (
            <MessageTemplatesView page={page} />
          ) : page.path.startsWith("/email-alerts/") ? (
            <EmailAlertsView history={page.path.includes("history")} page={page} />
          ) : page.path === "/school-noticeboard" ? (
            <NoticeboardView page={page} />
          ) : page.path === "/admin-roles-management" ? (
            <AdminRolesView page={page} />
          ) : page.path === "/add-user" ? (
            <AddUserView page={page} />
          ) : page.path === "/transport/manage-transport" ? (
            <TransportManagementView page={page} />
          ) : page.path === "/transport/transport-reports" ? (
            <TransportReportsView page={page} />
          ) : page.path === "/manage-biometric-devices" ? (
            <BiometricDevicesView page={page} />
          ) : page.path.startsWith("/website-management/") ? (
            <WebsiteManagementView classes={page.path.includes("classes-to-show")} page={page} />
          ) : page.path === "/academics" ? (
            <AcademicsCoursesView page={page} />
          ) : page.path === "/cards-and-wallet" ? (
            <CardsWalletView page={page} />
          ) : page.path === "/attendance-and-analytics" ? (
            <AttendanceAnalyticsView page={page} />
          ) : page.path === "/exam-management/print-admit-cards-slips" ? (
            <ExamAdmitCardsView page={page} />
          ) : page.path === "/exam-management/send-admit-cards-via-wa" ? (
            <ExamAdmitCardsWaView page={page} />
          ) : page.path === "/test-management/test-reports" ? (
            <TestReportsView />
          ) : page.path === "/accounting/print-fee-vouchers/student-vouchers" ? (
            <StudentVouchersView page={page} />
          ) : page.path === "/accounting/print-fee-vouchers/family-vouchers" ? (
            <FamilyVouchersView page={page} />
          ) : page.path === "/accounting/print-fee-vouchers/voucher-reports/student-voucher-report" ? (
            <StudentVoucherReportView page={page} />
          ) : page.path === "/accounting/print-fee-vouchers/voucher-reports/family-voucher-report" ? (
            <FamilyVoucherReportView page={page} />
          ) : page.path === "/accountants" ? (
            <AccountantsView page={page} />
          ) : page.path === "/parent-complaints" ? (
            <ParentComplaintsView page={page} />
          ) : page.path === "/messages-and-chat" ? (
            <MessagesChatView page={page} />
          ) : page.path === "/notifications" ? (
            <NotificationsView page={page} />
          ) : page.path === "/change-password" ? (
            <ChangePasswordView page={page} />
          ) : page.path === "/video-tutorials" ? (
            <VideoTutorialsView page={page} />
          ) : page.path === "/database-backups" ? (
            <DatabaseBackupsView page={page} />
          ) : page.path === "/recycle-bin" ? (
            <RecycleBinView page={page} />
          ) : page.path === "/super-admin-tasks" ? (
            <SuperAdminTasksView page={page} />
          ) : page.path === "/login-logs" ? (
            <LoginLogsView page={page} />
          ) : page.path === "/grades-and-reports" ? (
            <GradesAndReportsView page={page} />
          ) : page.path === "/settings/general-settings" ? (
            <GeneralSettingsView page={page} />
          ) : page.path === "/settings/sms-settings" ? (
            <SmsSettingsView page={page} />
          ) : page.path === "/settings/email-settings" ? (
            <EmailSettingsView page={page} />
          ) : page.path === "/settings/whatsapp-api-settings" ? (
            <WhatsAppApiSettingsView page={page} />
          ) : page.path === "/settings/payment-settings" ? (
            <PaymentSettingsView page={page} />
          ) : page.path === "/settings/exam-settings" ? (
            <ExamSettingsView page={page} />
          ) : page.path === "/settings/thermal-printer-settings" ? (
            <ThermalPrinterSettingsView page={page} />
          ) : page.path === "/settings/biometric-att-settings" ? (
            <BiometricAttSettingsView page={page} />
          ) : page.path === "/install-app" ? (
            <InstallAppView page={page} />
          ) : page.path === "/settings/automation-settings" ? (
            <AutomationSettingsView page={page} />
          ) : page.path === "/academics/classes" ? (
            <ClassesView page={page} />
          ) : page.path === "/academics/sections" ? (
            <SectionsView page={page} />
          ) : page.path === "/academics/subjects" ? (
            <SubjectsManagementView page={page} />
          ) : page.path === "/academics/syllabus" ? (
            <SyllabusManagementView page={page} />
          ) : page.path === "/attendance" ? (
            <AttendanceView page={page} />
          ) : page.path === "/manage-attendance/staff-attendance" ? (
            <StaffAttendanceView page={page} />
          ) : page.path === "/manage-attendance/barcode-attendance" ? (
            <BarcodeAttendanceView page={page} />
          ) : page.path === "/manage-attendance/biometric-attendance" ? (
            <BiometricAttendanceView page={page} />
          ) : page.path === "/manage-attendance/facial-recog-attendance" ? (
            <FacialRecognitionAttendanceView page={page} />
          ) : page.path === "/manage-attendance/attendance-awards" ? (
            <AttendanceAwardsView page={page} />
          ) : (
            <>
          <section className="page-head">
            <div>
              <p className="eyebrow">{page.module}</p>
              <h1>{page.title}</h1>
              <p>{page.subtitle}</p>
            </div>
            <div className="head-actions">
              <button className="btn secondary"><Download size={15} />Export</button>
              {page.action && actionHref ? (
                <Link className="btn primary" href={actionHref}>{page.action.startsWith("+") ? <Plus size={15} /> : <ShieldCheck size={15} />}{page.action}</Link>
              ) : null}
              {page.path === "/admissions/new" ? (
                <button className="btn primary" form="admission-form" type="submit"><ShieldCheck size={15} />Save & Continue</button>
              ) : null}
              {page.action && !actionHref && page.path !== "/admissions/new" ? (
                <button className="btn primary">{page.action.startsWith("+") ? <Plus size={15} /> : <ShieldCheck size={15} />}{page.action}</button>
              ) : null}
            </div>
          </section>

          {page.tabs?.length ? (
            <div className="tabs" role="tablist" aria-label={`${page.title} sections`}>
              {page.tabs.map((tab, index) => <button className={index === 0 ? "active" : ""} key={tab}>{tab}</button>)}
            </div>
          ) : null}

          <section className="metric-grid" aria-label="Summary metrics">
            {filteredPage.metrics.map((metric) => (
              <article className={`metric tone-${metric.tone}`} key={metric.label}>
                <div className="metric-icon"><CalendarDays size={18} /></div>
                <span>{metric.label}</span>
                <strong>{metric.value}</strong>
                <small>{metric.detail}</small>
              </article>
            ))}
          </section>

          <section className="content-grid">
            {filteredPage.panels.map((panel) => <PanelView panel={panel} key={panel.title} />)}
          </section>
            </>
          )}
          </Fragment>
        </main>
      </div>
    </div>
  );
}

function StudentIdCardsViewLegacy({ page }: { page: PageSpec }) {
  const fallbackRecords = useMemo(() => buildStudentRecords([{ name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" }, { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" }, { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" }]), []);
  const [records, setRecords] = useState<StudentRecord[]>(fallbackRecords);
  const [selected, setSelected] = useState<string[]>([]);
  const [settings, setSettings] = useState({ design: "Classic", school: "EduFusion Suite", session: "2026 - 2027", issueDate: "2026-09-18", validUntil: "2027-09-18", principal: "Admin User" });
  const selectedRows = records.filter((row) => selected.includes(row.id));
  const allSelected = records.length > 0 && selectedRows.length === records.length;

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setRecords(rows.length ? rows : fallbackRecords))
      .catch(() => setRecords(fallbackRecords));
  }, [fallbackRecords]);

  const update = (key: keyof typeof settings, value: string) => setSettings((current) => ({ ...current, [key]: value }));
  const toggleStudent = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected(allSelected ? [] : records.map((row) => row.id));
  const cards = selectedRows.length ? selectedRows : records;

  return (
    <section className="promotion-page">
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <Link className="btn secondary" href="/students"><ChevronDown size={15} />Back to Students</Link>
          <PrintButton />
        </div>
      </section>

      <section className="metric-grid" aria-label="ID card summary">
        {page.metrics.map((metric, index) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon"><BookOpen size={18} /></div>
            <span>{metric.label}</span>
            <strong>{index === 0 ? records.length : index === 1 ? selectedRows.length : metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      <section className="promotion-workspace">
        <article className="advanced-search promotion-controls no-print">
          <div className="advanced-search-head">
            <h2><BookOpen size={23} />ID Card Setup</h2>
            <span className="records-total"><Users size={15} />Selected: {selectedRows.length || records.length}</span>
          </div>
          <div className="records-filter-grid">
            <label><span>Design</span><select value={settings.design} onChange={(event) => update("design", event.target.value)}><option>Classic</option><option>Modern</option><option>Compact</option></select></label>
            <label><span>School Name</span><input value={settings.school} onChange={(event) => update("school", event.target.value)} /></label>
            <label><span>Session</span><input value={settings.session} onChange={(event) => update("session", event.target.value)} /></label>
            <label><span>Principal</span><input value={settings.principal} onChange={(event) => update("principal", event.target.value)} /></label>
            <label><span>Issue Date</span><input type="date" value={settings.issueDate} onChange={(event) => update("issueDate", event.target.value)} /></label>
            <label><span>Valid Until</span><input type="date" value={settings.validUntil} onChange={(event) => update("validUntil", event.target.value)} /></label>
          </div>
        </article>

        <article className="records-table-card no-print">
          <div className="promotion-table-head">
            <div>
              <h2>Select Students</h2>
              <p>Select students to create ID cards. Leave empty to preview all students.</p>
            </div>
            <button className="btn secondary" type="button" onClick={toggleAll}>{allSelected ? "Clear All" : "Select All"}</button>
          </div>
          <div className="records-table">
            <div className="records-row promotion-row records-row-head">
              <span>#</span><span>Student</span><span>Class</span><span>GR No.</span><span>Status</span><span>Select</span>
            </div>
            {records.map((row, index) => (
              <div className="records-row promotion-row" key={row.id}>
                <span>{index + 1}</span>
                <span className="record-student"><StudentAvatar photo={row.profilePhoto} /><span><strong>{row.name}</strong><small>{row.id}</small></span></span>
                <span>{row.grade} - {row.section}</span>
                <span><b className="gr-chip">GR-{row.id.replace(/\D/g, "").slice(-5)}</b></span>
                <span><b className={`status ${statusClass(row.status)}`}>{row.status}</b></span>
                <span className="id-row-actions">
                  <input checked={selected.includes(row.id)} type="checkbox" aria-label={`Select ${row.name}`} onChange={() => toggleStudent(row.id)} />
                  <Link aria-label={`Print ID card for ${row.name}`} className="row-print" href={`/students/${encodeURIComponent(row.id)}/id-card`}><Printer size={14} /></Link>
                </span>
              </div>
            ))}
          </div>
        </article>

        <article className="id-card-sheet">
          <div className="promotion-table-head no-print">
            <div>
              <h2>ID Card Preview</h2>
              <p>{cards.length} card(s), {settings.design} design.</p>
            </div>
            <PrintButton label="Print Cards" />
          </div>
          <div className="id-card-grid">
            {cards.map((student) => <IdCard key={student.id} settings={settings} student={student} />)}
          </div>
        </article>
      </section>
    </section>
  );
}

function IdCard({ settings, student }: { settings: { design: string; school: string; session: string; issueDate: string; validUntil: string; principal: string }; student: StudentRecord }) {
  const cardStudent: IdCardStudent = {
    name: student.name,
    id: student.id,
    grade: student.grade,
    section: student.section,
    status: student.status,
    father: student.father,
    photoUrl: student.profilePhoto,
  };

  return <SchoolIdCard settings={settings} student={cardStudent} />;
}

function StudentProfileView({ page }: { page: PageSpec }) {
  const [activeTab, setActiveTab] = useState(page.tabs?.[0] ?? "Personal Info");
  const panels = profilePanels(activeTab, page.panels);

  return (
    <>
      <section className="page-head">
        <div>
          <p className="eyebrow">{page.module}</p>
          <h1>{page.title}</h1>
          <p>{page.subtitle}</p>
        </div>
        <div className="head-actions">
          <button className="btn secondary"><Download size={15} />Export</button>
          <Link className="btn primary" href="/admissions/new?edit=EF2026001"><ShieldCheck size={15} />Edit Profile</Link>
        </div>
      </section>

      <div className="tabs" role="tablist" aria-label={`${page.title} sections`}>
        {page.tabs?.map((tab) => (
          <button aria-selected={activeTab === tab} className={activeTab === tab ? "active" : ""} key={tab} role="tab" type="button" onClick={() => setActiveTab(tab)}>
            {tab}
          </button>
        ))}
      </div>

      <section className="metric-grid" aria-label="Summary metrics">
        {page.metrics.map((metric) => (
          <article className={`metric tone-${metric.tone}`} key={metric.label}>
            <div className="metric-icon"><CalendarDays size={18} /></div>
            <span>{metric.label}</span>
            <strong>{metric.value}</strong>
            <small>{metric.detail}</small>
          </article>
        ))}
      </section>

      <section className="content-grid">
        {panels.map((panel) => <PanelView panel={panel} key={panel.title} />)}
      </section>
    </>
  );
}

function profilePanels(tab: string, personalPanels: Panel[]): Panel[] {
  const panels: Record<string, Panel[]> = {
    "Personal Info": personalPanels,
    Guardians: [
      { title: "Guardian Information", kind: "table", rows: [{ name: "Rajesh Sharma", relationship: "Father", phone: "+91 98765 43210", email: "rajesh@example.com", occupation: "Engineer" }, { name: "Neha Sharma", relationship: "Mother", phone: "+91 91234 56789", email: "neha@example.com", occupation: "Teacher" }] },
      { title: "Emergency Contact", kind: "table", rows: [{ name: "Neha Sharma", relationship: "Mother", phone: "+91 98765 43210", alternatePhone: "+91 91234 56789" }] },
    ],
    Documents: [
      { title: "Student Documents", kind: "table", rows: [{ document: "Birth Certificate", uploadedOn: "01 Apr 2023", status: "Verified" }, { document: "Previous Result", uploadedOn: "01 Apr 2023", status: "Verified" }, { document: "Photo ID", uploadedOn: "03 Apr 2023", status: "Pending" }] },
      { title: "Required Uploads", kind: "cards", items: ["Birth Certificate", "Transfer Certificate", "Previous Result", "Guardian CNIC"] },
    ],
    Attendance: [
      { title: "Attendance Summary", kind: "table", rows: [{ month: "August", present: "22", absent: "2", leave: "1", percentage: "92%" }, { month: "July", present: "24", absent: "1", leave: "0", percentage: "96%" }] },
      { title: "Recent Attendance", kind: "table", rows: [{ date: "12 Aug 2026", status: "Present", remarks: "-" }, { date: "11 Aug 2026", status: "Present", remarks: "-" }, { date: "10 Aug 2026", status: "Absent", remarks: "Fever" }] },
    ],
    Fees: [
      { title: "Fee Ledger", kind: "table", rows: [{ item: "Term 1 Tuition Fee", amount: "Rs 25,000", paid: "Rs 25,000", balance: "Rs 0", status: "Paid" }, { item: "Term 2 Tuition Fee", amount: "Rs 25,000", paid: "Rs 2,000", balance: "Rs 23,000", status: "Overdue" }] },
      { title: "Payment History", kind: "table", rows: [{ receipt: "RCPT-1021", date: "01 Aug 2026", amount: "Rs 25,000", mode: "Online" }, { receipt: "RCPT-0988", date: "10 Apr 2026", amount: "Rs 20,000", mode: "Cash" }] },
    ],
    "Academic History": [
      { title: "Academic Performance", kind: "table", rows: [{ term: "Term 1", grade: "A", percentage: "88%", rank: "4" }, { term: "Term 2", grade: "A", percentage: "91%", rank: "3" }] },
      { title: "Subject Marks", kind: "table", rows: [{ subject: "Mathematics", marks: "92", grade: "A" }, { subject: "Science", marks: "89", grade: "A" }, { subject: "English", marks: "85", grade: "B+" }] },
    ],
  };

  return panels[tab] ?? personalPanels;
}

function StudentTransferTcView({ page }: { page: PageSpec }) {
  const fallbackRecords = useMemo(() => buildStudentRecords([{ name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" }, { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" }, { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" }]), []);
  const [records, setRecords] = useState<StudentRecord[]>(fallbackRecords);
  const [recent, setRecent] = useState<TransferTcRecord[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [form, setForm] = useState({ actionType: "Transfer", actionDate: "2026-09-18", destinationSchool: "", reason: "" });
  const [message, setMessage] = useState<{ status: "saved" | "error" | "saving"; text: string } | null>(null);
  const [openMenu, setOpenMenu] = useState<number | null>(null);
  const [detail, setDetail] = useState<TransferTcRecord | null>(null);
  const [detailMode, setDetailMode] = useState<"view" | "edit" | "print">("view");
  const [edit, setEdit] = useState<{ actionType: "Transfer" | "TC"; actionDate: string; destinationSchool: string; reason: string }>({ actionType: "Transfer", actionDate: "", destinationSchool: "", reason: "" });
  const [detailError, setDetailError] = useState("");
  const [savingDetail, setSavingDetail] = useState(false);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [transferBrand, setTransferBrand] = useState({ schoolName: "EduFusion School", logo: "", address: "", phone: "", email: "" });
  const activeRows = records.filter((row) => row.status === "Active");
  const selectedRows = activeRows.filter((row) => selected.includes(row.id));
  const allSelected = activeRows.length > 0 && selectedRows.length === activeRows.length;

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setRecords(rows.length ? rows : fallbackRecords))
      .catch(() => setRecords(fallbackRecords));
    fetch("/api/transfer-tc")
      .then((response) => response.ok ? response.json() : [])
      .then((rows: TransferTcRecord[]) => setRecent(rows))
      .catch(() => setRecent([]));
    fetch("/api/general-settings")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data: { versions?: { isActive: boolean; schoolName: string; logo: string; address: string; phone: string; email: string }[] }) => {
        const active = data.versions?.find((version) => version.isActive);
        if (active) setTransferBrand({ schoolName: active.schoolName || "EduFusion School", logo: active.logo || "", address: active.address || "", phone: active.phone || "", email: active.email || "" });
      })
      .catch(() => undefined);
  }, [fallbackRecords]);

  const update = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  const toggleStudent = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected(allSelected ? [] : activeRows.map((row) => row.id));
  const openDetail = (row: TransferTcRecord, mode: "view" | "edit" | "print") => {
    setOpenMenu(null);
    setDetail(row);
    setDetailMode(mode);
    setDetailError("");
    setEdit({ actionType: row.actionType, actionDate: row.actionDate, destinationSchool: row.destinationSchool ?? "", reason: row.reason ?? "" });
  };
  const saveDetail = async () => {
    if (!detail || savingDetail) return;
    setSavingDetail(true);
    setDetailError("");
    try {
      const response = await fetch("/api/transfer-tc", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: detail.id, ...edit }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not update the record.");
      const updated: TransferTcRecord = { ...detail, ...edit };
      setRecent((current) => current.map((row) => row.id === detail.id ? updated : row));
      setDetail(updated);
      setDetailMode("view");
      setMessage({ status: "saved", text: `${detail.studentName}'s ${edit.actionType} record updated.` });
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : "Could not update the record.");
    } finally {
      setSavingDetail(false);
    }
  };
  const submitAction = async () => {
    if (!selected.length) {
      setMessage({ status: "error", text: "Select at least one student." });
      return;
    }
    setMessage({ status: "saving", text: "Saving Transfer / TC..." });
    const response = await fetch("/api/transfer-tc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, studentIds: selected }),
    });
    const result = await response.json();
    if (!response.ok) {
      setMessage({ status: "error", text: result.error ?? "Transfer / TC could not be saved." });
      return;
    }
    setRecords((current) => current.map((row) => selected.includes(row.id) ? { ...row, status: "Transferred" } : row));
    setSelected([]);
    setMessage({ status: "saved", text: `${result.updated} student record(s) updated.` });
    fetch("/api/transfer-tc")
      .then((reload) => reload.ok ? reload.json() : [])
      .then((rows: TransferTcRecord[]) => setRecent(rows))
      .catch(() => undefined);
  };

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={!selected.length || message?.status === "saving"} type="button" onClick={submitAction}><ShieldCheck size={15} />{message?.status === "saving" ? "Submitting…" : "Submit action"}</button>
          <Link className={staffStyles.heroLink} href="/students/all"><ChevronDown size={15} />All Students</Link>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<ShieldCheck size={17} />}
        tag={`${form.actionType} Mode`}
        title="Transfer & leaving register"
      >
        {activeRows.length
          ? `${activeRows.length} active students ready for ${form.actionType} · Reason and destination are recorded for audit.`
          : "No active students are currently available for transfer or leaving certificate."}
      </StaffChannel>

      <StaffMetrics metrics={page.metrics.map((metric, index) => ({
        label: metric.label,
        value: index === 0 ? activeRows.length : index === 1 ? recent.filter((row) => row.actionType === "Transfer").length : index === 2 ? recent.filter((row) => row.actionType === "TC").length : metric.value,
        icon: <Users size={18} />,
      }))} />

      <StaffRail active={selectedRows.length ? 2 : 1} steps={["Setup", "Select students", "Submit"]} />

      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{selectedRows.length} Selected</span>}
        step="01"
        subtitle="Choose the action, date and destination — the reason is kept on every record for audit."
        title="Transfer / TC setup"
      >
        {message ? <div className={`form-message ${message.status}`}>{message.text}</div> : null}
        <div className={studentStyles.fieldGrid}>
          <label><span>Action</span><select value={form.actionType} onChange={(event) => update("actionType", event.target.value)}><option>Transfer</option><option>TC</option></select></label>
          <label><span>Action Date</span><input type="date" value={form.actionDate} onChange={(event) => update("actionDate", event.target.value)} /></label>
          <label><span>New School / Destination</span><input value={form.destinationSchool} onChange={(event) => update("destinationSchool", event.target.value)} placeholder="Destination school" /></label>
          <label><span>Reason</span><input value={form.reason} onChange={(event) => update("reason", event.target.value)} placeholder="Parent request, relocation..." /></label>
        </div>
      </StaffPanel>

      <StaffPanel
        controls={<>
          <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{activeRows.length} Active</span>
          <button className={staffStyles.btn} onClick={toggleAll} type="button">{allSelected ? "Clear all" : "Select all"}</button>
          <ViewToggle
            onChange={setView}
            options={[
              { value: "cards", label: "Cards", icon: <LayoutGrid size={13} /> },
              { value: "table", label: "Table", icon: <Rows3 size={13} /> },
            ]}
            value={view}
          />
        </>}
        step="02"
        subtitle="Select students, then submit the action."
        title="Student list"
      >
        {view === "cards" ? (
          <div className={studentStyles.personGrid}>
            {activeRows.map((row) => (
              <PersonCard
                code={row.id}
                key={row.id}
                meta={<>
                  {row.grade} - {row.section}<br />Action: <strong>{form.actionType}</strong>
                </>}
                name={row.name}
                onToggle={() => toggleStudent(row.id)}
                photo={row.profilePhoto}
                selected={selected.includes(row.id)}
                status={{ label: row.status, tone: "green" }}
              />
            ))}
            {!activeRows.length ? <Empty>No active students are available for this action.</Empty> : null}
          </div>
        ) : (
        <div className={studentStyles.tableScroll}>
        <div className="records-table">
          <div className="records-row promotion-row records-row-head">
            <span>#</span><span>Student</span><span>Class</span><span>Status</span><span>Action</span><span>Select</span>
          </div>
          {activeRows.map((row, index) => (
            <div className="records-row promotion-row" key={row.id}>
              <span>{index + 1}</span>
              <span className="record-student"><StudentAvatar photo={row.profilePhoto} /><span><strong>{row.name}</strong><small>{row.id}</small></span></span>
              <span>{row.grade} - {row.section}</span>
              <span><b className="status ok">{row.status}</b></span>
              <span><b className="class-chip">{form.actionType}</b></span>
              <span><input checked={selected.includes(row.id)} type="checkbox" aria-label={`Select ${row.name}`} onChange={() => toggleStudent(row.id)} /></span>
            </div>
          ))}
          {!activeRows.length ? <Empty>No active students are available for this action.</Empty> : null}
        </div>
        </div>
        )}
      </StaffPanel>

      <StaffPanel
        controls={<span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{recent.length} Records</span>}
        step="03"
        subtitle="Latest submitted transfer and certificate records."
        title="Recent transfer / TC"
      >
        {recent.length ? <div className="table-wrap transfer-history"><table><thead><tr><th>Student</th><th>Admission No</th><th>Class</th><th>Action</th><th>Date</th><th>Destination</th><th>Reason</th><th>Actions</th></tr></thead><tbody>
          {recent.map((row) => <tr key={row.id}><td>{row.studentName}</td><td>{row.admissionNo}</td><td>{row.grade} - {row.section}</td><td>{row.actionType}</td><td>{row.actionDate}</td><td>{row.destinationSchool || "-"}</td><td>{row.reason || "-"}</td><td className="transfer-actions"><button className="icon-btn" type="button" aria-label={`Actions for ${row.studentName}`} aria-expanded={openMenu === row.id} onClick={() => setOpenMenu(openMenu === row.id ? null : row.id)}><MoreHorizontal size={16} /></button>{openMenu === row.id ? <div className="transfer-menu"><button type="button" onClick={() => openDetail(row, "view")}><Eye size={14} /> View details</button><button type="button" onClick={() => openDetail(row, "edit")}><Pencil size={14} /> Edit record</button><button type="button" onClick={() => openDetail(row, "print")}><Printer size={14} /> Print {row.actionType}</button></div> : null}</td></tr>)}
        </tbody></table></div> : <div className="empty">No transfer or TC records yet.</div>}
      </StaffPanel>
      {detail ? <div className="modal-backdrop transfer-modal" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetail(null); }}><div className="modal-card" role="dialog" aria-modal="true" aria-label={`${detail.actionType} record for ${detail.studentName}`}>
        <div className="modal-heading"><h2>{detailMode === "edit" ? "Edit Transfer / TC" : detailMode === "print" ? `${detail.actionType} Document` : "Transfer / TC Details"}</h2><button className="icon-btn" type="button" aria-label="Close" onClick={() => setDetail(null)}><X size={17} /></button></div>
        {detailError ? <div className="form-message error">{detailError}</div> : null}
        {detailMode === "edit" ? <div className="form-grid"><label>Action<select value={edit.actionType} onChange={(event) => setEdit({ ...edit, actionType: event.target.value as "Transfer" | "TC" })}><option>Transfer</option><option>TC</option></select></label><label>Date<input type="date" value={edit.actionDate} onChange={(event) => setEdit({ ...edit, actionDate: event.target.value })} /></label><label>Destination school<input value={edit.destinationSchool} onChange={(event) => setEdit({ ...edit, destinationSchool: event.target.value })} /></label><label>Reason<input value={edit.reason} onChange={(event) => setEdit({ ...edit, reason: event.target.value })} /></label></div> : detailMode === "print" ? (
          <article className="transfer-print-sheet">
            <div className="transfer-certificate-inner">
              <header className="transfer-certificate-header">
                <div className="transfer-crest">{transferBrand.logo ? <Image src={transferBrand.logo} alt={`${transferBrand.schoolName} logo`} width={68} height={68} unoptimized /> : <BookOpen size={36} strokeWidth={1.5} />}</div>
                <div className="transfer-school-identity"><p className="transfer-overline">Official school document</p><h2>{transferBrand.schoolName}</h2><div className="transfer-school-contact">{[transferBrand.address, transferBrand.phone, transferBrand.email].filter(Boolean).join("  ·  ") || "Academic Administration Office"}</div></div>
              </header>
              <div className="transfer-gold-rule"><span>✦</span></div>
              <div className="transfer-certificate-title"><p>Certificate of record</p><h3>{detail.actionType === "TC" ? "Transfer Certificate" : "Student Transfer Record"}</h3><span>Document No. {detail.admissionNo}-{String(detail.id).padStart(4, "0")}</span></div>
              <p className="transfer-certificate-intro">This is to certify that the following student&apos;s {detail.actionType === "TC" ? "transfer certificate" : "transfer"} has been recorded in the school register.</p>
              <div className="transfer-certificate-fields"><div><span>Student name</span><strong>{detail.studentName}</strong></div><div><span>Admission number</span><strong>{detail.admissionNo}</strong></div><div><span>Class &amp; section</span><strong>{detail.grade} - {detail.section}</strong></div><div><span>Effective date</span><strong>{detail.actionDate}</strong></div><div><span>Destination school</span><strong>{detail.destinationSchool || "Not provided"}</strong></div><div><span>Reason</span><strong>{detail.reason || "Not provided"}</strong></div></div>
              <p className="transfer-certificate-note">Issued on the basis of the school&apos;s transfer record. Any correction must be made by the school administration.</p>
              <footer className="transfer-certificate-footer"><div className="transfer-seal">School<br />Seal</div><div className="transfer-signature-line"><span>Authorized signature</span><small>Principal / School Administrator</small></div></footer>
              <div className="transfer-certificate-bottom">{transferBrand.schoolName} <span>•</span> {detail.admissionNo}</div>
            </div>
          </article>
        ) : <div className="transfer-detail-grid"><p><strong>Student</strong><span>{detail.studentName}</span></p><p><strong>Admission No</strong><span>{detail.admissionNo}</span></p><p><strong>Class / Section</strong><span>{detail.grade} - {detail.section}</span></p><p><strong>Action</strong><span>{detail.actionType}</span></p><p><strong>Action Date</strong><span>{detail.actionDate}</span></p><p><strong>Destination</strong><span>{detail.destinationSchool || "—"}</span></p><p><strong>Reason</strong><span>{detail.reason || "—"}</span></p></div>}
        <div className="transfer-modal-footer">{detailMode === "edit" ? <button className="btn primary" type="button" disabled={savingDetail} onClick={saveDetail}>{savingDetail ? "Saving..." : "Save changes"}</button> : detailMode === "print" ? <button className="btn primary" type="button" onClick={() => window.print()}><Printer size={15} /> Print</button> : null}<button className="btn secondary" type="button" onClick={() => setDetail(null)}>Close</button></div>
      </div></div> : null}
    </section>
  );
}

function StudentPromotionView({ page }: { page: PageSpec }) {
  const fallbackRecords = useMemo(() => buildStudentRecords([{ name: "Aarav Sharma", id: "EF2026001", grade: "Grade 6", section: "A", status: "Active" }, { name: "Ananya Patel", id: "EF2026002", grade: "Grade 6", section: "A", status: "Active" }, { name: "Rohan Mehta", id: "EF2026003", grade: "Grade 7", section: "B", status: "Active" }]), []);
  const [records, setRecords] = useState<StudentRecord[]>(fallbackRecords);
  const [filters, setFilters] = useState({ year: "2026 - 2027", fromGrade: "", section: "", toGrade: "Next Class", targetYear: "2027 - 2028" });
  const [selected, setSelected] = useState<string[]>([]);
  const [promoted, setPromoted] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [view, setView] = useState<"cards" | "table">("cards");
  const visibleRows = records.filter((row) => (!filters.fromGrade || row.grade === filters.fromGrade) && (!filters.section || row.section === filters.section) && (!filters.year || row.session === filters.year) && row.status === "Active");
  const toClassLabel = (row: StudentRecord) => {
    if (filters.toGrade === "Alumni") return "Alumni";
    if (filters.toGrade === "Same Class") return row.grade;
    return nextGrade(row.grade);
  };
  const selectedRows = visibleRows.filter((row) => selected.includes(row.id));
  const allVisibleSelected = visibleRows.length > 0 && selectedRows.length === visibleRows.length;

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setRecords(rows.length ? rows : fallbackRecords))
      .catch(() => setRecords(fallbackRecords));
    // Rehydrate the Promoted marks from the audit table — without this a page
    // refresh would silently forget every promotion that was already applied.
    fetch("/api/students/promotion")
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((rows: { admissionNo: string; toSession: string }[]) =>
        setPromoted(rows.filter((row) => row.toSession === filters.targetYear).map((row) => row.admissionNo)),
      )
      .catch(() => { /* history only mirrors the sheet; the roster still loads */ });
  }, [fallbackRecords, filters.targetYear]);

  const update = (key: keyof typeof filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  const toggleStudent = (id: string) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const toggleAll = () => setSelected(allVisibleSelected ? [] : visibleRows.filter((row) => !promoted.includes(row.id)).map((row) => row.id));
  const promoteSelected = async () => {
    if (!selected.length || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = (await api("/api/students/promotion", {
        method: "POST",
        body: JSON.stringify({
          studentIds: selected,
          fromSession: filters.year,
          toSession: filters.targetYear,
          mode: filters.toGrade,
        }),
      })) as { promoted: number; skipped: number; graduated: number };
      const chosen = selected;
      setPromoted((current) => Array.from(new Set([...current, ...chosen])));
      // Mirror the server's move on the visible rows so the sheet matches what
      // a refresh will load: class follows the promotion, Alumni drops out.
      setRecords((current) => current.map((row) => {
        if (!chosen.includes(row.id)) return row;
        const toClass = filters.toGrade === "Same Class" ? row.grade : filters.toGrade === "Alumni" ? "Alumni" : nextGrade(row.grade);
        return toClass === "Alumni" ? { ...row, status: "Alumni" } : { ...row, grade: toClass };
      }));
      setSelected([]);
      const parts = [`${result.promoted} promoted to ${filters.targetYear}`];
      if (result.graduated) parts.push(`${result.graduated} passed out (Alumni)`);
      if (result.skipped) parts.push(`${result.skipped} skipped`);
      setNotice({ kind: "ok", text: parts.join(" · ") });
      window.dispatchEvent(new Event("students-updated"));
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "Promotion could not be saved." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={staffStyles.page}>
      <StaffHead
        actions={<>
          <button className={`${staffStyles.btn} ${staffStyles.btnPrimary}`} disabled={!selected.length || busy} type="button" onClick={promoteSelected}><RefreshCw size={15} />{busy ? "Promoting…" : "Promote Selected"}</button>
          <Link className={staffStyles.heroLink} href="/students/all"><ChevronDown size={15} />All Students</Link>
        </>}
        eyebrow={page.module}
        lead={page.subtitle}
        title={page.title}
      />

      <StaffChannel
        icon={<GraduationCap size={17} />}
        tag={filters.targetYear}
        title="Session promotion policy"
      >
        {visibleRows.length
          ? `${visibleRows.length} eligible students ready for ${filters.targetYear} · Admission numbers stay permanent across promotions.`
          : "No eligible students match the selected class and section filters."}
      </StaffChannel>

      {notice ? (
        <div className={`${staffStyles.toast} ${notice.kind === "error" ? staffStyles.toastBad : ""}`}>
          <span>{notice.text}</span>
        </div>
      ) : null}

      <StaffMetrics metrics={page.metrics.map((metric, index) => ({
        label: metric.label,
        value: index === 0 ? visibleRows.length : index === 2 ? promoted.length : metric.value,
        icon: <GraduationCap size={18} />,
      }))} />

      <StaffRail active={selectedRows.length ? 2 : 1} steps={["Sessions", "Select students", "Promote"]} />

      <StaffPanel
        controls={<span className={`${staffStyles.channelTag} ${staffStyles.channelTagOn}`} style={{ marginLeft: 0 }}>{selectedRows.length} Selected</span>}
        step="01"
        subtitle="Choose the source session, the class and section to work on, and where the students should land."
        title="Promotion setup"
      >
        <div className={studentStyles.fieldGrid}>
          <label><span>Current Year</span><select value={filters.year} onChange={(event) => update("year", event.target.value)}><option>2026 - 2027</option><option>2025 - 2026</option></select></label>
          <label><span>From Class</span><select value={filters.fromGrade} onChange={(event) => update("fromGrade", event.target.value)}><option value="">All Classes</option>{Array.from(new Set(records.map((row) => row.grade))).map((grade) => <option key={grade}>{grade}</option>)}</select></label>
          <label><span>Section</span><select value={filters.section} onChange={(event) => update("section", event.target.value)}><option value="">All Sections</option>{Array.from(new Set(records.map((row) => row.section))).map((section) => <option key={section}>{section}</option>)}</select></label>
          <label><span>Promote To</span><select value={filters.toGrade} onChange={(event) => update("toGrade", event.target.value)}><option>Next Class</option><option>Same Class</option><option>Alumni</option></select></label>
        </div>
        <p className={studentStyles.fieldHint}>
          Destination session: <strong>{filters.targetYear}</strong> — the student&apos;s class follows the promotion and their
          admission number never changes.
        </p>
      </StaffPanel>

      <StaffPanel
        controls={<>
          <span className={staffStyles.channelTag} style={{ marginLeft: 0 }}>{visibleRows.length} Rows</span>
          <button className={staffStyles.btn} onClick={toggleAll} type="button">{allVisibleSelected ? "Clear all" : "Select all"}</button>
          <ViewToggle
            onChange={setView}
            options={[
              { value: "cards", label: "Cards", icon: <LayoutGrid size={13} /> },
              { value: "table", label: "Table", icon: <Rows3 size={13} /> },
            ]}
            value={view}
          />
        </>}
        step="02"
        subtitle={`Review students, select eligible records, then promote to ${filters.targetYear}.`}
        title="Promotion sheet"
      >
        {view === "cards" ? (
          <div className={studentStyles.personGrid}>
            {visibleRows.map((row) => {
              const isPromoted = promoted.includes(row.id);
              const isSelected = selected.includes(row.id);
              return (
                <PersonCard
                  code={row.id}
                  key={row.id}
                  meta={<>
                    Current: <strong>{row.grade} - {row.section}</strong><br />Moves to <strong>{toClassLabel(row)}</strong> in {filters.targetYear}
                  </>}
                  name={row.name}
                  onToggle={() => toggleStudent(row.id)}
                  photo={row.profilePhoto}
                  selected={isSelected}
                  status={{ label: isPromoted ? "Promoted" : "Eligible", tone: isPromoted ? "green" : "teal" }}
                />
              );
            })}
            {!visibleRows.length ? <Empty>No students match these filters.</Empty> : null}
          </div>
        ) : (
        <div className={studentStyles.tableScroll}>
        <div className="records-table">
          <div className="records-row promotion-row records-row-head">
            <span>#</span><span>Student</span><span>Current</span><span>Next</span><span>Eligibility</span><span>Action</span>
          </div>
          {visibleRows.map((row, index) => {
            const isPromoted = promoted.includes(row.id);
            return (
              <div className="records-row promotion-row" key={row.id}>
                <span>{index + 1}</span>
                <span className="record-student"><StudentAvatar photo={row.profilePhoto} /><span><strong>{row.name}</strong><small>{row.id}</small></span></span>
                <span>{row.grade} - {row.section}</span>
                <span><b className="class-chip">{toClassLabel(row)}</b></span>
                <span><b className={`status ${isPromoted ? "ok" : "info"}`}>{isPromoted ? "Promoted" : "Eligible"}</b></span>
                <span><input checked={selected.includes(row.id)} disabled={isPromoted} type="checkbox" aria-label={`Select ${row.name}`} onChange={() => toggleStudent(row.id)} /></span>
              </div>
            );
          })}
          {!visibleRows.length ? <Empty>No students match these filters.</Empty> : null}
        </div>
        </div>
        )}
      </StaffPanel>
    </section>
  );
}

function StudentRecordsView({ page }: { page: PageSpec }) {
  const rows = (page.panels.find((panel) => panel.kind === "table")?.rows ?? []);
  const records = buildStudentRecords(rows);
  const [totalStudents, setTotalStudents] = useState(records.length);

  useEffect(() => {
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setTotalStudents(rows.length))
      .catch(() => setTotalStudents(records.length));
  }, [records.length]);

  return (
    <section className="records-page">
      <header className="records-head">
        <div>
          <h1><Users size={30} />Student Records</h1>
          <p>View, search, and manage all student records.</p>
        </div>
        <div className="records-total"><Users size={15} />Total Students: {totalStudents}</div>
      </header>
      <StudentRecordsWorkspace records={records} />
    </section>
  );
}

function StudentRecordsWorkspace({ records, compact = false }: { records: StudentRecord[]; compact?: boolean }) {
  const [dbRecords, setDbRecords] = useState<StudentRecord[]>(records);
  const [draftFilters, setDraftFilters] = useState({ gr: "", grade: "", name: "", father: "", status: "Active", year: "This Year" });
  const [filters, setFilters] = useState(draftFilters);
  const sourceRecords = compact ? records : dbRecords;
  const filteredRows = sourceRecords.filter((row) => {
    const matchesGr = !filters.gr || row.id.toLowerCase().includes(filters.gr.toLowerCase());
    const matchesGrade = !filters.grade || row.grade === filters.grade;
    const matchesName = !filters.name || row.name.toLowerCase().includes(filters.name.toLowerCase());
    const matchesFather = !filters.father || row.father.toLowerCase().includes(filters.father.toLowerCase());
    const matchesStatus = !filters.status || row.status === filters.status;
    return matchesGr && matchesGrade && matchesName && matchesFather && matchesStatus;
  });

  const update = (key: keyof typeof draftFilters, value: string) => setDraftFilters((current) => ({ ...current, [key]: value }));
  const applySearch = () => setFilters(draftFilters);
  const reset = () => {
    const clean = { gr: "", grade: "", name: "", father: "", status: "Active", year: "This Year" };
    setDraftFilters(clean);
    setFilters(clean);
  };

  const exportRows = (format: "excel" | "pdf") => {
    const rows = filteredRows.map((row, index) => [index + 1, row.id, row.name, row.grade, row.section, row.father, row.status]);
    const headers = ["#", "G.R No.", "Student Name", "Class", "Section", "Father's Name", "Status"];
    const table = `<table><thead><tr>${headers.map((item) => `<th>${escapeHtml(item)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    if (format === "excel") {
      downloadFile("student-records.xls", "application/vnd.ms-excel", table);
      return;
    }
    const popup = window.open("", "_blank");
    popup?.document.write(`<title>Student Records</title><style>body{font-family:Arial,sans-serif;padding:24px}table{border-collapse:collapse;width:100%}th{background:#0f766e;color:white}td,th{border:1px solid #ddd;padding:8px;text-align:left}</style><h1>Student Records</h1>${table}`);
    popup?.document.close();
    popup?.print();
  };

  useEffect(() => {
    if (compact) return;
    fetch("/api/students")
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((rows: StudentRecord[]) => setDbRecords(rows))
      .catch(() => setDbRecords(records));
  }, [compact, records]);

  return (
    <div className={compact ? "records-workspace compact" : "records-workspace"}>
      <section className="advanced-search">
        <div className="advanced-search-head">
          <h2><Search size={23} />Advanced Search</h2>
          <button className="filter-pill" type="button"><Filter size={15} />Toggle Filters</button>
        </div>

        <div className="records-filter-grid">
          <label>
            <span>G.R Number</span>
            <div><Hash size={15} /><input value={draftFilters.gr} onChange={(event) => update("gr", event.target.value)} placeholder="Enter GR No." /></div>
          </label>
          <label>
            <span>Class</span>
            <select value={draftFilters.grade} onChange={(event) => update("grade", event.target.value)}>
              <option value="">All Classes</option>
              {Array.from(new Set(sourceRecords.map((row) => row.grade))).map((grade) => <option key={grade}>{grade}</option>)}
            </select>
          </label>
          <label>
            <span>Student Name</span>
            <div><User size={15} /><input value={draftFilters.name} onChange={(event) => update("name", event.target.value)} placeholder="Search name..." /></div>
          </label>
          <label>
            <span>Father&apos;s Name</span>
            <div><Users size={15} /><input value={draftFilters.father} onChange={(event) => update("father", event.target.value)} placeholder="Search father..." /></div>
          </label>
        </div>

        <div className="records-filter-actions">
          {["Active", "Passed Out", "Left", "This Year"].map((item) => (
            <button
              className={(draftFilters.status === item || draftFilters.year === item) ? "active" : ""}
              key={item}
              type="button"
              onClick={() => item === "This Year" ? update("year", item) : update("status", item)}
            >
              <CheckCircle2 size={14} />{item}
            </button>
          ))}
          <span />
          <button className="btn secondary" type="button" onClick={reset}>Reset</button>
          <button className="btn primary" type="button" onClick={applySearch}><Search size={15} />Search Records</button>
          <button className="btn primary export" type="button" onClick={() => exportRows("excel")}><Download size={15} />Excel</button>
          <button className="btn primary export" type="button" onClick={() => exportRows("pdf")}><Download size={15} />PDF</button>
        </div>
      </section>

      <section className="records-table-card">
        <div className="records-table">
          <div className="records-row records-row-head">
            <span>#</span>
            <span>G.R No.</span>
            <span>Student Details</span>
            <span>Class Info</span>
            <span>Father&apos;s Name</span>
            <span>Actions</span>
          </div>
          {filteredRows.map((row, index) => (
            <div className="records-row" key={row.id}>
              <span>{index + 1}</span>
              <span><b className="gr-chip">GR-{row.id.replace(/\D/g, "").slice(-5)}</b></span>
              <span className="record-student">
                <StudentAvatar photo={row.profilePhoto} />
                <span><strong>{row.name}</strong><small>ID: {row.id.replace(/\D/g, "")}</small></span>
              </span>
              <span><b className="class-chip">{row.grade.replace("Grade ", "")}</b></span>
              <span>{row.father}</span>
              <span className="record-actions">
                <button aria-label={`View ${row.name}`}><Eye size={15} /></button>
                <Link aria-label={`Edit ${row.name}`} href={`/admissions/new?edit=${encodeURIComponent(row.id)}`}><Pencil size={15} /></Link>
                <Link aria-label={`Print ID card for ${row.name}`} href={`/students/${encodeURIComponent(row.id)}/id-card`}><Printer size={15} /></Link>
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function StudentAvatar({ photo }: { photo?: string }) {
  const [failed, setFailed] = useState(false);
  const src = normalizePhotoSrc(photo);

  return (
    <span className="student-avatar">
      {src && !failed ? <Image alt="" className="avatar-photo" height={36} onError={() => setFailed(true)} src={src} unoptimized width={36} /> : <GraduationCap size={18} />}
    </span>
  );
}

function normalizePhotoSrc(photo?: string) {
  const src = photo?.trim();
  if (!src) return "";
  if (src.startsWith("data:image/") || src.startsWith("http") || src.startsWith("/")) return src;
  return `/${src}`;
}

type MenuSearchEntry = { item: MenuItem; parents: string[] };
const menuSearchEntries = (function collect(items: MenuItem[], parents: string[] = []): MenuSearchEntry[] {
  return items.flatMap((item) =>
    item.children?.length
      ? collect(item.children, [...parents, item.label])
      : [{ item, parents }],
  );
})(menuItems);

function SidebarNav({ onNavigate, search, granted, rail }: { onNavigate: () => void; search: string; granted?: string[] | null; rail?: boolean }) {
  const pathname = usePathname() || "";
  const [opened, setOpened] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [badges, setBadges] = useState<Record<string, number>>({});
  const [badgeTitles, setBadgeTitles] = useState<Record<string, string>>({});
  const searchTerm = search.trim().toLocaleLowerCase();
  // Only the sections this account may open are listed.
  const visibleItems = useMemo(() => filterMenuByAccess(menuItems, granted ?? null), [granted]);
  const visibleLinks = useMemo(() => {
    const hrefs = new Set<string>();
    const collect = (items: MenuItem[]) => items.forEach(item => { hrefs.add(item.href); if (item.children) collect(item.children); });
    collect(visibleItems);
    return hrefs;
  }, [visibleItems]);
  const searchResults = searchTerm
    ? menuSearchEntries
        .filter(({ item, parents }) => {
          if (!visibleLinks.has(item.href)) return false;
          return `${item.label} ${parents.join(" ")}`.toLocaleLowerCase().includes(searchTerm);
        })
        .sort((a, b) => {
          const rank = ({ item, parents }: MenuSearchEntry) => {
            const label = item.label.toLocaleLowerCase();
            return label === searchTerm ? 0 : label.startsWith(searchTerm) ? 1 : label.includes(searchTerm) ? 2 : parents.some((parent) => parent.toLocaleLowerCase().includes(searchTerm)) ? 3 : 4;
          };
          return rank(a) - rank(b);
        })
    : [];

  useLayoutEffect(() => {
    const nav = document.getElementById("primary-sidebar-nav");
    const saved = window.sessionStorage.getItem("edufusion-sidebar-scroll-top");
    if (nav && saved && !search.trim()) nav.scrollTop = Number(saved) || 0;
  }, [pathname, search]);

  useEffect(() => {
    if (!searchTerm) return;
    const nav = document.getElementById("primary-sidebar-nav");
    if (nav) nav.scrollTop = 0;
  }, [searchTerm]);

  const preserveScrollAndNavigate = () => {
    const nav = document.getElementById("primary-sidebar-nav");
    if (nav) window.sessionStorage.setItem("edufusion-sidebar-scroll-top", String(nav.scrollTop));
    onNavigate();
  };

  // Live menu badges (PRD: counts must never be hard-coded). Refreshed when
  // the Admission Requests or Admission Inquiries screens signal a change.
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const [requestsResponse, inquiriesResponse, accountRequestsResponse, staffBirthdaysResponse, tasksResponse] = await Promise.all([
          fetch("/api/admission-requests?summary=1"),
          fetch("/api/admission-inquiries?summary=1"),
          // Pending only. An approved or rejected request is settled work and
          // must never keep the badge lit.
          fetch("/api/parent-account-requests?summary=1"),
          fetch("/api/staff-birthdays?summary=1"),
          fetch("/api/tasks?summary=1"),
        ]);
        if (!active) return;
        const next: Record<string, number> = {};
        if (requestsResponse.ok) {
          const data = (await requestsResponse.json()) as { pendingCount?: number };
          next["/admissions/requests"] = Number(data.pendingCount ?? 0);
        }
        if (inquiriesResponse.ok) {
          const data = (await inquiriesResponse.json()) as { overdueCount?: number; openCount?: number };
          // Overdue follow-ups need action first; fall back to open work so the
          // badge is never blank while something is outstanding.
          next["/admissions/inquiries"] = Number(data.overdueCount ?? 0) || Number(data.openCount ?? 0);
        }
        if (accountRequestsResponse.ok) {
          const data = (await accountRequestsResponse.json()) as { pendingCount?: number };
          next["/parent-accounts/account-requests"] = Number(data.pendingCount ?? 0);
        }
        const titles: Record<string, string> = {};
        if (staffBirthdaysResponse.ok) {
          const data = (await staffBirthdaysResponse.json()) as { todayCount?: number; windowLabel?: string };
          next["/staff-management/staff-birthdays"] = Number(data.todayCount ?? 0);
          titles["/staff-management/staff-birthdays"] = data.windowLabel || "Configured birthday window";
        }
        if (tasksResponse.ok) {
          const data = (await tasksResponse.json()) as { incompleteCount?: number; overdueCount?: number };
          next["/task-management"] = Number(data.incompleteCount ?? 0);
          titles["/task-management"] = `${Number(data.overdueCount ?? 0)} overdue task(s)`;
        }
        if (active) { setBadges(next); setBadgeTitles(titles); }
      } catch { /* keep the last known badge on network failure */ }
    };
    refresh();
    window.addEventListener("admission-requests-updated", refresh);
    window.addEventListener("admission-inquiries-updated", refresh);
    window.addEventListener("account-requests-updated", refresh);
    window.addEventListener("staff-birthdays-updated", refresh);
    window.addEventListener("tasks-updated", refresh);
    return () => {
      active = false;
      window.removeEventListener("admission-requests-updated", refresh);
      window.removeEventListener("admission-inquiries-updated", refresh);
      window.removeEventListener("account-requests-updated", refresh);
      window.removeEventListener("staff-birthdays-updated", refresh);
      window.removeEventListener("tasks-updated", refresh);
    };
  }, []);

  // Parents of the active route stay expanded unless the user collapsed them.
  const open = [...new Set([...menuAncestors(pathname), ...opened])].filter((href) => !collapsed.includes(href));

  const toggle = (href: string) => {
    setCollapsed((current) => current.filter((item) => item !== href));
    setOpened((current) =>
      open.includes(href) ? current.filter((item) => item !== href) : [...current, href],
    );
  };

  return (
    <>
      {searchTerm ? (
        searchResults.length ? (
          <div className="nav-search-results" aria-live="polite">
            <p className="nav-search-count">{searchResults.length} menu result{searchResults.length === 1 ? "" : "s"}</p>
            {searchResults.map(({ item, parents }) => {
              const Icon = item.icon ?? BookOpen;
              return (
                <Link
                  className={`nav-search-result ${pathname === item.href ? "active" : ""}`}
                  href={item.href}
                  key={item.href}
                  onClick={preserveScrollAndNavigate}
                  scroll={false}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span><strong>{item.label}</strong><small>{parents.join(" › ") || "Main menu"}</small></span>
                </Link>
              );
            })}
          </div>
        ) : <p className="nav-search-empty">No matching menu. Try another name.</p>
      ) : visibleItems.map((item) => (
        <NavTreeNode
          badges={badges}
          badgeTitles={badgeTitles}
          item={item}
          key={item.href}
          onNavigate={preserveScrollAndNavigate}
          onToggle={toggle}
          open={open}
          pathname={pathname}
          rail={rail}
        />
      ))}
    </>
  );
}

function NavTreeNode({
  item,
  open,
  onToggle,
  onNavigate,
  pathname,
  badges,
  badgeTitles,
  rail,
}: {
  item: MenuItem;
  depth?: number;
  open: string[];
  onToggle: (href: string) => void;
  onNavigate: () => void;
  pathname: string;
  badges: Record<string, number>;
  badgeTitles: Record<string, string>;
  rail?: boolean;
}) {
  const Icon = item.icon ?? BookOpen;
  const children = item.children ?? [];
  const badge = badges[item.href];
  const router = useRouter();

  if (!children.length) {
    return (
      <Link
        aria-label={rail ? item.label : undefined}
        className={`nav-item ${pathname === item.href ? "active" : ""}`}
        href={item.href}
        onClick={onNavigate}
        onMouseDown={(e) => e.preventDefault()}
        scroll={false}
        title={badgeTitles[item.href] ?? (rail ? item.label : undefined)}
      >
        <Icon size={16} />
        <span className="nav-label">{item.label}</span>
        {badge ? <em className="nav-badge" title={badgeTitles[item.href]}>{badge}</em> : null}
      </Link>
    );
  }

  // A parent highlights while any of its descendants is the current route.
  const expanded = open.includes(item.href);
  return (
    <div className={`nav-group ${expanded ? "open" : ""}`}>
      <button
        aria-expanded={rail ? undefined : expanded}
        aria-label={rail ? item.label : undefined}
        className={`nav-item ${menuContainsPath(pathname, item) ? "branch-active" : ""}`}
        /* In the rail the children are hidden, so the icon opens that
           section's own page instead of an invisible tree. */
        onClick={() => {
          if (rail) {
            router.push(item.href);
            onNavigate();
            return;
          }
          onToggle(item.href);
        }}
        title={rail ? item.label : undefined}
        type="button"
      >
        <Icon size={16} />
        <span className="nav-label">{item.label}</span>
        {badge ? <em className="nav-badge" title={badgeTitles[item.href]}>{badge}</em> : null}
        <ChevronDown className="nav-caret" size={14} />
      </button>
      {expanded ? (
        <div className="nav-children">
          {children.map((child) => (
            <NavTreeNode
              badges={badges}
              badgeTitles={badgeTitles}
              item={child}
              key={child.href}
              onNavigate={onNavigate}
              onToggle={onToggle}
              open={open}
              pathname={pathname}
              rail={rail}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`logo ${compact ? "compact" : ""}`} aria-hidden="true">
      <BookOpen size={compact ? 18 : 30} />
    </div>
  );
}

function Topbar({ query, setQuery, onMenu, onToggleRail, user }: { query: string; setQuery: (query: string) => void; onMenu: () => void; onToggleRail?: () => void; user?: SessionUserLike }) {
  const router = useRouter();
  const pathname = usePathname();
  const { campus, campuses, loading, select } = useCampus();
  // The bell shows this signed-in user's unread inbox count — never a global
  // broadcast total. Refreshed on the notifications-updated event so marking
  // events read on the Notifications page turns the badge off immediately.
  const [bellUnread, setBellUnread] = useState(0);
  // The avatar opens the account menu: who is signed in, and the way out.
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!accountOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(event.target as Node)) setAccountOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAccountOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [accountOpen]);
  const signOut = async () => {
    setAccountOpen(false);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch { /* the cookie is cleared by the server; the redirect still stands */ }
    router.push("/login");
    router.refresh();
  };
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const res = await fetch("/api/notifications?mode=count", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { unreadCount?: number };
        if (active) setBellUnread(Number(data.unreadCount ?? 0));
      } catch { /* keep the last known count on network failure */ }
    };
    refresh();
    window.addEventListener("notifications-updated", refresh);
    return () => { active = false; window.removeEventListener("notifications-updated", refresh); };
  }, []);

  // Breadcrumb trail: the menu labels that lead to the open page.
  const trail = useMemo(() => {
    const found = menuTrailForPath(pathname);
    if (found.length) return found;
    // Not every route sits in the menu tree — fall back to the page title.
    const page = pageForPath(pathname);
    return page.title && page.title !== "Page Not Found" ? [page.title] : [];
  }, [pathname]);

  return (
    <header className="topbar">
      <button className="icon-btn mobile-only" aria-label="Open navigation" onClick={onMenu}><Menu size={19} /></button>
      <button className="icon-btn rail-toggle desktop-only" aria-label="Toggle navigation" onClick={onToggleRail} type="button"><Menu size={19} /></button>
      <nav className="crumbs" aria-label="Breadcrumb">
        <span className="crumbRoot">EduFusion</span>
        {trail.map((label, index) => (
          <span className="crumbItem" key={`${label}-${index}`}>
            <ChevronRight size={13} aria-hidden="true" />
            {label}
          </span>
        ))}
      </nav>
      <label className="search-field">
        <Search size={16} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search students, classes, fees, etc... (Ctrl+K)" />
      </label>
      <div className="topbar-select desktop-only">
        <select aria-label="Campus" disabled={loading} value={campus} onChange={(event) => select(event.target.value)}>
          <option value="">All Campuses</option>
          {campus && !campuses.includes(campus) && <option value={campus}>{campus}</option>}
          {campuses.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </div>
      <Link
        className="icon-btn bell-link"
        href="/notifications"
        aria-label={bellUnread > 0 ? `Notifications — ${bellUnread} unread` : "Notifications"}
      >
        <Bell size={18} />
        {bellUnread > 0 ? <em className="nav-badge bell-badge">{bellUnread > 99 ? "99+" : bellUnread}</em> : null}
      </Link>
      <div className="top-user" ref={accountRef}>
        <button
          aria-expanded={accountOpen}
          aria-haspopup="menu"
          aria-label={`Account menu — ${user?.name ?? "signed in user"}`}
          className="top-user-button"
          onClick={() => setAccountOpen((value) => !value)}
          type="button"
        >
          <span className="avatar">{userInitials(user?.name)}</span>
          <span className="desktop-only top-user-id">
            <strong>{user?.name ?? "Admin User"}</strong>
            <span>{roleLabel(user?.role)}</span>
          </span>
          <ChevronDown className="desktop-only" size={14} aria-hidden="true" />
        </button>
        {accountOpen ? (
          <div className="user-menu" role="menu">
            <div className="user-menu-head">
              <span className="avatar user-menu-avatar">{userInitials(user?.name)}</span>
              <div className="user-menu-id">
                <strong>{user?.name ?? "Admin User"}</strong>
                <span>{user?.email ?? ""}</span>
              </div>
            </div>
            <div className="user-menu-tags">
              <span className="user-menu-role">{roleLabel(user?.role)}</span>
              {campus ? <span className="user-menu-campus">{campus}</span> : null}
            </div>
            <button className="user-menu-item" onClick={() => void signOut()} role="menuitem" type="button">
              <LogOut size={14} aria-hidden="true" /> Log out
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}

function PanelView({ panel }: { panel: Panel }) {
  return (
    <article className={`panel ${panel.kind}`}>
      <div className="panel-head">
        <h2>{panel.title}</h2>
        <button className="ghost-btn"><Filter size={14} />View All</button>
      </div>
      {panel.title === "Students List" ? <StudentRecordsWorkspace records={buildStudentRecords(panel.rows ?? [])} compact /> : null}
      {panel.kind === "table" && panel.title !== "Students List" ? <DataTable rows={panel.rows ?? []} /> : null}
      {panel.kind === "cards" ? <CardGrid items={panel.items ?? []} /> : null}
      {panel.kind === "line" ? <LinePanel /> : null}
      {panel.kind === "bars" ? <BarsPanel items={panel.items ?? []} /> : null}
      {panel.kind === "timeline" ? <Timeline items={panel.items ?? []} /> : null}
      {panel.kind === "form" ? <FormPanel /> : null}
      {panel.kind === "schedule" ? <SchedulePanel /> : null}
    </article>
  );
}

function DataTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="empty">No matching records found.</div>;
  const columns = Object.keys(rows[0]);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th><input type="checkbox" aria-label="Select all rows" /></th>
            {columns.map((column) => <th key={column}>{label(column)}</th>)}
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`${Object.values(row).join("-")}-${index}`}>
              <td><input type="checkbox" aria-label={`Select row ${index + 1}`} /></td>
              {columns.map((column) => (
                <td key={column}>
                  {column.toLowerCase().includes("status") || column.toLowerCase().includes("grade") ? <span className={`status ${statusClass(row[column])}`}>{row[column]}</span> : row[column]}
                </td>
              ))}
              <td><button className="icon-btn" aria-label="More row actions"><MoreHorizontal size={16} /></button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CardGrid({ items }: { items: string[] }) {
  return (
    <div className="card-grid">
      {items.map((item, index) => {
        const href = getCardHref(item);
        const content = (
          <>
            <span className={`mini-icon ${tones[index % 6]}`}><BookOpen size={17} /></span>
            <strong>{item}</strong>
            <small>{item.includes("-") ? "Track details" : "Open workspace"}</small>
          </>
        );
        return href ? (
          <Link className="action-card" href={href} key={item}>{content}</Link>
        ) : (
          <button className="action-card" key={item} type="button">{content}</button>
        );
      })}
    </div>
  );
}

function LinePanel() {
  return (
    <div className="chart" aria-label="Monthly trend chart">
      <ResponsiveContainer width="100%" height={230}>
        <AreaChart data={chartData}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} />
          <YAxis tickLine={false} axisLine={false} />
          <Tooltip />
          <Area type="monotone" dataKey="students" stroke="#06a6a9" fill="#ccfbf1" strokeWidth={3} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function BarsPanel({ items }: { items: string[] }) {
  const data = items.map((item) => {
    const match = item.match(/(.+)\s(\d+)$/);
    return { name: match?.[1] ?? item, value: Number(match?.[2] ?? 0) };
  });
  return (
    <div>
      <ResponsiveContainer width="100%" height={210}>
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} />
          <YAxis tickLine={false} axisLine={false} />
          <Tooltip />
          <Bar dataKey="value" fill="#0f766e" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <div className="bar-list">
        {data.map((row) => (
          <div key={row.name}>
            <span>{row.name}</span>
            <progress value={row.value} max={Math.max(...data.map((item) => item.value), 100)} />
            <strong>{row.value}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

function Timeline({ items }: { items: string[] }) {
  return (
    <ol className="timeline-list">
      {items.map((item) => (
        <li key={item}>
          <span />
          <p>{item}</p>
        </li>
      ))}
    </ol>
  );
}

function FormPanel() {
  const searchParams = useSearchParams();
  const editAdmissionNo = searchParams.get("edit") ?? "";
  const [step, setStep] = useState<"student" | "guardian">("student");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [submitState, setSubmitState] = useState<{ status: "idle" | "saving" | "saved" | "error"; message: string }>({ status: "idle", message: "" });

  const values = { ...admissionDefaults, ...draft };
  const updateDraft = (event: ChangeEvent<HTMLFormElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) || !target.name) return;
    const value = target instanceof HTMLInputElement && target.type === "file" ? target.files?.[0]?.name ?? "" : target.value;
    setDraft((current) => ({ ...current, [target.name]: value }));
  };
  const submitAdmission = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitState({ status: "saving", message: "Saving admission..." });
    const response = await fetch("/api/admissions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const result = await response.json();
    setSubmitState(response.ok ? { status: "saved", message: `${editAdmissionNo ? "Admission updated" : "Admission saved"}: ${result.admissionNo}` } : { status: "error", message: result.error ?? "Admission could not be saved." });
  };

  useEffect(() => {
    if (!editAdmissionNo) return;
    fetch(`/api/admissions?admissionNo=${encodeURIComponent(editAdmissionNo)}`)
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data: Record<string, string>) => {
        setDraft(data);
        setSubmitState({ status: "idle", message: "" });
      })
      .catch(() => setSubmitState({ status: "error", message: "Could not load this admission for editing." }));
  }, [editAdmissionNo]);

  return (
    <form className="student-form" id="admission-form" onChange={updateDraft} onSubmit={submitAdmission}>
      <div className="admission-switch" role="tablist" aria-label="Admission form sections">
        <button className={step === "student" ? "active" : ""} type="button" onClick={() => setStep("student")}><User size={16} />Student Information</button>
        <button className={step === "guardian" ? "active" : ""} type="button" onClick={() => setStep("guardian")}><Users size={17} />Guardian Details</button>
      </div>

      {submitState.message ? <div className={`form-message ${submitState.status}`}>{submitState.message}</div> : null}
      {step === "student" ? <StudentDetailsStep key={`student-${values.admissionNo}`} values={values} onPhotoCaptured={(photo) => setDraft((current) => ({ ...current, profilePhoto: photo }))} onNext={() => setStep("guardian")} /> : <GuardianDetailsStep key={`guardian-${values.admissionNo}`} saving={submitState.status === "saving"} values={values} onPrevious={() => setStep("student")} />}
    </form>
  );
}

function StudentDetailsStep({ values, onPhotoCaptured, onNext }: { values: typeof admissionDefaults; onPhotoCaptured: (name: string) => void; onNext: () => void }) {
  const [photoPreview, setPhotoPreview] = useState("");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewPhoto = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      setPhotoPreview("");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const image = String(reader.result ?? "");
      setPhotoPreview(image);
      onPhotoCaptured(image);
    };
    reader.readAsDataURL(file);
  };
  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOpen(false);
  };
  const openCamera = async () => {
    setCameraError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 0);
    } catch {
      setCameraError("Camera could not open. Check browser camera permission or connected webcam.");
    }
  };
  const capturePhoto = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL("image/png");
    setPhotoPreview(image);
    onPhotoCaptured(image);
    stopCamera();
  };

  useEffect(() => () => stopCamera(), []);

  return (
    <div className="student-step">
      <aside className="student-photo">
        <h3>Profile Photo</h3>
        <div className="student-photo-box">
          {photoPreview ? <span aria-label="Selected student profile" className="photo-preview" style={{ backgroundImage: `url(${photoPreview})` }} /> : <User size={78} />}
        </div>
        {values.profilePhoto ? <small>{values.profilePhoto}</small> : null}
        <input className="sr-only" id="profile-photo-upload" name="profilePhoto" accept="image/*" type="file" onChange={previewPhoto} />
        <label htmlFor="profile-photo-upload"><Upload size={15} />Upload</label>
        <button className="muted" type="button" onClick={openCamera}><Camera size={15} />Take Photo</button>
        {cameraError ? <small className="camera-error">{cameraError}</small> : null}
        {cameraOpen ? (
          <div className="camera-panel">
            <video ref={videoRef} autoPlay playsInline />
            <div>
              <button type="button" onClick={capturePhoto}>Capture</button>
              <button className="muted" type="button" onClick={stopCamera}>Cancel</button>
            </div>
          </div>
        ) : null}
      </aside>

      <div className="student-form-main">
        <section className="student-form-section">
          <h3>Basic Details</h3>
          <div className="student-field-grid">
            <label><span>First Name<b>*</b></span><input name="firstName" required defaultValue={values.firstName} /></label>
            <label><span>Last Name<b>*</b></span><input name="lastName" required defaultValue={values.lastName} /></label>
            <label><span>Date of Birth<b>*</b></span><input name="dateOfBirth" required type="date" defaultValue={values.dateOfBirth} /></label>
            <label><span>Gender</span><select name="gender" defaultValue={values.gender}><option>Male</option><option>Female</option><option>Other</option></select></label>
            <label><span>Blood Group</span><select name="bloodGroup" defaultValue={values.bloodGroup}>{["O+", "O-", "A+", "A-", "B+", "B-", "AB+", "AB-"].map((group) => <option key={group}>{group}</option>)}</select></label>
          </div>

          <button className="details-toggle" type="button"><ChevronDown size={16} />Show Additional Details</button>

          <div className="student-more-grid">
            <label><span>GR Number</span><input name="grNumber" defaultValue={values.grNumber} placeholder="Auto-generated" /></label>
            <label><span>Nationality<b>*</b></span><input name="nationality" required defaultValue={values.nationality} /></label>
            <label><span>Place of Birth</span><input name="placeOfBirth" defaultValue={values.placeOfBirth} /></label>
            <label><span>Religion</span><input name="religion" defaultValue={values.religion} /></label>
            <label><span>Marital Status</span><select name="maritalStatus" defaultValue={values.maritalStatus}><option>Single</option><option>Married</option></select></label>
            <label><span>Status</span><select name="status" defaultValue={values.status}><option>Active</option><option>Inactive</option><option>Transferred</option></select></label>
            <label><span>Medium</span><select name="medium" defaultValue={values.medium}><option>English</option><option>Urdu</option></select></label>
            <label><span>Shift</span><select name="shift" defaultValue={values.shift}><option>First</option><option>Second</option></select></label>
            <label><span>Start Date</span><input name="startDate" type="date" defaultValue={values.startDate} /></label>
          </div>
        </section>

        <section className="student-form-section">
          <h3>Academic Info</h3>
          <div className="student-field-grid">
            <label><span>Class<b>*</b></span><select name="className" required defaultValue={values.className}><option value="">Select Class</option>{["Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5", "Grade 6", "Grade 7", "Grade 8", "Grade 9", "Grade 10", "Grade 11", "Grade 12"].map((grade) => <option key={grade}>{grade}</option>)}</select></label>
            <label><span>Section<b>*</b></span><select name="section" required defaultValue={values.section}>{["A", "B", "C", "D"].map((section) => <option key={section}>{section}</option>)}</select></label>
            <label><span>Admission Date<b>*</b></span><input name="admissionDate" required type="date" defaultValue={values.admissionDate} /></label>
            <label><span>Admission Type</span><select name="admissionType" defaultValue={values.admissionType}><option>Regular</option><option>Transfer</option><option>Scholarship</option></select></label>
            <label><span>Previous School</span><input name="previousSchool" defaultValue={values.previousSchool} placeholder="Previous school name" /></label>
            <label><span>Roll Number</span><input name="rollNumber" defaultValue={values.rollNumber} placeholder="Auto-generated" /></label>
          </div>
        </section>

        <section className="student-form-section">
          <h3>Address & Documents</h3>
          <div className="student-field-grid">
            <label className="wide-field"><span>Address<b>*</b></span><input name="address" required defaultValue={values.address} placeholder="House no, street, city" /></label>
            <label><span>Birth Certificate</span><input name="birthCertificate" type="file" /></label>
            <label><span>Previous Result</span><input name="previousResult" type="file" /></label>
          </div>
        </section>

        <div className="student-form-actions">
          <Link className="btn secondary" href="/students">Cancel</Link>
          <button className="btn primary" type="button" onClick={onNext}>Next: Guardian Details</button>
        </div>
      </div>
    </div>
  );
}

function GuardianDetailsStep({ values, saving, onPrevious }: { values: typeof admissionDefaults; saving: boolean; onPrevious: () => void }) {
  return (
    <div className="guardian-step">
      <section className="student-form-section">
        <h3>Father&apos;s Information</h3>
        <div className="student-field-grid">
          <label><span>Father&apos;s First Name<b>*</b></span><input name="fatherFirstName" required defaultValue={values.fatherFirstName} /></label>
          <label><span>Father&apos;s Middle Name</span><input name="fatherMiddleName" defaultValue={values.fatherMiddleName} /></label>
          <label><span>Father&apos;s Last Name<b>*</b></span><input name="fatherLastName" required defaultValue={values.fatherLastName} /></label>
          <label><span>CNIC Number</span><input name="cnicNumber" defaultValue={values.cnicNumber} placeholder="42101-..." /></label>
          <label><span>Mobile Number</span><input name="mobileNumber" defaultValue={values.mobileNumber} placeholder="0300-..." /></label>
          <label><span>Email</span><input name="parentEmail" type="email" defaultValue={values.parentEmail} placeholder="parent@example.com" /></label>
        </div>
      </section>

      <section className="student-form-section">
        <h3>Mother&apos;s Information</h3>
        <div className="student-field-grid">
          <label><span>Mother&apos;s First Name</span><input name="motherFirstName" defaultValue={values.motherFirstName} /></label>
          <label><span>Mother&apos;s Mobile Number</span><input name="motherMobileNumber" defaultValue={values.motherMobileNumber} placeholder="0300-..." /></label>
          <label><span>Occupation</span><input name="motherOccupation" defaultValue={values.motherOccupation} placeholder="Occupation" /></label>
        </div>
      </section>

      <section className="student-form-section">
        <h3>Contact Details</h3>
        <div className="student-field-grid">
          <label className="full-field"><span>Residential Address<b>*</b></span><textarea name="residentialAddress" required defaultValue={values.residentialAddress} placeholder="Complete residential address" rows={4} /></label>
          <label><span>Emergency Contact</span><input name="emergencyContact" defaultValue={values.emergencyContact} placeholder="+92 321 7654321" /></label>
          <label><span>Relationship</span><select name="relationship" defaultValue={values.relationship}><option>Father</option><option>Mother</option><option>Guardian</option></select></label>
        </div>
      </section>

      <div className="student-form-actions split">
        <button className="btn secondary" type="button" onClick={onPrevious}>Previous</button>
        <button className="btn primary" disabled={saving} type="submit">{saving ? "Saving..." : "Submit Admission"}</button>
      </div>
    </div>
  );
}

function SchedulePanel() {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  const slots = ["8:00", "9:00", "10:00", "11:00", "12:00", "1:00", "2:00"];
  const subjects = ["Mathematics", "Science", "English", "Social Studies", "Arts", "Physical Ed"];
  return (
    <div className="schedule-grid">
      <div className="schedule-cell head">Time</div>
      {days.map((day) => <div className="schedule-cell head" key={day}>{day}</div>)}
      {slots.flatMap((slot, row) => [
        <div className="schedule-cell time" key={slot}>{slot}</div>,
        ...days.map((day, col) => <div className="schedule-cell lesson" key={`${slot}-${day}`}>{subjects[(row + col) % subjects.length]}<small>Room {101 + col}</small></div>),
      ])}
    </div>
  );
}

function filterPage(page: PageSpec, query: string): PageSpec {
  const clean = query.trim().toLowerCase();
  if (!clean) return page;
  return {
    ...page,
    panels: page.panels.map((panel) => {
      if (!panel.rows) return panel;
      return {
        ...panel,
        rows: panel.rows.filter((row) => Object.values(row).some((value) => value.toLowerCase().includes(clean))),
      };
    }),
  };
}

function getActionHref(page: PageSpec) {
  if (page.path.startsWith("/students") && page.action === "+ Add Student") return "/admissions/new";
  if (page.path === "/dashboard" && page.action === "Refresh") return "";
  return "";
}

function getCardHref(item: string) {
  const routes: Record<string, string> = {
    "All Students": "/students/all",
    "New Admission": "/admissions/new",
    "Student Promotion": "/students/promotion",
    "Transfer / TC": "/students/transfer-tc",
    "Student Profiles": "/students/aarav-sharma",
    "ID Cards": "/students/id-cards",
    "Fee Collection": "/finance",
    LMS: "/lms",
    Reports: "/reports",
    Admissions: "/admissions/new",
    "Classes & Sections": "/academics",
    Examinations: "/lms/gradebook",
  };
  return routes[item] ?? "";
}

/**
 * Class ladder / nextGrade moved to @/lib/students so the promotion API and
 * this screen always agree on what "Next Class" means.
 */

function downloadFile(filename: string, type: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function escapeHtml(value: unknown) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function buildStudentRecords(rows: Row[]): StudentRecord[] {
  const fathers = ["Moti Lal", "Abdul Sattar", "Farhan", "Kanjee", "Nazeer Ahmed", "Saleem Khan"];
  return [
    ...rows.map((row, index): StudentRecord => ({
      name: row.name ?? "",
      id: row.id ?? "",
      grade: row.grade ?? "",
      section: row.section ?? "",
      status: row.status ?? "",
      father: fathers[index] ?? "Guardian",
      profilePhoto: row.profilePhoto,
    })),
    { name: "Bisham Kumar", id: "GR-29711", grade: "Grade 3", section: "A", status: "Passed Out", father: "Moti Lal" },
    { name: "Ali Asgher", id: "GR-20101", grade: "Grade 10", section: "B", status: "Left", father: "Nazeer Ahmed" },
  ];
}

function label(value: string) {
  return value.replace(/([A-Z])/g, " $1").replace(/^./, (char) => char.toUpperCase());
}

function statusClass(value: string) {
  const clean = value.toLowerCase();
  if (clean.includes("active") || clean.includes("paid") || clean.includes("present") || clean === "a") return "ok";
  if (clean.includes("pending") || clean.includes("low") || clean.includes("draft")) return "warn";
  if (clean.includes("overdue") || clean.includes("absent") || clean.includes("leave")) return "bad";
  return "info";
}

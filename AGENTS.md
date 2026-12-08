<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# School Management Complete Workflow - Key Information

## Document Overview
This is a comprehensive Roman Urdu functional specification for a school management system covering 58 modules from admissions to graduation. The document details what staff should enter on each screen, the sequence of operations, and how the system updates related records.

## System Foundation (Modules 01-02)
- **Setup Order**: School/campuses → Academic session/terms → User roles → Departments/staff → Classes/sections → Subjects/teachers → Fee heads/structure → Timetable/calendar → Admission opening → Communication/payment setup
- **Roles**: Super Admin, School Admin/Principal, Admission Officer, Accountant, HR, Teacher, Transport Manager, Parent, Student
- **Permissions**: View, Create, Edit, Approve, Publish, Export, Reverse, Delete - separate switches for each
- **Dashboard**: Role-specific dashboards with cards for active students, staff, pending admissions, attendance, fee billed/collected, outstanding dues, expenses, pending tasks/leave

## Core Modules

### Admissions (Module 03)
- **Admit Student**: 7-step wizard (Student Details → Parents/Guardian → Academic Details → Documents → Fee/Services → Review → Approval/Activation)
- **Status Flow**: Draft → Submitted → Under Review → Pending Documents/Changes Requested → Approved Awaiting Payment or Active
- **Bulk Admission**: CSV/XLSX import with validation and error handling
- **Admission Inquiries**: Track from New → Contacted → Visit Scheduled → Assessment → Application Started → Converted

### Student Management (Module 04)
- **Student Information**: Profile tabs for Personal, Family, Enrollment History, Documents, Fees, Attendance, Results, Homework/LMS, Behavior, Transport, Activity Log
- **Student Promotion**: Source/destination session/class selection with eligibility checks
- **Student Transfer**: Internal (section/campus) and external leaving workflows
- **Student Birthdays**: Birthday list with age and guardian contact

### Parent Accounts (Module 05)
- **Manage Accounts**: Family ID, account holder, linked children, permissions
- **Account Requests**: Parent-submitted verification requests
- **Print Gate Passes**: Pickup authorization with QR/code validation
- **Print Dues Report**: Family-wise invoice and balance summary

### Staff Management (Module 06)
- **Staff Management**: Employee ID, personal/employment details, documents, salary structure
- **Departments**: Department name, code, campus scope, head
- **Staff Birthdays**: Birthday list for staff
- **Job Inquiries/CV Bank**: Application tracking from New → Shortlisted → Interview → Selected/Rejected

### Classes & Subjects (Modules 11-12)
- **Manage Classes**: Class name, code, sort/promotion order, campus scope, academic level
- **Manage Sections**: Class, section name/code, session, campus, capacity, class teacher, room, shift
- **Manage Subjects**: Subject name, code, class/course, session, compulsory/elective, assigned teacher, weekly periods

### Attendance (Module 13)
- **Common Fields**: Campus, session, date, class/section or department, attendance session/period, person ID, status
- **Statuses**: Present, Absent, Late, Approved Leave, Half Day, Unmarked
- **Attendance Methods**: Manual marking, Barcode scanning, Biometric, Facial recognition
- **Attendance Awards**: Perfect attendance certificates based on threshold

### Fee & Accounting (Modules 17-18)
- **Financial Rules**: Invoice statuses (Draft, Issued, Partially Paid, Paid, Overdue, Voided), Payment statuses (Pending Verification, Posted, Rejected, Reversed, Refunded)
- **Generate Monthly Fee**: Campus/session, billing month, class/section, issue/due dates
- **Fee Types/Heads**: Head name, code, category, recurring/one-time, account mapping, refundable flag
- **Fee Structure**: Campus/session/class, fee head lines, amounts, frequency, due-day rule
- **Direct Payment**: Student payment collection with receipt generation
- **Bulk Fee Payment**: CSV/XLSX import for payment records
- **Voucher Reports**: Student and family voucher tracking

### Test & Exam Management (Modules 24-25)
- **Test Management**: Test creation, grading scales, marks entry, remarks, tabulation sheets, position holders
- **Exam Management**: Exam creation, final result schemes, marks entry, remarks, exam timetables, admit cards
- **Assessment Rules**: Campus/session/class/subject scope, max/pass marks, date, grading scale, publication status
- **Status Flow**: Draft → Scheduled → Marks Open → Under Review → Approved → Published → Locked

### Academic Calendar (Module 16)
- **Add/Manage Events**: Title, event type (holiday/exam/meeting/activity), start/end, campus/audience, working-day override
- **View Calendar**: Month/week/list view with campus/class/event filters

### LMS & Study Materials (Modules 28-29)
- **Daily Homework Diary**: Teacher creates diary entries with topic, classwork, homework, due date, attachments
- **Study Materials LMS**: Course modules with lessons, videos, files, links, assignments, quizzes

### Communication (Modules 31-38)
- **SMS Management**: SMS to parents, staff, specific numbers with template support
- **Mobile App Notifications**: Push notifications to parents, staff, students
- **WhatsApp Notifications**: WhatsApp messages with provider templates
- **RoboBuddy WhatsApp Bot**: Parent self-service for fees, attendance, timetable, homework, results
- **SMS/WhatsApp Templates**: Template management with placeholders and approval
- **Email Alerts**: Email communication with attachments
- **School Noticeboard**: Campus-wide announcements with expiry dates

### Transport (Module 40)
- **Manage Transport**: Vehicles, Drivers, Routes, Stops, Student Assignments
- **Transport Reports**: Passenger roster, capacity, route fees, assignment history

### Leave Management (Module 30)
- **Leave Application**: Student/parent or staff applies with leave type, dates, reason, attachment
- **Approval Flow**: Pending → Approved/Rejected/Cancelled
- **Attendance Integration**: Approved leave references in attendance records

### Settings (Modules 49-51)
- **General Settings**: School profile, timezone, currency, session/terms, language, date format, admission/roll numbering
- **Automation Settings**: Trigger-based automation (fee issue, overdue, absent, birthday, admission approved)
- **SMS/Email/WhatsApp Settings**: Provider configuration, credentials, testing
- **Payment Settings**: Currency, payment methods, bank instructions, gateway configuration
- **Exam Settings**: Grading defaults, max/pass rules, weight/rounding, absent/exempt handling
- **Biometric Attendance Settings**: Device configuration, timezone, shifts, late threshold

### Reports (Module 21)
- **Class Wise Basic Reports**: Enrollment, capacity, gender totals
- **Fee Defaulters Report**: Overdue unpaid invoice balances
- **Head Wise Dues Summary**: Fee head-wise charges, credits, collections, outstanding
- **Income and Expense Report**: Income/expense categories with surplus/deficit
- **Staff Salary Report**: Gross, deductions, net, paid, outstanding
- **Detailed Income/Expense Reports**: Transaction-level detail with drill-down

### Stock & Inventory (Module 22)
- **Point of Sale**: Cashier sales with stock deduction
- **Products and Stock**: SKU/barcode, name, category, unit, cost, selling price, stock levels
- **Stock Reports**: Current stock, movement, low stock, sales, returns, gross margin

### Certificates (Module 27)
- **Student Certificates**: Bonafide, character, leaving, achievement certificates
- **Staff Certificates**: Employment, experience, service certificates

### Database & Security (Modules 52-56)
- **Database Backups**: Scheduled/on-demand backups with restore capability
- **Recycle Bin**: Soft-deleted record inspection and restoration
- **Super Admin Tasks**: Multi-school platform controls
- **Login Logs**: User login/logout tracking with suspicious activity detection

## Implementation Sequence
1. Foundation/settings/roles
2. Classes/subjects/staff
3. Admissions/student/parent
4. Fee ledger/invoices/payments
5. Attendance/timetable/calendar
6. Tests/exams/results
7. LMS/diary/quiz
8. Messaging/complaints/tasks
9. Payroll/inventory/transport/wallet
10. Reports/automation/backups

## Key Design Principles
- Student ID is permanent; enrollment, class, section, roll number vary by session
- Multi-campus users only see assigned campuses
- Session switch preserves historical data
- Posted financial records use reversal/adjustment, not direct deletion
- Audit trail for sensitive changes (actor, date/time, old value, new value, reason)
- Dates in school timezone
- Currency precision in calculations
- Dynamic badges based on pending items
- Payment verification before activation (configurable)
- Unmarked attendance ≠ absent
- Blank marks ≠ zero in assessments
- Family discount rules with stacking prevention
- Duplicate prevention in bulk operations

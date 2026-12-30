# HR Management

The main menu groups staff work under **HR Management**. `src/lib/hr-navigation.ts` defines the submenu destinations, their original access sections and their overview groups.

Existing staff, salary, document, report and communication URLs remain usable. They use their existing API handlers and database records. The regrouping requires no database migration.

The additional entry points are

| URL | View |
| --- | --- |
| `/hr-management/overview` | Links to the workflows available to the account |
| `/hr-management/attendance-approval` | Staff attendance with the HR approval tab initially selected |
| `/hr-management/staff-leave-approval` | Pending staff leave, with approval and history |
| `/hr-management/payroll-approval` | Draft and HR-reviewed payroll runs, filtered by campus, department and period |
| `/hr-management/attendance-reports` | Existing attendance reports restricted to staff |

Staff leave uses `/api/leave-management?applicantType=Staff`. The server filters the list before applying the result limit and restricts decisions to staff applications. The original leave endpoint continues to support student, parent and staff requests.

Payroll HR review uses the existing `hr-review` transition. Finance approval continues through Generate Salary. Changing the entry point does not change a payment or approval automatically.

## Access

The new `HR Management` access-list choice covers HR submenu destinations. Previously saved choices such as `Staff Management`, `Manage Attendance` and `Salary & Loan Management` continue to allow only their corresponding workflows inside HR. Regrouping does not grant additional workflows to those accounts.

Page authorization, submenu visibility, overview links and menu search use the same ownership rules. Existing API role checks still apply.

## Verification

`tests/hr-management-navigation.test.cjs` checks destinations, breadcrumbs, original access keys and restricted-account behavior.

`tests/hr-management-backend.test.cjs` checks staff-only leave decisions and loads the existing staff, attendance, payroll, loan, salary-change, report, certificate and staff-card APIs. Set `TEST_STAFF_REVIEW_DB=1` to run database checks. The test uses temporary records inside a transaction and rolls them back.

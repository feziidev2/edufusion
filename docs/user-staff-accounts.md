# Staff selection on Add User

Add User separates the employment link from the account's access level.

- **Not Staff** creates a name, email and password login without an employee link.
- **Staff** selects an active, probation or on-leave employee. Existing Email uses the address on that staff record. New Email saves the chosen address to both the staff profile and the login.
- Access level, campus and menu permissions continue to be chosen separately.

`users.staff_id` is nullable, unique and references `staff.id`. Apply `scripts/apply-user-staff-link.cjs` when setting up another database. It is safe to run again.

The email is kept in sync because existing staff attendance and teaching services resolve accounts by email. Linked account email edits update the staff profile. Staff profile email edits update the linked login. Accounts already associated with a staff ID, or with that employee's existing email, are offered for reference and must be edited through the account list rather than duplicated.

Account creation, the employee link, access grants and staff email changes are committed together. Passwords are hashed and never returned. Login tests in `tests/users/staff-user-link.test.cjs` cover direct accounts, both staff email modes, duplicate detection and subsequent email edits. Set `TEST_STAFF_REVIEW_DB=1` to include the database test. Its fixtures are rolled back.

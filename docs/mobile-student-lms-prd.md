# PRD: Full LMS Student Portal inside the Student Mobile App

Status: Draft v1 · Owner: EduFusion Suite · Audience: product owner, mobile developers, and AI coding agents working in this repo.

This document is the single source of truth for bringing the complete web LMS student portal (`/portal`, `/lms/learn/[code]`, `/quiz/attempt`) into the Expo app in `mobile-app/`. An AI agent should read this file first, then `mobile-app/AGENTS.md`, then `mobile-app/README.md`, before changing code.

---

## 1. Goal

A student signs into the phone once and gets **everything the web student portal gives them**, in a mobile-first UI, backed by the same school server and database:

- Courses, lessons (Text, Video, File, Link, Quiz), progress tracking
- Live classes (join now, recorded sessions)
- Quizzes (take, save, submit, see score when released)
- Attendance, fees, exam marks (already in the app)
- Certificates (view and download when issued)
- Notifications for new lessons, quizzes, live classes

Non-goal for v1: staff features beyond the existing dashboard, offline mode, native WebRTC (see section 12).

---

## 2. Current state (verified in code)

### 2.1 Mobile app (`mobile-app/`, Expo SDK 58, React Native 0.88, Expo Router is NOT used, it is React Navigation native-stack)

| Area | Status | Where |
|---|---|---|
| Student sign-in (admission no + PIN, first-time PIN set with DOB) | Done | `src/screens/SignInScreen.tsx`, `src/api/client.ts` |
| Pass kept in secure store, auto-restore on launch | Done | `App.tsx`, `src/lib/storage.ts` |
| Home: courses, live sessions, progress | Done | `src/screens/StudentHomeScreen.tsx` |
| Course screen and lesson screen | Done | `src/screens/CourseScreen.tsx`, `LessonScreen.tsx` |
| Lesson progress write (Started / Completed) | Done | `portalProgress()` |
| Live room (opens school room in in-app browser) | Done (partial) | `LiveRoomScreen.tsx` |
| Attendance, Fees, Exams | Done | `AttendanceScreen.tsx`, `FeesScreen.tsx`, `ExamsScreen.tsx` |
| Staff sign-in and dashboard | Done | `StaffHomeScreen.tsx` |
| Quizzes | **Missing** | none |
| Lesson type `Quiz` / `File` / `Link` rendering | Partial (text/video/html parser only) | `src/lib/html.ts`, `LessonScreen.tsx` |
| Live class recordings | **Missing** | none |
| Certificates | **Missing** | none |
| Push notifications | **Missing** (server side exists at `/api/mobile-app-notifications`) | none |
| Menu "The app" list shows only 4 items | Incomplete | `src/screens/MenuScreen.tsx` |
| Package versions | `expo-secure-store`, `expo-web-browser`, `expo-video` are installed | `package.json` |

### 2.2 Web LMS student surface (the reference to match)

| Web feature | Route / file | Mobile parity |
|---|---|---|
| Student portal (PIN sign-in, courses, lessons, live) | `src/app/portal/page.tsx` → `src/components/lms-portal-view.tsx` | Mostly done |
| Course with code and admission no (no account) | `src/app/lms/learn/[code]/page.tsx` → `lms-student-view.tsx`, `/api/lms/learn` | Not needed on phone, the pass covers it |
| Lesson viewer (video, file, link, quiz) | `lms-lesson-viewer.tsx`, `lms-lesson-content.tsx` | Partial |
| Quiz attempt (open, start, save, submit) | `src/app/quiz/attempt/page.tsx` → `quiz-attempt-view.tsx`, `/api/quiz-attempt` | **Missing** |
| Live class join | `/api/lms/live-classes/join`, `/room` | Done (browser) |
| Live recordings | `/api/lms/live-classes/recordings` | **Missing**, see 2.3 |
| Certificate view | `/api/certification/student-certificates` | **Missing**, see 2.3 |

### 2.3 Backend facts that shape the design

- **Portal API** `src/app/api/lms/portal/route.ts`:
  - `GET ?t=<pass>` → home payload (courses, live, summary)
  - `GET ?t=<pass>&course=<id>` → course with lessons
  - `GET ?t=<pass>&view=fees|attendance|exams`
  - `POST {action:"signin"|"set-own-pin"}` and `POST {action:"progress", pass, courseId, lessonId, status}`
  - Pass is a signed token from `src/lib/lms-portal-pass.ts`. It is sent in query `t` or header `x-portal-pass`.
- **Quiz attempt** `src/app/api/quiz-attempt/route.ts`: `POST {token, kind: open|start|save|submit}`. The `token` is a 64-hex access token. It is created by **staff only** (`/api/quiz-management/manage-quizzes`, `kind: access`) and is **not** exposed to students in any API. This is the main blocker for native quizzes.
- **Live recordings** `GET /api/lms/live-classes/recordings?classId=` requires a **staff session** (`getSessionUser`). Students cannot list recordings.
- **Certificates** `GET /api/certification/student-certificates` requires **staff** (`staff(user)`). Students have no read API.
- **Assets** `GET /api/lms/assets/[filename]?t=<pass|ticket>` already accepts a student pass. Good: files and videos can be opened with the pass.
- **Mobile CORS / session**: mobile sends `X-Ef-Session` (staff) or the pass. `src/lib/cors.ts` allows only loopback origins for browsers; phones send no origin.
- **Security issue to fix**: the student pass travels in the **query string** (`?t=`). Query strings end up in server logs and proxy logs. v2 must move every student call to the `x-portal-pass` header (the API already accepts it on reads).

---

## 3. Users and access rules

| Role | Sign-in | What the phone shows |
|---|---|---|
| Student | Admission no + PIN (first time: admission no + DOB) | Full student app (sections 4–7) |
| Parent | Not in v1 | — |
| Staff | Email + password (`/api/auth/mobile-login`) | Dashboard only (existing) |

Access rules that must hold on every new endpoint:

1. A student sees **only** their own courses, lessons, quizzes, attempts, recordings, certificates and fees. Identity comes from the pass, never from a client-sent `studentId`.
2. Enrollment is checked: `lms_enrollments.status != 'Withdrawn'`.
3. Lessons are shown only when `status = 'Published'` (already enforced for progress writes; apply it to reads too).
4. Quizzes are shown only when published and the student is on the roster.
5. Unmarked is not absent; blank marks are not zero (AGENTS.md rules). Apply to quiz scores (not-yet-submitted ≠ 0).
6. Pass expiry: a 401 from any call sends the user to sign-in (already done for portal). Keep this on every new call.
7. No secret, token or pass is written to logs. Use the header, not the query string.

---

## 4. Feature requirements

### F1. Home (tabs stay: Home, Attendance, Fees, Exams, Menu; add Learn tab, see F6)
- Greeting, student name, class/section, campus.
- Summary: courses, lessons completed, average progress, live now.
- "Continue learning": the next unfinished published lesson in the most recently accessed course.
- Live sessions card (existing), with "Join" and "Recording" where available.
- Pull-to-refresh.

### F2. Courses and lessons (extend existing)
- List of enrolled courses with progress bar, teacher, class.
- Course page: lesson list in sequence, each with type icon, duration, status (Not started / Started / Completed), release date if locked.
- Lesson types:
  - **Text**: existing HTML parser (`src/lib/html.ts`), keep.
  - **Video**: play with `expo-video`. Source via `/api/lms/assets/[filename]` with header pass.
  - **File**: open with system viewer (`expo-sharing` or in-app browser) using the asset URL. Show size and file name.
  - **Link**: open in in-app browser (`expo-web-browser`).
  - **Quiz**: opens the quiz screen (F3).
- Progress: send `Started` when a lesson is opened and `Completed` when the student taps "Mark complete" or finishes the video. Never auto-complete on open alone (`lms.ts` rule).
- Course completion follows `requireAllLessons` (server decides; the app only displays).

### F3. Quizzes (new, the largest gap)
- Quiz list: each quiz with title, subject, opens/closes, attempts used/limit, duration, status (Upcoming / Open / Taken / Closed).
- Quiz attempt: one question at a time or full list (user setting), timer from `duration`, auto-save via `kind: save`, `kind: submit` at end, auto-submit when due.
- Question types as in `src/lib/school-quizzes.ts` (`QuestionType`): MCQ options, true/false, short answer / rubric. Render each type.
- Result screen: score and pass/fail only when the release policy allows it (server decides).
- Blocking requirement: the app must obtain an attempt token for the student. See API **A1** (new endpoint, section 6).
- Offline: not supported. Show "You need the internet to take a quiz" when offline.

### F4. Live classes (extend existing)
- Live now, upcoming, and past recordings per course.
- Join flow stays on the in-app browser for v1 (see section 12).
- Recordings list and playback (new API **A4**).

### F5. Certificates (new)
- List of issued certificates for the student (bonafide, achievement, etc. from `student-certificates`), with status (only "Verified" or released ones).
- View and share (PDF link via the existing certificate route; needs student-safe read API **A5**).
- Verify link: `/api/certification/verify` is already public; show the QR/verify URL.

### F6. Learn tab (new navigation entry)
- Replaces the "Home" courses area with a dedicated Learn tab: courses → course → lesson / quiz / live.
- The Home tab stays as the summary.

### F7. Notifications (phase 2)
- Push token registration (`expo-notifications`), stored per student.
- Events: new lesson published, quiz opened or due in 24h, live class starting, certificate issued, fee due. Reuse `/api/mobile-app-notifications`.
- Permission prompt only after the first successful sign-in, with a reason shown first.

### F8. Menu (extend)
- "The app" panel: add Learn, Quizzes, Certificates, Notifications (settings).
- "Help": open the school console (existing), contact school (phone/email from settings), privacy and sign out.
- Show app version (`appVersion`) and server label (`serverLabel()`).

### F9. Settings / access controls (new, small)
- Language: English / Roman Urdu for labels (phase 2).
- Notification toggles per type.
- Biometric lock for re-opening the app (phase 2, `expo-local-authentication`).
- Clear cache / sign out everywhere (calls the portal sign-out path; add it if missing).

---

## 5. Screens (React Navigation native-stack, existing pattern)

```
SignIn ─┬─ StudentTabs ─┬─ Home
        │               ├─ Learn ── Course ── Lesson (Text|Video|File|Link)
        │               │                  └─ QuizList ── QuizAttempt ── QuizResult
        │               ├─ Attendance
        │               ├─ Fees
        │               ├─ Exams
        │               └─ Menu ── Certificates ── CertificateDetail
        │                        └─ Notifications, Settings
        ├─ LiveRoom (in-app browser, existing)
        └─ StaffTabs ── StaffHome
```

New files (proposed):
- `mobile-app/src/screens/LearnScreen.tsx`
- `mobile-app/src/screens/QuizListScreen.tsx`
- `mobile-app/src/screens/QuizAttemptScreen.tsx`
- `mobile-app/src/screens/QuizResultScreen.tsx`
- `mobile-app/src/screens/RecordingsScreen.tsx`
- `mobile-app/src/screens/CertificatesScreen.tsx`
- `mobile-app/src/screens/NotificationsScreen.tsx`
- `mobile-app/src/screens/SettingsScreen.tsx`
- `mobile-app/src/api/lms.ts` (new client module, keep `client.ts` for core)
- `mobile-app/src/hooks/usePortal.ts` (shared pass + loading + 401 handling)

Keep to existing UI kit: `src/components/shell.tsx`, `ui.tsx`, `theme.ts`.

---

## 6. API contract

### 6.1 Existing (use as-is, already student-safe)
| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/lms/portal` | none (signin) | sign-in, set PIN |
| GET | `/api/lms/portal` | pass (`x-portal-pass` header preferred) | home, course, fees, attendance, exams |
| POST | `/api/lms/portal` `{action:"progress"}` | pass in body | lesson progress |
| GET | `/api/lms/assets/[filename]` | pass or ticket (`t`) | lesson files and video |
| POST | `/api/lms/live-classes/join` | admission no + name | live room ticket |
| GET | `/api/lms/live-classes/room` | ticket | live room |

### 6.2 New endpoints required (to build on the server)

All new student endpoints must accept the pass in the `x-portal-pass` header, return `Cache-Control: private, no-store`, and use `corsResponse`/`corsPreflight` from `src/lib/cors.ts`.

**A1. `GET /api/lms/portal/quizzes`** (student pass)
- Returns published quizzes the student is on the roster for, with each one's status and the student's own attempt summary.
- Response: `{ quizzes: [{ id, title, subjectName, opens, closes, duration, attemptLimit, attemptsUsed, status, scorePublished, score? }] }`

**A2. `POST /api/lms/portal/quizzes/token`** (student pass)
- Body: `{ quizId }`. Server verifies the pass, roster and publication, then creates (or reuses) a `school_quiz_access` row for this student and returns the 64-hex token.
- The token is then used against the existing `POST /api/quiz-attempt` with `kind` = open/start/save/submit. This reuses the tested attempt logic; do not re-implement scoring on the phone.
- Security: rate limit per student; the token expires with the access row (`expires_at`).

**A3. `GET /api/lms/portal/recordings?courseId=`** (student pass)
- Recordings of live classes that belong to the courses the student is enrolled in. Staff route `/api/lms/live-classes/recordings` stays staff-only.
- Response: `{ recordings: [{ id, classTitle, fileName, mime, durationSeconds, createdAt, url }] }` where `url` is `/api/lms/live-recordings/[id]` with the pass.

**A4. `GET /api/lms/portal/certificates`** (student pass)
- Only the student's own certificates with status Verified or Approved and released.
- Response: `{ certificates: [{ id, type, number, issuedAt, status, verifyUrl, pdfUrl }] }`

**A5. `GET /api/lms/portal/notifications`** and **`POST /api/lms/portal/push-token`** (phase 2)
- List unread events for the student; register `ExponentPushToken`.

**A6. `POST /api/lms/portal` `{action:"sign-out"}`** (optional)
- Records sign-out in the login log, then the phone clears the pass.

### 6.3 Changes to existing routes
- `src/app/api/lms/portal/route.ts`: accept `x-portal-pass` header in `readPortal` and `actOnPortal` (currently query `t` first, header second; flip the priority so the header wins and `t` is deprecated). Keep `t` working for the web for a release.
- `mobile-app/src/api/client.ts`: send the pass in `x-portal-pass` header for every student call (`request()` already has a `pass` option; route it to the header, not the query).
- Add lesson read filter: lessons with `status != 'Published'` are hidden in `portalLessons`.

---

## 7. Data model

No new tables are required for v1 beyond what exists:
- `lms_courses`, `lms_lessons`, `lms_enrollments`, `lms_lesson_progress`, `lms_course_events` (`database/lms-schema.sql`)
- `school_quizzes`, `school_quiz_access`, `school_quiz_attempts` (`database/school-quizzes-schema.sql`)
- `live_class_recordings` (live recordings)
- student certificate tables (see `src/lib/student-certificates.ts`)

Phase 2 adds `mobile_push_tokens (student_id, token, platform, created_at, updated_at, PRIMARY KEY(student_id, token))`. Add it to `database/` with an idempotent `CREATE TABLE IF NOT EXISTS`.

---

## 8. Non-functional requirements

- **Performance**: home payload under 800 ms on the school LAN; every view is loaded separately (the app already does this for fees/attendance/exams).
- **Security**: pass in header only; no PII in logs; rate limit sign-in (already: 5 tries, 15-min lock); quiz tokens expire.
- **Reliability**: every call shows a retry state; 401 returns to sign-in; network loss shows a banner, not a blank screen.
- **Accessibility**: minimum touch target 44 px; text scales with system font size; color is not the only status indicator.
- **Platforms**: Android and iOS via Expo Go for dev, EAS build for release (AGENTS.md). Web preview (`npm run web`) must keep working.
- **Compatibility**: no new native module unless it is in the Expo SDK 58 list; new native code needs a development build (AGENTS.md rule).
- **Dates**: school timezone (Asia/Karachi) for all displayed dates.
- **Money**: rupees as the school writes them (use `src/lib/lms-portal-money.ts`).

---

## 9. Acceptance criteria

1. A student signs in on a phone; Learn tab lists every published course they are enrolled in; a withdrawn course is not shown.
2. Opening a Video, File, Link and Text lesson works; progress updates on the server (`lms_lesson_progress`) and the course percentage matches the web portal for the same student.
3. A published quiz appears in QuizList; the student can start, save, and submit; the server score equals the web `quiz-attempt-view` result for the same answers.
4. A quiz that is not published, or where the student is not on the roster, does not appear and cannot be opened (403/404 from server).
5. Live recordings list and play for enrolled courses; staff-only recordings are not reachable with a student pass (test with 403).
6. Certificates list shows only the student's own, verified ones; another student's certificate ID returns 404.
7. With the pass moved to the header, no request in the server log contains `t=` for student calls.
8. Expired pass: every screen returns to sign-in with a message.
9. `npx tsc --noEmit` and `npx expo lint` pass in `mobile-app/` (AGENTS.md).
10. Web console tests still pass: `npm test` in the repo root (`tests/security/auth-flow.test.mjs`) and `npm run lint`.

---

## 10. Phased plan

**Phase 1 (must, ~2 sprints)**
1. Server: header-based pass in portal route (section 6.3). Lesson filter.
2. Server: A1, A2, A3, A4 with tests in `tests/` (pattern: `tests/security/auth-flow.test.mjs`).
3. Mobile: Learn tab, lesson types (Video, File, Link), QuizList, QuizAttempt, QuizResult, Recordings, Certificates.
4. Mobile: Menu list updated (F8). Client moved to header pass.
5. Docs: update `mobile-app/README.md` "What it does" and "What is left for later".

**Phase 2 (should)**
1. Push notifications (F7, A5) with `expo-notifications` and a development build.
2. Settings (F9), biometric lock, Roman Urdu labels.
3. Sign-out logging (A6).

**Phase 3 (could)**
1. Native WebRTC live classroom (`react-native-webrtc`, development build).
2. Offline lessons (cache text and downloaded files) with explicit "Download" action.
3. Parent app (separate PRD).

---

## 11. Implementation rules for AI agents

- Read `AGENTS.md` (root) and `mobile-app/AGENTS.md` first. Expo SDK rules apply: use `npx expo install <pkg>` only; do not hand-edit `ios/` or `android/`.
- Navigation in the mobile app is React Navigation native-stack (see `App.tsx`), **not** Expo Router, even though `mobile-app/AGENTS.md` mentions Expo Router. Do not switch the navigator without a separate decision.
- Do not duplicate server logic on the phone (scoring, progress rules, eligibility). The phone displays server answers.
- Reuse `src/lib/school-quizzes-server.ts` and `src/lib/lms-portal.ts` helpers in new routes; do not copy SQL.
- Do not change staff routes to allow students. Add `/api/lms/portal/*` routes instead.
- Keep the changes to the files listed in section 5 and 6. Do not create reports or extra docs beyond this PRD unless asked.
- Before claiming done: run the checks in acceptance criteria 9 and 10.

---

## 12. Open questions and risks

1. **Live classroom in the app**: WebRTC needs a development build. Until decided, the in-app browser stays. Decision needed: owner approves a dev build and EAS account.
2. **Quiz token issuance**: A2 lets any enrolled student get a token. Confirm the school policy allows self-start of every published quiz (the staff route currently issues tokens manually, so this may change who can take a quiz).
3. **Certificate release**: confirm which certificate statuses students may see (only `Verified`?).
4. **Push provider**: Expo push vs the school's own push. Confirm.
5. **Pass in query string**: old app versions in the field still send `t=`. Keep both paths until the old build is gone.
6. **Quiz result release**: follow each quiz's `release` policy exactly; never show answers early.

---

## 13. Quick reference: where the code lives

| Need | File |
|---|---|
| Phone sign-in and pass | `mobile-app/src/api/client.ts`, `src/screens/SignInScreen.tsx` |
| Phone navigation | `mobile-app/App.tsx`, `mobile-app/src/navigation.ts` |
| Phone home and courses | `mobile-app/src/screens/StudentHomeScreen.tsx`, `CourseScreen.tsx`, `LessonScreen.tsx` |
| Phone UI kit | `mobile-app/src/components/shell.tsx`, `ui.tsx`, `theme.ts` |
| Portal server | `src/app/api/lms/portal/route.ts`, `src/lib/lms-portal.ts`, `src/lib/lms-portal-money.ts`, `src/lib/lms-portal-pass.ts` |
| Progress rules | `src/lib/lms-progress.ts`, `src/lib/lms.ts` |
| Lesson content and assets | `src/lib/lms-content.ts`, `src/lib/lms-assets.ts`, `src/app/api/lms/assets/[filename]/route.ts` |
| Quiz server | `src/lib/school-quizzes-server.ts`, `src/lib/school-quizzes.ts`, `src/app/api/quiz-attempt/route.ts` |
| Quiz staff tokens | `src/app/api/quiz-management/manage-quizzes/route.ts` |
| Live classes | `src/lib/live-class.ts`, `live-ticket.ts`, `live-recordings.ts`, `src/app/api/lms/live-classes/*` |
| Certificates | `src/app/api/certification/student-certificates/route.ts`, `src/lib/student-certificates.ts` |
| CORS for phone | `src/lib/cors.ts` |
| Schemas | `database/lms-schema.sql`, `database/school-quizzes-schema.sql` |

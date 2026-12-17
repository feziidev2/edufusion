# Teacher Remarks (Mobile) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Teacher Remarks area in the mobile teacher app — queue of the teacher's tests/exams, per-student remarks (class remarks, strengths, improvement notes) with Save Draft and Submit-for-review — mirroring the web app's teacher-remark flows on the same tables, in the app's own design.

**Architecture:** Server side extends the existing teacher-gated API (`/api/lms/teacher`) with two read views (queue, detail) and hardens the existing `save-remark` action into a kind-aware draft/submit writer over `test_remarks` / `exam_remarks` (plus `combined_result_remarks` / `exam_final_remarks` in Task 6). Mobile adds one screen (`TeacherRemarksScreen`) opened from the Home Main Menu, following the queue → students → editor pattern already used by Marks and Student List. Admin approve/return stays on the web console; the app never marks a remark Approved.

**Tech Stack:** Next.js route handler (server `route.ts`), MySQL via the existing `query`/`db` helpers in `@/lib/db`, React Native (Expo) + TypeScript in `mobile-app`, `@expo/vector-icons` Ionicons.

**Spec:** The web app is the spec — there is no separate design doc. Read these before Task 1:
- `src/components/teacher-remarks-particular-view.tsx` (particular-test flow: queue counts, mine/peers, Draft → Submit → review)
- `src/components/exam-teacher-remarks-view.tsx` (particular-exam flow, same three fields + internal notes)
- `src/components/teacher-remarks-combined-view.tsx` and `src/components/exam-final-remarks-view.tsx` (Task 6 flows)
- `src/app/api/test-management/teacher-remarks/for-particular-test/route.ts` and `src/app/api/exam-management/teacher-remarks/for-particular-exam/route.ts` (listing/detail shapes and write guards)
- `src/lib/final-exam-remarks.ts` (final-remark field names and `promotionRecommendations` values, Task 6)

## Global Constraints

- All server work goes through the existing teacher gate in `src/app/api/lms/teacher/route.ts` (staff or admin session only); never call the web `/api/test-management/teacher-remarks/*` or `/api/exam-management/teacher-remarks/*` routes from the app — they are admin-scoped cookie routes.
- Scope is the teacher's own classes: a test/exam is visible and writable only when its class + a section matches `teacherClasses(staff, user)` (admin sees all, limit 40 like `marksView`). The remark row a teacher edits is always their own (`entered_by_id = user.id`); peers' rows are read-only.
- A remark row in `Submitted` or `Approved` status is locked: the server returns 409 on any save/submit attempt and the mobile editor renders read-only. The app never sets `Approved`/`Returned` — review stays on the web console.
- Class pickers appear only when the teacher teaches more than one class (Faizan has exactly one — Grade 8-A — so no picker anywhere in this feature).
- Design: app palette only — canvas `#F2F5F4`, emerald `#0B6E4F → #064E3B` gradients, white `radius.xl` cards, `fonts.head700/head800`; reuse `Avatar`, `displayName`, `EMERALD`, `AVATAR_PAIRS` from `teacher-shared.tsx`. No dead buttons: every visible control must work or not be shown.
- Field limits mirror the web/API: class remarks, strengths, improvements, internal notes each ≤ 1000 chars (server slices).
- Server typecheck has exactly two pre-existing errors (`corsResponse` wrapper at the bottom of `teacher/route.ts`); every task must keep it at exactly those two. Mobile `npx tsc --noEmit` and eslint on touched files must stay clean.
- The working tree carries many uncommitted changes from earlier work. Commit steps must stage **only** the files listed in that task.
- Test data hygiene: any remark/draft created while verifying must be deleted afterwards (remark row + its events) via a one-off node script; never leave test remarks on real students.

## Review Focus

1. **Remark already submitted/approved by this teacher is reopened** — expected: read-only editor with its status (and review note, if returned) shown; a save attempt via API gets 409, never an overwrite. Pinned in Task 2 (server guard test) and Task 5 (read-only editor).
2. **A second teacher remarks the same student** (peers) — expected: this teacher's draft/submit only touches their own row; peers' remarks appear read-only in the editor and survive unchanged. Pinned in Task 1 (detail shape separates `mine`/`peers`) and Task 5 (peers section).
3. **Teacher with a single assigned class** (Faizan, Grade 8-A) — expected: no class/section picker anywhere; queue silently scoped to that class. Pinned in Task 4 (picker rendered only when `classes.length > 1`).
4. **Submit with all fields blank** — expected: blocked both sides (mobile button disabled; server 400) so an empty remark can never enter review. Pinned in Task 2 and Task 5.
5. **Guessed id of another class's test/exam** — expected: 403 from queue detail and from save; nothing about that class leaks. Pinned in Task 1 and Task 2.
6. **Marks sheet praise vs hardened save-remark** — the existing Marks "praise" textbox calls `save-remark` after marks are saved; if that student's remark is already Submitted, the write now 409s. Expected: marks stay saved; the praise failure is reported in the notice, never rolls back marks. Pinned in Task 5.

---

### Task 1: Server — remarks queue and detail views

**Files:**
- Modify: `src/app/api/lms/teacher/route.ts` (add `remarksView` + `remarkDetailView` before `diaryView`; add `case "remarks"` / `case "remark-detail"` in the read switch next to `case "marks"`)

**Interfaces:**
- Consumes: `teacherClasses(staff, user)` (existing), `rosterOf(className, sectionName)` (existing), `normalizeClass`, `pktDay`, `currentSession`
- Produces:
  - `GET view=remarks` →
    `{ summary: { toWrite: number, inReview: number, parentVisible: number, total: number }, items: RemarkQueueItem[] }`
    where `RemarkQueueItem = { kind: "test" | "exam", id: number, name: string, refNo: string, className: string, sectionName: string, subjectName: string, date: string, status: string, parentVisible: boolean, studentsTotal: number, mine: { draft: number, submitted: number, approved: number }, peers: number }`.
    One item per test (`tests`, `test_no` → `refNo`) and exam (`exams`) whose class + any section is in the teacher's classes; `mine` counts are this user's rows in `test_remarks`/`exam_remarks` by status; `peers` counts rows by other teachers; `toWrite = studentsTotal - (mine.draft + mine.submitted + mine.approved)` clamped ≥ 0; `parentVisible` = source published/approved per web rule (test `status` in Published-family as the web listing computes it — copy the web route's predicate, don't invent one).
  - `GET view=remark-detail&kind=test|exam&id=N` →
    `{ kind, id, name, refNo, className, sectionNames: string[], subjectName, date, status, parentVisible, students: StudentRemarkRow[] }`
    where `StudentRemarkRow = { studentId: number, admissionNo: string, name: string, roll: string, mine: { classRemarks, strengths, improvements, internalNotes, status, reviewNote } | null, peers: { teacherName, subjectName, status }[] }`.
    403 `{ error: "This test is not for any class you teach." }` (or "exam") when out of scope; 404 when the id does not exist; 400 for a bad `kind`.

- [ ] **Step 1: Baseline check (must fail today)**

Run in the preview page context (teacher Faizan signed in; token in `localStorage['ef.staff.session']`) or curl with that token as `x-ef-session`:
`GET http://localhost:3000/api/lms/teacher?view=remarks`
Expected: `400 {"error":"Choose a valid teacher view."}`

- [ ] **Step 2: Implement the two views**

Follow the web listing/detail queries in `for-particular-test/route.ts` and `for-particular-exam/route.ts` for count predicates and the parent-visible rule; adapt the roster to `rosterOf` per section in `sectionNames`. Wrap peer/mine queries so a missing remark simply yields `mine: null`, `peers: []`.

- [ ] **Step 3: Verify**

- Same request as Step 1 → 200; `items` contains only Grade 8-A tests/exams; summary numbers are consistent with items.
- `view=remark-detail&kind=exam&id=24` (Final Term CS, Grade 8 A — in Faizan's class) → 200 with Shifa Malik's row, `mine: null` (no remark yet) or her existing praise draft if present.
- `view=remark-detail&kind=test&id=999999` → 404. `view=remark-detail&kind=bogus&id=1` → 400.
- `cd edufusion-suite && npx tsc --noEmit 2>&1 | grep "teacher/route"` → exactly the 2 pre-existing `corsResponse` errors.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/lms/teacher/route.ts
git commit -m "feat(teacher-api): remarks queue and detail views"
```

### Task 2: Server — unified draft/submit remark writer with lock guard

**Files:**
- Modify: `src/app/api/lms/teacher/route.ts` (rewrite `saveRemark` into kind-aware writer + scope helpers; switch case stays `"save-remark"`)

**Interfaces:**
- Consumes: Task 1's scope rule; existing `teacherClasses`, `rosterOf`.
- Produces: `POST { action: "save-remark", kind: "test" | "exam", refId: number, studentId: number, mode: "draft" | "submit", classRemarks?, strengths?, improvements?, internalNotes? }` → `{ ok: true, status: "Draft" | "Submitted" }`.
  - Legacy compat: `{ action: "save-remark", examId, studentId, strengths, improvements, classRemarks }` (current Marks-sheet payload, no `mode`) behaves as `kind:"exam", mode:"draft"` so `TeacherMarksScreen` keeps working until Task 5.
  - Guard order: scope (403) → student in roster (400 `"That student is not in this class."`) → existing own row with status `Submitted`/`Approved` → 409 `"This remark is already with the office — it can only be changed from the web console."` → submit with all four fields blank → 400 `"Write at least one remark field before submitting."`
  - Writes: upsert the caller's own row (`entered_by_id = user.id`, `entered_by = user.name`) in `test_remarks` (test) or `exam_remarks` (exam, incl. `internal_notes`); `mode:"submit"` sets `status='Submitted'` in the same write. Insert one events row per write: `test_events` / `exam_events` with event `"Remark saved as draft"` / `"Remark submitted for review"`, actor `user.name`, note naming the student.
  - Helper names pinned for Task 6 reuse: `remarkScope(user, staff, kind, refId)` and `saveRemarkRow(kind, refId, studentId, user, fields, mode)`.

- [ ] **Step 1: Baseline check**

POST `{action:"save-remark", kind:"test", refId:1, studentId:80, mode:"submit", strengths:"x"}` with Faizan's session.
Expected today: the payload is misread as the legacy shape (writes an `exam_remarks` row for exam 0 / fails) — i.e. no `test_remarks` row and no `status` in the response. Record one existing row's values before changing anything if you use a real student for verification.

- [ ] **Step 2: Implement**

Rewrite `saveRemark(user, staff, body)` per Interfaces; update the switch call to pass `staff`. Reuse the web routes' INSERT … ON DUPLICATE KEY column lists (test route lines ~204-206, exam route ~136-143) so unique-key behaviour matches the console exactly.

- [ ] **Step 3: Verify (then clean up)**

Using Shifa Malik (student 80, Grade 8-A) against an in-scope exam from Task 1 (exam 24 if still in scope):
1. Draft save with `strengths:"Good progress"` → `{ok:true,status:"Draft"}`; DB row exists with `entered_by_id = 13`.
2. Submit with all fields blank (fresh student/test) → 400.
3. Submit the draft → `{ok:true,status:"Submitted"}`; `exam_events` gains a "Remark submitted for review" row.
4. Draft save again → 409 with the locked message. Peer check: as any other teacher session (or direct DB read) confirm no other teacher's row was touched.
5. Out-of-scope id (pick a Grade 6 exam) → 403.
Cleanup: delete the test remark row(s) and their events created above.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/lms/teacher/route.ts
git commit -m "feat(teacher-api): kind-aware remark draft/submit with lock guard"
```

### Task 3: Mobile — API client types and functions

**Files:**
- Modify: `mobile-app/src/api/client.ts` (add types + `teacherRemarks`, `teacherRemarkDetail`, `saveTeacherRemark` next to `teacherMarks`)

**Interfaces:**
- Consumes: Task 1/2 JSON shapes (exact field names above).
- Produces:
  - `type RemarkQueueItem`, `type TeacherRemarksQueue = { summary: {...}; items: RemarkQueueItem[] }`
  - `type TeacherRemarkStudent`, `type TeacherRemarkDetailData`
  - `teacherRemarks(session): Promise<TeacherRemarksQueue>` → `request("/api/lms/teacher", { session, query: { view: "remarks" } })`
  - `teacherRemarkDetail(session, kind: "test" | "exam", id: number): Promise<TeacherRemarkDetailData>`
  - `saveTeacherRemark(session, payload: { kind; refId; studentId; mode: "draft" | "submit"; classRemarks?: string; strengths?: string; improvements?: string; internalNotes?: string }): Promise<{ ok: boolean; status: string }>` via existing `teacherAct`.

- [ ] **Step 1: Baseline**

`grep -n "teacherRemarks" mobile-app/src/api/client.ts` → no matches.

- [ ] **Step 2: Implement** the types/functions exactly as above (no logic beyond request shaping).

- [ ] **Step 3: Verify**

```bash
cd mobile-app && npx tsc --noEmit && npx eslint src/api/client.ts
```
Expected: clean, no output.

- [ ] **Step 4: Commit**

```bash
git add mobile-app/src/api/client.ts
git commit -m "feat(mobile): teacher remarks API client"
```

### Task 4: Mobile — Teacher Remarks screen (queue → students)

**Files:**
- Create: `mobile-app/src/screens/TeacherRemarksScreen.tsx`
- Modify: `mobile-app/src/screens/TeacherHomeScreen.tsx` (menu item "Teacher Remarks" currently `goTab("marks")` → opens the new screen; add `remarksOpen` state + render branch mirroring the `studentsOpen` pattern: visible only on `tab === "home"`, closed when another tab is chosen; pass `initialClass={klass ?? data?.selected ?? null}`)

**Interfaces:**
- Consumes: Task 3 client functions; `teacher-shared` (`Avatar`, `AVATAR_PAIRS`, `displayName`, `fmtDayShort`, `EmptyBlock`, `ErrorBlock`, `LoadingBlock`, `EMERALD`).
- Produces: screen with internal state `kindTab: "test" | "exam"`, `openRef: {kind,id} | null`, `search: string`.
  - Header: back button (`onClose`), title "Teacher Remarks", subtitle class label.
  - Summary chips row from `summary`: "N to write" (amber), "N in review" (violet `#7C3AED`), "N parent-visible" (green) — omit a chip when its count is 0 **and** total is 0 for all (empty state covers it).
  - Segmented control Tests | Exams (counts per kind); search input filtering by name/subject/refNo.
  - Queue card per item: name, `subject · class section`, date, right-side status pill of the source, counts line (`"3 to write · 1 in review · 2 teachers remarked"` — only non-zero parts).
  - Students list (when `openRef` set): term header with back-to-queue, student rows (`Avatar`, name, roll/admission) with my-status pill — Not started (slate), Draft (amber), In review (violet), Approved (green) — and a small peers note when `peers.length > 0` (`"1 teacher also remarked"`). Row tap is wired in Task 5 (this task may leave it pressable-styled but inert — better: wire it to an `onOpenStudent` stub state now so Task 5 fills the sheet without restructuring).
  - Class picker chips only when the queue payload exposes >1 class — the queue view returns items across the teacher's classes; group filter chips appear only if items span >1 distinct class+section (Faizan: never).
  - Empty states: no items for the kind → `EmptyBlock` "No tests/exams yet" with note that remarks open here once a test or exam exists for the class.

- [ ] **Step 1: Baseline**

In preview (teacher home): tap Main Menu → Teacher Remarks → lands on Marks tab. Record that.

- [ ] **Step 2: Implement** the screen and Home wiring per Interfaces.

- [ ] **Step 3: Verify**

- `cd mobile-app && npx tsc --noEmit && npx eslint src/screens/TeacherRemarksScreen.tsx src/screens/TeacherHomeScreen.tsx` → clean.
- Reload preview (Metro): Home → Teacher Remarks opens the new screen (not Marks); queue matches Task 1 curl output; open an item → students list with Shifa and correct status pill; back returns to queue; bottom tab tap (Diary) closes the screen.

- [ ] **Step 4: Commit**

```bash
git add mobile-app/src/screens/TeacherRemarksScreen.tsx mobile-app/src/screens/TeacherHomeScreen.tsx
git commit -m "feat(mobile): teacher remarks queue and student list"
```

### Task 5: Mobile — remark editor sheet (draft/submit), read-only states, Marks compat

**Files:**
- Modify: `mobile-app/src/screens/TeacherRemarksScreen.tsx` (editor sheet state + form)
- Modify: `mobile-app/src/screens/TeacherMarksScreen.tsx` (praise save: wrap the `save-remark` call in its own try/catch — on `ApiError` with status 409, keep marks saved and append `"Marks saved. The remark is already with the office, so the praise note was not changed."` to the notice instead of failing the sheet)

**Interfaces:**
- Consumes: Task 2 writer, Task 3 `saveTeacherRemark`, Task 4 screen state (`onOpenStudent`).
- Produces: slide-up editor sheet for one student:
  - Header: student avatar/name/roll, my status pill; if `mine.status` is `Submitted`/`Approved` → all fields disabled + banner (`"Submitted for review — the office can return it from the web console."` / approved equivalent) and `reviewNote` shown when present.
  - Fields (multiline `TextInput`, counters at 1000): Class remarks, Strengths, Improvement notes; 4th field "Internal notes (office only)" only for `kind === "exam"`.
  - Buttons: **Save Draft** (enabled only when dirty), **Submit for review** (enabled when not all-blank; = one `saveTeacherRemark` call with values + `mode:"submit"`). Busy state disables both; success closes sheet, reloads detail+queue, notice `"Draft saved for {name}."` / `"Remark submitted for {name}."`
  - Peers section (read-only, below the form): each peer's teacher name, subject, status pill, and their three field texts when present.
  - Local list state updates from the save response `status` without a full reload flash (then `void load()` refresh in background).

- [ ] **Step 1: Baseline**

With the Task 4 screen open in preview, tapping a student does nothing (stub from Task 4). Also record current Marks-sheet behaviour: praise text silently overwrites `exam_remarks` Draft fields.

- [ ] **Step 2: Implement** sheet + Marks compat fix per Interfaces.

- [ ] **Step 3: Verify**

Pick an in-scope item from the queue (Grade 8-A). If the queue is empty for Faizan, verify the write path in UI is impossible and say so in the PR note — do **not** seed fake tests/exams; Task 2's API verification already covers the writer.
1. Open Shifa → fill Strengths only → Save Draft → sheet closes, her pill becomes Draft; reload screen → draft text persists (web `exam_remarks`/`test_remarks` row `Draft`).
2. Reopen → add Class remarks → Submit for review → pill becomes In review; reopen → fields disabled with banner.
3. Marks tab → Add Marks on a student whose remark is Submitted → change praise, save → marks saved notice includes the "already with the office" line; DB marks unchanged otherwise.
4. Cleanup: delete the verification remark rows + events (same script pattern as Task 2).
5. `npx tsc --noEmit` + eslint on both files → clean.

- [ ] **Step 4: Commit**

```bash
git add mobile-app/src/screens/TeacherRemarksScreen.tsx mobile-app/src/screens/TeacherMarksScreen.tsx
git commit -m "feat(mobile): remark editor with draft/submit and locked states"
```

### Task 6: Combined test remarks and final exam remarks (phase 2)

**Files:**
- Modify: `src/app/api/lms/teacher/route.ts` (extend queue/detail kinds to `"combined" | "final"`; extend writer via the Task 2 helpers)
- Modify: `mobile-app/src/api/client.ts` (kind union widened)
- Modify: `mobile-app/src/screens/TeacherRemarksScreen.tsx` (segmented tabs add Combined | Final; final editor fields)

**Interfaces:**
- Consumes: `combined_result_schemes` / `combined_result_remarks` / `combined_remark_events`; `exam_final_schemes` / `exam_final_remarks` / `exam_final_tabulation_events`; web routes `teacher-remarks/for-combined-result` and `exam-management/teacher-remarks/for-final-result` for predicates; `promotionRecommendations` from `src/lib/final-exam-remarks.ts` = `["Not Applicable", "Promote", "Retain", "Conditional"]`.
- Produces:
  - Queue/detail kinds `"combined"` (test schemes whose included tests touch the teacher's classes) and `"final"` (exam final schemes for the teacher's classes), same shapes as Task 1 with `name` = scheme name.
  - Writer kinds `"combined"` (fields classRemarks/strengths/improvements) and `"final"` (fields `overallProgress`, `finalComment`, `promotionRecommendation`, `internalNotes`; submit requires a non-blank public field or `promotionRecommendation !== "Not Applicable"`, mirroring the web route). Same lock/scope/403/409 rules; events into the matching events tables.
  - Mobile: tabs Tests | Exams | Combined | Final; final editor adds Overall progress + Final comment fields and Promotion recommendation chips (exactly the four lib values); combined editor reuses the Task 5 sheet with the "Final remarks (consolidated)" label for the first field.

- [ ] **Step 1: Baseline**

`GET view=remarks` → no `combined`/`final` items; `view=remark-detail&kind=combined&id=1` → 400.

- [ ] **Step 2: Implement** server kinds first (verify by curl), then client union, then screen tabs/editor.

- [ ] **Step 3: Verify**

- Queue shows combined/final items only for the teacher's classes (or an honest empty state); guessed out-of-scope scheme id → 403.
- Draft + submit on an in-scope scheme → row + event in the correct tables; re-save after submit → 409; final submit with everything blank and promotion `Not Applicable` → 400; with `Promote` selected → succeeds.
- Preview: each new tab renders; final editor chips save the chosen promotion value (DB read-back).
- Cleanup of verification rows/events; mobile tsc/eslint clean; server tsc still exactly 2 pre-existing errors.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/lms/teacher/route.ts mobile-app/src/api/client.ts mobile-app/src/screens/TeacherRemarksScreen.tsx
git commit -m "feat: combined and final teacher remarks on mobile"
```

**Descope note:** Task 6 is independently shippable — Tasks 1–5 deliver the complete particular-test/exam area. Cut Task 6 without affecting earlier tasks.

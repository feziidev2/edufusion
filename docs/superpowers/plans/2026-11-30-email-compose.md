# Email Compose Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign the specific-email page as a polished responsive compose workflow with validated fields and a live email preview, while being explicit that mail delivery is not connected.

**Architecture:** Keep the route and existing email/history component entry point. Add a focused CSS module and small pure email-draft validation helpers, preserving the existing sent-history view without presenting demo rows as live records. Exercise field validation and preview in tests/browser.

**Tech Stack:** Next.js 16 App Router, React 19 client component, TypeScript, CSS Modules, lucide-react, Node built-in test runner.

**Spec:** `docs/superpowers/specs/2026-11-30-email-compose-design.md`

## Global Constraints

- No new dependencies.
- No actual delivery, scheduling, credentials, or persistent history API in this change.
- Never show demo state as sent, scheduled, or provider-accepted.
- Keep recipient-safe handling and secure-link language.
- Restrict code changes to the email alerts component, colocated styles, and a focused test/helper.

## Review Focus

- Missing/invalid recipient, subject, or body must block preview readiness and explain the specific field.
- Empty or whitespace-only input must validate as missing rather than valid.
- Changing compose inputs must update the preview, with special characters rendered as text rather than interpreted as markup.
- Mobile/narrow workspace must stack controls and preview without horizontal overflow.
- Send/schedule controls must never report successful delivery when the provider is absent.

---

### Task 1: Email draft validation

**Files:**
- Create: `src/lib/email-compose.mjs`
- Create: `src/lib/email-compose.d.mts`
- Create: `tests/email-compose.test.mjs`

**Interfaces:**
- Produces `validateEmailDraft({ email: string, subject: string, body: string }): string`, returning the first actionable validation error or an empty string when required fields are valid.

- [ ] **Step 1: Write failing tests** for missing recipient, malformed recipient, whitespace subject/body, and a valid draft.
- [ ] **Step 2: Run** `node --test tests/email-compose.test.mjs`; confirm it fails because the helper is missing.
- [ ] **Step 3: Implement** `validateEmailDraft` with trimmed required-field checks and a conservative email format check; expose matching TypeScript declaration.
- [ ] **Step 4: Run** `node --test tests/email-compose.test.mjs`; confirm all assertions pass.

### Task 2: Compose workspace and behavior

**Files:**
- Modify: `src/components/email-alerts-view.tsx`
- Create: `src/components/email-alerts-view.module.css`
- Test: existing `tests/email-compose.test.mjs`

**Interfaces:**
- Consumes `validateEmailDraft` from Task 1.
- Keep default export `EmailAlertsView({ page, history }: { page: PageSpec; history: boolean })` to preserve route integration.

- [ ] **Step 1: Extend draft tests** to assert the exact validation outcomes expected for each field before changing production UI.
- [ ] **Step 2: Run** `node --test tests/email-compose.test.mjs`; confirm new requirements fail before implementation.
- [ ] **Step 3: Implement** the compose screen with an accessible teal hero/workflow, responsive form and email-card preview. Inputs are controlled; preview reflects recipient, subject, purpose, attachments, body, and send-time. Preview action validates; send and schedule controls clearly report provider setup is required and do not claim success. Use honest disconnected status, and retain history as non-demo empty state/real loaded history only rather than hard-coded sample records.
- [ ] **Step 4: Run** focused Node tests, repository tests, lint on touched TypeScript, and `npx tsc --noEmit`.
- [ ] **Step 5: Verify in browser** at `/email-alerts/message-to-specific-email` and the existing history route. Exercise edit/validation/preview/send/schedule controls and inspect desktop + narrow viewport for overflow and runtime errors.

---

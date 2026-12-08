# Email Compose Page Design

## Intent
Redesign `/email-alerts/message-to-specific-email` as a polished, clear single-recipient email workspace inspired by the visual language and usability of the final-result marksheet WhatsApp page.

## Goals
- Create a dark teal hero, clear compose/delivery progression, delivery-provider status, and responsive card-based layout.
- Keep existing recipient, subject, purpose, attachment/link, body, and send-time fields, with accessible labels and useful validation.
- Add a live recipient-safe email preview that updates from the editable fields.
- Make preview, schedule, and send controls accurately communicate what the app can do.

## Non-goals / anti-goals
- Do not implement actual email delivery, scheduling, SMTP credential handling, or persistent delivery history in this change. No email transport/history API exists and existing settings explicitly say the transport is unwired.
- Never display demo state as sent, scheduled, or provider-accepted. Do not expose recipient lists or compromise recipient-scoped secure-link handling.
- Do not alter shared app shell, unrelated routes, or existing email settings.

## Constraints
- Continue using the existing Next.js client component and installed `lucide-react`; no dependencies.
- Confine code changes to the email-alerts view, its colocated CSS module, and a focused behavior test.
- Preserve the sent-history page as a separate existing screen; avoid presenting static demo rows as real history.

## Approaches considered
1. Focused compose redesign (selected): responsive, accessible compose workspace with validation and exact live preview, while unavailable send/schedule actions explain the provider prerequisite. Best fit for present backend and requested design improvement.
2. Full email workflow: implement provider-backed delivery, queued scheduling, and persistent history. Rejected for this scope because no delivery provider integration/credentials or current delivery routes exist; requires a separate integration decision.

## Design
Use the marksheet final-result page's teal hero, generous rounded cards, clear workflow rail, connection status, and responsive typography as visual cues. Build a focused email compose experience with recipient, subject, purpose, attachment/secure-link description, body, and send-time controls. Preview validates required fields and email formatting, and renders recipient/subject/body accurately in an email-like preview with private-recipient messaging. Schedule/send remain honest gated actions with a clear explanation that a configured working provider is required. The current app state appears as “not connected”; do not fabricate success or delivery records.

## Verification
Test compose validation and live preview behavior; run repository tests, lint/type checks as practical; exercise the screen and its controls in the local browser at desktop and mobile widths. Inspect network/errors for regressions. Note separately that real email transmission cannot be verified because no transport exists.

/**
 * Daily homework diary — shared client/server contract.
 *
 * The SMS body is always an honest summary: long diary content is never
 * silently truncated, a secure per-guardian link carries the full diary, and
 * every placeholder is validated before a batch can be queued.
 */

export const diarySmsDefaults = {
  Summary: "Dear {guardian_name}, {student_name}'s homework for {class} ({subject}) on {date}: {topic}. Due {due_date}. - {school}",
  "Secure link": "Dear {guardian_name}, {student_name}'s homework diary for {class} ({subject}, {date}) is ready: {link} - {school}",
};

export type DiarySmsKind = keyof typeof diarySmsDefaults;

export const diarySmsTokens = [
  "guardian_name", "student_name", "class", "section", "subject", "date", "topic", "homework", "due_date", "link", "school",
];

export const diarySmsBodyLimit = 600;

/** SMS segments on a 160-character GSM payload. */
export const diarySmsSegments = (body: string) => Math.max(1, Math.ceil(body.length / 160));

export function validateDiarySmsTemplate(body: string, kind: DiarySmsKind) {
  if (!body.trim()) return "Enter an SMS message or restore the default.";
  if (body.length > diarySmsBodyLimit) return `Use no more than ${diarySmsBodyLimit} characters.`;
  const tokens = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const invalid = tokens.find((token) => !diarySmsTokens.includes(token));
  if (invalid) return `Unknown placeholder {${invalid}}.`;
  if (kind === "Secure link" && !tokens.includes("link")) return "Include {link} in the secure link message.";
  if (kind === "Summary" && tokens.includes("link")) return "Choose Secure diary link to use {link}.";
  return "";
}

export function renderDiarySms(body: string, fields: Record<string, string>) {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => fields[key] ?? `{${key}}`);
}

export type DiaryRecord = {
  id: number;
  diaryNo: string;
  diaryDate: string;
  className: string;
  sectionName: string;
  subjectName: string;
  topic: string;
  classwork: string;
  homework: string;
  dueDate: string;
  instructions: string;
  attachmentName: string;
  status: "Draft" | "Published";
  publishedAt: string;
  revisedAt: string;
  revision: number;
  createdBy: string;
};

export type DiaryRecipient = {
  studentId: number;
  admissionNo: string;
  fullName: string;
  guardianName: string;
  guardianMobile: string;
  eligible: boolean;
  reason: string;
};

export const diaryDateLabel = (value: string) => {
  const parsed = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(parsed);
};

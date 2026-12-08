export const resultSmsDefaults = {
  Summary: "Dear {guardian_name}, {student_name} scored {obtained}/{max} ({percent}%) Grade {grade} in {subject} ({test}, {date}). - {school}",
  "Secure link": "Dear {guardian_name}, {student_name}'s result for {test} ({subject}, {date}) is ready: {link} - {school}",
};

export type ResultSmsKind = keyof typeof resultSmsDefaults;
export const resultSmsTokens = ["guardian_name", "student_name", "test", "subject", "date", "obtained", "max", "percent", "grade", "link", "school"];
export const resultSmsBodyLimit = 600;

export const combinedResultSmsDefaults: Record<ResultSmsKind, string> = {
  Summary: "Dear {guardian_name}, {student_name} scored {percent}% (Grade {grade}) in {scheme} ({term}). - {school}",
  "Secure link": "Dear {guardian_name}, {student_name}'s combined result for {scheme} ({term}) is ready: {link} - {school}",
};
export const combinedResultSmsTokens = ["guardian_name", "student_name", "percent", "grade", "scheme", "class", "term", "school", "link"];

export function validateResultSmsTemplate(body: string, kind: ResultSmsKind, allowedTokens = resultSmsTokens) {
  if (!body.trim()) return "Enter an SMS message or restore the default.";
  if (body.length > resultSmsBodyLimit) return `Use no more than ${resultSmsBodyLimit} characters.`;
  const tokens = [...body.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
  const invalid = tokens.find((token) => !allowedTokens.includes(token));
  if (invalid) return `Unknown placeholder {${invalid}}.`;
  if (kind === "Secure link" && !tokens.includes("link")) return "Include {link} in the secure link message.";
  if (kind === "Summary" && tokens.includes("link")) return "Choose Secure result link to use {link}.";
  return "";
}

export function renderResultSms(body: string, fields: Record<string, string>) {
  return body.replace(/\{(\w+)\}/g, (_, key: string) => fields[key] ?? `{${key}}`);
}

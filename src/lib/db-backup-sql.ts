/**
 * MySQL dump helpers for System Setup > Database Backups.
 *
 * A `.sql` backup is the canonical, fully restorable format: schema + data for
 * every table. Restoring means replaying the dump, so the dump has to be split
 * into statements safely — a naive `split(";")` breaks as soon as a record
 * contains a semicolon inside a quoted value.
 */

/**
 * Splits a MySQL script into individual statements.
 *
 * Understands single/double quotes, backtick identifiers, backslash escapes,
 * dash and hash line comments, slash-star block comments and `DELIMITER`
 * switches (used by dumps that contain triggers or stored routines).
 */
export function splitSqlStatements(source: string) {
  const statements: string[] = [];
  const text = String(source || "");
  let buffer = "";
  let quote: "" | "'" | '"' | "`" = "";
  let delimiter = ";";
  let inLineComment = false;
  let inBlockComment = false;

  const push = () => {
    const trimmed = buffer.trim();
    if (trimmed) statements.push(trimmed);
    buffer = "";
  };

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (inLineComment) {
      if (char === "\n") { inLineComment = false; buffer += char; }
      continue;
    }
    if (inBlockComment) {
      if (char === "*" && next === "/") { inBlockComment = false; i += 1; }
      continue;
    }

    if (quote) {
      buffer += char;
      if (char === "\\" && i + 1 < text.length) {
        buffer += text[i + 1];
        i += 1;
        continue;
      }
      if (char === quote) quote = "";
      continue;
    }

    // DELIMITER is a client-side directive, not a statement.
    if ((char === "D" || char === "d") && /^delimiter\s+/i.test(text.slice(i, i + 12)) && buffer.trim() === "") {
      const rest = text.slice(i);
      const match = /delimiter\s+(\S+)/i.exec(rest);
      if (match) {
        delimiter = match[1];
        const eol = rest.indexOf("\n", i);
        i = eol === -1 ? text.length : eol;
        buffer = "";
        continue;
      }
    }

    if (char === "-" && next === "-" && (text[i + 2] === " " || text[i + 2] === "\t" || text[i + 2] === "\n")) {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (char === "#") { inLineComment = true; continue; }
    if (char === "/" && next === "*") { inBlockComment = true; i += 1; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; buffer += char; continue; }

    if (delimiter && text.startsWith(delimiter, i)) {
      push();
      i += delimiter.length - 1;
      continue;
    }

    buffer += char;
  }
  push();
  return statements;
}

/** True when the script contains a usable schema definition. */
export function looksLikeSqlDump(source: string) {
  return /CREATE\s+TABLE/i.test(source) || /INSERT\s+INTO/i.test(source);
}

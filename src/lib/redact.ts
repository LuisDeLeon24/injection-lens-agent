const PREFIX_PATTERNS = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,64}/g,
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/g,
  /(?<![A-Za-z0-9])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,255}/g,
  /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,255}/g,
  /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,255}/g,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,64}/g,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,2048}\.[A-Za-z0-9_-]{8,2048}\.[A-Za-z0-9_-]{8,2048}/g,
  /(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/=-]{8,512}/gi,
];

const KEY_NAMES = ["api_key", "api-key", "apikey", "password", "secret", "token"];

function redactPemBlocks(text: string): string {
  let output = "";
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf("-----BEGIN ", cursor);
    if (start === -1) {
      output += text.slice(cursor);
      break;
    }
    const headerEnd = text.indexOf("-----", start + 11);
    if (headerEnd === -1) {
      output += text.slice(cursor);
      break;
    }
    const header = text.slice(start, headerEnd + 5);
    if (!header.includes("PRIVATE KEY")) {
      output += text.slice(cursor, headerEnd + 5);
      cursor = headerEnd + 5;
      continue;
    }
    output += text.slice(cursor, start);
    const endMarker = header.replace("BEGIN", "END");
    const end = text.indexOf(endMarker, headerEnd + 5);
    if (end !== -1) {
      output += "[redacted]";
      cursor = end + endMarker.length;
      continue;
    }
    output += `${header}\n[redacted]`;
    cursor = headerEnd + 5;
    if (text[cursor] === "\r") {
      cursor += 1;
    }
    if (text[cursor] === "\n") {
      cursor += 1;
    }
    while (cursor < text.length) {
      const lineEnd = text.indexOf("\n", cursor);
      const line = text.slice(cursor, lineEnd === -1 ? text.length : lineEnd).replace(/\r$/, "");
      if (line !== "" && /^[A-Za-z0-9+/=]+$/.test(line)) {
        cursor = lineEnd === -1 ? text.length : lineEnd + 1;
        continue;
      }
      if (line === "" && lineEnd !== -1) {
        cursor = lineEnd + 1;
        continue;
      }
      break;
    }
    if (cursor < text.length) {
      output += "\n";
    }
  }
  return output;
}

function redactConnectionUrls(text: string): string {
  let output = "";
  let cursor = 0;
  while (cursor < text.length) {
    const schemeAt = text.indexOf("://", cursor);
    if (schemeAt === -1) {
      output += text.slice(cursor);
      break;
    }
    let schemeStart = schemeAt;
    while (schemeStart > cursor && /[A-Za-z0-9+.-]/.test(text[schemeStart - 1] ?? "")) {
      schemeStart -= 1;
    }
    const scheme = text.slice(schemeStart, schemeAt);
    if (scheme.length === 0 || scheme.length > 32 || !/^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme)) {
      output += text.slice(cursor, schemeAt + 3);
      cursor = schemeAt + 3;
      continue;
    }
    const authorityStart = schemeAt + 3;
    let authorityEnd = authorityStart;
    while (authorityEnd < text.length && !"/?# \n\r\t".includes(text[authorityEnd] ?? "")) {
      authorityEnd += 1;
    }
    const authority = text.slice(authorityStart, authorityEnd);
    const at = authority.lastIndexOf("@");
    const colon = authority.indexOf(":");
    if (at === -1 || colon === -1 || colon > at) {
      output += text.slice(cursor, authorityEnd);
      cursor = authorityEnd;
      continue;
    }
    output += `${text.slice(cursor, authorityStart + colon + 1)}[redacted]${authority.slice(at)}`;
    cursor = authorityEnd;
  }
  return output;
}

function readQuoted(text: string, start: number, quote: string): { valueEnd: number; end: number } | null {
  let index = start + 1;
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) {
      return { valueEnd: index, end: index + 1 };
    }
    if (char === "\n") {
      return null;
    }
    index += 1;
  }
  return null;
}

function redactKeyValues(text: string): string {
  let output = "";
  let cursor = 0;
  const lower = text.toLowerCase();
  while (cursor < text.length) {
    let found = -1;
    let key = "";
    for (const name of KEY_NAMES) {
      const at = lower.indexOf(name, cursor);
      if (at !== -1 && (found === -1 || at < found)) {
        found = at;
        key = name;
      }
    }
    if (found === -1) {
      output += text.slice(cursor);
      break;
    }
    const before = found === 0 ? "" : (text[found - 1] ?? "");
    const afterKey = text[found + key.length] ?? "";
    const quotedKey =
      (before === '"' && afterKey === '"') || (before === "'" && afterKey === "'");
    const bareKey = !/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(afterKey);
    if (!quotedKey && !bareKey) {
      output += text.slice(cursor, found + key.length);
      cursor = found + key.length;
      continue;
    }
    let index = found + key.length + (quotedKey ? 1 : 0);
    while (text[index] === " " || text[index] === "\t") {
      index += 1;
    }
    if (text[index] !== ":" && text[index] !== "=") {
      output += text.slice(cursor, found + key.length);
      cursor = found + key.length;
      continue;
    }
    index += 1;
    while (text[index] === " " || text[index] === "\t") {
      index += 1;
    }
    const quote = text[index] === '"' || text[index] === "'" ? text[index] : "";
    if (quote) {
      const parsed = readQuoted(text, index, quote);
      if (!parsed) {
        output += text.slice(cursor, index + 1);
        cursor = index + 1;
        continue;
      }
      output += `${text.slice(cursor, index + 1)}[redacted]${quote}`;
      cursor = parsed.end;
      continue;
    }
    let end = index;
    while (end < text.length && !/\s/.test(text[end] ?? "")) {
      end += 1;
    }
    if (end === index) {
      output += text.slice(cursor, index);
      cursor = index;
      continue;
    }
    output += `${text.slice(cursor, index)}[redacted]`;
    cursor = end;
  }
  return output;
}

export function redactSecrets(text: string): string {
  let output = redactPemBlocks(text);
  output = redactConnectionUrls(output);
  output = redactKeyValues(output);
  for (const pattern of PREFIX_PATTERNS) {
    output = output.replace(pattern, "[redacted]");
  }
  return output;
}

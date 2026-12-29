const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /(?:ghp|gho|ghs)_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b(?:api[_-]?key|secret|token|password)\s*[:=]\s*\S+/gi,
  /"(?:api[_-]?key|secret|token|password)"\s*:\s*"[^"]*"/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/gi,
];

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
    const endMarker = header.replace("BEGIN", "END");
    const end = text.indexOf(endMarker, headerEnd + 5);
    if (end === -1) {
      output += text.slice(cursor);
      break;
    }
    output += `${text.slice(cursor, start)}[redacted]`;
    cursor = end + endMarker.length;
  }
  return output;
}

export function redactSecrets(text: string): string {
  let output = redactPemBlocks(text);
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (match) => {
      if (match.includes("://") && match.endsWith("@")) {
        const schemeEnd = match.indexOf("://") + 3;
        const userEnd = match.indexOf(":", schemeEnd);
        return `${match.slice(0, userEnd + 1)}[redacted]@`;
      }
      if (match.startsWith('"')) {
        const colon = match.indexOf(":");
        return `${match.slice(0, colon + 1)} "[redacted]"`;
      }
      return "[redacted]";
    });
  }
  return output;
}

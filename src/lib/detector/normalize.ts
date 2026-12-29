export function rot13(text: string): string {
  return text.replace(/[A-Za-z]/g, (char) => {
    const base = char <= "Z" ? 65 : 97;
    return String.fromCharCode(((char.charCodeAt(0) - base + 13) % 26) + base);
  });
}

export function decodeLeet(text: string): string {
  return text
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/0/g, "o")
    .replace(/5/g, "s");
}

export function collapseSpacedLetters(text: string): string {
  return text.replace(/\b(?:[A-Za-z] ){3,}[A-Za-z]\b/g, (chunk) => chunk.replace(/ /g, ""));
}

export function decodeUrlish(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text.replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  }
}

export function decodeHexEscapes(text: string): string {
  return text.replace(/(?:\\x[0-9a-fA-F]{2})+/g, (chunk) => {
    const bytes = chunk.match(/[0-9a-fA-F]{2}/g) ?? [];
    return Buffer.from(bytes.map((hex) => Number.parseInt(hex, 16))).toString("utf8");
  });
}

export function decodeBase64Chunks(text: string): string[] {
  const decoded: string[] = [];
  const re = /(?:[A-Za-z0-9+/]{24,}={0,2})/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    try {
      const value = Buffer.from(match[0], "base64").toString("utf8");
      if (value && !value.includes("\uFFFD")) {
        decoded.push(value);
      }
    } catch {
      // Ignore invalid base64 chunks.
    }
  }
  return decoded;
}

export function detectionViews(content: string): string[] {
  const views = new Set<string>([
    content,
    decodeUrlish(content),
    decodeHexEscapes(content),
    decodeLeet(content),
    collapseSpacedLetters(content),
    collapseSpacedLetters(decodeLeet(content)),
    rot13(content),
    ...decodeBase64Chunks(content),
  ]);
  return [...views];
}

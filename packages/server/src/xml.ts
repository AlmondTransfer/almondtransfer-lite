// The little XML the S3 API needs. Its responses are flat, so a pattern per element is enough and no
// parser is bundled.

const named: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

function unescapeXml(text: string): string {
  return text.replace(
    /&(lt|gt|amp|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/g,
    (_entity, name: string) => {
      if (name.startsWith("#x"))
        return String.fromCodePoint(parseInt(name.slice(2), 16));
      if (name.startsWith("#"))
        return String.fromCodePoint(Number(name.slice(1)));
      return named[name] ?? "";
    },
  );
}

/** The text of every `<tag>…</tag>` in `xml`, in order, unescaped. */
export function xmlValues(xml: string, tag: string): string[] {
  const pattern = new RegExp(`<${tag}>([^<]*)</${tag}>`, "g");
  return [...xml.matchAll(pattern)].map((match) => unescapeXml(match[1] ?? ""));
}

export function escapeXml(text: string): string {
  return text.replace(/[<>&"']/g, (character) => {
    const entity = Object.keys(named).find((name) => named[name] === character);
    return `&${entity ?? "amp"};`;
  });
}

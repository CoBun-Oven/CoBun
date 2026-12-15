/** Match identifiers and unsegmented Chinese text without depending on the system locale. */
export function contextTerms(text: string): Set<string> {
  const words = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  return new Set([...words, ...hanPairs(text)]);
}

/** Overlapping Han pairs keep partial Chinese queries searchable without crossing punctuation. */
export function* hanPairs(text: string): Generator<string> {
  for (const match of text.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    let previous = "";
    for (const char of match[0]) {
      if (previous) yield previous + char;
      previous = char;
    }
  }
}

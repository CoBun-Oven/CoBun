/** Match identifiers and unsegmented Chinese text without depending on the system locale. */
export function contextTerms(text: string): Set<string> {
  const words = text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase().match(/[a-z0-9]{3,}|[\p{Script=Han}]{2,}/gu) ?? [];
  const result = new Set<string>();
  for (const word of words) {
    if (/^\p{Script=Han}/u.test(word)) {
      let previous = "";
      for (const char of word) {
        if (previous) result.add(previous + char);
        previous = char;
      }
    } else result.add(word);
  }
  return result;
}

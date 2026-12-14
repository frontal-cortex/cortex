// How a property key reads as a label: `days_left` is "Days left". The key
// stays what the file and the filters use; only the label a person reads
// changes. Pure, so it is tested without a DOM (displayName.test.ts).

/** A schema's own label when it has one; otherwise the key with `_` and `-`
 *  read as spaces and the first letter capitalised. A key someone already
 *  cased (`ISBN`, `Due date`, `dueDate`) keeps its casing — only separators
 *  are turned into spaces. */
export function displayName(key: string, label?: string | null): string {
  if (label && label.trim()) return label.trim();
  const words = key.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return key;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The same name mid-sentence ("No due date", "by due date"): separators
 *  read as spaces, the casing is the key's own. */
export function inlineName(key: string, label?: string | null): string {
  if (label && label.trim()) return label.trim();
  return key.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || key;
}

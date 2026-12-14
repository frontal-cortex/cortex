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

const IRREGULAR: Record<string, string> = { people: "person", children: "child", men: "man", women: "woman" };
/** Plural-looking words that are not plurals. */
const NOT_PLURAL = /(ss|us|is|news|series)$/i;
/** Collections whose rows are entries in something, not things of that name. */
const ENTRY_OF = /^(log|journal|diary|nutrition|training|reading|budget|content|income|inbox)$/i;

/** What one row of a collection is called, for "New task" and "No tasks yet":
 *  `tasks` → "task", `goal-milestones` → "goal milestone", `categories` →
 *  "category", `habit-log` → "habit log entry". A name that is not a plural
 *  names what the rows are entries in ("journal entry"). */
export function rowNoun(collection: string): string {
  const words = inlineName(collection).toLowerCase().split(" ");
  const last = words[words.length - 1] ?? "";
  let one = last;
  if (IRREGULAR[last]) one = IRREGULAR[last];
  else if (/[^aeiou]ies$/.test(last)) one = last.slice(0, -3) + "y";
  else if (/(ch|sh|x|ss)es$/.test(last)) one = last.slice(0, -2);
  else if (/s$/.test(last) && !NOT_PLURAL.test(last)) one = last.slice(0, -1);
  else if (ENTRY_OF.test(last)) one = `${last} entry`;
  return [...words.slice(0, -1), one].join(" ");
}

/** The label of a button that adds a row: "New task", or "New task in Doing"
 *  when the row lands in a group. Without a collection, "New row". */
export function newRowLabel(collection: string | null | undefined, group?: string | null): string {
  const noun = collection ? rowNoun(collection) : "row";
  return group ? `New ${noun} in ${group}` : `New ${noun}`;
}

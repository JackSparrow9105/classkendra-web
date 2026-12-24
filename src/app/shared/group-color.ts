/** One colour per class or batch, the same on every screen. Set the values in styles.scss (.tone-0 … .tone-5). */
export function groupTone(ids: string[], id: string): string {
  const i = [...ids].sort((a, b) => a.localeCompare(b)).indexOf(id);
  return `tone-${Math.max(0, i) % 6}`;
}

/** "Class 5 · A" -> "5A" for the big label on a card. Other names ("JEE Batch A", "UKG · B") stay as they are. */
export function shortGroupName(name: string): string {
  const m = /^Class (\d+)(?: · ([A-Z]))?$/.exec(name);
  return m ? m[1]! + (m[2] ?? '') : name;
}

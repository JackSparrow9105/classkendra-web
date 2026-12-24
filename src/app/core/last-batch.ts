/** The class the last student was added to (this device), so the next one starts there. */
const KEY = 'ck.lastStudentBatch';

export function lastBatch(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function rememberBatch(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* private mode */
  }
}

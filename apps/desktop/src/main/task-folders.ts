/**
 * Finds the absolute folders a task's text names outside the open project's folder.
 *
 * A task sometimes names another folder — a sibling project, a copy of the workspace — while the person has a
 * different folder open. KAI watches the open project's changes, starts its terminal there and keeps its notes
 * there, so real work done in the named folder reads as no work at all. This is the detection half of that warning:
 * a pure function that reads the task's text and reports the folders that are neither the open project nor inside
 * it, so the run can warn before it pays for planning.
 *
 * Windows paths compare case-insensitively and both slash directions read alike; Git-Bash `/c/...` paths fold to
 * `C:/...`. A path with spaces is only unambiguous inside quotes or backticks, so those are read whole; a bare
 * path stops at the first space, which is as much as plain text can promise. URLs (`http://`, `https://`, any
 * `scheme://`) are never paths. A path that names a file counts by its folder.
 *
 * A bare POSIX path is only read as a folder when it is clearly one: the Git-Bash drive form (`/c/...`) or a path
 * under a root every filesystem path starts from (`/home/`, `/Users/`, `/mnt/`, ...). A web app's routes (`/api/users`,
 * `/login`, `GET /settings`) are never folders. Each folder is reported as the task wrote it — its own casing and
 * slashes — while the comparison stays case-insensitive for Windows paths.
 */

/** Quoted or backticked spans: a path with spaces is only unambiguous inside them. */
const QUOTED_SPAN = /`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'/g;
/** A bare Windows path: a drive letter, a separator, then anything that is not whitespace or a quote. */
const WINDOWS_PATH = /\b[A-Za-z]:[\\/][^\s"'`<>|]*/g;
/**
 * The Git-Bash drive form of a Windows path, bare: `/c/...` and other `/<letter>/...`, not mid-word (so "and/or" is
 * not one), and never right after a `:` (so the `/Users/...` inside a forward-slash Windows path `C:/Users/...` is
 * not read a second time). At least one segment must follow the letter, so a lone `/c` is not a path.
 */
const MSYS_PATH = /(?<![\w/:])\/[A-Za-z](?:\/[^\s"'`<>|]*)+/g;
/**
 * A bare POSIX path, which a web app's task text is full of (`/api/users`, `/login`, `GET /settings`): only one
 * under a root a filesystem path is plainly under is read as a path. Same guards as the drive form above.
 */
const ROOTED_PATH = /(?<![\w/:])\/(?:home|Users|mnt|tmp|var|opt|etc|usr|srv|root|Volumes)(?:\/[^\s"'`<>|]*)*/g;
/** A last segment that reads as a file name (it has an extension) rather than as a folder. */
const FILE_SEGMENT = /\.[A-Za-z0-9]{1,16}$/;

function looksLikePath(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return false;
  return /^[a-z]:[\\/]/i.test(trimmed) || /^\/[^/\s]/.test(trimmed);
}

/** The form every path is compared in: forward slashes, no sentence punctuation, Git-Bash `/c/...` folded to `C:/...`, and Windows folded to lower case. */
function normalizeForCompare(raw: string): string {
  let text = raw.trim().replace(/\\/g, '/').replace(/[.,;:!?]+$/, '');
  const msys = /^\/([a-zA-Z])(\/|$)/.exec(text);
  if (msys) text = `${msys[1]}:/${text.slice(msys[0].length)}`;
  return /^[a-z]:\//i.test(text) ? text.toLowerCase() : text;
}

/** The open project's own folder: a folder by definition, so it is normalised but never read as a file. */
function rootFolder(projectRoot: string): string {
  const normalized = normalizeForCompare(projectRoot);
  return normalized.length > 3 ? normalized.replace(/\/+$/, '') : normalized;
}

/**
 * The folder a named path points at: the path itself when its last segment reads as a folder, and its parent when
 * the segment reads as a file. The warning is about where the work is, so a path to a file counts by its folder.
 */
function folderOf(normalized: string): string {
  const trimmed = normalized.replace(/\/+$/, '');
  if (!trimmed) return normalized;
  const cut = trimmed.lastIndexOf('/');
  if (!FILE_SEGMENT.test(trimmed.slice(cut + 1))) return trimmed;
  return cut > 0 ? trimmed.slice(0, cut) : trimmed.startsWith('/') ? '/' : trimmed;
}

function isInside(root: string, folder: string): boolean {
  return folder === root || folder.startsWith(root.endsWith('/') ? root : `${root}/`);
}

/**
 * The folder as the task wrote it, for the warning to read back: trimmed of closing sentence punctuation, and cut
 * back to its folder when the last segment reads as a file. Never re-cased or re-slashed — the task's own words.
 */
function folderAsWritten(raw: string): string {
  const cleaned = raw.trim().replace(/[.,;:!?]+$/, '');
  const lastSlash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (lastSlash < 0 || !FILE_SEGMENT.test(cleaned.slice(lastSlash + 1))) return cleaned;
  return cleaned.slice(0, lastSlash);
}

/** One named folder: the form the comparison and the de-duplication run on, and the task's own words for the warning. */
export interface ForeignFolder {
  /** The folder in the compared form (Windows paths folded to lower case), without a trailing file name. */
  compared: string;
  /** The folder as the task wrote it: its own casing and slashes, without a trailing file name. */
  asWritten: string;
}

/**
 * The distinct folders the task names that are neither the open project nor inside it, in the order the task names
 * them: the folder in the compared form (lower case for Windows paths) and the folder as the task wrote it. Empty
 * when the task names none, or when there is no project folder to compare against.
 */
export function foreignFolders(task: string, projectRoot: string): ForeignFolder[] {
  if (!task.trim() || !projectRoot.trim()) return [];
  const root = rootFolder(projectRoot);
  const candidates: Array<{ at: number; text: string }> = [];
  // Quoted or backticked spans, read whole: a path with spaces lives here.
  for (const span of task.matchAll(QUOTED_SPAN)) {
    const content = span[1] ?? span[2] ?? span[3] ?? '';
    if (looksLikePath(content)) candidates.push({ at: span.index ?? 0, text: content });
  }
  // Bare paths, outside the quoted spans (which are blanked, so a path inside quotes is not re-read as fragments).
  const outsideQuotes = task.replace(QUOTED_SPAN, (match) => ' '.repeat(match.length));
  for (const match of outsideQuotes.matchAll(WINDOWS_PATH)) candidates.push({ at: match.index ?? 0, text: match[0] });
  for (const match of outsideQuotes.matchAll(MSYS_PATH)) candidates.push({ at: match.index ?? 0, text: match[0] });
  for (const match of outsideQuotes.matchAll(ROOTED_PATH)) candidates.push({ at: match.index ?? 0, text: match[0] });
  candidates.sort((a, b) => a.at - b.at);
  const found: ForeignFolder[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const folder = folderOf(normalizeForCompare(candidate.text));
    if (!folder || isInside(root, folder) || seen.has(folder)) continue;
    seen.add(folder);
    found.push({ compared: folder, asWritten: folderAsWritten(candidate.text) });
  }
  return found;
}
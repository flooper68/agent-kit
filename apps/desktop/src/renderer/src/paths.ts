// Which words of a conversation are the path of a file.

/** The line in it is for people. No program here opens a file at one. */
const LINE = /(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)$/;
const withoutLine = (path: string) => path.replace(LINE, '');

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** The target of a Markdown link, if it is a file and no address. */
export function pathOfLink(target: string): string | null {
  if (!target || /^(#|\/\/)/.test(target)) return null;
  if (/^file:/i.test(target)) {
    const found = /^file:(?:\/\/(?:localhost)?)?(\/(?!\/).*)$/i.exec(target);
    return found ? withoutLine(decoded(found[1]!)) : null;
  }
  const path = withoutLine(target);
  // `notes.ts:12` has no scheme, `javascript:1` has one.
  if (/^[a-z][a-z\d+.-]*:/i.test(path)) return null;
  if (path === target || /[./]/.test(path)) return decoded(path);
  return null;
}

const KIND = /\.(?=[a-z\d]{1,10}$)\d*[a-z]/i;

/** Code in a line, if the whole of it looks like a path. */
export function pathInCode(code: string): string | null {
  const path = withoutLine(code);
  if (
    !path.includes('/') ||
    /[\n*<>|"'`$?{}()=;,]|:\/\/|^\/\/|^\s|\s$/.test(path)
  )
    return null;
  const last = path.slice(path.lastIndexOf('/') + 1);
  const named = KIND.test(last);
  // A command has options, or ends without a name of a file.
  if (/\s/.test(path) && (!named || /\s-|^[^/~.]/.test(path))) return null;
  // `/help` is a command of an agent.
  if (path.startsWith('/'))
    return named || path.indexOf('/', 1) > 0 ? path : null;
  return /^(~|\.{1,2})\//.test(path) || named ? path : null;
}

/** From the folder of the thread, without `.` and `..`. */
export function wholePath(folder: string, path: string) {
  if (path.startsWith('~')) return path;
  const parts: string[] = [];
  for (const part of (path.startsWith('/') ? path : `${folder}/${path}`).split(
    '/'
  ))
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  return `/${parts.join('/')}`;
}

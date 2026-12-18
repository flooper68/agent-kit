// Parses Keep a Changelog Markdown into structured releases for What's new.

export interface ChangelogSection {
  kind: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date?: string;
  sections: ChangelogSection[];
}

export const SEEN_VERSION_KEY = 'whats-new-seen';

export const APP_VERSION =
  typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';

/**
 * Parses Keep a Changelog Markdown (`## [0.4.0] - 2026-12-18`, `### Added`,
 * `- item` with wrapped continuation lines) into ordered releases. Empty
 * `[Unreleased]` sections are omitted.
 */
export function parseChangelog(raw: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = [];
  let current: ChangelogRelease | null = null;
  let section: ChangelogSection | null = null;
  let inBullet = false;

  for (const line of raw.split(/\r?\n/)) {
    // Comparison link definitions at the bottom of CHANGELOG.md.
    if (/^\[[^\]]+\]:\s+https?:\/\//.test(line)) break;

    if (!line.trim()) {
      inBullet = false;
      continue;
    }

    const releaseMatch = /^##\s+\[?([^\]\s]+)\]?(?:\s+-\s+(\S+))?\s*$/.exec(
      line
    );
    if (releaseMatch) {
      current = {
        version: releaseMatch[1]!,
        ...(releaseMatch[2] ? { date: releaseMatch[2] } : {}),
        sections: [],
      };
      section = null;
      inBullet = false;
      releases.push(current);
      continue;
    }

    if (!current) continue;

    const sectionMatch = /^###\s+(.+?)\s*$/.exec(line);
    if (sectionMatch) {
      section = { kind: sectionMatch[1]!, items: [] };
      current.sections.push(section);
      inBullet = false;
      continue;
    }

    const bulletMatch = /^-\s+(.+)$/.exec(line);
    if (bulletMatch) {
      if (!section) {
        section = { kind: 'Highlights', items: [] };
        current.sections.push(section);
      }
      section.items.push(bulletMatch[1]!.trim());
      inBullet = true;
      continue;
    }

    // Continuation line of a wrapped bullet item (including lazy unindented wraps).
    if (inBullet && section && section.items.length > 0) {
      const last = section.items.length - 1;
      section.items[last] = `${section.items[last]} ${line.trim()}`;
    }
  }

  return releases
    .map((r) => ({
      ...r,
      sections: r.sections.filter((s) => s.items.length > 0),
    }))
    .filter((r) => r.sections.length > 0);
}

let cached: ChangelogRelease[] | null = null;
export function getChangelog(): ChangelogRelease[] {
  if (!cached)
    cached =
      typeof __CHANGELOG__ === 'string' ? parseChangelog(__CHANGELOG__) : [];
  return cached;
}

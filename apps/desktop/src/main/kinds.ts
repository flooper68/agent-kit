import { extname } from 'node:path';

// What may happen to a file when a person clicks on its name in a conversation.
// The name was written by an agent, and an agent repeats what it has read. So a
// click never starts a program.

const words = (text: string) => new Set(text.trim().split(/\s+/));

/** They run, install something, or point to something else. */
const STARTS = words(`
  action alfredworkflow apk app appimage application bat bin bundle chm cmd com
  command cpl crx deb desktop dmg exe fileloc flatpak flatpakref gadget hta
  inetloc ipa iso jar jnlp kext lnk mobileconfig mpkg msi msix osax pkg plugin
  prefpane provisionprofile ps1 qlgenerator reg rpm run saver scf scpt scptd scr
  service shortcut snap terminal tool url vbe vbs vsix webloc wflow workflow wsf
  xpi`);

/** Their own program could run them. An editor only shows them. */
const SCRIPTS = words(`
  applescript bash csh fish ksh lua php pl py pyw rb sh tcl tcsh zsh`);

export type Way = 'show' | 'editor' | 'own';

/** After links are resolved. */
export function wayOf(
  path: string,
  { folder, runs }: { folder: boolean; runs: boolean }
): Way {
  const kind = extname(path).slice(1).toLowerCase();
  // A program for a Mac is a folder.
  if (STARTS.has(kind)) return 'show';
  if (folder) return 'own';
  if (SCRIPTS.has(kind)) return 'editor';
  if (!kind) return runs ? 'show' : 'editor';
  return 'own';
}

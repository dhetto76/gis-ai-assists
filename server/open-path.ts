import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { currentAllowedFolders, isInside, normaliseFolder } from './allowed-folders.js';

/**
 * Checks a path a person clicked and gives what Windows Explorer should show: a folder is opened, a file is selected in
 * its folder. The file itself is never opened, so clicking a script or program from an AI reply cannot run it.
 */
export async function explorerTarget(input: string, allowed = currentAllowedFolders()) {
  const full = /["<>|?*\0\r\n]/.test(input) ? '' : normaliseFolder(input);
  if (!full || /^\\\\[.?]\\/.test(full)) throw new Error('This is not a full file or folder path.');
  // Windows signs in to the server of a network path. A text from outside could name one on the internet (\\host.example\x,
  // \\host@80\x), so those are opened only inside an allowed folder; plain names on the local network are fine.
  const server = /^\\\\([^\\]+)/.exec(full)?.[1];
  if (server && /[.@:]/.test(server) && !allowed.some((f) => isInside(full, f))) throw new Error(`${full} is on another network. Add it in Settings › Allowed folders to open it from here.`);
  const found = await stat(full).catch((e: NodeJS.ErrnoException) => { throw new Error(e.code === 'EPERM' || e.code === 'EACCES' ? `${config.user} has no access to ${full}.` : `${full} was not found on ${config.machine}. It may be on another machine, or moved.`); });
  const folder = found.isDirectory();
  // Quoted by hand: Explorer reads its own command line and does not take Node's quoting of /select,"…".
  const shown = path.parse(full).root === full && /^[A-Z]:\\$/i.test(full) ? full : `"${full.replace(/\\+$/, '')}"`;
  return { path: full, folder, argument: folder ? shown : `/select,${shown}` };
}

/** Shows a file or folder in Windows Explorer on this machine. */
export async function openInExplorer(input: string) {
  if (process.platform !== 'win32') throw new Error('Windows Explorer is only on Windows machines.');
  const target = await explorerTarget(input);
  const explorer = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(explorer, [target.argument], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' });
    child.once('error', reject); child.once('spawn', () => { child.unref(); resolve(); }); // its exit code is 1 even when it worked
  });
  return { path: target.path, folder: target.folder };
}

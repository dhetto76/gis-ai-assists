import { access } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

/**
 * Finds the AI command the way Windows does (PATH + PATHEXT). npm installs `claude` as a `claude.cmd` shim,
 * which Node cannot start without a shell, so .cmd/.bat files run through the shell with quoted arguments.
 */
export async function resolveHostCommand(command: string, args: string[], env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform) {
  const quote = (s: string) => /[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  // One pre-quoted command line: Node deprecates passing separate args together with shell: true.
  const viaShell = (file: string) => ({ command: [file, ...args].map(quote).join(' '), args: [] as string[], shell: true });
  if (platform !== 'win32') return { command, args, shell: false };
  if (path.extname(command)) return /\.(cmd|bat)$/i.test(command) ? viaShell(command) : { command, args, shell: false };
  const dirs = path.dirname(command) !== '.' ? [''] : (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of dirs) for (const ext of exts) {
    const file = path.join(dir, command + ext);
    if (await access(file).then(() => true, () => false)) return /\.(cmd|bat)$/i.test(ext) ? viaShell(file) : { command: file, args, shell: false };
  }
  return { command, args, shell: false };
}

/** Stops the AI command and everything it started. With a .cmd shim, child.kill() would stop only cmd.exe. */
export function killTree(child: ChildProcess) {
  if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  else child.kill();
}

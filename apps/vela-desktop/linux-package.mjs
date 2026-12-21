import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function desktopPackageOptions(args, platform) {
  const targets = ['--mac', '--linux'].filter(target => args.includes(target));
  if (!targets.length) targets.push(platform === 'darwin' ? '--mac' : '--linux');

  const option = args.find(arg => arg.startsWith('--native-linux='));
  const input = option?.slice('--native-linux='.length);
  if (!targets.includes('--linux')) return { targets, nativeLinux: input };

  if (args.includes('--browser-only')) {
    if (option) throw new Error('Choose either --browser-only or --native-linux=<dir> for Linux packaging');
    return { targets, nativeLinux: undefined };
  }
  if (!input) {
    throw new Error('Linux packaging requires --native-linux=<dir> with an audited mpv payload. Use --browser-only for an intentional browser-only package.');
  }

  const dir = resolve(input);
  const helper = statSync(join(dir, 'vela-mpv'), { throwIfNoEntry: false });
  if (!helper?.isFile() || (helper.mode & 0o111) === 0) {
    throw new Error(`Invalid Linux native payload at ${dir}: expected an executable vela-mpv file`);
  }
  const lib = join(dir, 'lib');
  if (!statSync(lib, { throwIfNoEntry: false })?.isDirectory() ||
      !readdirSync(lib).some(name => name.startsWith('libmpv.so') &&
        statSync(join(lib, name), { throwIfNoEntry: false })?.isFile())) {
    throw new Error(`Invalid Linux native payload at ${dir}: expected a lib/libmpv.so* file`);
  }
  if (!statSync(join(dir, 'notices'), { throwIfNoEntry: false })?.isDirectory() ||
      !statSync(join(dir, 'notices', 'mpv-build-options.json'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Invalid Linux native payload at ${dir}: expected notices/mpv-build-options.json`);
  }
  return { targets, nativeLinux: dir };
}

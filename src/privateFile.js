import { promises as fs } from 'node:fs';
import path from 'node:path';

// Replaces `file` with `text`, readable by the owner only: for files that hold
// a secret.
export async function writePrivate(file, text) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${process.pid}.${path.parse(file).name}.tmp`);
  await fs.writeFile(tmp, text, { mode: 0o600 });
  // `mode` only applies when writeFile creates the file (and is masked by the
  // umask), so pin it explicitly before the rename publishes it.
  await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, file);
}

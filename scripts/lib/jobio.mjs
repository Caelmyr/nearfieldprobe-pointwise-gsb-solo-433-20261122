// Filesystem helpers for the Bit Slip press job runners.
// Artifacts are evidence: every written file is hashed into a manifest and
// signed/pressed work-order files are write-once (later runs must not cover
// an already completed work order).
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

export class JobStore {
  constructor(root, {manifestName = 'MANIFEST-press.json'} = {}) {
    this.root = root;
    this.manifestName = manifestName;
    this.files = [];
  }

  resolve(rel) {
    return join(this.root, rel);
  }

  exists(rel) {
    return existsSync(this.resolve(rel));
  }

  read(rel, encoding = 'utf8') {
    return readFileSync(this.resolve(rel), encoding);
  }

  /**
   * Write an artifact. By default refuses to overwrite a different existing
   * file (write-once evidence). Pass {overwrite:true} for regenerable files
   * such as the run manifest itself.
   */
  write(rel, content, {overwrite = false, binary = false, role = 'artifact'} = {}) {
    const abs = this.resolve(rel);
    const payload = binary ? content : (typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
    if (existsSync(abs) && !overwrite) {
      const existing = readFileSync(abs);
      const incoming = binary ? payload : Buffer.from(payload);
      if (existing.equals(incoming)) {
        return {rel, sha256: sha256(existing), bytes: existing.length, status: 'unchanged', role};
      }
      throw new Error(`Refusing to overwrite existing evidence file ${rel}. The workflow never overwrites a completed work order; to regenerate the whole evidence tree run the runner with --reset, or write a new job id/directory.`);
    }
    mkdirSync(dirname(abs), {recursive: true});
    writeFileSync(abs, payload);
    const buffer = binary ? payload : Buffer.from(payload);
    const entry = {rel, role, bytes: buffer.length, sha256: sha256(buffer), writtenAt: new Date().toISOString()};
    const previous = this.files.find((f) => f.rel === rel);
    if (previous) Object.assign(previous, entry); else this.files.push(entry);
    return {...entry, status: 'written'};
  }

  writeJson(rel, object, options = {}) {
    return this.write(rel, JSON.stringify(object, null, 2) + '\n', {...options, role: options.role ?? 'json-record'});
  }

  writeCsv(rel, text, options = {}) {
    return this.write(rel, text, {...options, role: options.role ?? 'csv'});
  }

  writePng(rel, buffer, options = {}) {
    return this.write(rel, buffer, {...options, binary: true, role: options.role ?? 'png-plate'});
  }

  manifest(extra = {}) {
    return {
      schema: 'bit-slip-job-manifest@1',
      generatedAt: new Date().toISOString(),
      root: this.root,
      fileCount: this.files.length,
      files: [...this.files].sort((a, b) => a.rel.localeCompare(b.rel)),
      ...extra,
    };
  }

  writeManifest(extra = {}) {
    return this.writeJson(this.manifestName, this.manifest(extra), {overwrite: true, role: 'manifest'});
  }

  /** Copy a file from outside the store into the store (used for handoff). */
  copyInto(srcAbs, rel, options = {}) {
    const buffer = readFileSync(srcAbs);
    return this.write(rel, buffer, {...options, binary: true});
  }

  relativeToRoot(abs) {
    return relative(this.root, abs);
  }
}

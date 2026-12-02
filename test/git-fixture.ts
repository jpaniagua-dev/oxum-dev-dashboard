import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * A real repository with a real origin, built once per test file and copied for every test.
 *
 * Every `git` call is a process, and on a Windows machine whose antivirus inspects each one that is
 * a few hundred milliseconds, more under the parallel load of a full run. Rebuilding the same origin
 * and clone before each test spent most of the suite's time and pushed the hooks past their timeout.
 * A directory copy starts no process, and each test still gets a repository nobody else has moved.
 */

export interface GitFixture {
  readonly root: string;
  readonly origin: string;
  readonly repo: string;
}

/** A bare `origin.git` on `main` and its clone `web-app`, with a committer identity set. */
export function buildFixture(prefix: string): GitFixture {
  const fixture = pathsOf(mkdtempSync(join(tmpdir(), prefix)));
  execFileSync('git', ['init', '--bare', '--initial-branch=main', fixture.origin], { windowsHide: true });
  execFileSync('git', ['clone', fixture.origin, fixture.repo], { windowsHide: true, stdio: 'pipe' });
  execFileSync('git', ['-C', fixture.repo, 'config', 'user.email', 'dev@example.com'], { windowsHide: true });
  execFileSync('git', ['-C', fixture.repo, 'config', 'user.name', 'Dev'], { windowsHide: true });
  return fixture;
}

/** A fresh copy of `template` whose clone points at its own copied origin, not the template's. */
export function copyFixture(template: GitFixture, prefix: string): GitFixture {
  const copy = pathsOf(mkdtempSync(join(tmpdir(), prefix)));
  cpSync(template.root, copy.root, { recursive: true });
  // The clone's config holds the origin's absolute path, backslashes escaped: left alone, every
  // copy would push into the template's origin and the tests would see each other's refs.
  const config = join(copy.repo, '.git', 'config');
  const escape = (path: string): string => path.replaceAll('\\', '\\\\');
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replaceAll(escape(template.root), escape(copy.root)),
    'utf8',
  );
  return copy;
}

function pathsOf(root: string): GitFixture {
  return { root, origin: join(root, 'origin.git'), repo: join(root, 'web-app') };
}

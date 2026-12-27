import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The version shown in the app, worked out at build time: the latest tag at or before the
// commit being built (so untagged commits show the last release, e.g. v0.7.1).
//   1. from the local clone (git describe),
//   2. otherwise from the GitHub API (Cloudflare Workers Builds may clone without tags),
//   3. otherwise package.json's version plus the short commit id, marked as a dev build.

const REPO = 'jackrschumacher/findabeach';

function git(cmd: string): string | undefined {
  try { return execSync(`git ${cmd}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || undefined; }
  catch { return undefined; }
}

interface Found { tag: string; ahead: number }

/** Latest tag reachable from HEAD, and how many commits HEAD is past it. */
function tagFromGit(): Found | undefined {
  const tag = git('describe --tags --abbrev=0 HEAD');
  if (!tag) return undefined;
  return { tag, ahead: Number(git(`rev-list --count ${tag}..HEAD`) ?? 0) };
}

const semver = (t: string) => (t.match(/\d+/g) ?? []).map(Number);
const newer = (a: string, b: string) => {
  const x = semver(a), y = semver(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

/** The same from the GitHub API: the newest tag (by version number) that the commit is at or after. */
async function tagFromGitHub(sha: string): Promise<Found | undefined> {
  try {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'findabeach-build' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const get = (path: string) => fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers, signal: AbortSignal.timeout(8000) });
    const res = await get('tags?per_page=100');
    if (!res.ok) return undefined;
    const tags = ((await res.json()) as { name: string; commit: { sha: string } }[]).sort((a, b) => newer(a.name, b.name));
    const exact = tags.find((t) => t.commit.sha === sha);
    if (exact) return { tag: exact.name, ahead: 0 };
    for (const t of tags.slice(0, 10)) {
      const c = await get(`compare/${t.commit.sha}...${sha}`);
      if (!c.ok) continue;
      const d = (await c.json()) as { status: string; ahead_by: number };
      if (d.status === 'ahead' || d.status === 'identical') return { tag: t.name, ahead: d.ahead_by };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function resolveVersion() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA || git('rev-parse HEAD') || '';
  const short = sha.slice(0, 7);
  const found = tagFromGit() ?? (sha ? await tagFromGitHub(sha) : undefined);
  if (found) return { version: found.tag, commit: short, tagged: found.ahead === 0, ahead: found.ahead };
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')).version as string;
  return { version: `v${pkg}-dev${short ? '+' + short : ''}`, commit: short, tagged: false, ahead: 0 };
}

export default defineConfig(async () => {
  const v = await resolveVersion();
  console.log(`findabeach version: ${v.version}${v.ahead ? ` (+${v.ahead} commit${v.ahead === 1 ? '' : 's'}, ${v.commit})` : ''}`);
  return {
    define: {
      __APP_VERSION__: JSON.stringify(v.version),
      __APP_COMMIT__: JSON.stringify(v.commit),
      __APP_TAGGED__: JSON.stringify(v.tagged),
      __APP_AHEAD__: JSON.stringify(v.ahead),
    },
  };
});

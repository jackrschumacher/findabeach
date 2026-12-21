import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The version shown in the app, worked out at build time:
//   1. a git tag on the commit being built (local clone),
//   2. otherwise a tag on that commit according to the GitHub API
//      (Cloudflare Workers Builds may clone without tags),
//   3. otherwise package.json's version plus the short commit id, marked as a dev build.

const REPO = 'jackrschumacher/findabeach';

function git(cmd: string): string | undefined {
  try { return execSync(`git ${cmd}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || undefined; }
  catch { return undefined; }
}

async function tagFromGitHub(sha: string): Promise<string | undefined> {
  try {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'findabeach-build' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const res = await fetch(`https://api.github.com/repos/${REPO}/tags?per_page=100`, { headers, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return undefined;
    const tags = (await res.json()) as { name: string; commit: { sha: string } }[];
    return tags.find((t) => t.commit.sha === sha)?.name;
  } catch {
    return undefined;
  }
}

async function resolveVersion() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA || git('rev-parse HEAD') || '';
  const short = sha.slice(0, 7);
  const tag = git('describe --tags --exact-match HEAD') || (sha ? await tagFromGitHub(sha) : undefined);
  if (tag) return { version: tag, commit: short, tagged: true };
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')).version as string;
  return { version: `v${pkg}-dev${short ? '+' + short : ''}`, commit: short, tagged: false };
}

export default defineConfig(async () => {
  const v = await resolveVersion();
  console.log(`findabeach version: ${v.version}`);
  return {
    define: {
      __APP_VERSION__: JSON.stringify(v.version),
      __APP_COMMIT__: JSON.stringify(v.commit),
      __APP_TAGGED__: JSON.stringify(v.tagged),
    },
  };
});

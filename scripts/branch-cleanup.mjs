/**
 * Deletes branches whose work is in `main` (Actions, "Clean up merged branches"; owner, 27 Dec 2026).
 *
 *   node scripts/branch-cleanup.mjs            only lists them
 *   DELETE=true node scripts/branch-cleanup.mjs   deletes them
 *
 * A branch goes only when a pull request into `main` merged exactly the commit it still points at, more than a day ago.
 * GitHub keeps that commit with the pull request, which can restore the branch.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY_MS = 86_400_000;
/** Branches that robots write to again and again. */
const STANDING = /^(?:main$|automation\/)/;

/** @returns {{ remove: Array<{ name: string, sha: string, number: number }>, keep: Record<string, number> }} */
export function mergedBranches({ branches, pulls, repo, now = Date.now() }) {
  const inUse = new Set(pulls.filter(pull => pull.state === 'open').flatMap(pull => [pull.head.ref, pull.base.ref]));
  const merged = new Map(pulls.filter(pull => pull.merged_at && pull.base.ref === 'main' && pull.head.repo?.full_name === repo)
    .map(pull => [`${pull.head.ref} ${pull.head.sha}`, pull]));
  const remove = [];
  const keep = {};
  for (const { name, commit, protected: guarded } of branches) {
    const pull = merged.get(`${name} ${commit.sha}`);
    const reason = STANDING.test(name) || guarded ? 'main, protected or used by a robot'
      : inUse.has(name) ? 'an open pull request uses it'
        : !pull ? 'not merged into main, or changed after the merge'
          : now - Date.parse(pull.merged_at) < DAY_MS ? 'merged in the last day' : null;
    if (reason) keep[reason] = (keep[reason] ?? 0) + 1;
    else remove.push({ name, sha: commit.sha, number: pull.number });
  }
  return { remove, keep };
}

/** The lease makes GitHub refuse a branch that moved since it was looked at. */
export const deleteArguments = branches => ['push', '--porcelain',
  ...branches.map(({ name, sha }) => `--force-with-lease=refs/heads/${name}:${sha}`), 'origin',
  ...branches.map(({ name }) => `:refs/heads/${name}`)];

async function everyPage(path) {
  const rows = [];
  for (let page = 1; ; page++) {
    const answer = await fetch(`https://api.github.com/repos/${process.env.REPO}/${path}per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' },
    });
    // a list that is not whole could miss an open pull request, so nothing is deleted
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status} for ${path}`);
    const found = await answer.json();
    rows.push(...found);
    if (found.length < 100) return rows;
  }
}

async function main() {
  const really = process.env.DELETE === 'true';
  // the branches first: a pull request opened while they are read is still seen
  const branches = await everyPage('branches?');
  const { remove, keep } = mergedBranches({ branches, pulls: await everyPage('pulls?state=all&'), repo: process.env.REPO });
  let gone = 0;
  if (really) {
    const secret = Buffer.from(`x-access-token:${process.env.GH_TOKEN}`).toString('base64');
    const env = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${secret}` };
    for (let at = 0; at < remove.length; at += 50) {
      const push = spawnSync('git', deleteArguments(remove.slice(at, at + 50)), { encoding: 'utf8', env }); // NOSONAR: S4036 — CI runner's own PATH
      gone += (push.stdout.match(/^-\t/gm) ?? []).length;
      if (push.status !== 0) console.error(push.stdout.split('\n').filter(line => line.startsWith('!')).join('\n'), push.stderr);
    }
  }
  const lines = [
    really ? `## ${gone} of ${remove.length} branches deleted` : `## ${remove.length} branches can be deleted. Nothing was deleted.`,
    ...(really ? [] : ['To delete them: "Run workflow" again, with the box ticked.']), '',
    ...Object.entries(keep).map(([reason, count]) => `- kept, ${reason}: ${count}`), '',
    '| Branch | Pull request | Commit |', '|---|---|---|',
    ...remove.map(({ name, sha, number }) => `| ${name} | #${number} | ${sha} |`),
  ];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  if (really && gone !== remove.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

/**
 * Deletes branches whose work is in `main` (Actions, "Clean up merged branches"; owner, 27 Dec 2026).
 *
 *   node scripts/branch-cleanup.mjs            only lists them
 *   DELETE=true node scripts/branch-cleanup.mjs   deletes them
 *
 * A branch goes only when nothing in it moved for a day and one of these is true:
 *   - a pull request into `main`, merged more than a day ago, has every commit of it (on its own, or joined into a
 *     bigger one). GitHub keeps those commits with the pull request, which can restore the branch;
 *   - joining it to `main` would change no file;
 *   - it is a candidate from "visual baselines" (visual-baselines/<run>), which that workflow can make again.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY_MS = 86_400_000;
/** Branches that robots write to again and again. */
const STANDING = /^(?:main$|code-count$|automation\/)/;
const PICTURES = /^visual-baselines\/\d+$/;

/** The merged pull requests old enough to count: a later push to their branch had a day to show up. */
export const settledPulls = (pulls, now = Date.now()) => pulls
  .filter(pull => pull.merged_at && pull.base.ref === 'main' && now - Date.parse(pull.merged_at) >= DAY_MS);

/**
 * `facts` says for a commit when it was made, if a settled pull request has it, and if it would change `main`.
 * @returns {{ remove: Array<{ name: string, sha: string, why: string }>, keep: Record<string, number> }}
 */
export function branchesToRemove({ branches, pulls, facts, now = Date.now() }) {
  const inUse = new Set(pulls.filter(pull => pull.state === 'open').flatMap(pull => [pull.head.ref, pull.base.ref]));
  const remove = [];
  const keep = {};
  for (const { name, commit, protected: guarded } of branches) {
    const known = facts.get(commit.sha);
    const why = known?.inMerged ? 'inside a merged pull request'
      : known?.changesNothing ? 'joining it to main changes nothing'
        : PICTURES.test(name) ? 'candidate pictures' : null;
    const reason = STANDING.test(name) || guarded ? 'main, protected or used by a robot'
      : inUse.has(name) ? 'an open pull request uses it'
        : !known || !why ? 'may have something that main does not have'
          : now - known.madeAt < DAY_MS ? 'changed in the last day' : null;
    if (reason) keep[reason] = (keep[reason] ?? 0) + 1;
    else remove.push({ name, sha: commit.sha, why });
  }
  return { remove, keep };
}

function git(args, { cwd, input, allowed = [0] } = {}) {
  const run = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 1 << 30 }); // NOSONAR: S4036 — CI runner's own PATH
  if (!allowed.includes(run.status)) throw new Error(`git ${args[0]} failed: ${run.stderr}`);
  return run;
}

/** Reads the facts from git. The commits of the branches and of the settled pull requests are fetched first. */
export function readFacts({ branches, pulls, now = Date.now(), cwd }) {
  const heads = settledPulls(pulls, now).map(pull => pull.number);
  const specs = ['+refs/heads/main:refs/clean/main', ...branches.map(({ name }) => `+refs/heads/${name}:refs/clean/branch/${name}`),
    ...heads.map(number => `+refs/pull/${number}/head:refs/clean/pull/${number}`)];
  git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--stdin', 'origin'], { cwd, input: specs.join('\n') });
  const inMerged = heads.length ? new Set(git(['rev-list', '--glob=refs/clean/pull/*'], { cwd }).stdout.split('\n')) : new Set();
  const mainTree = git(['rev-parse', 'refs/clean/main^{tree}'], { cwd }).stdout.trim();
  return new Map(branches.map(({ name, commit: { sha } }) => {
    const madeAt = Number(git(['log', '-1', '--format=%ct', sha], { cwd }).stdout) * 1000;
    // the comparison takes a second each, so only where the answer matters
    if (inMerged.has(sha) || PICTURES.test(name)) return [sha, { madeAt, inMerged: inMerged.has(sha), changesNothing: false }];
    // 1 is a conflict: then it does change something
    const joined = git(['merge-tree', '--write-tree', '--name-only', '--allow-unrelated-histories', 'refs/clean/main', sha], { cwd, allowed: [0, 1] });
    return [sha, { madeAt, inMerged: false, changesNothing: joined.status === 0 && joined.stdout.split('\n')[0] === mainTree }];
  }));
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
  const pulls = await everyPage('pulls?state=all&');
  const { remove, keep } = branchesToRemove({ branches, pulls, facts: readFacts({ branches, pulls }) });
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
    '| Branch | Why | Commit |', '|---|---|---|',
    ...remove.map(({ name, sha, why }) => `| ${name} | ${why} | ${sha} |`),
  ];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  if (really && gone !== remove.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

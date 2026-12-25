#!/usr/bin/env node
/**
 * H-31: when a CI unit shard freezes, show where every test process is stuck.
 *
 * Started in the background next to the test run:
 *
 *   node scripts/ci-hang-snapshot.mjs 20 $$ &
 *
 * After the given number of minutes (set below the job's `timeout-minutes`), it sends SIGUSR2 to
 * every Node process started under the given root pid (the step's shell), and nothing else. The test run is started with
 * `NODE_OPTIONS=--report-on-signal --report-signal=SIGUSR2 --report-directory=<dir>`, so each process
 * writes a diagnostic report. This script
 * then prints, for each report, the command line (which test file) and its JavaScript stack, as one
 * GitHub annotation per process plus the full stacks in the log.
 *
 * A process that is stuck in a loop, or while closing down, writes none: for those it prints what each thread does and,
 * for a loop, the line it is at.
 *
 * It changes nothing about the tests: no timeout is raised, nothing is skipped or retried. A shard
 * that finishes before the deadline never sees it (the job ends and the background process with it).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

/** The lines worth printing from one diagnostic report. */
export function summariseReport(report) {
  const header = report?.header ?? {};
  const command = Array.isArray(header.commandLine) ? header.commandLine.join(' ') : '(unknown command)';
  const testFile = testFileIn(command);
  const stack = report?.javascriptStack ?? {};
  const frames = Array.isArray(stack.stack) ? stack.stack.map(line => String(line).trim()) : [];
  return {
    pid: header.processId ?? null,
    testFile,
    command,
    message: String(stack.message ?? ''),
    frames,
  };
}

/** One GitHub annotation line naming the stuck file and its top frame. */
export function annotationFor(summary) {
  const where = summary.testFile ? `file=${summary.testFile},` : '';
  const top = summary.frames[0] ?? summary.message ?? 'no JavaScript frame';
  const text = `process ${summary.pid ?? '?'} stuck at: ${top}`.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return `::error ${where}title=Unit shard hang snapshot (H-31)::${text}`;
}

/**
 * The Node processes started under `rootPid` (its children, their children, …), read from /proc.
 * Only these are signalled: nothing else on the machine is touched.
 */
/**
 * Newer Node (24) renames its main thread to `MainThread`, so the `stat` name alone is not enough:
 * prefer the executable behind `/proc/<pid>/exe`, and fall back to the thread name.
 */
export function isNodeProcess(pid, threadName, procDir = '/proc') {
  try {
    if (/^node(?:js)?(?:\d+)?$/.test(path.basename(readlinkSync(path.join(procDir, String(pid), 'exe'))))) return true;
  } catch {
    // not readable (or ended): use the thread name
  }
  return threadName === 'node' || threadName === 'MainThread';
}

const TEST_SUFFIXES = ['.test.tsx', '.test.ts', '.test.mjs', '.test.js'];

/** The first test file named on a command line (split on whitespace: no backtracking regex). */
export function testFileIn(command) {
  return String(command ?? '').split(/\s/).find(word => TEST_SUFFIXES.some(suffix => word.endsWith(suffix))) ?? null;
}

export function descendantNodePids(rootPid, procDir = '/proc') {
  const parentOf = new Map();
  const nameOf = new Map();
  for (const entry of readdirSync(procDir)) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(path.join(procDir, entry, 'stat'), 'utf8');
      const close = stat.lastIndexOf(')');
      const name = stat.slice(stat.indexOf('(') + 1, close);
      const fields = stat.slice(close + 2).split(' ');
      parentOf.set(Number(entry), Number(fields[1]));
      nameOf.set(Number(entry), name);
    } catch {
      // the process ended while we read it
    }
  }
  const found = [];
  for (const [pid] of parentOf) {
    if (pid === process.pid || !isNodeProcess(pid, nameOf.get(pid), procDir)) continue;
    for (let up = parentOf.get(pid), hops = 0; up && hops < 64; up = parentOf.get(up), hops++) {
      if (up === rootPid) {
        found.push(pid);
        break;
      }
    }
  }
  return found.sort((a, b) => a - b);
}

async function main() {
  const minutes = Number(process.argv[2]);
  const rootPid = Number(process.argv[3]);
  const dir = process.env.LF_HANG_REPORT_DIR || 'hang-reports';
  if (!Number.isFinite(minutes) || minutes <= 0 || !Number.isInteger(rootPid) || rootPid <= 1) {
    console.error('usage: node scripts/ci-hang-snapshot.mjs <minutes> <root pid>');
    process.exit(2);
  }
  await new Promise(resolve => setTimeout(resolve, minutes * 60_000));

  // Node's --report-directory does not create the directory; without it every report is lost.
  mkdirSync(dir, { recursive: true });
  const pids = descendantNodePids(rootPid);
  console.log(`::warning title=Unit shard hang snapshot (H-31)::still running after ${minutes} min; asking ${pids.length} Node processes for a report`);
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGUSR2');
    } catch {
      // the process ended in between: nothing to report
    }
  }
  await new Promise(resolve => setTimeout(resolve, 15_000));

  const reports = existsSync(dir) ? readdirSync(dir).filter(file => file.endsWith('.json')).sort() : [];
  const reported = new Set();
  for (const name of reports) {
    let report;
    try {
      report = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
    } catch (error) {
      console.log(`${name}: unreadable report (${error instanceof Error ? error.message : String(error)})`);
      continue;
    }
    const summary = summariseReport(report);
    reported.add(summary.pid);
    console.log(annotationFor(summary));
    console.log(`--- ${name}: pid ${summary.pid}, ${summary.command}`);
    for (const frame of summary.frames.slice(0, 40)) console.log(`    ${frame}`);
    for (const handle of waitingOn(report)) console.log(`    waiting on: ${handle}`);
  }
  // Node writes a report only when its event loop gets a turn. A process that answered nothing either runs code that
  // never yields, or is stuck closing down after its last test: the processor time it uses tells which.
  for (const pid of pids.filter(pid => !reported.has(pid))) {
    const command = commandOf(pid);
    const threads = await threadsOf(pid);
    if (!threads.length) continue; // it ended in between
    const busy = threads[0].ticks > 0;
    console.log(silentAnnotation(pid, command, busy));
    for (const thread of threads) console.log(`    thread ${thread.name}: ${thread.state}, ${thread.ticks} ticks in a second, waits in ${thread.waitsIn}`);
    for (const frame of busy ? await pausedStack(pid, command) : nativeStack(pid)) console.log(`    ${frame}`);
  }
}

/** The active handles (timers, sockets, child processes) an idle process is still waiting on. */
export function waitingOn(report) {
  const handles = Array.isArray(report?.libuv) ? report.libuv : [];
  return handles
    .filter(handle => handle && handle.is_active && handle.type !== 'async' && handle.type !== 'signal')
    .map(handle => [handle.type, handle.remoteEndpoint ? JSON.stringify(handle.remoteEndpoint) : '', handle.timeout != null ? `timeout ${handle.timeout} ms` : '']
      .filter(Boolean)
      .join(' '));
}

/** The annotation for a process that wrote no report: its event loop never got a turn. */
export function silentAnnotation(pid, command, busy) {
  const testFile = testFileIn(command);
  const where = testFile ? `file=${testFile},` : '';
  const why = busy
    ? 'it is running synchronous code that never yields (a busy loop)'
    : 'it uses no processor time: it waits without an event loop, as when it is stuck closing down after its last test';
  return `::error ${where}title=Unit shard hang snapshot (H-31)::process ${pid} wrote no report: ${why}`;
}

/** The threads of a process, the main one first: state, processor time used in one second, and the kernel call it waits in. */
async function threadsOf(pid) {
  const read = () => {
    const threads = new Map();
    try {
      for (const id of readdirSync(`/proc/${pid}/task`)) {
        const dir = `/proc/${pid}/task/${id}`;
        const stat = readFileSync(`${dir}/stat`, 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        let waitsIn = '?';
        try { waitsIn = readFileSync(`${dir}/wchan`, 'utf8') || '?'; } catch { /* the kernel does not say */ }
        threads.set(id, { name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')), state: fields[0], ticks: Number(fields[11]) + Number(fields[12]), waitsIn });
      }
    } catch {
      // the process or the thread ended while we read it
    }
    return threads;
  };
  const before = read();
  await new Promise(resolve => setTimeout(resolve, 1000));
  return [...read()].sort(([a], [b]) => Number(b === String(pid)) - Number(a === String(pid)))
    .map(([id, thread]) => ({ ...thread, ticks: thread.ticks - (before.get(id)?.ticks ?? 0) }));
}

/**
 * Where a busy process is: SIGUSR1 starts Node's own debugger inside it, also in the middle of a loop, and a pause
 * answers with the stack. The process is stuck already and its job is about to be stopped, so nothing is lost.
 */
async function pausedStack(pid, command) {
  try {
    process.kill(pid, 'SIGUSR1');
    await new Promise(resolve => setTimeout(resolve, 1000));
    // the debugger's fixed local address; a second busy process cannot have it as well, and then says so below
    const [target] = await (await fetch('http://127.0.0.1:9229/json/list', { signal: AbortSignal.timeout(5000) })).json();
    // Node titles it by the file it runs, or by its process id without one
    if (!String(target.title).endsWith(`[${pid}]`) && !command.includes(path.basename(target.title))) return ['no stack: another process holds the debugger'];
    return await new Promise(resolve => {
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      const finish = frames => { clearTimeout(timer); socket.close(); resolve(frames); };
      const timer = setTimeout(() => finish(['no stack: it did not pause, so it is busy outside JavaScript']), 10_000);
      socket.onerror = () => finish(['no stack: the debugger did not answer']);
      socket.onopen = () => {
        socket.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }));
        socket.send(JSON.stringify({ id: 2, method: 'Debugger.pause' }));
      };
      socket.onmessage = ({ data }) => {
        const { method, params } = JSON.parse(data);
        if (method !== 'Debugger.paused') return;
        finish(params.callFrames.slice(0, 40).map(frame => `at ${frame.functionName || '(anonymous)'} (${frame.url}:${frame.location.lineNumber + 1})`));
      };
    });
  } catch (error) {
    return [`no stack: ${error instanceof Error ? error.message : String(error)}`];
  }
}

/**
 * What each thread of a silent, waiting process waits for, inside Node itself: only this names which of Node's helper
 * threads the closing process waits for. GitHub's machines have gdb; reading another process needs `sudo` there.
 */
export function nativeStack(pid) {
  const gdb = ['gdb', '-p', String(pid), '-batch', '-ex', 'set pagination off', '-ex', 'thread apply all bt 25'];
  for (const command of [['sudo', '-n', ...gdb], gdb]) {
    const { stdout } = spawnSync(command[0], command.slice(1), { encoding: 'utf8', timeout: 20_000 });
    const frames = String(stdout ?? '').split('\n').filter(line => /^(Thread |#\d)/.test(line)).map(line => line.slice(0, 200));
    if (frames.length) return frames;
  }
  return ['no native stack: gdb is missing or may not read this process'];
}

function commandOf(pid) {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
  } catch {
    return '';
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalDataFingerprint, compareStorageLists, createDatabaseDump, postgresEnvironment, queryJson, rcloneEnvironment, safeStoragePath, storageSize, validateAgeRecipient, verifyDumpList, writeDatabaseDataSql } from '../../scripts/drive-backup';
import { startSnapshot } from '../../scripts/drive-backup-snapshot';
import { validateRestoreAdminUrl, validateTargetStorageUrl } from '../../scripts/drive-restore';
import { pruneRetention, rcloneToken } from '../../scripts/drive-backup-drive';
import { resolveExecutable, runCommand, withSafeToolPath } from '../../scripts/drive-backup-utils';
import { backupPeriod, completeName, computeReceipt, createBackupId, payloadName, sha256Hex } from '../../scripts/drive-backup-format';

const copyEnd = `${String.fromCharCode(92)}.`;

function fixtureToolEnv(directory: string): NodeJS.ProcessEnv {
  return { PATH: `${directory}:${process.env.PATH || ''}` };
}

function fixture(rows: string[], auxiliary: string[], sequences: string[], secondRows = ['b', 'a']): string {
  return [
    '-- dump comments and SET statements are not data',
    'SET statement_timeout = 0;',
    'COPY public.first (id, value) FROM stdin;',
    ...rows,
    copyEnd,
    ...auxiliary,
    'COPY public.second (id) FROM stdin;',
    ...secondRows,
    copyEnd,
    ...sequences,
    '',
  ].join('\n');
}

async function fingerprint(directory: string, name: string, contents: string): Promise<string> {
  const path = join(directory, name);
  await writeFile(path, contents, { mode: 0o600 });
  return (await canonicalDataFingerprint(path, directory, { PATH: process.env.PATH })).sha256;
}

test('data fingerprint ignores COPY row and sequence order but preserves every other data statement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-fingerprint-'));
  try {
    const auxiliary = [
      'SELECT pg_catalog.lo_create(42);',
      "SELECT pg_catalog.lorewrite(42, 'payload');",
    ];
    const sequences = [
      "SELECT pg_catalog.setval('public.first_id_seq', 2, true);",
      "SELECT pg_catalog.setval('public.second_id_seq', 1, true);",
    ];
    const original = await fingerprint(directory, 'original.sql', fixture(['2', '1'], auxiliary, sequences));
    const reordered = await fingerprint(directory, 'reordered.sql', fixture(['1', '2'], auxiliary, [...sequences].reverse(), ['a', 'b']));
    assert.equal(reordered, original, 'only COPY row order and sequence order may change');

    const slash = String.fromCharCode(92);
    const restricted = (key: string) => `${slash}restrict ${key}\n${fixture(['2', '1'], auxiliary, sequences)}\n${slash}unrestrict ${key}`;
    const restrictA = await fingerprint(directory, 'restrict-a.sql', restricted('AbC123'));
    const restrictB = await fingerprint(directory, 'restrict-b.sql', restricted('XyZ789'));
    assert.equal(restrictB, restrictA, 'random psql restriction keys are not data');
    const malformedRestrict = await fingerprint(directory, 'restrict-invalid.sql', `${slash}restrict not-valid!\n${fixture(['2', '1'], auxiliary, sequences)}`);
    assert.notEqual(malformedRestrict, restrictA, 'malformed psql commands are not silently discarded');

    const changedStatement = await fingerprint(directory, 'changed.sql', fixture(['2', '1'], [auxiliary[1], auxiliary[0]], sequences));
    assert.notEqual(changedStatement, original, 'large-object statement order is data semantics');

    const sameSequenceA = await fingerprint(directory, 'same-sequence-a.sql', fixture(['2', '1'], auxiliary, [
      "SELECT pg_catalog.setval('public.first_id_seq', 1, true);",
      "SELECT pg_catalog.setval('public.first_id_seq', 2, true);",
    ]));
    const sameSequenceB = await fingerprint(directory, 'same-sequence-b.sql', fixture(['2', '1'], auxiliary, [
      "SELECT pg_catalog.setval('public.first_id_seq', 2, true);",
      "SELECT pg_catalog.setval('public.first_id_seq', 1, true);",
    ]));
    assert.notEqual(sameSequenceB, sameSequenceA, 'updates to the same sequence retain their order');

    const missingStatement = await fingerprint(directory, 'missing.sql', fixture(['2', '1'], [auxiliary[0]], sequences));
    assert.notEqual(missingStatement, original, 'a non-COPY data statement cannot be ignored');

    const movedStatement = await fingerprint(directory, 'moved.sql', [
      'COPY public.first (id, value) FROM stdin;', '2', '1', copyEnd,
      'COPY public.second (id) FROM stdin;', 'b', 'a', copyEnd,
      ...auxiliary,
      ...sequences,
    ].join('\n'));
    assert.notEqual(movedStatement, original, 'statement order relative to COPY blocks is retained');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('pg_restore TOC verification covers catalog objects and quoted identifiers', () => {
  const inventory = {
    schemas: ['public', 'sales'],
    tables: [
      { schema_name: 'sales', table_name: 'orders', kind: 'r', relrowsecurity: true },
      { schema_name: 'sales', table_name: 'orders_id_seq', kind: 'S' },
      { schema_name: 'sales', table_name: 'order_partition', kind: 'p' },
      { schema_name: 'sales', table_name: 'order_view', kind: 'v' },
      { schema_name: 'sales', table_name: 'order_mat', kind: 'm' },
      { schema_name: 'sales', table_name: 'order_foreign', kind: 'f' },
    ],
    functions: [{ schema_name: 'sales', name: 'total', arguments: 'numeric(10, 2)' }],
    triggers: [{ schema_name: 'sales', table_name: 'orders', name: 'audit' }],
    policies: [{ schema_name: 'sales', table_name: 'orders', name: 'workspace' }],
  };
  const lines = [
    '7; 2615 16386 SCHEMA - sales postgres',
    '221; 1259 16473 SEQUENCE sales orders_id_seq postgres',
    '3051; 0 16474 SEQUENCE SET sales orders_id_seq postgres',
    '222; 1259 16474 TABLE sales orders postgres',
    '3034; 0 16474 TABLE DATA sales orders postgres',
    '3029; 0 16474 ROW SECURITY sales orders postgres',
    '223; 1259 16475 TABLE sales order_partition postgres',
    '224; 1259 16476 VIEW sales order_view postgres',
    '225; 1259 16477 MATERIALIZED VIEW sales order_mat postgres',
    '3035; 0 16477 MATERIALIZED VIEW DATA sales order_mat postgres',
    '226; 1259 16478 FOREIGN TABLE sales order_foreign postgres',
    '3036; 0 16478 FOREIGN TABLE DATA sales order_foreign postgres',
    '227; 2612 16479 FUNCTION sales total(numeric(10, 2)) postgres',
    '3037; 3081 16480 TRIGGER sales orders audit postgres',
    '3038; 3402 16481 POLICY sales orders workspace postgres',
  ];
  assert.doesNotThrow(() => verifyDumpList(lines.join('\n'), inventory));
  assert.throws(() => verifyDumpList(lines.filter(line => !line.includes(' FUNCTION ')).join('\n'), inventory), /missing.*function/i);
  assert.throws(() => verifyDumpList(`${lines.join('\n')}\n228; 2612 16482 FUNCTION sales broken( postgres`, inventory), /Could not parse/);
  assert.throws(() => verifyDumpList(`${lines.join('\n')}\n228; 1259 16474 TABLE sales orders`, inventory), /Could not parse/);

  const quoted = [
    '7; 2615 16386 SCHEMA - "my schema" postgres',
    '222; 1259 16474 TABLE "my schema" "odd""table" postgres',
    '3034; 0 16474 TABLE DATA "my schema" "odd""table" postgres',
  ];
  assert.doesNotThrow(() => verifyDumpList(quoted.join('\n'), {
    schemas: ['my schema'],
    tables: [{ schema_name: 'my schema', table_name: 'odd"table', kind: 'r' }],
  }));
});

test('TOC verification handles procedures, aggregates, and raw names with spaces', () => {
  const inventory = {
    schemas: ['sales'],
    tables: [{ schema_name: 'sales', table_name: 'order details', kind: 'r' }],
    functions: [
      { schema_name: 'sales', name: 'total', arguments: 'numeric(10, 2)', kind: 'f' },
      { schema_name: 'sales', name: 'refresh', arguments: '', kind: 'p' },
      { schema_name: 'sales', name: 'sum_values', arguments: 'integer', kind: 'a' },
      { schema_name: 'sales', name: 'empty_total', arguments: '', kind: 'a' },
    ],
  };
  const lines = [
    '7; 2615 1 SCHEMA - sales postgres',
    '222; 1259 2 TABLE sales order details postgres',
    '3034; 0 2 TABLE DATA sales order details postgres',
    '227; 2612 3 FUNCTION sales total(numeric(10, 2)) postgres',
    '228; 2612 4 PROCEDURE sales refresh() postgres',
    '229; 2612 5 AGGREGATE sales sum_values(integer) postgres',
    '230; 2612 6 AGGREGATE sales empty_total(*) postgres',
  ];
  assert.doesNotThrow(() => verifyDumpList(lines.join('\n'), inventory));
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' PROCEDURE ')).join('\n'), inventory),
    /missing.*procedure/i,
  );
  assert.throws(
    () => verifyDumpList('228; 2612 PROCEDURE sales refresh() postgres', inventory),
    /Could not parse/,
  );
});

test('TOC verification scopes extension members and configuration data without hiding required entries', () => {
  const inventory = {
    schemaObjects: [
      { oid: '100', name: 'public' },
      { oid: '101', name: 'sales' },
      { oid: '102', name: 'ext_schema', extension_member: true, extension_oid: '900' },
    ],
    extensions: [
      { oid: '900', name: 'demo', schema_name: 'public', extension_dump: true },
      { oid: '50', name: 'plpgsql', schema_name: 'pg_catalog', extension_dump: false },
    ],
    tables: [
      { oid: '201', schema_name: 'sales', table_name: 'app_table', kind: 'r' },
      { oid: '202', schema_name: 'sales', table_name: 'ext_table', kind: 'r', extension_member: true, extension_oid: '900' },
      { oid: '203', schema_name: 'sales', table_name: 'ext_config', kind: 'r', extension_member: true, extension_oid: '900', extension_config: true, extension_dump: true },
      { oid: '204', schema_name: 'ext_schema', table_name: 'ext_builtin_config', kind: 'r', extension_member: true, extension_oid: '50', extension_config: true, extension_dump: false },
      { oid: '205', schema_name: 'sales', table_name: 'foreign_table', kind: 'f' },
      { oid: '206', schema_name: 'sales', table_name: 'empty_mat', kind: 'm', relispopulated: false },
    ],
    functions: [
      { oid: '301', schema_name: 'sales', name: 'app_fn', arguments: '', kind: 'f' },
      { oid: '302', schema_name: 'sales', name: 'ext_fn', arguments: '', kind: 'f', extension_member: true, extension_oid: '900' },
    ],
  };
  const lines = [
    '7; 2615 101 SCHEMA - sales postgres',
    '222; 1259 201 TABLE sales app_table postgres',
    '3034; 0 201 TABLE DATA sales app_table postgres',
    // Extension-owned definitions are recreated by CREATE EXTENSION. The
    // configuration table has data only, not a separate TABLE definition.
    '3034; 0 203 TABLE DATA sales ext_config postgres',
    '222; 1259 205 FOREIGN TABLE sales foreign_table postgres',
    '225; 1259 206 MATERIALIZED VIEW sales empty_mat postgres',
    '227; 2612 301 FUNCTION sales app_fn() postgres',
    '230; 3079 900 EXTENSION - demo',
  ];
  assert.doesNotThrow(() => verifyDumpList(lines.join('\n'), inventory));
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' ext_config ')).join('\n'), inventory),
    /missing.*ext_config/i,
  );
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' EXTENSION ')).join('\n'), inventory),
    /missing.*extension/i,
  );
  assert.throws(
    () => verifyDumpList(lines.map(line => line.includes(' TABLE sales app_table ') ? line.replace(' 201 TABLE', ' 999 TABLE') : line).join('\n'), inventory),
    /OID does not match/,
  );
  // An entry for an extension member is allowed but is not required; a
  // populated ordinary relation still requires its data entry.
  assert.doesNotThrow(() => verifyDumpList(`${lines.join('\n')}\n222; 1259 202 TABLE sales ext_table postgres`, inventory));
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' TABLE DATA sales app_table ')).join('\n'), inventory),
    /missing.*app_table/i,
  );
});

test('TOC verification uses real routine tags, extension listing shape, and population metadata', () => {
  const inventory = {
    schemaObjects: [
      { oid: '100', name: 'sales' },
      { oid: '101', name: 'ext_schema', extension_member: true, extension_oid: '900' },
    ],
    extensions: [
      { oid: '900', name: 'demo', schema_name: 'sales', extension_dump: true },
      { oid: '50', name: 'builtin', schema_name: 'pg_catalog', extension_dump: false },
    ],
    tables: [
      { oid: '201', schema_name: 'sales', table_name: 'empty_mat', kind: 'm', populated: false },
      { oid: '202', schema_name: 'sales', table_name: 'ext_config', kind: 'r', extension_member: true, extension_oid: '900', extension_config: true },
      { oid: '203', schema_name: 'ext_schema', table_name: 'builtin_config', kind: 'r', extension_member: true, extension_oid: '50', extension_config: true },
      { oid: '204', schema_name: 'sales', table_name: 'ordinary_builtin_config', kind: 'r', extension_member: true, extension_oid: '50', extension_config: true },
    ],
    functions: [
      { oid: '301', schema_name: 'sales', name: 'total', arguments: 'amount numeric, scale_value integer', toc_arguments: 'numeric, integer', kind: 'f' },
      { oid: '302', schema_name: 'sales', name: 'refresh', arguments: 'IN value integer, INOUT note text', toc_arguments: 'integer, text', kind: 'p' },
      { oid: '303', schema_name: 'sales', name: 'variadic', arguments: 'VARIADIC items integer[]', toc_arguments: 'integer[]', kind: 'f' },
      { oid: '304', schema_name: 'sales', name: 'empty_total', arguments: '', toc_arguments: '', kind: 'a' },
    ],
  };
  const lines = [
    '7; 2615 100 SCHEMA - sales postgres',
    '230; 3079 900 EXTENSION - demo',
    '225; 1259 201 MATERIALIZED VIEW sales empty_mat postgres',
    '3034; 0 202 TABLE DATA sales ext_config postgres',
    '3034; 0 204 TABLE DATA sales ordinary_builtin_config postgres',
    '227; 2612 301 FUNCTION sales total(numeric, integer) postgres',
    '228; 2612 302 PROCEDURE sales refresh(integer, text) postgres',
    '229; 2612 303 FUNCTION sales variadic(integer[]) postgres',
    '230; 2612 304 AGGREGATE sales empty_total(*) postgres',
  ];
  assert.doesNotThrow(() => verifyDumpList(lines.join('\n'), inventory));
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' ext_config ')).join('\n'), inventory),
    /missing.*ext_config/i,
  );
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' EXTENSION ')).join('\n'), inventory),
    /missing.*extension/i,
  );
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' ordinary_builtin_config ')).join('\n'), inventory),
    /missing.*ordinary_builtin_config/i,
  );
  // Built-in extension configuration data in an extension-owned schema is
  // optional; an explicitly present entry remains acceptable.
  assert.doesNotThrow(() => verifyDumpList(`${lines.join('\n')}\n3034; 0 203 TABLE DATA ext_schema builtin_config postgres`, inventory));
});

test('TOC verification keeps partitioned parent and individually disabled clone triggers', () => {
  const inventory = {
    schemaObjects: [{ oid: '100', name: 'sales' }],
    tables: [
      { oid: '200', schema_name: 'sales', table_name: 'events', kind: 'p' },
      { oid: '201', schema_name: 'sales', table_name: 'events_2026', kind: 'r' },
      { oid: '202', schema_name: 'sales', table_name: 'events_2027', kind: 'r' },
    ],
    triggers: [
      { oid: '300', schema_name: 'sales', table_name: 'events', name: 'events_audit', parent_oid: '0' },
      { oid: '301', schema_name: 'sales', table_name: 'events_2026', name: 'events_audit', parent_oid: '300', enabled: 'D' },
    ],
  };
  // Same-state partition clones are represented by the parent TOC entry.
  // Changing one clone's enabled state makes pg_dump emit a separate entry.
  const lines = [
    '6; 2615 100 SCHEMA - sales postgres',
    '224; 1259 200 TABLE sales events postgres',
    '225; 1259 201 TABLE sales events_2026 postgres',
    '226; 1259 202 TABLE sales events_2027 postgres',
    '3319; 0 201 TABLE DATA sales events_2026 postgres',
    '3320; 0 202 TABLE DATA sales events_2027 postgres',
    '3168; 2620 300 TRIGGER sales events events_audit postgres',
    '3169; 2620 301 TRIGGER sales events_2026 events_audit postgres',
  ];
  assert.doesNotThrow(() => verifyDumpList(lines.join('\n'), inventory));
  assert.throws(
    () => verifyDumpList(lines.filter(line => !line.includes(' 301 TRIGGER ')).join('\n'), inventory),
    /missing.*events_2026\.events_audit/,
  );
});

test('snapshot dump and data extraction use the PostgreSQL CLI contracts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-postgresql-commands-'));
  const dumpArgs = join(directory, 'dump-args.json');
  const restoreArgs = join(directory, 'restore-args.json');
  const dump = join(directory, 'database.dump');
  const dataSql = join(directory, 'database-data.sql');
  try {
    await writeFile(join(directory, 'pg_dump'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.DUMP_ARGS, JSON.stringify(args));
fs.writeFileSync(args[args.indexOf('--file') + 1], 'dump');
`, { mode: 0o755 });
    await writeFile(join(directory, 'pg_restore'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.RESTORE_ARGS, JSON.stringify(args));
fs.writeFileSync(args[args.indexOf('--file') + 1], 'plain sql');
`, { mode: 0o755 });
    const env = {
      ...fixtureToolEnv(directory),
      DUMP_ARGS: dumpArgs,
      RESTORE_ARGS: restoreArgs,
    };
    await createDatabaseDump('snapshot-id', dump, env, directory);
    await writeDatabaseDataSql(dump, dataSql, env, directory);
    assert.deepEqual(JSON.parse(await readFile(dumpArgs, 'utf8')), [
      '--format=custom', '--snapshot', 'snapshot-id', '--file', dump,
    ]);
    const restore = JSON.parse(await readFile(restoreArgs, 'utf8')) as string[];
    assert.deepEqual(restore, ['--data-only', '--no-owner', '--no-privileges', '--file', dataSql, dump]);
    assert.equal(restore.includes('--format=plain'), false, 'pg_restore rejects pg_dump-only format flags');
    assert.equal(await readFile(dataSql, 'utf8'), 'plain sql');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('snapshot session and catalog queries propagate the exported snapshot', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-snapshot-session-'));
  const capture = join(directory, 'inputs.jsonl');
  const executable = join(directory, 'psql');
  await writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs');
let input = '';
let exported = false;
let captured = false;
function capture() {
  if (captured) return;
  captured = true;
  fs.appendFileSync(process.env.CAPTURE_PATH, JSON.stringify(input) + '\\n');
}
process.stdin.on('data', chunk => {
  input += chunk.toString();
  if (input.includes('pg_export_snapshot')) {
    exported = true;
    process.stdout.write('LF_SNAPSHOT:fixture-snapshot\\n');
  }
  if (exported && input.includes('COMMIT;')) {
    capture();
    process.exit(0);
  }
});
process.stdin.on('end', () => {
  capture();
  if (!exported) process.stdout.write('[]\\n');
  else process.exit(0);
});
`, { mode: 0o755 });
  const env = { ...fixtureToolEnv(directory), CAPTURE_PATH: capture };
  try {
    const session = await startSnapshot(env, directory);
    try {
      assert.equal(session.id, 'fixture-snapshot');
      assert.deepEqual(await queryJson('select 1 as value', env, session.id, directory), []);
    } finally {
      await session.close();
    }
    const inputs = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string);
    assert.equal(inputs.length, 2);
    const snapshotInput = inputs.find(input => input.includes('pg_export_snapshot'));
    const queryInput = inputs.find(input => input.includes('SET TRANSACTION SNAPSHOT'));
    assert.ok(snapshotInput);
    assert.ok(queryInput);
    assert.match(snapshotInput, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
    assert.match(queryInput, /SET TRANSACTION SNAPSHOT 'fixture-snapshot';/);
    assert.match(queryInput, /select 1 as value;\nCOMMIT;\n$/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('snapshot catalog queries terminate the SELECT before COMMIT', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-query-json-'));
  const capture = join(directory, 'input.txt');
  const executable = join(directory, 'psql');
  await writeFile(executable, `#!/usr/bin/env node
const fs = require('node:fs');
let input = '';
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  fs.writeFileSync(process.env.CAPTURE_PATH, input);
  process.stdout.write('[]\\n');
});
`, { mode: 0o755 });
  try {
    const result = await queryJson('select 1 as value', {
      ...fixtureToolEnv(directory),
      CAPTURE_PATH: capture,
    }, 'snapshot-id', directory);
    assert.deepEqual(result, []);
    const input = await readFile(capture, 'utf8');
    assert.match(input, /select 1 as value;\nCOMMIT;\n$/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('catalog JSON that psql prints across several lines (json_agg) is parsed whole', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-query-json-multiline-'));
  const executable = join(directory, 'psql');
  // The real json_agg output shape: one item per line, joined by ", " and a line break.
  await writeFile(executable, `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on('end', () => {
  process.stdout.write('[{"schema_name" : "auth", "note" : "a, b"}, \\n {"schema_name" : "public", "note" : "[x]"}]\\n');
});
`, { mode: 0o755 });
  try {
    const result = await queryJson('select 1 as value', fixtureToolEnv(directory), 'snapshot-id', directory);
    assert.deepEqual(result, [{ schema_name: 'auth', note: 'a, b' }, { schema_name: 'public', note: '[x]' }]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('subprocess lookup ignores inherited PATH and requires an explicit fixture directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-tool-path-'));
  const command = 'ledgerflow-fixture-tool';
  const executable = join(directory, command);
  try {
    await writeFile(executable, '#!/bin/sh\nprintf "fixture\\n"\n', { mode: 0o755 });
    const env = { PATH: directory };
    await assert.rejects(runCommand(command, [], { env }), /not installed in a fixed executable directory/);
    assert.equal(resolveExecutable(command, directory), executable);
    assert.equal((await runCommand(command, [], { env, toolDirectory: directory })).stdout, 'fixture\n');
    assert.equal(withSafeToolPath(env).PATH, '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin');
    assert.equal(withSafeToolPath(env, directory).PATH, `${directory}:/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('PostgreSQL URLs keep remote TLS required while allowing explicit loopback test settings', () => {
  const local = postgresEnvironment('postgresql://user:pass@127.0.0.1:5432/lf_test', {});
  assert.equal(local.PGSSLMODE, 'disable');
  assert.equal(local.PGDATABASE, 'lf_test');
  const localTls = postgresEnvironment('postgresql://user:pass@127.0.0.1:5432/lf_test?sslmode=require', {});
  assert.equal(localTls.PGSSLMODE, 'require');
  const remote = postgresEnvironment('postgresql://user:pass@db.example.com:5432/postgres', {});
  assert.equal(remote.PGSSLMODE, 'require');
  assert.throws(() => postgresEnvironment('postgresql://user:pass@db.example.com:5432/postgres?sslmode=disable', {}), /must require TLS/);
  assert.throws(() => postgresEnvironment('postgresql://user:pass@db.example.com:5432/postgres?sslmode=allow', {}), /must require TLS/);
});

test('restore targets are explicit loopback-only disposable endpoints', () => {
  assert.equal(validateRestoreAdminUrl('postgresql://user:pass@127.0.0.1:5432/postgres').hostname, '127.0.0.1');
  assert.throws(() => validateRestoreAdminUrl('postgresql://user:pass@db.example.com/postgres'), /loopback/);
  assert.throws(() => validateRestoreAdminUrl('postgresql://user:pass@127.0.0.1:5432/production'), /administration database/);
  assert.throws(() => validateRestoreAdminUrl('postgresql://user:pass@127.0.0.1:5432/lf_test', 'postgresql://user:pass@127.0.0.1:5432/lf_test'), /different/);
  assert.equal(validateTargetStorageUrl('http://127.0.0.1:54321'), 'http://127.0.0.1:54321');
  assert.throws(() => validateTargetStorageUrl('http://127.0.0.1:54321', 'http://127.0.0.1:54321/'), /different origin/);
  assert.throws(() => validateTargetStorageUrl('https://storage.example.com'), /loopback/);
  assert.throws(() => validateTargetStorageUrl('http://user:pass@127.0.0.1:54321'), /credentials/);
  assert.throws(() => validateTargetStorageUrl('http://127.0.0.1:54321?token=secret'), /query/);
});

test('Storage metadata changes and invalid sizes fail closed', () => {
  const database = {
    id: 'object-id', bucket_id: 'bucket', name: 'nested/file.txt', updated_at: '2026-12-17T00:00:00Z',
    metadata: { size: 4, mimetype: 'text/plain' },
  };
  const api = { ...database, metadata: { mimetype: 'text/plain', size: 4 } };
  assert.doesNotThrow(() => compareStorageLists([database], [api]));
  assert.throws(
    () => compareStorageLists([database], [{ ...api, metadata: { size: 4, mimetype: 'text/html' } }]),
    /metadata changed/,
  );
  assert.throws(() => storageSize({ metadata: { size: -1 } }), /invalid size/);
  assert.throws(() => storageSize({ metadata: { size: 1.5 } }), /invalid size/);
});

test('recipient and Drive configuration checks fail closed without forwarding secrets', async () => {
  const recipient = 'age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p';
  assert.equal(validateAgeRecipient(recipient), recipient);
  assert.throws(() => validateAgeRecipient('AGE-SECRET-KEY-1TEST'), /private/);
  assert.throws(() => validateAgeRecipient(`${recipient} `), /age1/);

  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-rclone-config-'));
  try {
    const configPath = join(directory, 'rclone.conf');
    const token = JSON.stringify({ access_token: 'test-access', refresh_token: 'test-refresh', scope: 'drive.file' });
    await writeFile(configPath, `[gdrive]\ntype = drive\nclient_id = test-client\nclient_secret = test-secret\nscope = drive.file\ntoken = ${token}\nuse_trash = false\n`, { mode: 0o600 });
    const result = await rcloneEnvironment({
      PATH: process.env.PATH,
      RCLONE_DRIVE_CONFIG: await readFile(configPath, 'utf8'),
      RCLONE_DRIVE_TOKEN: 'must-not-be-forwarded',
      RCLONE_DRIVE_CLIENT_SECRET: 'must-not-be-forwarded',
    }, join(directory, 'generated.conf'));
    assert.equal(result.remote, 'gdrive:LedgerFlow backups');
    assert.equal(result.env.RCLONE_DRIVE_TOKEN, undefined);
    assert.equal(result.env.RCLONE_DRIVE_CLIENT_SECRET, undefined);
    assert.equal(result.env.RCLONE_CONFIG, join(directory, 'generated.conf'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Drive secrets given as client id, secret and OAuth Playground token become a usable [gdrive] remote', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-rclone-secrets-'));
  try {
    // the shape Google's OAuth Playground answers with: expires_in, no expiry
    const playground = JSON.stringify({
      access_token: 'test-access', scope: 'https://www.googleapis.com/auth/drive.file',
      token_type: 'Bearer', expires_in: 3599, refresh_token: 'test-refresh',
    }, null, 2);
    const configPath = join(directory, 'generated.conf');
    const result = await rcloneEnvironment({
      PATH: process.env.PATH,
      RCLONE_DRIVE_CLIENT_ID: 'test-client',
      RCLONE_DRIVE_CLIENT_SECRET: 'test-secret',
      RCLONE_DRIVE_TOKEN: playground,
    }, configPath);
    assert.equal(result.remote, 'gdrive:LedgerFlow backups');
    const config = await readFile(configPath, 'utf8');
    assert.match(config, /^\[gdrive\]\ntype = drive\nclient_id = test-client\nclient_secret = test-secret\nscope = drive.file\ntoken = \{.*\}\nuse_trash = false\n$/);
    const token = JSON.parse(/^token = (.*)$/m.exec(config)![1]) as Record<string, unknown>;
    assert.equal(token.refresh_token, 'test-refresh');
    assert.equal(token.expiry, '1970-01-01T00:00:00Z', 'an already-expired access token makes rclone renew it from the refresh token');
    assert.equal(token.expires_in, undefined);
    assert.equal(result.env.RCLONE_DRIVE_TOKEN, undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a token that already has an expiry keeps it; text that is not JSON is left for validation to refuse', () => {
  const kept = JSON.parse(rcloneToken(JSON.stringify({ refresh_token: 'r', scope: 'drive.file', expiry: '2030-01-01T00:00:00Z' }))) as Record<string, unknown>;
  assert.equal(kept.expiry, '2030-01-01T00:00:00Z');
  assert.equal(rcloneToken('not json'), 'not json');
});

test('Storage paths reject traversal and unsafe bucket or object names', () => {
  assert.equal(safeStoragePath('/tmp/ledgerflow-path-test', 'bucket', 'nested/file.txt'), '/tmp/ledgerflow-path-test/objects/bucket/nested/file.txt');
  assert.throws(() => safeStoragePath('/tmp/ledgerflow-path-test', 'bucket', '../escape'), /Unsafe Storage object/);
  assert.throws(() => safeStoragePath('/tmp/ledgerflow-path-test', '../bucket', 'file.txt'), /Unsafe Storage object/);
});

test('data fingerprint rejects unterminated and unexpected COPY blocks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-fingerprint-invalid-'));
  try {
    const unterminated = join(directory, 'unterminated.sql');
    await writeFile(unterminated, ['COPY public.first (id) FROM stdin;', '1'].join('\n'));
    await assert.rejects(canonicalDataFingerprint(unterminated, directory, { PATH: process.env.PATH }), /Unterminated COPY/);

    const unexpected = join(directory, 'unexpected.sql');
    await writeFile(unexpected, copyEnd);
    await assert.rejects(canonicalDataFingerprint(unexpected, directory, { PATH: process.env.PATH }), /Unexpected COPY terminator/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('retention refuses corrupted ciphertext before purging and prunes a verified fixture', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ledgerflow-retention-rclone-'));
  try {
    const driveRoot = join(directory, 'drive');
    const bin = join(directory, 'bin');
    const purgeLog = join(directory, 'purges.log');
    await mkdir(bin, { recursive: true });
    const fakeRclone = join(bin, 'rclone');
    await writeFile(fakeRclone, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const remote = args.at(-1);
const marker = 'monthly';
const at = remote.indexOf(marker);
const relative = at >= 0 ? remote.slice(at) : '';
const root = path.join(process.env.FAKE_DRIVE_ROOT, relative);
function walk(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const name = prefix ? prefix + '/' + entry.name : entry.name;
    return entry.isDirectory() ? walk(path.join(directory, entry.name), name) : [name];
  }).sort();
}
if (args[0] === 'lsf') for (const name of walk(root)) console.log(name);
else if (args[0] === 'cat') process.stdout.write(fs.readFileSync(root));
else if (args[0] === 'purge') {
  fs.appendFileSync(process.env.FAKE_PURGE_LOG, relative + '\\n');
  fs.rmSync(root, { recursive: true, force: true });
} else process.exit(2);
`, { mode: 0o755 });
    const env = { ...fixtureToolEnv(bin), FAKE_DRIVE_ROOT: driveRoot, FAKE_PURGE_LOG: purgeLog };
    const ids: string[] = [];
    const databaseNames: string[] = [];
    const databaseContents: Buffer[] = [];
    for (let index = 0; index < 14; index++) {
      const id = createBackupId(new Date(Date.UTC(2026, 0, 1, 0, 0, index)), (index + 1).toString(16).padStart(12, '0'));
      ids.push(id);
      const folder = join(driveRoot, 'monthly', backupPeriod(id, true), id);
      await mkdir(folder, { recursive: true });
      const hashes = {} as Record<'database' | 'storage' | 'manifest', string>;
      for (const kind of ['database', 'storage', 'manifest'] as const) {
        const content = Buffer.from(`${id}:${kind}`);
        const digest = sha256Hex(content);
        hashes[kind] = digest;
        const name = payloadName(kind, id, digest);
        if (kind === 'database') { databaseNames.push(name); databaseContents.push(content); }
        await writeFile(join(folder, name), content);
      }
      const receipt = computeReceipt(id, hashes);
      const complete = Buffer.from(JSON.stringify({ receipt }));
      await writeFile(join(folder, completeName(id, receipt, sha256Hex(complete))), complete);
    }
    const oldestFolder = join(driveRoot, 'monthly', backupPeriod(ids[0], true), ids[0]);
    await writeFile(join(oldestFolder, databaseNames[0]), 'corrupted ciphertext');
    await assert.rejects(
      pruneRetention('gdrive:LedgerFlow backups', true, ids.at(-1)!, env, bin),
      /remote checksum/,
    );
    assert.equal(await readFile(purgeLog, 'utf8').catch(() => ''), '', 'no folder may be purged after a checksum failure');

    await writeFile(join(oldestFolder, databaseNames[0]), databaseContents[0]);
    const report = await pruneRetention('gdrive:LedgerFlow backups', true, ids.at(-1)!, env, bin);
    assert.equal(report.removed, 1);
    assert.match(await readFile(purgeLog, 'utf8'), new RegExp(`${backupPeriod(ids[0], true)}/${ids[0]}`));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('every query read through queryJson asks Postgres for JSON (psql prints plain values otherwise)', async () => {
  // The first live run failed because the read-only role check sent `select pg_has_role(...)`,
  // which psql prints as `t`, not JSON. Loopback tests skip that check, so scan the sources.
  const { readFile: read } = await import('node:fs/promises');
  for (const file of ['scripts/drive-backup.ts', 'scripts/drive-restore.ts']) {
    const source = await read(file, 'utf8');
    const calls = [...source.matchAll(/queryJson\(\s*([`'"])([\s\S]*?)\1/g)].map(match => match[2].trim());
    assert.ok(calls.length > 0, `${file} has queryJson calls`);
    for (const sql of calls) {
      assert.match(sql, /^select (coalesce\(json_agg|json_agg|json_build_array)\(/, `${file}: not a JSON query: ${sql.slice(0, 80)}`);
    }
  }
});

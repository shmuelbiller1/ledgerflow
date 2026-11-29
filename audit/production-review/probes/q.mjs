import pg from 'pg';
const c = new pg.Client({ connectionString: 'postgresql://postgres@127.0.0.1:55439/lf_review' });
await c.connect();
const q = process.argv[2];
const r = await c.query(q);
for (const row of r.rows) console.log(Object.values(row).map(v => typeof v === 'object' ? JSON.stringify(v) : v).join(' | '));
await c.end();

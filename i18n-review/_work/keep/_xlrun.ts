// real or dry run over helper files: npx tsx scripts/_xlrun.ts [--write]
import {convertPlain,createProgram} from './i18n-plain-convert'; import {areaFor} from './i18n-areas'; import fs from 'node:fs';
const W='i18n-review/_work/'; const list=process.argv.find(a=>a.startsWith('--files='))?.slice(8)??W+'keep/libfiles.txt';
const files=fs.readFileSync(list,'utf8').trim().split('\n').filter(f=>fs.existsSync(f)); const write=process.argv.includes('--write');
const J=(f:string)=>JSON.parse(fs.readFileSync(f,'utf8'));
const hebrew=new Map<string,string>(); const count=new Map<string,Map<string,number>>();
for(const f of fs.readdirSync('src/locales/en')){ const en=J('src/locales/en/'+f),he=J('src/locales/he/'+f); const a=f.replace('.json',''); for(const k in en){ if(typeof en[k]!=='string'||typeof he[k]!=='string') continue; if(!hebrew.has(a+'::'+en[k])) hebrew.set(a+'::'+en[k],he[k]); const m=count.get(en[k])??new Map(); m.set(he[k],(m.get(he[k])??0)+1); count.set(en[k],m);} }
for(const [en,m] of count) hebrew.set(en,[...m].sort((x,y)=>y[1]-x[1])[0][0]);
const map=J(W+'he-map.json'); for(const k in map) hebrew.set(k,map[k]);
const hand=new Set<string>(fs.existsSync(W+'keep/hand.json')?J(W+'keep/hand.json'):[]);
const leave=new Set<string>([...J(W+'data.json'),...hand]);
const alsoFile=process.argv.find(a=>a.startsWith('--also='))?.slice(7)??W+'keep/also.json'; const also=new Set<string>(fs.existsSync(alsoFile)?J(alsoFile):[]);
const program=createProgram(process.cwd()); const listed:any[]=[]; const rows:any[]=[]; const missing:any[]=[]; const errs:string[]=[]; let changed=0;
for(const f of files){ const o={rootDir:process.cwd(),files:[f],areaFor,hebrew,also,leave,program};
 try{ const d=convertPlain({...o,dryRun:true}); if(d.missingHebrew.length){missing.push(...d.missingHebrew.map((m:any)=>m.file+' '+m.en)); listed.push(...d.listed); continue;} const r=write?convertPlain({...o,dryRun:false}):d; changed+=r.changed.length; rows.push(...r.rows.map((x:any)=>({...x,file:f}))); listed.push(...r.listed);}catch(e){errs.push(f+': '+(e as Error).message);} }
const seen=new Set<string>(); const uniq=listed.filter(l=>{const k=l.file+':'+l.line+l.text+l.why; if(seen.has(k)) return false; seen.add(k); return true;});
fs.writeFileSync('/tmp/w/run.json',JSON.stringify({rows,listed:uniq,missing,errs},null,1)); console.log('changed',changed,'rows',rows.length,'listed',uniq.length,'missing',missing.length,'errs',errs.length); console.log(errs.join('\n')); console.log(missing.slice(0,60).join('\n'));

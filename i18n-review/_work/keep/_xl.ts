import {screenSourceFiles} from './i18n-plain-scan'; import {convertPlain,createProgram} from './i18n-plain-convert'; import {areaFor} from './i18n-areas'; import fs from 'node:fs';
const files=fs.readFileSync('/tmp/w/libfiles.txt','utf8').trim().split('\n'); const program=createProgram(process.cwd()); program.getTypeChecker();
const also=new Set<string>(fs.existsSync('/tmp/w/also.json')?JSON.parse(fs.readFileSync('/tmp/w/also.json','utf8')):[]);
const errs:string[]=[]; const all:any={rows:[],listed:[]};
for(const f of files){ try{ const r=convertPlain({rootDir:process.cwd(),files:[f],areaFor,hebrew:new Map(),also,dryRun:true,program}); for(const x of r.rows) all.rows.push({...x,file:f}); all.listed.push(...r.listed);}catch(e){errs.push(f+': '+(e as Error).message);} }
fs.writeFileSync('/tmp/w/rowslib.json',JSON.stringify(all)); console.log(errs.join('\n')); console.log(all.rows.length,new Set(all.rows.map((r:any)=>r.en)).size,all.listed.length);

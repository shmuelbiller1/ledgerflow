import {convertPlain,createProgram} from './i18n-plain-convert'; import {areaFor} from './i18n-areas'; import fs from 'node:fs';
const files=process.argv.slice(2); const program=createProgram(process.cwd()); const out:any[]=[];
for(const f of files){ try{const r=convertPlain({rootDir:process.cwd(),files:[f],areaFor,hebrew:new Map(),dryRun:true,program}); console.log(f,r.rows.length,new Set(r.rows.map((x:any)=>x.en)).size,r.listed.length); out.push(...r.rows.map((x:any)=>({...x,file:f})));}catch(e){console.log(f,(e as Error).message);} }
fs.writeFileSync('/tmp/w/cnt.json',JSON.stringify(out,null,1));

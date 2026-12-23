// English text left in reachable helper files: string literals and templates with 2+ words, by shape
import ts from 'typescript'; import fs from 'node:fs'; import {execSync} from 'node:child_process';
const m=JSON.parse(fs.readFileSync(process.argv[2]||'/tmp/w/m3.json'));
const files=execSync("git ls-files -co --exclude-standard src/lib src/services src/hooks src/stores src/config src/extensions src/data 2>/dev/null",{encoding:'utf8'}).split('\n').filter(f=>/\.tsx?$/.test(f)&&!/\.test\.|\.generated|\/tests\//.test(f)&&fs.existsSync(f));
const out=[];
for(const f of files){const s=fs.readFileSync(f,'utf8');const sf=ts.createSourceFile(f,s,ts.ScriptTarget.Latest,true,f.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const visit=n=>{let t=null;
  if(ts.isStringLiteral(n)||ts.isNoSubstitutionTemplateLiteral(n))t=n.text;
  else if(ts.isTemplateExpression(n))t=n.head.text+n.templateSpans.map(x=>'{}'+x.literal.text).join('');
  if(t!==null&&!ts.isImportDeclaration(n.parent)&&!ts.isExportDeclaration(n.parent)&&!ts.isLiteralTypeNode(n.parent)){
   const words=t.match(/[A-Za-z][a-z]+/g)||[];
   const sentence=/[A-Za-z][a-z]+ [A-Za-z0-9{(]/.test(t)&&words.length>=2&&!/[\u0590-\u05ff]/.test(t)&&!/^[a-z0-9_.:\/-]+$/.test(t);
   if(sentence){let p=n.parent,ctx='';for(let i=0;i<6&&p;i++,p=p.parent){if(ts.isCallExpression(p)||ts.isNewExpression(p)){ctx=p.expression.getText().slice(-40);break}if(ts.isPropertyAssignment(p)){ctx='.'+p.name.getText();break}if(ts.isReturnStatement(p)){ctx='return';break}}
    out.push([f,sf.getLineAndCharacterOfPosition(n.getStart()).line+1,ctx,t.replace(/\s+/g,' ').slice(0,200)]);}}
  ts.forEachChild(n,visit)};visit(sf);}
fs.writeFileSync('/tmp/w/eng.json',JSON.stringify(out));
const by={};for(const r of out)by[r[0]]=(by[r[0]]||0)+1;
console.log(out.length,Object.keys(by).length);
console.log(Object.entries(by).sort((a,b)=>b[1]-a[1]).slice(0,120).map(([f,c])=>c+' '+f+(m.o[f]?' S':'')).join('\n'));

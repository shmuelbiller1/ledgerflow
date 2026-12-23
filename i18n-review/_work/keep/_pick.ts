import ts from 'typescript'; import fs from 'node:fs'; import {spotText,isStringish} from './i18n-plain-scan.ts';
const m=JSON.parse(fs.readFileSync('/tmp/w/m3.json')).o;
const SKIP=/generated|usSalesTaxHoliday|uniformStructure|israeliBankCodes|isoCountry|sampleBusinessYear|changelogEntries|lenderReadyPackage|auditEvidencePack|accountantExportPack|bankHolidays|goldenTax|receiptFixtures|countryDemo|multiEntityBlueprints|businessTemplates|MatchingEngine|businessPresets|goldenYear|reportBenchmark|i18n\/|rules\/packs|floQuality|\/kernel\/|encryptionKeyring|securityService|merchantNames/;
const eng=JSON.parse(fs.readFileSync('/tmp/w/eng.json')); const files=[...new Set(eng.map(r=>r[0]))].filter(f=>!m[f]&&!SKIP.test(f));
const CALLS=/^(Error|TypeError|RangeError|fail|refuse|problem|numberInput|toast\.\w+|.*(problems|insights|warnings|errors|reasons|notes|blockers|discrepancies|issues|messages|findings|lines|parts|details|limits)\.push)$/;
const PROPS=/^(insights|reason|detail|problem|error|title|label|description|message|method|warning|note|notes|hint|help|text|headline|summary|remedy|next|why|about|body|question|answer|limitation|limits|caveat|explanation|value)$/;
const out=[],show=[];
for(const f of files){const s=fs.readFileSync(f,'utf8'),sf=ts.createSourceFile(f,s,99,true,f.endsWith('x')?4:3);
 const visit=n=>{ if(isStringish(n)){const t=spotText(n); const words=(t.match(/[A-Za-z][a-z]+/g)||[]).length;
   if(words>=2&&/[A-Za-z][a-z]+[^A-Za-z]+[A-Za-z0-9{(]/.test(t)&&/\s/.test(t)&&!/[\u0590-\u05ff]/.test(t)){
    let p=n.parent,why='',prev=n; 
    for(let i=0;i<7&&p;i++){ if(ts.isCallExpression(p)||ts.isNewExpression(p)){const name=p.expression.getText().replace(/\s+/g,''); const last=name.split('.').slice(-2).join('.'); if((CALLS.test(name)||CALLS.test(last))&&p.arguments?.includes(prev))why='call '+last; break}
      if(ts.isPropertyAssignment(p)){ if(p.initializer===prev&&PROPS.test(p.name.getText()))why='.'+p.name.getText(); break}
      if(ts.isReturnStatement(p)){why='return';break}
      if(ts.isArrowFunction(p)){why=p.body===prev?'return':'';break}
      if(ts.isBinaryExpression(p)&&/EqualsToken/.test(ts.SyntaxKind[p.operatorToken.kind])&&!/^(EqualsToken|PlusEqualsToken)$/.test(ts.SyntaxKind[p.operatorToken.kind]))break;
      if(!(ts.isConditionalExpression(p)||ts.isArrayLiteralExpression(p)||ts.isParenthesizedExpression(p)||ts.isSpreadElement(p)||(ts.isBinaryExpression(p)&&/(QuestionQuestion|BarBar)Token/.test(ts.SyntaxKind[p.operatorToken.kind]))||ts.isAsExpression(p)))break;
      if(ts.isConditionalExpression(p)&&p.condition===prev)break;
      prev=p;p=p.parent}
    if(why){const l=sf.getLineAndCharacterOfPosition(n.getStart(sf)).line+1; out.push(`${f}:${l}=${t}`); show.push([f,l,why,t.replace(/\s+/g,' ')]);}
   }}
  ts.forEachChild(n,visit)}; visit(sf)}
fs.writeFileSync('/tmp/w/also2.json',JSON.stringify(out)); fs.writeFileSync('/tmp/w/show.json',JSON.stringify(show));
const by={};for(const r of show){by[r[0]]=(by[r[0]]||0)+1} console.log(out.length,Object.keys(by).length); console.log(Object.entries(by).sort((a,b)=>b[1]-a[1]).map(([f,c])=>c+' '+f.replace('src/','')).join('; '));

import fs from 'node:fs'; import * as acorn from 'acorn';
const src=fs.readFileSync(process.argv[2],'utf8'); const ast=acorn.parse(src,{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true});
const lines=[...src.matchAll(/^\/\/ (\S+\.(?:ts|tsx|json|js))( with .*)?$/gm)].map(m=>[m.index,m[1]]);
const modOf=p=>{let r='?';for(const[i,f]of lines){if(i>p)break;r=f}return r};
const refs=new Map(); const decl=[];
function walk(n,top){ if(!n||typeof n!=='object')return; if(Array.isArray(n)){n.forEach(x=>walk(x,top));return} if(!n.type)return;
 if(n.type==='Identifier'){(refs.get(n.name)??refs.set(n.name,new Set()).get(n.name)).add(top);return}
 if(n.type==='MemberExpression'){walk(n.object,top);if(n.computed)walk(n.property,top);return}
 if(n.type==='Property'){if(n.computed||n.shorthand)walk(n.key,top);walk(n.value,top);return}
 if(n.type==='MethodDefinition'||n.type==='PropertyDefinition'){walk(n.value,top);return}
 for(const k in n)if(k!=='type')walk(n[k],top)}
let u=0; const add=(name,node,parts)=>{u++;decl.push([name,u,node.end-node.start,node.start,src.slice(node.start,node.end)]);parts.forEach(x=>walk(x,u))};
const root=x=>walk(x,-1-(++u));
function stmt(st){
 if(st.type==='VariableDeclaration'){for(const d of st.declarations){const at={start:d.start,end:d.end};
  if(d.id.type!=='Identifier'){root(d);continue}
  if(!d.init){continue}
  if(d.init.type==='CallExpression'&&d.init.callee.name==='__esm'){d.init.arguments[0].properties[0].value.body.body.forEach(stmt);continue}
  add(d.id.name,at,[d.init])}}
 else if(st.type==='FunctionDeclaration'||st.type==='ClassDeclaration')add(st.id.name,st,[st.params,st.body,st.superClass]);
 else if(st.type==='ExpressionStatement'&&st.expression.type==='SequenceExpression')st.expression.expressions.forEach(e=>stmt({type:'ExpressionStatement',expression:e,start:e.start,end:e.end}));
 else if(st.type==='ExpressionStatement'&&st.expression.type==='AssignmentExpression'&&st.expression.left.type==='Identifier')add(st.expression.left.name,st,[st.expression.right]);
 else if(st.type==='ExpressionStatement'&&st.expression.type==='CallExpression'&&/^(init_|__export)/.test(st.expression.callee.name||''))return;
 else root(st)}
ast.body.forEach(stmt);
const dead=new Set(); let ch=true; while(ch){ch=false;for(const d of decl){if(dead.has(d[1]))continue;const r=[...(refs.get(d[0])||[])].filter(x=>x!==d[1]&&!dead.has(x));if(!r.length){dead.add(d[1]);ch=true}}}
const out=decl.filter(d=>dead.has(d[1])).sort((a,b)=>b[2]-a[2]); console.log(out.length,out.reduce((s,d)=>s+d[2],0)); for(const d of out.slice(0,90))console.log(d[2],d[0],modOf(d[3]),(d[4].match(/\bget [\w$"']+\(/g)||[]).length);
const ids=new Set(); for(const d of out)for(const m of d[4].matchAll(/Shared\d*\.t\("([^"]+)"/g))ids.add(m[1]); console.log('rows only read there',ids.size);

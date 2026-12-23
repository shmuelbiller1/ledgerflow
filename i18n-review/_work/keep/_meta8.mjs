import esbuild from 'esbuild'; import fs from 'node:fs';
const r=esbuild.buildSync({entryPoints:['server.ts'],bundle:true,platform:'node',target:'node24',format:'cjs',packages:'external',minifySyntax:true,charset:"utf8",define:{__PRODUCTION_BUNDLE__:'true'},write:false,metafile:true,logLevel:'silent'});
const out=Object.values(r.metafile.outputs)[0]; console.log(out.bytes);
if(process.argv[3]) fs.writeFileSync(process.argv[3], r.outputFiles[0].contents); fs.writeFileSync(process.argv[2],JSON.stringify({o:Object.fromEntries(Object.entries(out.inputs).map(([f,v])=>[f,v.bytesInOutput])),i:Object.fromEntries(Object.entries(r.metafile.inputs).map(([f,v])=>[f,v.imports.map(x=>x.path)]))}));

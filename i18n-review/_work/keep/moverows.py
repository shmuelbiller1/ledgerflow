# moverows.py <from> <to> <id prefix,...>: moves rows to a new area (with its `both` file) and repoints the files that read them
import json,re,subprocess,sys,os
from collections import OrderedDict as O
A,B,pre=sys.argv[1:4]
if os.path.exists(f'src/locales/en/{B}.json'): sys.exit(B+' exists: this script only makes a new area')
if not pre: sys.exit('no prefix')
pre=pre.rstrip('.'); pre=tuple(p+'.' for p in pre.split(',')); camel=lambda s:re.sub(r'-(\w)',lambda m:m[1].upper(),s)
P=lambda l,a:f'src/locales/{l}/{a}.json'; ids=[]
for l in ('en','he'):
    s=json.load(open(P(l,A)),object_pairs_hook=O); d=O((k,s.pop(k)) for k in list(s) if k.startswith(pre)); ids=ids or list(d)
    for n,x in ((A,s),(B,d)): open(P(l,n),'w').write(json.dumps(x,ensure_ascii=False,indent=2)+'\n')
v=camel(B); T="with { type: 'json' }"
open(f'src/locales/areas/{B}.ts','w').write(f"import en from '../en/{B}.json' {T};\nimport {{ defineArea }} from '../area';\n\n/** Rows only a screen reads, kept out of `{A}` because the server's build carries that one whole. */\nexport const {v} = /* @__PURE__ */ defineArea('{B}', en);\n")
open(f'src/locales/both/{B}.ts','w').write(f"import en from '../en/{B}.json' {T};\nimport he from '../he/{B}.json' {T};\nimport {{ {v} }} from '../areas/{B}';\nimport {{ areaMap }} from '../../lib/i18n/fromJson';\n\n/** Every language of the `{B}` rows, for words read in a language the caller names (see fromJson.ts). */\nexport const {v}Rows = /* @__PURE__ */ areaMap({v}, en, he);\nexport {{ {v} }};\n")
a=camel(A); idre='|'.join(map(re.escape,ids))
for f in subprocess.run(['grep','-rlE',r"locales/(both|areas)/"+A+"'",'src','--include=*.ts','--include=*.tsx'],capture_output=True,text=True).stdout.split():
    s=o=open(f,encoding='utf8').read(); names=set()
    m=re.search(r"^import \{([^}]*)\} from '([^']*locales/(?:both|areas)/)"+A+"';\n",s,re.M)
    if not m: continue
    for n in [x.strip().split(' as ')[-1] for x in m[1].split(',') if x.strip()]:
        new=v+('Rows' if n.endswith('Rows') else '')
        s2=re.sub(r"\b"+n+r"(\[|\.t\(\s*)(?='("+idre+")')",lambda k:new+k[1],s)
        if s2!=s: names.add(new); s=s2
        print(f,n,'left',len(re.findall(r'\b'+n+r'\b',s))-1)
    if s==o: continue
    m=re.search(r"^import \{([^}]*)\} from '([^']*locales/(?:both|areas)/)"+A+"';\n",s,re.M); body=s[:m.start()]+s[m.end():]
    keep=[x.strip() for x in m[1].split(',') if x.strip() and re.search(r'\b'+x.strip().split(' as ')[-1]+r'\b',body)]
    line=f"import {{ {', '.join(keep)} }} from '{m[2]}{A}';\n" if keep else ''
    s=s[:m.start()]+line+f"import {{ {', '.join(sorted(names))} }} from '{m[2]}{B}';\n"+s[m.end():]
    open(f,'w',encoding='utf8').write(s)

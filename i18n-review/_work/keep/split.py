# split.py: moves the rows the server reads (srvrows.json) out of the lib areas into `<base>-shared` areas
import json,re,subprocess,os,sys
from collections import OrderedDict
os.chdir('/home/user/ledgerflow')
used=json.load(open('/tmp/w/srvrows.json'))
AREAS=['app-help','books-words','import-words','insight-words','people-words','record-words','report-words','stock-words','tax-words','trade-words','flo-quality']
base=lambda a:{'app-help':'app'}.get(a,a.replace('-words',''))
camel=lambda s:re.sub(r'-(\w)',lambda m:m[1].upper(),s)
load=lambda l,a:json.load(open(f'src/locales/{l}/{a}.json'),object_pairs_hook=OrderedDict)
def save(l,a,d): open(f'src/locales/{l}/{a}.json','w').write(json.dumps(d,ensure_ascii=False,indent=2)+'\n')
both_ids=set(re.findall(r"taxWordsRows\['([^']+)'\]",open('src/lib/entityProfiles.ts').read()+open('src/lib/tax/capability.ts').read()))
target={}; exp={}
for a in AREAS:
    e=re.search(r'export const (\w+) = defineArea',open(f'src/locales/areas/{a}.ts').read())[1]
    en,he=load('en',a),load('he',a); ids=[k for k in en if k in set(used[a])|(both_ids if a=='tax-words' else set())]
    groups={}
    for k in ids:
        t='tax-both' if a=='tax-words' and k in both_ids else base(a)+'-shared'
        groups.setdefault(t,[]).append(k); target[(e,k)]=(t,camel(t))
    for t,ks in groups.items():
        save('en',t,OrderedDict((k,en.pop(k)) for k in ks)); save('he',t,OrderedDict((k,he.pop(k)) for k in ks))
        open(f'src/locales/areas/{t}.ts','w').write(f"import en from '../en/{t}.json' with {{ type: 'json' }};\nimport {{ defineArea }} from '../area';\n\n/** The rows of `{a}` that the server reads as well: only these travel in the server build. */\nexport const {camel(t)} = /* @__PURE__ */ defineArea('{t}', en);\n")
        exp[t]=camel(t); print(t,len(ks),'left in',a,len(en))
    save('en',a,en); save('he',a,he)
words={e for e,_ in target}
def firstarg(s,i):
    d=0;j=i;q=None
    while j<len(s):
        c=s[j]
        if q:
            if c=='\\': j+=1
            elif c==q: q=None
        elif c in '\'"`': q=c
        elif c in '([{': d+=1
        elif c in ')]}':
            if d==0: break
            d-=1
        elif c==',' and d==0: break
        j+=1
    return s[i:j]
files=[f for f in subprocess.run("git ls-files src scripts; git ls-files -o --exclude-standard src",shell=True,capture_output=True,text=True).stdout.split('\n') if re.search(r'\.tsx?$',f) and not f.startswith('src/locales/')]
for f in files:
    if not os.path.exists(f): continue
    s=open(f,encoding='utf8').read(); o=s; need={}
    for w in words:
        if w not in s: continue
        out=[];last=0
        for m in re.finditer(r'\b'+w+r'\.t\(',s):
            arg=firstarg(s,m.end()); ids=re.findall(r"'([^']+)'",re.sub(r"^[^?]*\?",'',arg,count=1) if '?' in arg else arg)
            ts={target.get((w,i)) for i in ids}
            if ts=={None} or not ts: continue
            if len(ts)>1: print('MIXED',f,s.count('\n',0,m.start())+1,arg[:120]); continue
            t,v=ts.pop(); need.setdefault(w,{})[t]=v; out.append(s[last:m.start()]+v+'.t('); last=m.end()
        s=''.join(out)+s[last:]
        rw={'taxWords':'taxWordsRows','floQualityWords':'floQualityRows'}.get(w)
        if rw and rw in s:
            def sub(m):
                x=target.get((w,m[1]))
                if not x: return m[0]
                need.setdefault(rw,{})[x[0]]=x[1]+'Rows'; return f"{x[1]}Rows['{m[1]}']"
            s=re.sub(r'\b'+rw+r"\['([^']+)'\]",sub,s)
    if s==o: continue
    for w,ts in need.items():
        rows=w.endswith('Rows'); m=re.search(r"^import \{([^}]*\b"+w+r"\b[^}]*)\} from '([^']*locales/(?:areas|both)/)[\w-]+';\n",s,re.M)
        if not m: print('NOIMPORT',f,w); continue
        pre=re.sub(r'(areas|both)/$','both/' if rows else 'areas/',m[2])
        add=''.join(f"import {{ {v} }} from '{pre}{t}';\n" for t,v in sorted(ts.items()))
        names=[n.strip() for n in m[1].split(',') if n.strip()]; body=s[:m.start()]+s[m.end():]
        keep=[n for n in names if re.search(r'\b'+n.split(' as ')[-1]+r'\b',body)]
        line=f"import {{ {', '.join(keep)} }} from '{m[0].split(chr(39))[1]}';\n" if keep else ''
        s=s[:m.start()]+line+add+s[m.end():]
    open(f,'w',encoding='utf8').write(s)
for t in ('tax-both','flo-quality-shared'):
    v=camel(t); open(f'src/locales/both/{t}.ts','w').write(f"import en from '../en/{t}.json' with {{ type: 'json' }};\nimport he from '../he/{t}.json' with {{ type: 'json' }};\nimport {{ {v} }} from '../areas/{t}';\nimport {{ areaMap }} from '../../lib/i18n/fromJson';\n\n/** Every language of the `{t}` rows, for words read in a language the caller names (see fromJson.ts). */\nexport const {v}Rows = areaMap({v}, en, he);\nexport {{ {v} }};\n")

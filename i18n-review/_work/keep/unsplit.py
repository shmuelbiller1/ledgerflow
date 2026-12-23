# rows of a `*-shared` area that the server no longer reads go back to the browser's area
import json,re,subprocess
from collections import OrderedDict as O
used=json.load(open('/tmp/w/srvrows.json')); P=lambda l,a:f'src/locales/{l}/{a}.json'
HOME={'app-shared':'app-help'}; camel=lambda s:re.sub(r'-(\w)',lambda m:m[1].upper(),s)
load=lambda l,a:json.load(open(P(l,a)),object_pairs_hook=O)
back={}
for a in ['app-shared','books-shared','import-shared','insight-shared','people-shared','record-shared','report-shared','stock-shared','tax-shared','trade-shared']:
    h=HOME.get(a,a.replace('-shared','-words')); ids=[k for k in load('en',a) if k not in used[a]]
    v=re.search(r'export const (\w+) =',open(f'src/locales/areas/{h}.ts').read())[1]
    print(a,len(ids),sorted({i.split('.')[0] for i in ids}))
    for l in ('en','he'):
        s,d=load(l,a),load(l,h)
        for k in ids: d[k]=s.pop(k)
        for n,x in ((a,s),(h,d)): open(P(l,n),'w').write(json.dumps(x,ensure_ascii=False,indent=2)+'\n')
    for i in ids: back[(camel(a),i)]=(h,v,a)
fs=subprocess.run("grep -rlE 'Shared\\.t\\(|areas/[a-z]+-shared' src --include=*.ts --include=*.tsx | grep -v '^src/locales/'",shell=True,capture_output=True,text=True).stdout.split()
for f in fs:
    s=o=open(f,encoding='utf8').read(); need={}
    def r(m):
        x=back.get((m[1],m[2]))
        if not x: return m[0]
        need[m[1]]=x; return f"{x[1]}.t('{m[2]}'"
    s=re.sub(r"\b(\w+Shared)\.t\(\s*'([^']+)'",r,s)
    if s==o: continue
    for v,(h,hv,a) in need.items():
        m=re.search(r"^import \{ "+v+r" \} from '([^']*)"+a+"';\n",s,re.M); body=s[:m.start()]+s[m.end():]
        line=m[0] if re.search(r'\b'+v+r'\b',body) else ''
        add='' if re.search(r"import \{[^}]*\b"+hv+r"\b[^}]*\} from",body) else f"import {{ {hv} }} from '{m[1]}{h}';\n"
        s=s[:m.start()]+line+add+s[m.end():]
    open(f,'w',encoding='utf8').write(s); print(f)

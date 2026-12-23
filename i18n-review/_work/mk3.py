# todo list of helper texts. files: todo3.json (list of {en,file}), hebrew kept by English text in he-map.json, data texts in data.json
import json,glob,sys,re,collections,os
W='i18n-review/_work/'
def table():
    c=collections.defaultdict(collections.Counter)
    for f in glob.glob('src/locales/en/*.json'):
        e=json.load(open(f)); h=json.load(open(f.replace('/en/','/he/')))
        for k,v in e.items():
            if isinstance(v,str) and isinstance(h.get(k),str): c[v][h[k]]+=1
    return {k:v.most_common(1)[0][0] for k,v in c.items()}
J=lambda n,d: json.load(open(W+n)) if os.path.exists(W+n) else d
def dump(n,x): json.dump(x,open(W+n,'w'),ensure_ascii=False,indent=0)
cmd=sys.argv[1]
if cmd=='build':
    t=table(); m=J('he-map.json',{}); seen=set(); out=[]
    for r in json.load(open('/tmp/w/rowslib.json'))['rows']:
        if r['en'] in t or r['en'] in seen: continue
        seen.add(r['en']); out.append({'en':r['en'],'file':r['file']})
    dump('todo3.json',out); print(len(out))
T=J('todo3.json',[])
if cmd=='show':
    a,b=int(sys.argv[2]),int(sys.argv[3]); last=None; m=J('he-map.json',{}); d=set(J('data.json',[]))
    for i in range(a,min(b,len(T))):
        if T[i]['en'] in m or T[i]['en'] in d: continue
        f=re.sub(r'^src/|\.tsx?$','',T[i]['file']).replace('lib/','')
        if f!=last: print('@'+f); last=f
        print(i,T[i]['en'].replace('\n','\\n'))
if cmd=='files':
    c=collections.OrderedDict()
    for i,r in enumerate(T): c.setdefault(r['file'],i)
    print(' '.join(f"{v}:{re.sub(r'^src/|.tsx?$','',k)}" for k,v in c.items()))
if cmd=='add': # add <file> [offset]: lines `<n>[-m] Hebrew|#`
    off=int(sys.argv[3]) if len(sys.argv)>3 else 0
    m=J('he-map.json',{}); d=set(J('data.json',[])); bad=0; ph=lambda s:sorted(re.findall(r'\{(\w+)\}',s))
    for l in open(sys.argv[2]).read().split('\n'):
        x=re.match(r'(\d+)(?:-(\d+))? ?(.*)$',l)
        if not x: 
            if l.strip(): print('??',l[:80])
            continue
        a=int(x[1])+off; b=int(x[2])+off if x[2] else a; v=x[3].replace('\\n','\n')
        for i in range(a,b+1):
            e=T[i]['en']
            if v.startswith('#') or not v: d.add(e); continue
            if ph(e)!=ph(v): bad+=1; print('PH',i,e[:120],'=>',v[:120]); continue
            m[e]=v
    dump('he-map.json',m); dump('data.json',sorted(d)); print('map',len(m),'data',len(d),'bad',bad, 'left',sum(1 for r in T if r['en'] not in m and r['en'] not in d))

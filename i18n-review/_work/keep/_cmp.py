# after a conversion: which moved texts are still written, compared or matched as plain English elsewhere in src
import json,subprocess,re,glob,collections,sys
r=json.load(open(sys.argv[1] if len(sys.argv)>1 else '/tmp/w/run.json')); 
texts={}
for x in r['rows']:
    if '{' in x['en'] or len(x['en'])<3: continue
    texts.setdefault(x['en'],set()).add(x['file'])
files=[f for f in subprocess.run("git ls-files src; git ls-files -o --exclude-standard src",shell=True,capture_output=True,text=True).stdout.split('\n') if re.search(r'\.tsx?$',f) and not re.search(r'/tests/|\.test\.|/dev/|src/locales/|generated',f)]
hits=collections.defaultdict(list)
for f in set(files):
    s=open(f,encoding='utf8').read()
    for m in re.finditer(r"'((?:[^'\\\n]|\\.)*)'|\"((?:[^\"\\\n]|\\.)*)\"",s):
        t=(m[1] or m[2] or '').replace("\\'","'")
        if t in texts:
            ln=s.count('\n',0,m.start())+1
            line=s.split('\n')[ln-1].strip()
            hits[t].append((f,ln,line))
for t,h in sorted(hits.items()):
    cmp=[x for x in h if re.search(r"(===|!==|includes\(|startsWith\(|endsWith\(|\.has\(|case |indexOf\(|: '|=== )",x[2])]
    print(f"## {t}  <- {','.join(sorted(a.replace('src/','') for a in texts[t]))}")
    for x in h[:6]: print('   ',x[0].replace('src/',''),x[1],x[2][:150])

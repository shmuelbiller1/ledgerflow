import json,glob,re,subprocess,sys
from collections import OrderedDict
new=json.load(open('/tmp/w/ctx.json'))+json.load(open('i18n-review/_work/keep/run1.json')).get('rows',[])
ids={x['id'] for x in new}
blob=''.join(open(f,encoding='utf8').read() for f in subprocess.run("git ls-files src scripts; git ls-files -o --exclude-standard src",shell=True,capture_output=True,text=True).stdout.split('\n') if re.search(r'\.tsx?$',f))
n=0
for f in sorted(glob.glob('src/locales/en/*.json')):
    he=f.replace('/en/','/he/'); a=json.load(open(f),object_pairs_hook=OrderedDict); b=json.load(open(he),object_pairs_hook=OrderedDict)
    gone=[k for k in a if k in ids and f"'{k}'" not in blob and f'"{k}"' not in blob]
    if gone:
        n+=len(gone); print(f.split('/')[-1],gone)
        if '--write' in sys.argv:
            for k in gone: a.pop(k); b.pop(k,None)
            for p,d in ((f,a),(he,b)): open(p,'w').write(json.dumps(d,ensure_ascii=False,indent=2)+'\n')
print(n)

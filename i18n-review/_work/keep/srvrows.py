import json,re,collections
m=json.load(open('/tmp/w/m2.json')); out=open('/tmp/w/out2.cjs',encoding='utf8').read()
# drop the JSON table literals: rows are `  "id": "text",`
code=re.sub(r'^\s+"[\w.-]+": "(?:[^"\\]|\\.)*",?$','',out,flags=re.M); code=re.sub(r'^\s+[\w$]+: "(?:[^"\\]|\\.)*",?$','',code,flags=re.M)
ids=set(re.findall(r'"([\w.-]+)"',code))
res={}; tot=u=0
s=lambda d:sum(len(json.dumps(k))+len(json.dumps(v))+6 for k,v in d.items())
for f in sorted(k for k in m['o'] if '/locales/en/' in k and k.endswith('.json')):
    a=json.load(open(f)); used={k:v for k,v in a.items() if k in ids}; res[f.split('/')[-1][:-5]]=sorted(used)
    c=collections.Counter(k.split('.')[0] for k in used)
    print(f.split('/')[-1],len(a),s(a),'used',len(used),s(used),dict(c.most_common(9))); tot+=s(a); u+=s(used)
print(tot,u); json.dump(res,open('/tmp/w/srvrows.json','w'))

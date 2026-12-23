import json,glob,sys,re
for p in sys.argv[1:]:
    seen={}
    for f in sorted(glob.glob('src/locales/en/*.json')):
        e=json.load(open(f)); h=json.load(open(f.replace('/en/','/he/')))
        for k,v in e.items():
            if isinstance(v,str) and re.search(p,v) and len(v)<120: seen.setdefault((v,h[k]),[]).append(f[15:-5])
    for (v,h),a in sorted(seen.items(),key=lambda x:len(x[0][0]))[:8]: print(p,'|',v,'=',h,'|',len(a),a[0])

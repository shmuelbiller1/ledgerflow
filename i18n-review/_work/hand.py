# adds or replaces rows: lines `area|id|English|Hebrew`; `area|id|-` removes
import json,sys
from collections import OrderedDict
def load(l,a): return json.load(open(f'src/locales/{l}/{a}.json'),object_pairs_hook=OrderedDict)
def save(l,a,d): open(f'src/locales/{l}/{a}.json','w').write(json.dumps(d,ensure_ascii=False,indent=2)+'\n')
for line in open(sys.argv[1]).read().split('\n'):
    if not line.strip(): continue
    p=line.split('|'); a,i=p[0],p[1]; en,he=load('en',a),load('he',a)
    if p[2]=='-': en.pop(i,None); he.pop(i,None); print('removed',a,i)
    else:
        assert len(p)==4,line
        if i in en: print('changed',a,i,'|',en[i],'->',p[2])
        en[i]=p[2]; he[i]=p[3]
    save('en',a,en); save('he',a,he)

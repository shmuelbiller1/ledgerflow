import re,sys,json
from difflib import SequenceMatcher
T=re.compile(r"'(?:[^'\\\n]|\\.)*'|\"(?:[^\"\\\n]|\\.)*\"|[A-Za-z0-9_$]+|\s+|.",re.S)
toks=lambda s:T.findall(s)
def edits(b,x):
    ops=[list(o) for o in SequenceMatcher(None,b,x,autojunk=False).get_opcodes()]
    out=[]
    for i,(tag,a1,a2,x1,x2) in enumerate(ops):
        if tag!='equal': 
            if out and out[-1][5]: out[-1][2]=a2; out[-1][4]=x2; out[-1][5]=False
            else: out.append([tag,a1,a2,x1,x2,False])
        else:
            blk=''.join(b[a1:a2])
            if out and i<len(ops)-1 and not re.search(r'\w',blk) and a2-a1<=3 and '\n' not in blk:
                out[-1][5]=True; 
    return [(a1,a2,x[x1:x2]) for _,a1,a2,x1,x2,_ in out]
def merge(o,b,t):
    b=toks(b); eo=edits(b,toks(o)); et=edits(b,toks(t))
    res=[];pos=0;i=j=0
    while i<len(eo) or j<len(et):
        A=eo[i] if i<len(eo) else None; B=et[j] if j<len(et) else None
        if A and B:
            if A==B: res+=b[pos:A[0]]+A[2]; pos=A[1]; i+=1;j+=1; continue
            if A[0]<B[1] and B[0]<A[1] or (A[0]==B[0]) : return None
            pick=A if A[1]<=B[0] and (A[0]<B[0] or A[1]<=B[0]) else B
        else: pick=A or B
        if pick[0]<pos: return None
        res+=b[pos:pick[0]]+pick[2]; pos=pick[1]
        if pick is A: i+=1
        else: j+=1
    return ''.join(res+b[pos:])
H=re.compile(r'<<<<<<< [^\n]*\n(.*?)\|\|\|\|\|\|\| [^\n]*\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n',re.S)
if __name__=='__main__':
    tot=left=0; rep=[]; L=[]
    for f in open('/tmp/w/conf.txt').read().split():
        if not f.endswith(('.ts','.tsx')): continue
        s=open(f).read(); n=[0,0]
        def sub(m):
            n[0]+=1; r=merge(*m.groups())
            if r is None: n[1]+=1; return m[0]
            rep.append((f,m[1],m[2],m[3],r)); return r
        s2=H.sub(sub,s); open(f,'w').write(s2); tot+=n[0]; left+=n[1]
        if n[1]: L.append(f)
    print(tot,left,len(L)); open('/tmp/w/conf2.txt','w').write('\n'.join(L)); json.dump(rep,open('/tmp/w/rep.json','w'))

"""python3 server/compare.py <projects folder> [session id] [n]: the Rust server against orgchart.py, answer by answer, byte by byte.
Both read the same folder (a copy of ~/.claude/projects: no session may be written to meanwhile) at one fixed moment (TK_NOW),
with a home folder of their own. Compared: the session list, and of the given session (default: the largest) and the n next
largest (default: all) the session, three timelines and every agent's chat. BIN: the server's file (default: the release build).
Nothing of what is read is kept; differences are printed with a few characters around them. FAKE: a folder with stand-ins for
nvidia-smi and claude, put first on the PATH."""
import glob, json, os, subprocess, sys, tempfile, time, urllib.request, urllib.error
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); B = os.path.abspath(sys.argv[1])
files = sorted(glob.glob(f"{B}/*/*.jsonl"), key=os.path.getsize, reverse=True)
main = sys.argv[2] if len(sys.argv) > 2 else os.path.basename(files[0])[:-6]
NOW = str(os.path.getmtime(next(f for f in files if main in f)) + 30)
home = tempfile.TemporaryDirectory()
env = {k: v for k, v in os.environ.items() if not k.startswith("CLAUDE")}
env.update(HOME=home.name, TEAM_CHART_PROJECTS=B, TK_NO_OPEN="1", TK_WINLOAD="0", TK_NOW=NOW, PATH=(os.environ["FAKE"] + ":" if os.environ.get("FAKE") else "") + os.environ["PATH"])
stub = f"import time,runpy,sys\ntime.time=lambda:{NOW}\nsys.argv=['orgchart.py']+sys.argv[1:]\nrunpy.run_path({R + '/orgchart.py'!r},run_name='__main__')"
ps = [subprocess.Popen(["python3", "-I", "-c", stub, main, "--port", "8960"], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL),
      subprocess.Popen([os.environ.get("BIN", R + "/server/target/release/tk-server"), main, "--port", "8961", "--root", R], env=env, stdout=subprocess.DEVNULL)]


def get(p,u):
    for _ in range(200):
        try: return urllib.request.urlopen(f'http://127.0.0.1:{p}{u}',timeout=60).read()
        except urllib.error.HTTPError as e: return b'HTTP %d'%e.code
        except OSError: time.sleep(.05)
def walk(a,b,p=''):
    if type(a)!=type(b): return [(p,type(a).__name__,type(b).__name__,str(a)[:60],str(b)[:60])]
    if isinstance(a,dict):
        o=[] if list(a)==list(b) else [(p,'keys',[k for k in a if k not in b],[k for k in b if k not in a])]
        for k in a:
            if k in b: o+=walk(a[k],b[k],p+'/'+k)
        return o
    if isinstance(a,list):
        o=[] if len(a)==len(b) else [(p,'len',len(a),len(b))]
        for i,(x,y) in enumerate(zip(a,b)): o+=walk(x,y,p+'/%d'%i)
        return o
    if a!=b:
        if isinstance(a,str):
            i=next((i for i,(x,y) in enumerate(zip(a,b)) if x!=y),min(len(a),len(b))); return [(p,'str at',i,len(a),len(b),a[max(0,i-20):i+20],b[max(0,i-20):i+20])]
        return [(p,a,b)]
    return []
same=bad=0; by={}
try:
    n=int(sys.argv[3]) if len(sys.argv) > 3 else 1000
    sids=[main]+[os.path.basename(f)[:-6] for f in files if main not in f][:n]
    urls=['/api/sessions']
    for s in sids:
        urls+=[f'/api/session?id={s}',f'/api/timeline?id={s}&window=3600',f'/api/timeline?id={s}&window=0',f'/api/timeline?id={s}&window=7200&before={float(NOW)-20000}']
        ag=['lead','call']+[os.path.basename(f)[6:-10] for f in glob.glob(f'{B}/*/{s}/subagents/agent-*.meta.json')]
        for a in ag: urls+=[f'/api/conversation?id={s}&agent={a}',f'/api/conversation?id={s}&agent={a}&after=1&before={float(NOW)-3000}']
    for u in urls:
        a,b=get(8960,u),get(8961,u); k=u.split('?')[0]; by.setdefault(k,[0,0,0])[2]+=len(a)
        if a==b: by[k][0]+=1
        else:
            by[k][1]+=1; bad+=1
            if bad<=int(os.environ.get('SHOW','8')):
                try: d=walk(json.loads(a),json.loads(b)); i=next((i for i,(x,y) in enumerate(zip(a,b)) if x!=y),0); print(u[:90],len(a),len(b),len(d),'diffs',a[max(0,i-60):i+20],b[max(0,i-60):i+20]); [print('   ',str(x)[:300]) for x in d[:4]]
                except Exception as e: print(u,'ERR',e,a[:80],b[:80])
    print('same / different / bytes:',by)
finally: [p.terminate() for p in ps]; [p.wait() for p in ps]; home.cleanup()
sys.exit(bad > 0)

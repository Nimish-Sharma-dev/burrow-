import sqlite3, os, base64, time, json
from playwright.sync_api import sync_playwright
DATA='/tmp/st_data'; DB=DATA+'/burrow.db'; SERVER='http://localhost:8787'
res=[]; errs={'A':[],'B':[],'C':[]}
def ok(l,c): res.append(bool(c)); print(('PASS ' if c else 'FAIL ')+l, flush=True); return c
def q(sql,*a):
    c=sqlite3.connect('file:'+DB+'?mode=ro',uri=True); r=c.execute(sql,a).fetchall(); c.close(); return r
def blobs():
    d=DATA+'/blobs'; return sum(len(f) for _,_,f in os.walk(d)) if os.path.exists(d) else 0
def until(fn, t=15):
    end=time.time()+t
    while time.time()<end:
        if fn(): return True
        time.sleep(0.25)
    return False
def caught_up(): return q("select count(*) from devices where last_ack < (select coalesce(max(seq),0) from events)")[0][0]==0
def mk(b,name):
    ctx=b.new_context(viewport={'width':1200,'height':800}); pg=ctx.new_page()
    pg.on('console', lambda m: errs[name].append(m.text[:160]) if m.type=='error' else None)
    pg.on('pageerror', lambda e: errs[name].append('PAGEERR '+str(e)[:200]))
    pg.goto('http://localhost:1420/vtest.html'); pg.wait_for_function("document.title==='ready'", timeout=15000); return pg
def W(pg,js,arg=None,t=10000): pg.wait_for_function(js,arg=arg,timeout=t)
HAVE="(async()=>{ const h=[...window.__sync.chat.msgs.values()].find(m=>m.att.length).att[0].hash; return !!(await window.__idb.get(window.__sync.chat.k('blob:'+h))) })()"
with sync_playwright() as p:
    b=p.chromium.launch(); A=mk(b,'A'); B=mk(b,'B')
    r=A.evaluate("""async (s)=>{ const r=await window.__eng.createSpace(s,{display_name:'Ann',color:'#e0645c'}); await window.__sync.configure({serverUrl:s,token:r.token,spaceId:r.space_id,userId:r.user_id,name:'Ann',color:'#e0645c'}); return r }""", SERVER)
    W(A,"window.__sync.status==='online'")
    bcfg=B.evaluate("""async ([s,c])=>{ const r=await window.__eng.joinSpace(s,{invite_code:c,display_name:'Bob',color:'#4f8fd6'}); const cfg={serverUrl:s,token:r.token,spaceId:r.space_id,userId:r.user_id,name:'Bob',color:'#4f8fd6'}; await window.__sync.configure(cfg); return cfg }""",[SERVER,r['invite_code']])
    W(B,"window.__sync.status==='online'"); A.wait_for_timeout(1000)
    A.evaluate("""async()=>{ for(let i=0;i<5;i++) window.__sync.chat.send({text:'hello '+i});
      const b=new Uint8Array(40000); for(let o=0;o<b.length;o+=65536) crypto.getRandomValues(b.subarray(o,Math.min(o+65536,b.length))); const att=await window.__sync.chat.prepareFile(new File([b],'holiday.bin',{type:'application/octet-stream'}));
      window.__sync.chat.send({text:'a file',att:[att]}); await window.__store.createNote('Plan.md','# Plan\\nbuy tickets\\n'); }""")
    W(B,"window.__sync.chat.msgs.size===6", t=12000); ok('messages and a file reach the other device', True)
    ok('both devices confirmed what they stored', until(lambda: len(q("select id from devices where last_ack>0"))==2))
    ok('the server forgot delivered chat', until(lambda: q("select count(*) from events where kind='chat'")[0][0]==0))
    ok('the server forgot the delivered file', until(lambda: blobs()==0))
    ok('notes are still on the server for new devices', q("select count(*) from events where kind='doc'")[0][0]>=1)
    ok('A still has every message locally', A.evaluate("window.__sync.chat.msgs.size")==6)
    ok('B still has every message locally', B.evaluate("window.__sync.chat.msgs.size")==6)
    ok('the file is still on both devices without the server', A.evaluate(HAVE) and B.evaluate(HAVE))
    until(caught_up, 15)
    A.evaluate("window.__showConnect()"); A.wait_for_selector('.stor-grid', timeout=8000)
    if not ok('storage panel shows both devices up to date', A.evaluate("document.querySelectorAll('.stor-devs .sdot.ok').length")==2):
        print('DBG devices', q('select id,last_ack,last_seen from devices'), 'maxseq', q('select max(seq) from events'), 'events', q('select kind,count(*) from events group by kind'))
        print('DBG panel', A.inner_text('.stor-devs'))
        print('DBG usage', A.evaluate("window.__eng.fetchUsage(window.__sync.cfg).then(u=>JSON.stringify({max:u.max_seq,pr:u.pruned_upto,dev:u.devices.map(d=>[d.user,d.last_ack])}))"))
    t=A.inner_text('#stor-body'); ok('storage panel shows the mailbox rules', 'mailbox' in t and '0 days' in t)
    ok('storage panel marks this computer', 'this computer' in A.inner_text('.stor-devs'))
    until(caught_up, 15)
    B.evaluate("()=>{ window.__sync.cfg.serverUrl='http://localhost:9'; window.__sync.ws.close(); }"); B.wait_for_timeout(600)
    A.evaluate("()=>{ for(let i=0;i<3;i++) window.__sync.chat.send({text:'while Bob was away '+i}) }")
    until(lambda: q("select count(*) from events where kind='chat'")[0][0]>=3, 10); time.sleep(3.5)
    n=q("select count(*) from events where kind='chat'")[0][0]
    if not ok('messages wait on the server while a device is away', n==3): print('DBG chat events', n, q("select seq,substr(cast(data as text),1,80) from events where kind='chat'"), q('select id,last_ack from devices'))
    B.evaluate("()=>{ window.__sync.cfg.serverUrl='http://localhost:8787'; window.__sync.reconnectNow(); }")
    W(B,"window.__sync.chat.msgs.size===9", t=12000); ok('the returning device receives everything', True)
    ok('once it confirms, the server forgets them again', until(lambda: q("select count(*) from events where kind='chat'")[0][0]==0))
    # messages typed while a file is still uploading must not get stuck
    A.evaluate("""async()=>{ const b=new Uint8Array(900000); for(let o=0;o<b.length;o+=65536) crypto.getRandomValues(b.subarray(o,Math.min(o+65536,b.length))); const att=await window.__sync.chat.prepareFile(new File([b],'big.bin',{type:'application/octet-stream'}));
       window.__sync.chat.send({text:'big file',att:[att]}); window.__sync.chat.send({text:'typed during the upload 1'}); window.__sync.chat.send({text:'typed during the upload 2'}); }""")
    W(A,"window.__sync.chat.outbox.length===0", t=15000); ok('messages sent while a file uploads are not left behind', True)
    W(B,"[...window.__sync.chat.msgs.values()].some(m=>m.text==='typed during the upload 2')", t=10000); ok('...and they reach the other device', True)
    # unsent edits are marked
    A.evaluate("window.__showVault()"); A.evaluate("()=>{ window.__sync.cfg.serverUrl='http://localhost:9'; window.__sync.ws.close(); }"); A.wait_for_timeout(600)
    A.evaluate("async()=>{ const d=await window.__sync.getDoc('Plan.md'); d.ytext.insert(d.ytext.length,'offline edit\\n'); }"); A.wait_for_timeout(800)
    ok('an unsent edit is marked as waiting', A.evaluate("window.__sync.pendingPaths().has('Plan.md')"))
    ok('the file list shows the waiting marker', A.evaluate("!!document.querySelector('.ti.pend')"))
    A.evaluate("()=>{ window.__sync.cfg.serverUrl='http://localhost:8787'; window.__sync.reconnectNow(); }"); W(A,"window.__sync.status==='online' && window.__sync.pendingPaths().size===0", t=15000)
    A.wait_for_timeout(700); ok('the marker clears once it is delivered', A.evaluate("!document.querySelector('.ti.pend')"))
    W(B,"window.__store.notes.get('Plan.md')?.text.includes('offline edit')", t=8000); ok('the edit reaches the other device', True)
    ok('the server forgets confirmed chat before a new device joins', until(lambda: q("select count(*) from events where kind='chat'")[0][0]==0))
    # backup, then a brand new device restores its history
    bk=A.evaluate("window.__export()"); ok('backup contains notes, messages and the file', bk['notes']>=3 and bk['messages']==12 and bk['media']>=1)
    open('/tmp/st_backup.zip','wb').write(base64.b64decode(A.evaluate("Object.values(window.__backups)[0]")))
    C=mk(b,'C')
    C.evaluate("async (cfg)=>{ await window.__sync.configure(cfg) }", bcfg); W(C,"window.__sync.status==='online'", t=12000); C.wait_for_timeout(1500)
    ok("a new device gets the notes from the server", C.evaluate("window.__store.notes.has('Plan.md')"))
    ok('...but not the old chat, which the server already forgot', C.evaluate("window.__sync.chat.msgs.size")==0)
    C.evaluate("window.__showConnect()"); C.wait_for_selector('#bk-file', state='attached'); C.set_input_files('#bk-file','/tmp/st_backup.zip'); W(C,"document.querySelector('#bk-msg').innerText.startsWith('Restored')", t=10000)
    ok('restoring brings back the whole chat history', C.evaluate("window.__sync.chat.msgs.size")==12)
    ok('the restored file can be opened without the server', C.evaluate(HAVE))
    ok('restore did not touch notes the device already had', 'Nothing you already had was changed' in C.inner_text('#bk-msg'))
    C.reload(); C.wait_for_function("document.title==='ready'")
    ok('the restored history survives a restart', C.evaluate("window.__sync.configure(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('burrow.sync.'))))).then(()=>window.__sync.chat.msgs.size)")==12)
    b.close()
print('RESULT',sum(res),'/',len(res)); print('ERRORS',{k:[e for e in v if 'localhost:9' not in e and 'UNSAFE_PORT' not in e][:3] for k,v in errs.items()})

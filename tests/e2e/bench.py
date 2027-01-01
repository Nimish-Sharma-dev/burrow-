import sqlite3, os, json, time
from playwright.sync_api import sync_playwright
DATA='/tmp/bench_data'; DB=DATA+'/burrow.db'; SERVER='http://localhost:8787'
def q(sql,*a):
    c=sqlite3.connect('file:'+DB+'?mode=ro',uri=True); r=c.execute(sql,a).fetchall(); c.close(); return r
def du(p): return sum(os.path.getsize(os.path.join(d,f)) for d,_,fs in os.walk(p) for f in fs) if os.path.exists(p) else 0
def dbsize(): return sum(os.path.getsize(DB+x) for x in ['','-wal'] if os.path.exists(DB+x))
T0=time.time(); out={}
def log(m): print(f'[{time.time()-T0:5.1f}s] {m}', flush=True)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page()
    pg.goto('http://localhost:1420/vtest.html'); pg.wait_for_function("document.title==='ready'")
    pg.evaluate("""async (s)=>{ const r=await window.__eng.createSpace(s,{display_name:'Ann'}); await window.__sync.configure({serverUrl:s,token:r.token,spaceId:r.space_id,userId:r.user_id,name:'Ann',color:'#e0645c'}) }""", SERVER)
    pg.wait_for_function("window.__sync.status==='online'"); pg.wait_for_timeout(1500); out['empty_server_db_bytes']=dbsize()
    # 1. a note typed one character at a time
    pg.evaluate("async()=>{ await window.__store.createNote('Bench.md','') }"); pg.wait_for_timeout(500)
    pg.evaluate("""async()=>{ const d=await window.__sync.getDoc('Bench.md'); for(let i=0;i<3000;i++){ d.ytext.insert(d.ytext.length, String.fromCharCode(97+i%26)); if(i%100===0) await new Promise(r=>setTimeout(r,5)); } }""")
    pg.wait_for_function("window.__sync.outstanding.size===0", timeout=120000); pg.wait_for_timeout(1500)
    rows,by=q("select count(*), coalesce(sum(length(data)),0) from events where path='Bench.md' and kind='doc'")[0]
    out['note_3000_keystrokes']={'typed_characters':3000,'rows_left_on_server':rows,'bytes_on_server':by}; log('notes done')
    # 2. a long chat
    pg.evaluate("""async()=>{ for(let i=0;i<2000;i++){ window.__sync.chat.send({text:'Message number '+i+' - some ordinary chat text of average length.'}); if(i%200===0) await new Promise(r=>setTimeout(r,20)); } }""")
    pg.wait_for_function("window.__sync.chat.outbox.length===0", timeout=150000)
    c_rows,c_bytes=q("select count(*), coalesce(sum(length(data)),0) from events where kind='chat'")[0]
    t=pg.evaluate("""()=>{ const c=window.__sync.chat; const t0=performance.now(); const j=JSON.stringify({msgs:[...c.msgs.values()],reads:c.reads}); return {json_bytes:j.length, ms:Math.round(performance.now()-t0)} }""")
    out['chat_2000_messages']={'server_rows':c_rows,'server_payload_bytes':c_bytes,'bytes_per_message_on_server':round(c_bytes/max(c_rows,1)),'device_state_bytes':t['json_bytes'],'device_save_prepare_ms':t['ms']}; log('chat done')
    # 3. twenty 200 KB files, then delete everything
    pg.evaluate("""async()=>{ for(let i=0;i<20;i++){ const b=new Uint8Array(200*1024); for(let o=0;o<b.length;o+=65536) crypto.getRandomValues(b.subarray(o,Math.min(o+65536,b.length))); b[0]=i; const att=await window.__sync.chat.prepareFile(new File([b],'doc'+i+'.bin',{type:'application/octet-stream'})); window.__sync.chat.send({text:'file '+i, att:[att]}); } }""")
    pg.wait_for_function("window.__sync.chat.outbox.length===0", timeout=120000)
    out['20_files_200KB']={'server_blob_bytes':du(DATA+'/blobs')}; log('files done')
    pg.evaluate("window.__sync.chat.send({text:'my-secret-text-4711'})"); pg.wait_for_function("window.__sync.chat.outbox.length===0")
    mid=pg.evaluate("window.__sync.chat.sortedList().pop().id"); pg.evaluate("(id)=>window.__sync.chat.remove(id)", mid)
    pg.evaluate("()=>{ for(const m of [...window.__sync.chat.msgs.values()]) if(m.att.length) window.__sync.chat.remove(m.id) }"); pg.wait_for_function("window.__sync.chat.outbox.length===0", timeout=60000); pg.wait_for_timeout(800)
    out['after_deleting']={'secret_text_still_on_server': bool(q("select count(*) from events where cast(data as text) like '%my-secret-text-4711%'")[0][0]), 'deleted_file_messages_still_on_server': q("select count(*) from events where kind='chat' and cast(data as text) like '%doc1.bin%'")[0][0]}
    cl=pg.evaluate("""async()=>{ const est=await navigator.storage.estimate(); const keys=await window.__idb.keys(''); const sizes={}; for(const k of keys){ const v=await window.__idb.get(k); const n=v instanceof Uint8Array? v.length : JSON.stringify(v)?.length||0; const kind=k.split(':')[1]; sizes[kind]=(sizes[kind]||0)+n } return sizes }""")
    out['this_device_storage_bytes']=cl
    out['server_total']={'db_bytes':dbsize(),'events':q("select count(*) from events")[0][0]}
    b.close()
print(json.dumps(out,indent=1))

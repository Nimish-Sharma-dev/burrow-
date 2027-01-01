import sqlite3, time
from playwright.sync_api import sync_playwright
DB='/tmp/sm_data/burrow.db'; SERVER='http://localhost:8787'; res=[]
def ok(l,c): res.append(bool(c)); print(('PASS ' if c else 'FAIL ')+l, flush=True)
def q(sql,*a):
    c=sqlite3.connect('file:'+DB+'?mode=ro',uri=True); r=c.execute(sql,a).fetchall(); c.close(); return r
def mk(b):
    pg=b.new_context().new_page(); errs=[]; pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
    pg.goto('http://localhost:1420/vtest.html'); pg.wait_for_function("document.title==='ready'"); pg._errs=errs; return pg
with sync_playwright() as p:
    b=p.chromium.launch(); A=mk(b); B=mk(b)
    r=A.evaluate("""async (s)=>{ const r=await window.__eng.createSpace(s,{display_name:'Ann'}); await window.__sync.configure({serverUrl:s,token:r.token,spaceId:r.space_id,userId:r.user_id,name:'Ann',color:'#e0645c'}); return r }""", SERVER)
    A.wait_for_function("window.__sync.status==='online'")
    B.evaluate("""async ([s,c])=>{ const r=await window.__eng.joinSpace(s,{invite_code:c,display_name:'Bob'}); await window.__sync.configure({serverUrl:s,token:r.token,spaceId:r.space_id,userId:r.user_id,name:'Bob',color:'#4f8fd6'}) }""",[SERVER,r['invite_code']])
    B.wait_for_function("window.__sync.status==='online'"); A.wait_for_timeout(800)
    # feed: a post with a photo, a story, a comment
    A.evaluate("""async()=>{ const b=new Uint8Array(30000); for(let o=0;o<b.length;o+=65536) crypto.getRandomValues(b.subarray(o,Math.min(o+65536,b.length))); const att=await window.__sync.chat.prepareFile(new File([b],'pic.bin',{type:'application/octet-stream'}));
      window.__post=window.__sync.feed.post({caption:'secret-caption-777',att:[att]}).id; window.__hash=att.hash;
      window.__sync.feed.addStory({kind:'text',text:'story text',bg:'#e7a548'}); }""")
    B.wait_for_function("window.__sync.feed.posts.size===1 && window.__sync.feed.stories.size===1", timeout=10000); ok('post and story reach the partner', True)
    B.evaluate("(id)=>window.__sync.feed.comment(id,'nice!')", A.evaluate("window.__post"))
    A.wait_for_function("window.__sync.feed.comments.size===1", timeout=8000); ok('comment reaches the author', True)
    B.wait_for_function("window.__sync.mediaPending.size===0", timeout=8000)
    has=B.evaluate("(async()=>{ const h=[...window.__sync.feed.posts.values()][0].att[0].hash; return !!(await window.__idb.get(window.__sync.chat.k('blob:'+h))) })()"); ok('partner fetched the photo before confirming', has)
    # pet: outfit, nudge, gift
    A.evaluate("window.__sync.pet.setOutfit({hat:'beanie',skin:'snow'},'hamster'); window.__sync.pet.sendNudge({kind:'ping',text:'hello pet'}); window.__sync.pet.sendGift('crown','enjoy')")
    B.wait_for_function("window.__sync.pet.partnerOutfit()?.outfit.hat==='beanie' && window.__sync.pet.nudges.size===1 && window.__sync.pet.pendingGifts().length===1", timeout=8000); ok('outfit, nudge and gift reach the partner', True)
    B.evaluate("window.__sync.pet.answerGift([...window.__sync.pet.gifts.keys()][0], true)")
    A.wait_for_function("window.__sync.pet.sentGifts()[0].status==='accepted'", timeout=8000); ok('gift acceptance reaches the giver', True)
    # deleting really erases on the server
    ok('before deleting, the caption is on the server', q("select count(*) from events where cast(data as text) like '%secret-caption-777%'")[0][0]==1)
    A.evaluate("(id)=>window.__sync.feed.deletePost(id)", A.evaluate("window.__post")); B.wait_for_function("[...window.__sync.feed.posts.values()][0].deleted===true", timeout=8000)
    ok('after deleting, it is gone from the server', q("select count(*) from events where cast(data as text) like '%secret-caption-777%'")[0][0]==0)
    ok('and the comment went with it', q("select count(*) from events where cast(data as text) like '%nice!%'")[0][0]==0)
    # both devices confirm
    ok('both devices confirmed', (lambda: any(time.sleep(0.5) or len(q("select id from devices where last_ack>0"))==2 for _ in range(20)))())
    # reload keeps everything
    B.reload(); B.wait_for_function("document.title==='ready'")
    n=B.evaluate("window.__sync.configure(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('burrow.sync.'))))).then(()=>[window.__sync.feed.posts.size,window.__sync.pet.nudges.size,window.__sync.pet.gifts.size])")
    ok('feed and pet state survive a restart', n==[1,1,1])
    ok('no page errors', not A._errs and not B._errs)
    b.close()
print('RESULT',sum(res),'/',len(res))

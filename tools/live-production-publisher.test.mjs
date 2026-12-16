import { readFile } from "node:fs/promises";
import { execFile as execFileCb } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { promisify } from "node:util";
import { test } from "node:test";
import assert from "node:assert/strict";
const execFile = promisify(execFileCb);

test("Chromium admin frame writes only approved gzip display to a local Firestore double", {
  skip: !process.env.LIVE_TEST_CHROME
}, async t => {
  const publisher = await readFile(new URL("../assets/js/live-shared-production-publisher.js", import.meta.url));
  const auth = '<script>window.scAuth={currentUser:{uid:"self"}};window.scReady=Promise.resolve()</script>';
  const inner = `<!doctype html>${auth}<script>
    let role="admin", app={activeCompetitionId:"spring",activeStageId:"stage-1"}, stored, writes=0;
    const snap = value => ({exists: value !== undefined, data:()=>value});
    window.scDb={
      collection(path){return {doc(id){return path+"/"+id}}},
      async runTransaction(fn){return fn({
        get: async path=>snap(path==="users/self"?{role}:path==="settings/app"?app:stored),
        set(path,value){if(path!=="stageResults/__live_public_snapshot_v2") throw Error(path);
          stored=value; writes++}
      })}
    };
  </script><script src="/publisher.js"></script><script>
    (async()=>{
      if (!window.scLiveProductionPublisher) {
        parent.postMessage("blocked",location.origin);
        return;
      }
      const check = (ok,message)=>{if (!ok) throw Error(message)};
      const equal = (left,right,label)=>check(left===right,label);
      const stamp=Date.now()-100;
      const rounds=Object.fromEntries([1,2,3,4,5,6].map(id=>[id,"<thead><tr><th>W"+id+"</th></tr></thead>"]));
      const roundTitles=Object.fromEntries([1,2,3,4,5,6].map(id=>[id,"W"+id]));
      const frame={schemaVersion:2,generatedAtMs:stamp,stageKey:"spring||stage-1",rounds,roundTitles,
        sections:{liveStageName:"Test",liveUpdatedAt:"Now",
          zonesContainer:'<div class="section" onclick="alert(1)"><b>Allowed</b></div><img src="/unwanted"><iframe src="/unwanted"></iframe>',
          finalBigFishBox:"",bigFishTable:"",bfCount:"0",privateRegistrations:"do-not-publish"}};
      async function reject(value, code) {
        try {await window.scLiveProductionPublisher.write(value)} catch (err) {
          equal(err.code,code,"unexpected error");return;
        }
        throw Error("unexpected publish: "+code);
      }
      role="member";await reject(frame,"live-admin-role-required");
      role="admin";parent.scAuth.currentUser={uid:"other"};await reject(frame,"live-admin-auth-required");
      parent.scAuth.currentUser={uid:"self"};
      await reject({...frame,stageKey:"spring||stage-2"},"live-stage-changed");
      await reject({...frame,sections:{...frame.sections,zonesContainer:"x".repeat(3*1024*1024+1)}},"live-snapshot-too-large");
      equal(writes,0,"rejected operations wrote");
      equal((await window.scLiveProductionPublisher.write(frame)).published,true,"first frame");
      equal(stored.encoding,"gzip-base64","encoding");
      const binary=Uint8Array.from(atob(stored.payload),c=>c.charCodeAt(0));
      const parsed=await new Response(new Blob([binary]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
      check(parsed.sections.zonesContainer==='<div class="section"><b>Allowed</b></div>',"sanitizer");
      check(!("privateRegistrations" in parsed.sections),"allowlist leakage");
      check(parsed.rounds[6].includes("<th>W6</th>"),"round markup");
      equal((await window.scLiveProductionPublisher.write(frame)).published,false,"duplicate frame");
      equal((await window.scLiveProductionPublisher.write({...frame,generatedAtMs:stamp-1})).published,false,"stale frame");
      await reject({...frame,stageKey:"closed",generatedAtMs:stamp+1},"live-stage-changed");
      app={liveClosed:true};
      equal((await window.scLiveProductionPublisher.write({...frame,stageKey:"closed",generatedAtMs:stamp+1})).published,true,"closed frame");
      equal(writes,2,"write count");
      parent.postMessage("passed",location.origin);
    })().catch(err=>parent.postMessage("failure: "+err.message,location.origin));
  </script>`;
  let unwanted = 0;
  const server=createServer((req,res)=>{
    if(req.url==="/publisher.js"){res.setHeader("Content-Type","application/javascript");return res.end(publisher)}
    if(req.url?.startsWith("/live.html")) return res.end(inner);
    if (req.url === "/unwanted") unwanted++;
    res.end(`<!doctype html>${auth}<p id="result">pending</p>
      <script>window.addEventListener("message",e=>document.getElementById("result").textContent=e.data)</script>
      <iframe src="/live.html?publish-live=1"></iframe>`);
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close()});
  for(const [path,result] of [["/wrong-parent","blocked"],["/admin-weigh.html","passed"]]) {
    const {stdout}=await execFile(process.env.LIVE_TEST_CHROME,["--headless","--no-sandbox","--disable-gpu",
      "--disable-background-networking","--virtual-time-budget=18000","--dump-dom",
      "http://127.0.0.1:"+server.address().port+path],{timeout:30000});
    assert.match(stdout,new RegExp('<p id="result">'+result+'</p>'));
  }
  assert.equal(unwanted,0);
});

const { readFileSync } = require("node:fs");
const { webcrypto } = require("node:crypto");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { test } = require("node:test");
const s = readFileSync(require.resolve("../assets/js/auth.js"),"utf8");
const start = s.indexOf("  function normalizeTeamName(");
const end = s.indexOf("  // USER DOC",start);
assert(start>0&&end>start);
function setup(seed = {}) {
  const data = new Map(Object.entries(seed));
  let tail = Promise.resolve(), no = 0;
  const db = {
    collection(c) {
      return {
        doc(id) { return { path:c+"/"+id,id }; },
        where(k, op, value) { return { limit() { return { async get(options) {
          assert.equal(options?.source,"server");
          return { empty:![...data].some(([id,row])=>id.startsWith(c+"/")&&row[k]===value) };
        } }; } }; }
      };
    },
    runTransaction(fn) {
      const wait = tail.then(async()=>{
        const pending = [];
        await fn({ async get(ref) { return { exists:data.has(ref.path) }; },
          set(ref,row) { pending.push([ref.path,row]); } });
        for(const [id,row] of pending)data.set(id,row);
      });
      tail = wait.catch(()=>{});
      return wait;
    }
  };
  const fn = vm.runInNewContext(s.slice(start,end)+"\n({createTeam,isTeamNameTaken,saveTeamCache,teamDocIdFor,normalizeTeamName});",{
    crypto:webcrypto,TextEncoder,
    localStorage:{setItem(){throw Error("denied");}},
    window:{firebase:{firestore:{FieldValue:{serverTimestamp:()=>123}}}},
    genJoinCode:()=>String(++no).padStart(6,"0")
  });
  return { data, db, ...fn };
}

test("same normal name with changed case/spaces commits exactly one team and captain profile", async () => {
  const { data,db,createTeam }=setup();
  const both=await Promise.allSettled([
    createTeam(db," Золотий   Короп ", "one",{ firstName:"Іван" }),
    createTeam(db,"золотий короп", "two",{ firstName:"Петро" })
  ]);
  assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
  const rejected=both.find(x=>x.status==="rejected");
  assert.equal(rejected.reason.message,"team_name_taken");
  const teams=[...data].filter(([id])=>id.startsWith("teams/"));
  const users=[...data].filter(([id])=>id.startsWith("users/"));
  assert.equal(teams.length,1); assert.equal(users.length,1);
  assert.equal(users[0][1].teamId,teams[0][0].slice("teams/".length));
  assert.equal(teams[0][1].nameKey,"золотий короп");
});

test("preserves existing nameKey records and old exact names without changing their IDs", async()=>{
  const legacy={
    "teams/old1":{name:"Gold Carp",nameKey:"gold carp"},
    "teams/old2":{name:"Золота риба"}
  };
  const { data,db,createTeam }=setup(legacy);
  await assert.rejects(createTeam(db,"GOLD   CARP","one",{}),/team_name_taken/);
  await assert.rejects(createTeam(db,"Золота риба","two",{}),/team_name_taken/);
  assert.deepEqual(Object.fromEntries(data),legacy);
});

test("browser storage denial does not invalidate successful signup",()=>{
  assert.doesNotThrow(()=>setup().saveTeamCache("one",{teamId:"test"}));
});

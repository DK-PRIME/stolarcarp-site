const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const { test } = require("node:test");
const source = readFileSync(require.resolve("../assets/js/auth.js"), "utf8");
const start = source.indexOf("  const resetAcceptedMessage");
const end = source.indexOf("  // ===", start);
assert.ok(start > 0 && end > start);

async function simulate({ email = "demo@example.test", error, unready = false, invalid = false } = {}) {
  const field = { value:email, validity:{typeMismatch:invalid}, focus() { field.focused = true; } };
  const button = { enabled: true };
  const messages = [];
  let calls = 0;
  const window = unready ? {} : { scAuth: { async sendPasswordResetEmail(s) {
    calls++; assert.equal(s, email.trim()); assert.equal(button.disabled, true);
    if (error) throw Object.assign(new Error("internal"), { code:error });
  } } };
  const handler = vm.runInNewContext(source.slice(start,end)+"\nonResetPassword", {
    window, loginMsg:{}, resetPassBtn:button, $:()=>field,
    async waitFirebase(){throw new Error("not ready");},
    setMsg:(element, text, type)=>messages.push({text,type})
  });
  await handler({preventDefault(){}});
  return { calls, focused:field.focused, disabled:button.disabled, ...messages.at(-1) };
}
test("does not claim delivery or disclose whether a registered account exists", async () => {
  const known = await simulate();
  const unknown = await simulate({ error:"auth/user-not-found" });
  assert.deepEqual(known, unknown);
  assert.match(known.text,/Запит прийнято.*Якщо/);
  assert.doesNotMatch(known.text,/надіслано|відправлено/);
});
test("auth initializes independently of Firestore; missing auth reports the failure and unlocks", async () => {
  assert.equal((await simulate()).calls,1);
  const unavailable = await simulate({unready:true});
  assert.equal(unavailable.type,"err");
  assert.equal(unavailable.disabled,false);
  assert.equal(unavailable.calls,0);
});
test("invalid address does not send; rate limits are shown", async () => {
  const invalid = await simulate({email:"bad",invalid:true});
  assert.equal(invalid.calls,0);
  assert.equal(invalid.focused,true);
  const limited = await simulate({error:"auth/too-many-requests"});
  assert.match(limited.text,/Забагато спроб/);
  assert.equal(limited.type,"err");
});

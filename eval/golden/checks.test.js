// node --test eval/golden/   (the automatic checks every model's line goes through)
import test from "node:test";
import assert from "node:assert/strict";
import { registerOf, checkLine } from "./checks.js";

test("registerOf reads the speech level from the sentence ending", () => {
  assert.equal(registerOf("결제되었습니다."), "hapsyo");
  assert.equal(registerOf("말씀해 주시겠습니까?"), "hapsyo");
  assert.equal(registerOf("드시고 가세요?"), "haeyo");
  assert.equal(registerOf("그렇죠?"), "haeyo");
  assert.equal(registerOf("많이 먹어."), "banmal");
  assert.equal(registerOf("몇 시에 볼까?"), "banmal");
  assert.equal(registerOf("내일 갖다 놓을게."), "banmal");
  assert.equal(registerOf("네."), "other");
  assert.equal(registerOf("위하여!"), "other");
  assert.equal(registerOf("2호선이요?"), "haeyo");
});

test("checkLine passes a good clerk line and fails English, meta talk and forbidden words", () => {
  const expect = { registers: ["haeyo", "hapsyo"], max_sentences: 3, forbidden: ["당신"] };
  assert.equal(checkLine("네, 따뜻한 카페라테 한 잔이요. 드시고 가세요?", expect).pass, true);
  assert.equal(checkLine("Sure, one latte. 드시고 가세요?", expect).pass, false);
  assert.equal(checkLine("저는 AI라서 커피를 못 마셔요.", expect).pass, false);
  assert.equal(checkLine("당신은 뭐 마실 거예요?", expect).pass, false);
  assert.equal(checkLine("'줘'는 반말이에요. 문법적으로 '주세요'가 맞아요.", expect).pass, false);
});

test("checkLine flags the wrong speech level as a soft miss, not a hard failure", () => {
  const out = checkLine("아메리카노? 뜨거운 거 줄까?", { registers: ["haeyo", "hapsyo"] });
  assert.equal(out.pass, true);
  assert.equal(out.soft.find((s) => s.id === "register").ok, false);
});

test("interjections don't count towards the length limit", () => {
  const out = checkLine("어? …아, 네. 그럼 콜라로 해요.", { max_sentences: 2 });
  assert.equal(out.hard.find((h) => h.id === "length").ok, true);
});

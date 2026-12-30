// Which messages skip the coach (server/roleplay/routine.js), and above all which must not.
import test from "node:test";
import assert from "node:assert/strict";
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || "postgres://not-used";
const { precheck } = await import("../server/roleplay/korean.js");
const { isRoutine } = await import("../server/roleplay/routine.js");
const { scenarioById } = await import("../server/roleplay/agent.js");

const skips = (id, heard, text, previous = []) => { const s = scenarioById.get(id); return isRoutine(s, text, precheck(s, text), heard, previous); };

const SKIP = [
  ["cafe-order", "주문 도와드릴까요?", "네"], ["cafe-order", "카드 여기 있습니다.", "감사합니다"],
  ["cafe-order", "영수증 드릴까요?", "네, 감사합니다!"], ["pharmacy", "이 약은 식후 30분에 드세요.", "네 알겠습니다."],
  ["pharmacy", "이 약은 식후 30분에 드세요.", "아, 네. 감사합니다."], ["uni-group-project", "그럼 제가 자료를 보낼게요.", "고마워요"],
  ["subway-seat", "여기 앉아요, 학생.", "감사합니다"], ["work-leave-early", "그래요, 오늘은 일찍 들어가요.", "네, 감사합니다."],
  ["friends-banmal", "그럼 토요일에 보자!", "응, 알았어"], ["restaurant-sides", "어서 오세요!", "안녕하세요"],
];
for (const [id, heard, text] of SKIP) test(`no coach: ${heard} → ${text}`, () => assert.equal(skips(id, heard, text), true));

const COACH = [
  ["pharmacy", "어디가 불편하세요?", "네", "doesn't answer an open question"],
  ["cafe-order", "드시고 가세요, 포장이세요?", "네", "doesn't answer either-or"],
  ["cafe-order", "사이즈는 큰 걸로 드릴까요? 카드세요?", "네", "two questions"],
  ["uni-group-project", "내일 안 바빠요?", "네", "ambiguous yes"],
  ["work-leave-early", "내일까지 보고서 끝내 주세요.", "네", "a bare 네 to a boss"],
  ["work-job-interview", "먼저 간단하게 자기소개 부탁드립니다.", "네, 알겠습니다", "asked to speak"],
  ["work-mistake-apology", "보고서 숫자가 다 틀렸어요.", "감사합니다", "thanks for a complaint"],
  ["uni-group-project", "수진이에요, 반가워요.", "네", "a greeting needs a greeting"],
  ["kiip-clinic", "처음 오셨어요?", "감사합니다", "thanks is no answer"],
  ["kiip-clinic", "처음 오셨어요?", "네, 알겠습니다", "알겠습니다 is no answer"],
  ["refuse-invitation", "같이 갈래요?", "아니요", "a blunt no"], ["refuse-invitation", "같이 갈래요?", "괜찮아요", "a refusal"],
  ["work-leave-early", "그래요, 들어가요.", "수고하세요", "수고하세요 to a superior"],
  ["work-leave-early", "그래요, 들어가요.", "네, 감사합니다. 수고하세요", "a slip after a fixed phrase"],
  ["cafe-order", "카드 여기 있습니다.", "고마워", "반말 to a clerk"], ["cafe-order", "카드 여기 있습니다.", "응", "반말 to a clerk"],
  ["subway-seat", "여기 앉아요, 학생.", "고마워요", "light to an elder"], ["friends-banmal", "그럼 토요일에 보자!", "네, 감사합니다", "too formal for a friend"],
  ["cafe-order", "카드 여기 있습니다.", "감사함니다", "a spelling mistake"], ["cafe-order", "카드 여기 있습니다.", "감사 합니다", "a spacing mistake"],
  ["cafe-order", "카드 여기 있습니다.", "네네", "네네 can sound short"], ["cafe-order", "카드 여기 있습니다.", "네?", "a question"],
  ["cafe-order", "카드 여기 있습니다.", "ok 감사합니다", "English mixed in"], ["cafe-order", "카드 여기 있습니다.", "...", "nothing said"],
  ["cafe-order", "주문 도와드릴까요?", "네, 커피 주세요", "anything more than the phrase"],
];
for (const [id, heard, text, why] of COACH) test(`coach (${why}): ${heard} → ${text}`, () => assert.equal(skips(id, heard, text), false));

test("never twice in a row, and the switch turns it off", () => {
  assert.equal(skips("cafe-order", "카드 여기 있습니다.", "감사합니다", [{ note: { rule_based: true } }]), false);
  assert.equal(skips("cafe-order", "카드 여기 있습니다.", "감사합니다", [{ note: { severity: "none" } }]), true);
  process.env.ROLEPLAY_COACH_SKIP = "off";
  try { assert.equal(skips("cafe-order", "카드 여기 있습니다.", "감사합니다"), false); } finally { delete process.env.ROLEPLAY_COACH_SKIP; }
});

// A stand-in for the Claude API, for trying the AI features without an API key or credit.
//   node tools/mock-claude.js            (listens on http://localhost:4010)
//   then in .env:  ANTHROPIC_BASE_URL=http://localhost:4010   ANTHROPIC_API_KEY=mock
// It answers every request with canned, schema-shaped JSON (role-play) or a fixed text (Explain my mistake).
// MOCK_DELAY=3000 makes each answer take 3 seconds, about what the real one takes (default 300 ms).
// Remove both lines from .env to go back to the real API.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT) || 4010;
let n = 0;

function answer(body) {
  const req = body.output_config?.format?.schema?.required || [];
  const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === "user");
  const said = typeof lastUser?.content === "string" ? lastUser.content : (lastUser?.content || []).map((c) => c.text || "").join("\n");
  // Read anything: word look-ups (server/read/lookup.js)
  if (req.includes("words")) {
    const KNOWN = { "임차인": ["tenant", "賃借人"], "임대인": ["landlord", "賃貸人"], "퇴실하다": ["to move out", "退室"], "퇴실": ["moving out", "退室"], "납부하다": ["to pay (a bill)", "納付"], "납부": ["payment", "納付"], "관리비": ["maintenance fee", "管理費"], "인상하다": ["to raise (a price)", "引上"], "파손하다": ["to damage", "破損"] };
    return { words: JSON.parse(said).items.map((x) => ({ id: x.id, ...(x.senses ? { kind: "word", meaning: x.senses.split(/[,;]/)[0], hanja: "" } : /^(민지|지영)/.test(x.word) ? { kind: "name", meaning: "", hanja: "" }
      : { kind: "word", meaning: KNOWN[x.word]?.[0] || `(mock) ${x.word}`, hanja: KNOWN[x.word]?.[1] || "" }) })) };
  }
  // Real-life scenarios: the director's plan and each character's line (server/scenes/swarm.js)
  if (req.includes("speakers")) {
    const ids = body.output_config.format.schema.properties.speakers.items.properties.id.enum;
    const to = (said.match(/<learner_message to="([^"]+)"/) || [])[1] || ids[0];
    const other = ids.find((i) => i !== to);
    n++;
    return { speakers: [{ id: to, intent: "Answer the learner warmly." }, ...(n % 2 ? [{ id: other, intent: "React, then ask the learner a question." }] : [])], beat: n % 3 === 0 ? 1 : -1, scene_done: false };
  }
  if (req.includes("line") && req.includes("line_en")) {
    const sys = (body.system || []).map((x) => x.text || x).join("");
    const who = (sys.match(/^You are ([^,]+),/) || [])[1] || "";
    const LINES = {
      "박 부장님": ["그래, 잘 왔어요. 자, 한 잔 받아요.", "Good, glad you came. Here, take a drink."],
      "이 대리님": ["부장님 잔 비었어요. 두 손으로 따라 드리면 좋아요.", "The head's glass is empty. It's nice to pour with two hands."],
      "민준 씨": ["저도 처음이라 긴장돼요. 고향이 어디예요?", "It's my first time too, I'm nervous. Where's your hometown?"],
      "지수": ["야, 뭐 마실래? 나는 딸기 라테!", "Hey, what do you want to drink? I'm having a strawberry latte!"],
      "태호 씨": ["한국어 정말 잘하시네요. 얼마나 배웠어요?", "Your Korean is really good. How long have you studied?"],
    };
    const [line, line_en] = LINES[who] || ["아, 그래요? 좋네요. 그럼 다음에는 뭐 할까요?", "Oh really? Nice. So what shall we do next?"];
    return { line, line_en, hard_words: [] };
  }
  if (req.includes("scene_done")) {
    n++;
    // Beginner path chats: short taught Korean, with one line that is too hard now and then so the level guard has work
    if (/<taught_so_far>/.test((body.system || []).map((x) => x.text || x).join(""))) {
      const LINES = [["네, 반가워요!", "Nice to meet you!"], ["아, 그래요? 좋아요!", "Oh, really? Great!"], ["직업이 무엇인지 말씀해 주시겠어요?", "Could you tell me what your occupation is?"]];
      const [reply, reply_en] = LINES[n % 3];
      return { reply, reply_en, hard_words: [], scene_done: n % 5 === 0 };
    }
    const rude = /당신|싫어요|\b너\b|수고하세요/.test(said);
    return {
      reply: rude ? "어? …아, 네. 그래요? 음, 알겠어요. 그럼 이유를 좀 말해 줄 수 있어요?" : n % 3 === 0
        ? "그렇군요. 귀하의 불가피한 사정을 감안하여 양해하겠습니다. 향후 일정 조율에 유의해 주세요."
        : "아, 그래요? 알겠어요. 그럼 다음에는 꼭 같이 가요. 내일 회의 자료는 준비됐어요?",
      reply_en: rude ? "Huh? …Oh, right. Is that so? Well, OK. Could you tell me why, then?" : "Oh, really? OK. Then let's definitely go together next time. Is tomorrow's meeting material ready?",
      hard_words: [{ word: "회의", meaning: "meeting" }],
      scene_done: n % 5 === 0,
    };
  }
  if (req.includes("socially_appropriate")) {
    const rude = /당신|싫어요|못 가요/.test(said);
    return {
      grammatical: true,
      socially_appropriate: !rude,
      severity: rude ? "major" : "none",
      issues: rude ? [
        { type: "address_term", quote: "당신", explanation: "당신 sounds confrontational to your team leader. Use the title 팀장님." },
        { type: "directness", quote: "못 가요", explanation: "A bare 못 가요 sounds blunt. Soften it: 죄송하지만 이번에는 좀 어려울 것 같습니다." },
      ] : [],
      natural_alternative: rude ? "팀장님, 죄송하지만 마침 선약이 있어서 이번에는 좀 어려울 것 같습니다." : "",
      alternative_en: rude ? "Team leader, I'm sorry, but I happen to have plans, so this time might be difficult." : "",
      praise: rude ? "" : "Nice cushion phrase and a polite closing.",
      targets_used: rude ? [] : ["죄송하지만 마침 선약이 있어서요"],
      grammar_points: rude ? ["-(으)ㄹ 것 같다", "-아/어서"] : [],
      nunchi: rude ? 2 : 5,
    };
  }
  if (req.includes("korean") && req.includes("tip")) return { korean: "팀장님, 죄송하지만 이번 회식에는 참석하기 어려울 것 같습니다.", english: "Team leader, I'm sorry, but I don't think I can attend this dinner.", tip: "Start with a cushion phrase (죄송하지만) and soften with -(으)ㄹ 것 같다." };
  if (req.includes("reply") && req.includes("reply_en")) return { reply: "그렇군요. 일이 있으면 괜찮아요. 다음에 같이 가요.", reply_en: "I see. If you have plans, it's fine. Let's go together next time." };
  if (req.includes("intent_quiz")) return {
    summary: "You declined the team dinner politely and kept a good relationship with your team leader. One early message was too direct.",
    goals: [
      { goal: "Decline without a flat no", met: true, evidence: "죄송하지만 마침 선약이 있어서요" },
      { goal: "Use the title 팀장님 instead of pronouns", met: false, evidence: "You used 당신 once." },
      { goal: "Offer a future positive closing", met: true, evidence: "다음 회식에는 꼭 참석하겠습니다" },
    ],
    strengths: ["Good cushion phrase 죄송하지만", "Clear future promise"],
    focus: [
      { title: "Address people by title", explanation: "In polite speech Koreans avoid 당신; use the title.", example_ko: "팀장님, 잠깐 말씀드려도 될까요?", example_en: "Team leader, may I have a word?", grammar_point: "" },
      { title: "Soften refusals", explanation: "Use -(으)ㄹ 것 같다 to make a refusal less direct.", example_ko: "이번에는 좀 어려울 것 같습니다.", example_en: "This time might be a bit difficult.", grammar_point: "-(으)ㄹ 것 같다" },
    ],
    etiquette_score: 3, grammar_score: 4,
    intent_quiz: [
      { dialogue: "남자: 이번 주 금요일에 회식 어때요?\n여자: 아, 금요일이요? 마음은 정말 가고 싶은데요…", question: "What does the woman mean?", options: ["She will definitely come", "She is politely declining", "She wants to change the restaurant", "She is asking about the time"], answer: 2, why: "마음은 …은데요 is a classic cushion before a refusal." },
      { dialogue: "여자: 이 보고서 오늘까지 가능할까요?\n남자: 오늘이요? 음… 좀 빠듯할 것 같은데요.", question: "Why does the man say 빠듯할 것 같은데요?", options: ["He agrees happily", "He is hinting it's hard to finish today", "He finished already", "He doesn't understand"], answer: 2, why: "-(으)ㄹ 것 같은데요 softens a 'no'." },
    ],
    next_step: "Try the 'Asking to leave early' scenario to practise 먼저 들어가 보겠습니다.",
  };
  return null;
}

// Weekly plan (server/plan/agent.js): plays the tool loop like a cooperative model. It reads the learner data in the
// prompt, looks things up, makes one mistake on purpose (more questions than allowed) and corrects it.
function planStep(body) {
  const names = body.tools.map((t) => t.name), first = body.messages[0].content;
  const turn = body.messages.filter((m) => m.role === "assistant").length;
  const data = JSON.parse(first.match(/<learner_data>\n([\s\S]*)\n<\/learner_data>/)[1]);
  const results = () => body.messages[body.messages.length - 1].content.map((r) => r.content);
  const calls = (...list) => list.map(([name, input], i) => ({ type: "tool_use", id: `toolu_mock_${turn}_${i}`, name, input }));
  if (names.includes("finish_check")) {
    const week = JSON.parse(first.match(/<this_week>\n([\s\S]*)\n<\/this_week>/)[1]);
    const big = week.tasks.filter((t) => t.done < t.target && t.target > 3).sort((a, b) => b.minutes - a.minutes)[0];
    if (/finished with every task/.test(first)) return calls(["add_root_recall", { root: "學", why: "You finished early, so here is one short recall." }], ["finish_check", { note: "You finished everything early, so I added one short recall." }]);
    return calls(...(big ? [["shrink_task", { task: big.id, target: Math.max(big.done, Math.ceil(big.target / 2), 1), why: "There are only a few days left." }]] : []), ["finish_check", { note: "The week looks busy, so I made the biggest task smaller. Start with the questions." }]);
  }
  const skill = data.topik_questions.filter((s) => s.answered >= 5 && s.unanswered_left >= 8).sort((a, b) => a.percent_right - b.percent_right)[0] || data.topik_questions.find((s) => s.skill === "R1");
  const slip = data.roleplay.slips_last_60_days[0], last = data.past_weeks[0], known = data.flashcards.known;
  if (turn === 0) return calls(["find_new_words", { root: "學", limit: 8 }], ["find_grammar", { query: "reason", level: "II" }], ["list_scenarios", {}]);
  if (turn === 1) {
    const [words, grammar, scenes] = results().map((r) => JSON.parse(r));
    const target = skill.percent_right == null ? null : Math.min(95, skill.percent_right + 10);
    const done = new Set(data.roleplay.finished_scenarios.map((s) => s.id));
    const scene = scenes.find((s) => s.id === "refuse-invitation" && !done.has(s.id)) || scenes.find((s) => !done.has(s.id));
    return calls(
      ["set_goal", target ? { headline: `${target}% right on ${skill.name}`, why: `You have ${skill.percent_right}% right after ${skill.answered} answers, your lowest type.`, metric: "accuracy", skill: skill.skill, target }
        : { headline: `Learn ${words.length} words from the 學 family`, why: "This is your first week, so we start with one word family.", metric: "words_known", target: known + words.length }],
      ["add_questions", { skill: skill.skill, count: 60, why: "Practice for the goal." }],
      ...(words.length ? [["add_new_words", { title: "Words from the 學 family", keys: words.map((w) => w.key), why: "They share one root, so each one helps you remember the others." }]] : []),
      ...(grammar.length ? [["add_grammar", { patterns: grammar.slice(0, 2).map((g) => g.id), why: "Ways to give a reason come up in most reading passages." }]] : []),
      ...(data.flashcards.weak_words.length ? [["add_review_words", { title: "Hard words from your cards", keys: data.flashcards.weak_words.slice(0, 10).map((w) => w.key), why: "You graded these Again or Hard." }]] : []),
      ...(scene ? [["add_roleplay", { scenario_id: scene.id, focus: slip ? `avoiding ${slip.type} slips` : "polite requests", why: slip ? `${slip.type.replace("_", " ")} came up ${slip.n} times in your conversations.` : "A short conversation to use the week's Korean." }]] : []),
    );
  }
  if (turn === 2) return calls(["add_questions", { skill: skill.skill, count: 10, why: skill.answered ? `You have ${skill.percent_right}% right here, so this is where practice pays off most.` : "You haven't tried this type yet." }],
    ["finish_plan", { review: last ? `You did ${last.percent_of_plan_done}% of last week's plan.` : "", changes: last ? [`Last week's result was ${last.result ?? "not measured"}, so this week's goal is built on that.`] : [], note: "Start with the questions while you're fresh, and keep the conversation for the weekend." }]);
  return calls(["finish_plan", { review: "", changes: [], note: "Have a good week." }]);
}

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    if (!req.url.startsWith("/v1/messages")) { res.writeHead(404); return res.end("{}"); }
    const body = JSON.parse(raw || "{}");
    if (body.tools?.some((t) => t.name === "finish_plan" || t.name === "finish_check")) {
      const content = planStep(body);
      console.log(`mock: ${body.model} → ${content.map((c) => c.name).join(", ")}`);
      // an aim of "mock: cut off" makes the model stop halfway, to try the fallback to the rules
      const cut = /"aim":"mock: cut off"/.test(body.messages[0].content) && body.messages.length > 3;
      return setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "msg_mock_" + Date.now(), type: "message", role: "assistant", model: body.model, content, stop_reason: cut ? "max_tokens" : "tool_use", stop_sequence: null,
          usage: { input_tokens: 6000, output_tokens: 700, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }));
      }, Number(process.env.MOCK_DELAY) || 300);
    }
    const json = answer(body);
    const text = json ? JSON.stringify(json) : "(mock) The correct option matches the passage; the option you chose changes the meaning. Tip: read the options against the key sentence.";
    console.log(`mock: ${body.model} → ${json ? Object.keys(json).slice(0, 3).join(",") : "text"}`);
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "msg_mock_" + Date.now(), type: "message", role: "assistant", model: body.model,
        content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 1500, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      }));
    }, Number(process.env.MOCK_DELAY) || 300);
  });
}).listen(PORT, () => console.log(`Mock Claude API on http://localhost:${PORT} (set ANTHROPIC_BASE_URL to this)`));

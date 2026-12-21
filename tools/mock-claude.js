// A stand-in for the Claude API, for trying the AI features without an API key or credit.
//   node tools/mock-claude.js            (listens on http://localhost:4010)
//   then in .env:  ANTHROPIC_BASE_URL=http://localhost:4010   ANTHROPIC_API_KEY=mock
// It answers every request with canned, schema-shaped JSON (role-play) or a fixed text (Explain my mistake).
// Remove both lines from .env to go back to the real API.
// It also answers like the other providers in server/llm (for the model-comparison branches):
//   OpenAI-style  POST …/chat/completions            set LLM_BASE_URL=http://localhost:4010/v1  LLM_API_KEY=mock
//   Gemini        POST …/models/<model>:generateContent  set LLM_BASE_URL=http://localhost:4010/v1beta  LLM_API_KEY=mock
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT) || 4010;
let n = 0;

function answer(body) {
  const req = body.output_config?.format?.schema?.required || [];
  const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === "user");
  const said = typeof lastUser?.content === "string" ? lastUser.content : (lastUser?.content || []).map((c) => c.text || "").join("\n");
  // Real-life scenarios: the director's plan and each character's line (server/scenes/swarm.js)
  // The golden-dataset judge (eval/golden/compare.js): fixed middling scores for every requested dimension
  if (req.includes("lines") && body.output_config.format.schema.properties.lines?.items?.properties?.naturalness) {
    const props = body.output_config.format.schema.properties;
    const fill = (p) => Object.fromEntries(Object.keys(p.properties).map((k) => [k, k === "reason" ? "Mock judge." : k === "index" ? 0 : 4]));
    const count = (said.match(/"index": \d+/g) || [0]).length;
    const out = { lines: Array.from({ length: count }, (_, i) => ({ ...fill(props.lines.items), index: i })) };
    for (const k of ["group", "coach"]) if (props[k]) out[k] = fill(props[k]);
    return out;
  }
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

// The schema from a strict json_schema request, or from the JSON-mode instruction in the system prompt (server/llm/util.js)
function schemaFrom(responseSchema, system) {
  if (responseSchema) return responseSchema;
  const m = String(system).match(/It must match this JSON schema:\n(\{[\s\S]*\})\s*$/);
  return m ? JSON.parse(m[1]) : null;
}

// Translate an OpenAI-style or Gemini request into the Anthropic shape answer() reads, and reply in that provider's shape
function otherProvider(res, kind, b, geminiModel) {
  let system, messages, schema, model;
  if (kind === "openai") {
    system = (b.messages || []).filter((m) => m.role === "system").map((m) => m.content).join("\n");
    messages = (b.messages || []).filter((m) => m.role !== "system");
    schema = schemaFrom(b.response_format?.json_schema?.schema, system);
    model = b.model;
  } else {
    system = (b.systemInstruction?.parts || []).map((p) => p.text).join("\n");
    messages = (b.contents || []).map((c) => ({ role: c.role === "model" ? "assistant" : "user", content: (c.parts || []).map((p) => p.text).join("\n") }));
    schema = schemaFrom(b.generationConfig?.responseJsonSchema, system);
    model = geminiModel;
  }
  const json = answer({ system: [{ text: system }], messages, output_config: schema ? { format: { schema } } : undefined });
  const text = json ? JSON.stringify(json) : "(mock) plain text answer";
  console.log(`mock ${kind}: ${model} → ${json ? Object.keys(json).slice(0, 3).join(",") : "text"}`);
  const out = kind === "openai"
    ? { id: "chatcmpl-mock", object: "chat.completion", model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 1500, completion_tokens: 200, total_tokens: 1700, prompt_tokens_details: { cached_tokens: 0 } } }
    : { candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 200, totalTokenCount: 1700 }, modelVersion: model };
  setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(out)); }, 200);
}

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const parsed = JSON.parse(raw || "{}");
    if (/\/chat\/completions$/.test(req.url)) return otherProvider(res, "openai", parsed);
    if (/:generateContent$/.test(req.url)) return otherProvider(res, "gemini", parsed, decodeURIComponent(req.url.match(/models\/([^:]+):/)[1]));
    if (!req.url.startsWith("/v1/messages")) { res.writeHead(404); return res.end("{}"); }
    const body = parsed;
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
    }, 300);
  });
}).listen(PORT, () => console.log(`Mock Claude API on http://localhost:${PORT} (set ANTHROPIC_BASE_URL to this)`));

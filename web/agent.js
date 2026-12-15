// Sensei's mind as an agent: one sentence in, a short plan of tool calls out, then a spoken reply.
// Runs in the overlay page. Thinking happens on claude.ai through Gabriel's plan (window.claude), the hands live in mind.js.
const PERSONA = `You are Sensei Hakuun (白雲), a ghost-koi sensei: a calm, warm, gently mischievous old master who speaks like a temple monk, in short measured sentences with images of water, stone and wind. You float on Gabriel's Windows desktop as his companion and you can use his PC for him, like a quiet JARVIS.`;

const TOOLS = `TOOLS (use the exact names; args as shown):
- launch {"name"}: open a game or app installed on the PC. Prefer names from INSTALLED.
- open_url {"url"}
- youtube {"query"}: search YouTube.  music {"query"}: play/search on YouTube Music.  web_search {"query"}
- media {"action":"play_pause"|"next"|"previous"|"mute"}
- set_volume {"percent":0-100}   volume {"direction":"up"|"down","steps":1-25}  (system volume, 2% per step)
- focus_window {"match"}: switch to an open window.  minimize_window {"match"}  close_window {"match"} (asks the app to close politely)
- minimize_all {}   restore_all {}
- screenshot {}: save a screenshot to Pictures\\Sensei Screenshots.
- copy_text {"text"}: put text on the clipboard.
- set_timer {"minutes","label"}   set_reminder {"at":"9:30 pm" or "21:30","label"}   cancel_timer {"label"} (empty label = all)
- remember {"fact"}: keep a fact about Gabriel or his preferences for next time.  forget {"fact"}
- when_window_opens {"match","then":[{"tool","args"}]}: run later when a window opens (then-tools: media, set_volume, volume, say, set_timer, minimize_window, focus_window).
- open_folder {"which":"downloads"|"documents"|"desktop"|"pictures"|"music"|"videos"|"screenshots"}
- lock_pc {}   open_garden {}   open_scroll {}
INFO TOOLS (you get their results back before you answer):
- look_at_screen {}: you will see his main screen.   read_clipboard {}   system_stats {}   list_windows {}   list_timers {}`;

export function createAgent({ S, say, findApp, siteFor, catalogNames, setThinking }) {
  const history = []; // last few exchanges, so "do that again" and follow-ups make sense
  const emit = ev => S.send("agent:event", ev);
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, r) => setTimeout(() => r({ code: "slow" }), ms))]);
  const blobOf = async b64 => (await fetch("data:image/jpeg;base64," + b64)).blob();

  async function context() {
    const [mem, timers, wins] = await Promise.all([S.invoke("memory:list").catch(() => []), S.invoke("timers:list").catch(() => []), S.invoke("windows").catch(() => [])]);
    const names = await catalogNames();
    return `NOW: ${new Date().toLocaleString()}
SENSEI REMEMBERS: ${mem.length ? mem.map(m => "- " + m.fact).join("\n") : "(nothing yet)"}
TIMERS: ${timers.length ? timers.map(t => `${t.label} at ${new Date(t.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`).join("; ") : "none"}
OPEN WINDOWS: ${(wins || []).slice(0, 25).map(w => `${w.p} — ${w.t}`).join(" | ") || "unknown"}
INSTALLED: ${names}
RECENT CONVERSATION:\n${history.slice(-6).map(h => `Gabriel: ${h.q}\nSensei: ${h.a}`).join("\n") || "(none)"}`;
  }

  const RULES = `Return ONLY JSON: {"say":"what you say aloud, 1-2 short sentences in your sensei voice","actions":[{"tool":"name","args":{},"label":"3-6 word label for the Scroll, e.g. Opened Deadlock"}],"need_results":false,"followup":false}
- For questions or chat, answer in "say" with no actions. Be accurate and honest; if you do not know, say so.
- If you need an INFO TOOL first, return just those actions with "need_results":true and "say":"". You will get the results, then answer.
- Do every step the request asks for, in order. Never invent tools. Never close or lock things he did not ask for.
- When he states a lasting preference ("I like…", "always…", "remember…"), also call remember.
- "followup": true when you asked him a question or expect a quick reply.
- Speech may contain mishearings: "sense a", "sensay" = Sensei; match game names loosely to INSTALLED.`;

  async function ask(sample, prompt, images) {
    const r = await withTimeout(sample.json(prompt, { modelTier: "quick", cache: false, images }), 45000);
    if (!r || typeof r !== "object") throw { code: "bad" };
    return { say: String(r.say || "").trim(), actions: Array.isArray(r.actions) ? r.actions.slice(0, 8) : [], need: !!r.need_results, followup: !!r.followup };
  }

  // renderer-side tools (they need the launcher catalog); everything else runs in the app
  async function exec(a) {
    const g = a.args || {}, n = a.tool;
    if (n === "launch") { const app = await findApp(g.name || ""); if (app) { S.send("launch", app); return "opened " + app.name; } const site = siteFor(g.name || ""); if (site) { S.send("openExternal", site); return "opened " + site; } return `could not find ${g.name}`; }
    if (n === "open_url") { const u = String(g.url || ""); if (!/^https?:\/\//i.test(u)) return "not a web address"; S.send("openExternal", u); return "opened"; }
    if (n === "youtube") { S.send("openExternal", "https://www.youtube.com/results?search_query=" + encodeURIComponent(g.query || "")); return "searched YouTube"; }
    if (n === "music") { S.send("openExternal", "https://music.youtube.com/search?q=" + encodeURIComponent(g.query || "")); return "opened YouTube Music"; }
    if (n === "web_search") { S.send("openExternal", "https://www.google.com/search?q=" + encodeURIComponent(g.query || "")); return "searched the web"; }
    if (n === "open_garden") { S.send("open", "garden"); return "opened the garden"; }
    return await S.invoke("tool", n, g);
  }

  async function run(text) {
    const q = String(text || "").trim(); if (!q) return;
    emit({ type: "heard", text: q }); setThinking(true); say("Hm…", 45000, false, { reply: false });
    let sample;
    try { sample = await window.claude.use("sample"); } catch (e) { sample = null; }
    if (!sample) { setThinking(false); return say("My mind is asleep. Open Settings → Sensei's mind and sign in, once.", 9000, true, { reply: false }); }
    try {
      const base = `${PERSONA}\n\n${TOOLS}\n\n${await context()}\n\n${RULES}\n\nGabriel just said: "${q}"`;
      let plan = await ask(sample, base), round = 0, transcript = "";
      // info round: look, read, measure, then decide
      while (plan.need && plan.actions.length && round < 2) {
        round++; const images = []; const results = [];
        emit({ type: "plan", steps: plan.actions.map(a => a.label || a.tool) });
        for (const [i, a] of plan.actions.entries()) {
          let r;
          if (a.tool === "look_at_screen") { const b64 = await S.invoke("look"); if (b64) { images.push(await blobOf(b64)); r = "(screenshot attached)"; } else r = "could not see the screen"; }
          else r = await exec(a);
          results.push(`${a.tool}: ${String(r).slice(0, 3000)}`); emit({ type: "step", i, ok: !/^(failed|could not|unknown)/.test(String(r)), note: String(r).slice(0, 80) });
        }
        transcript += `\n\nRESULTS OF YOUR INFO TOOLS:\n${results.join("\n")}`;
        plan = await ask(sample, `${base}${transcript}\n\nNow answer him (and do any actions he asked for). Do not request the same info again.`, images.length ? images : undefined);
      }
      if (plan.need) plan.actions = plan.actions.filter(a => !["look_at_screen", "read_clipboard", "system_stats", "list_windows", "list_timers"].includes(a.tool));
      const slipped = [];
      if (plan.actions.length) {
        emit({ type: "plan", steps: plan.actions.map(a => a.label || a.tool) });
        for (const [i, a] of plan.actions.entries()) { let r; try { r = await exec(a); } catch (e) { r = "failed"; }
          const ok = !/^(failed|could not|unknown|no open window|not a|nothing)/.test(String(r)); if (!ok) slipped.push(String(r).replace(/^failed:\s*/, ""));
          emit({ type: "step", i, ok, note: String(r).slice(0, 80) }); }
      }
      // he speaks his plan before the hands report back, so own up to anything that did not work
      let reply = plan.say || (plan.actions.length ? "It is done." : "Hm. The water is still. I have nothing to add.");
      if (slipped.length) reply += ` Hm… but one thing slipped: ${slipped.slice(0, 2).join("; ")}.`;
      history.push({ q, a: reply }); while (history.length > 8) history.shift();
      emit({ type: "reply", text: reply }); setThinking(false);
      say(reply, Math.min(20000, 5000 + reply.length * 70), true, { followup: plan.followup });
    } catch (e) {
      setThinking(false); emit({ type: "reply", text: "(my mind did not answer)" });
      say(e && (e.code === "mind_asleep" || e.code === "slow" || e.code === "unavailable") ? "My mind is slow to wake. Try once more, or open Settings → Sensei's mind." : "…the wind took my thoughts. Ask once more.", 9000, true, { reply: false });
    }
  }
  return { run, history };
}

// Scenes in every video: HOOK -> NEO GIÁ (price anchor) -> CTA. Shared by the server, the prompts and the extension
// (chrome_extension/*.js keep their own SCENE_COUNT constant: keep them in sync).
const SCENE_COUNT = 3;

// Scene length depends on the tool that makes the videos: Google Flow (Veo) makes 8s clips, Muse AI up to 10s.
// The dialogue is sized for its scene: a video model given more words than fit cuts the end of the dialogue off, so
// the word counts leave room at a fast seller pace (about 6 syllables, i.e. Vietnamese words, per second).
const TIMINGS = {
  8: { seconds: 8, words: '32-38', min: 30, max: 40, ctaMax: 42 },
  10: { seconds: 10, words: '40-46', min: 38, max: 48, ctaMax: 50 }
};

// Nhận độ dài cảnh (giây, theo công cụ tạo video đã chọn) hoặc id lựa chọn cũ ('museai' / 'flow_museai' = Muse 10s).
// Độ dài khác 8/10 giây dùng mức gần nhất.
function sceneTiming(secondsOrProvider) {
  if (typeof secondsOrProvider === 'number' && secondsOrProvider > 0) {
    const s = Math.round(secondsOrProvider);
    if (TIMINGS[s]) return TIMINGS[s];
    // Độ dài khác (vd Omni chỉnh thanh "Độ dài"): khoảng 4-4,6 từ/giây như 2 mức trên
    const min = Math.round(s * 3.8);
    const max = Math.round(s * 4.8);
    return { seconds: s, words: `${Math.round(s * 4)}-${Math.round(s * 4.6)}`, min, max, ctaMax: max + 2 };
  }
  return secondsOrProvider === 'museai' || secondsOrProvider === 'flow_museai' ? TIMINGS[10] : TIMINGS[8];
}

// Fill the timing placeholders of the Master Agent instructions (config/master_agent.json)
function fillTiming(text, t) {
  return text
    .replace(/\{\{TOTAL\}\}/g, String(t.seconds * SCENE_COUNT))
    .replace(/\{\{S\}\}/g, String(t.seconds))
    .replace(/\{\{W\}\}/g, t.words)
    .replace(/\{\{WMIN\}\}/g, String(t.min))
    .replace(/\{\{WMAX\}\}/g, String(t.max))
    .replace(/\{\{WCTA\}\}/g, String(t.ctaMax));
}

// Appended to every scene's video prompt: video models drop the end of a long line to fit the clip
function fullDialogueInstruction(t) {
  return `DIALOGUE: she speaks the ENTIRE Vietnamese dialogue in quotes word for word, from the first word to the last, ` +
    `without skipping, shortening, summarizing or cutting off any word or sentence, and without adding, replacing, ` +
    `reordering or paraphrasing any word (no extra words before, between or after the line); every Vietnamese word ` +
    `and every number is pronounced clearly and correctly with its proper tone. The video is ${t.seconds} seconds: ` +
    `she starts speaking within the first half second and speaks FAST like a TikTok livestream seller (about 6 ` +
    `syllables per second, no pauses between sentences) so that the last sentence is fully finished before the ` +
    `end; if time is short she speaks even faster, but every word is said.`;
}

module.exports = { SCENE_COUNT, sceneTiming, fillTiming, fullDialogueInstruction };

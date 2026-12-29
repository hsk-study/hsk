// Dialogue pack merge + validation. Plain Node ESM, no dependencies.
// Usage: node tools/merge-dialogues.mjs
// Reads the three batch files, validates every pack, writes src/data/dialogues.merged.json.
// Exits non-zero if any pack is rejected, so a bad batch never ships silently.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const BATCHES = [
  "data/dialogues-hsk1-2.json",
  "data/dialogues-hsk3-4.json",
  "data/dialogues-hsk5-6.json",
];
const OUT = "src/data/dialogues.merged.json";

const SPEAKERS = ["A", "B"];

function isStr(v) {
  return typeof v === "string" && v.trim().length > 0;
}
function optStr(v) {
  return v === undefined || v === null || typeof v === "string";
}

// Validate one pack. Returns { ok: true } or { ok: false, reason } with an Arabic reason.
export function validatePack(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack))
    return { ok: false, reason: "الحزمة مش كائن صحيح" };
  if (!isStr(pack.id)) return { ok: false, reason: "الحزمة من غير معرّف" };
  if (!isStr(pack.title)) return { ok: false, reason: "الحزمة من غير عنوان" };
  const lvl = pack.hskLevel;
  if (!Number.isInteger(lvl) || lvl < 1 || lvl > 6)
    return { ok: false, reason: "مستوى HSK لازم يكون رقم من ١ لـ ٦" };
  if (!isStr(pack.category)) return { ok: false, reason: "الحزمة من غير تصنيف" };
  if (!Array.isArray(pack.turns) || pack.turns.length === 0)
    return { ok: false, reason: "الحزمة مفيهاش أي جملة" };

  for (let i = 0; i < pack.turns.length; i++) {
    const t = pack.turns[i];
    const at = `الجملة رقم ${i + 1}`;
    if (!t || typeof t !== "object" || Array.isArray(t))
      return { ok: false, reason: `${at}: مش كائن صحيح` };
    if (!isStr(t.id)) return { ok: false, reason: `${at}: من غير معرّف` };
    if (!SPEAKERS.includes(t.speaker))
      return { ok: false, reason: `${at}: المتكلم لازم يكون A أو B` };
    if (!optStr(t.speakerLabel))
      return { ok: false, reason: `${at}: اسم المتكلم لازم يكون نص` };
    if (!isStr(t.hanzi)) return { ok: false, reason: `${at}: النص الصيني ناقص` };
    if (!isStr(t.pinyin)) return { ok: false, reason: `${at}: البينيين ناقص` };
    if (!isStr(t.arabic)) return { ok: false, reason: `${at}: الترجمة العربية ناقصة` };
    if (!optStr(t.casualAlt))
      return { ok: false, reason: `${at}: الصيغة العامية لازم تكون نص` };
    if (!optStr(t.audioUrl))
      return { ok: false, reason: `${at}: رابط الصوت لازم يكون نص` };
    if (!optStr(t.rateHint))
      return { ok: false, reason: `${at}: سرعة القراءة لازم تكون نص` };
  }
  return { ok: true };
}

export function mergeDialogueBatches(batches) {
  const merged = [];
  const acceptedPacks = [];
  const rejectedPacks = [];
  const duplicatePackIds = [];
  const duplicateTurnIds = [];
  const seenPacks = new Set();

  for (const batch of batches) {
    const source = (batch && batch.source) || "unknown";
    const packs = batch && batch.packs;
    if (!Array.isArray(packs)) {
      rejectedPacks.push({ source, packId: "-", reason: "الملف مش مصفوفة حزم" });
      continue;
    }
    for (const pack of packs) {
      const check = validatePack(pack);
      if (!check.ok) {
        rejectedPacks.push({
          source,
          packId: pack && typeof pack.id === "string" ? pack.id : "-",
          reason: check.reason,
        });
        continue;
      }
      if (seenPacks.has(pack.id)) {
        duplicatePackIds.push({ source, packId: pack.id });
        continue;
      }
      const seenTurns = new Set();
      const turns = [];
      for (const turn of pack.turns) {
        if (seenTurns.has(turn.id)) {
          duplicateTurnIds.push({ source, packId: pack.id, turnId: turn.id });
          continue;
        }
        seenTurns.add(turn.id);
        turns.push(turn);
      }
      if (turns.length === 0) {
        rejectedPacks.push({ source, packId: pack.id, reason: "الحزمة فضيت بعد حذف الجمل المكررة" });
        continue;
      }
      seenPacks.add(pack.id);
      const clean = { ...pack, turns };
      merged.push(clean);
      acceptedPacks.push({ source, packId: pack.id, turns: turns.length });
    }
  }
  return { merged, acceptedPacks, rejectedPacks, duplicatePackIds, duplicateTurnIds };
}

async function readBatch(path) {
  try {
    const raw = await readFile(path, "utf8");
    const packs = JSON.parse(raw);
    return { source: path, packs };
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw new Error(`${path}: ${err.message}`);
  }
}

async function main() {
  const batches = [];
  for (const path of BATCHES) {
    const batch = await readBatch(path);
    if (!batch) {
      console.log(`تخطي (الملف لسه مش موجود): ${path}`);
      continue;
    }
    batches.push(batch);
  }
  if (batches.length === 0) {
    console.log("مفيش ملفات حزم لسه. مفيش حاجة اتكتبت.");
    return 0;
  }
  const result = mergeDialogueBatches(batches);
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(result.merged, null, 2) + "\n", "utf8");

  console.log(`مقبول: ${result.acceptedPacks.length}`);
  console.log(`مرفوض: ${result.rejectedPacks.length}`);
  if (result.rejectedPacks.length) {
    console.table(result.rejectedPacks.map((r) => ({ source: r.source, packId: r.packId, reason: r.reason })));
  }
  if (result.duplicatePackIds.length) {
    console.log(`حزم مكررة: ${result.duplicatePackIds.length}`);
    console.table(result.duplicatePackIds);
  }
  if (result.duplicateTurnIds.length) {
    console.log(`جمل مكررة اتشالت: ${result.duplicateTurnIds.length}`);
    console.table(result.duplicateTurnIds);
  }
  console.log(`اتكتب: ${OUT}`);
  return result.rejectedPacks.length > 0 ? 1 : 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]).endsWith("merge-dialogues.mjs");
if (isMain) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error("فشل الدمج:", err.message);
    process.exit(2);
  });
}

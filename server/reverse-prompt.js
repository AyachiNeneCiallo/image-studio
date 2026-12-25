// 图片反推提示词（WD14 EVA02-large v3，ONNX，CPU）
// 与 QQ 桥接的 `。反推` / `。无服装反推` 同一套清洗规则：
//   · 阈值 0.35 → 按分数降序 → 去重 → 去掉「角色身份特征」(dropIdentity) → 可选去掉「服饰类」(dropOutfit) → 取前 maxTags
//   · 模型跑在整合包自带的 ComfyUI/python_embeded（已装 onnxruntime），不占 GPU、不碰 ComfyUI 队列
//
// 零 npm 依赖：只用 node 内置模块 + 包内 python。

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// ─────────────────────────── 身份特征（方案 B）───────────────────────────
const COLOR_WORDS = new Set([
  'white', 'silver', 'grey', 'gray', 'black', 'brown', 'blonde', 'blond', 'blue', 'pink', 'red',
  'green', 'purple', 'orange', 'aqua', 'cyan', 'yellow', 'multicolored', 'gradient', 'streaked',
  'two-tone', 'two_tone', 'colored', 'platinum', 'ash', 'dark', 'light'
]);
const HAIR_LENGTH = new Set([
  'long_hair', 'very_long_hair', 'short_hair', 'medium_hair', 'absurdly_long_hair',
  'floor-length_hair', 'hip-length_hair', 'waist-length_hair', 'shoulder-length_hair'
]);
const HAIR_STYLE = new Set([
  'ahoge', 'hair_between_eyes', 'sidelocks', 'straight_hair', 'wavy_hair', 'curly_hair',
  'twintails', 'ponytail', 'braid', 'twin_braids', 'hime_cut', 'bob_cut', 'blunt_bangs',
  'swept_bangs', 'parted_bangs', 'hair_bun', 'double_bun', 'drill_hair', 'spiked_hair',
  'flat_hair', 'hair_intakes', 'bangs', 'hair_over_one_eye'
]);
const EYE_FEATURE = new Set([
  'eyelashes', 'eyes_visible_through_hair', 'tsurime', 'tareme', 'sanpaku', 'heterochromia',
  'gradient_eyes', 'ringed_eyes', 'closed_eyes', 'half-closed_eyes', 'one_eye_closed',
  'narrowed_eyes', 'wide_eyed', 'empty_eyes', 'symbol-shaped_pupils', 'slit_pupils'
]);

function colorPrefixed(tag, suffix) {
  if (!tag.endsWith(suffix)) return false;
  const prefix = tag.slice(0, -suffix.length);
  if (COLOR_WORDS.has(prefix)) return true;
  const words = prefix.split(/[_-]/).filter(Boolean);
  return words.length > 0 && words.every((w) => COLOR_WORDS.has(w));
}

/** 该 tag 是否属于「角色身份特征」（会被角色 LoRA / basePrompt 覆盖，容易打架） */
export function isCharacterIdentityTag(tag) {
  const t = String(tag ?? '').trim().toLowerCase();
  if (!t) return false;
  if (HAIR_LENGTH.has(t) || HAIR_STYLE.has(t) || EYE_FEATURE.has(t)) return true;
  if (colorPrefixed(t, '_hair')) return true;
  if (colorPrefixed(t, '_eyes')) return true;
  return false;
}

// ─────────────────────────── 服饰类（无服装模式）───────────────────────────
// 词表按 WD14 EVA02-large v3 的 8106 个 general tag 的尾词频次逐个核对补全（2026-12-25）。
// 只看尾词（或去掉括号注释后的尾词），不按颜色/款式前缀判断，避免误伤 white_hair 这类非服饰词。
const OUTFIT_NOUNS = new Set([
  // 上装 / 外套 / 全身装
  'dress', 'shirt', 'blouse', 'top', 'tops', 't-shirt', 'sweater', 'sweatshirt', 'hoodie', 'jacket',
  'coat', 'overcoat', 'raincoat', 'parka', 'anorak', 'windbreaker', 'cardigan', 'vest', 'waistcoat',
  'blazer', 'suit', 'tuxedo', 'uniform', 'costume', 'outfit', 'outfits', 'bodysuit', 'leotard',
  'jumpsuit', 'romper', 'overalls', 'dungarees', 'coveralls', 'smock', 'tunic', 'tabard', 'surcoat',
  'cassock', 'habit', 'gown', 'sundress', 'microdress', 'nightgown', 'negligee', 'babydoll', 'chemise', 'bodice',
  'corset', 'bustier', 'camisole', 'turtleneck', 'polo', 'singlet', 'tankini', 'unitard', 'onesie',
  'kigurumi', 'spandex', 'swimsuit', 'swimwear', 'bikini', 'buruma', 'bloomers', 'bodystocking',
  'plugsuit', 'wetsuit', 'bikesuit', 'spacesuit', 'straitjacket', 'bathrobe', 'kittysuit', 'bunnysuit',
  'robe', 'apron', 'collar', 'sleeves', 'sleeve', 'lingerie', 'bandeau', 'warmers', 'loincloth',
  'tailcoat', 'coattails', 'pantylines', 'bandolier',
  // 下装
  'shorts', 'skirt', 'miniskirt', 'microskirt', 'overskirt', 'half-skirt', 'skort', 'kilt', 'pinafore',
  'pants', 'jeans', 'leggings', 'sweatpants', 'joggers', 'spats', 'culottes', 'chaps',
  // 袜子 / 腿部（⚠ 不收单数 stocking：词表里唯一命中是 christmas_stocking，那是圣诞挂饰）
  'socks', 'sock', 'stockings', 'tights', 'pantyhose', 'thighhighs', 'thighhigh',
  'kneehighs', 'kneehigh', 'over-kneehighs', 'thighlet', 'legband', 'ankleband', 'sweatband', 'garter', 'garters',
  // 内衣 / 睡衣
  'underwear', 'panties', 'bra', 'briefs', 'boxers', 'thong', 'g-string', 'jockstrap', 'undershirt',
  'petticoat', 'pajamas', 'sleepwear', 'loungewear',
  // 鞋 / 袜套
  'boots', 'boot', 'shoes', 'shoe', 'sandals', 'slippers', 'heels', 'pumps', 'flats', 'sneakers',
  'loafers', 'crocs', 'geta', 'zouri', 'tabi', 'uwabaki', 'skates', 'footwear',
  // 头饰 / 头部穿戴
  'hat', 'cap', 'helmet', 'headband', 'hairband', 'headdress', 'headpiece', 'headscarf', 'kerchief',
  'bandana', 'beret', 'beanie', 'fedora', 'bonnet', 'nightcap', 'turban', 'ushanka', 'papakha', 'kepi',
  'bicorne', 'tricorne', 'shanter', 'deerstalker', 'sombrero', 'bowler', 'toque', 'mitre', 'tiara',
  'diadem', 'circlet', 'crown', 'coronet', 'hood', 'veil', 'wimple', 'snood', 'coif', 'mask', 'goggles',
  'glasses', 'sunglasses', 'monocle', 'pince-nez', 'eyepatch', 'visor', 'eyewear', 'headwear',
  'headgear', 'headphones', 'earphones', 'earmuffs',
  // 首饰 / 挂饰
  'necklace', 'necklaces', 'pendant', 'locket', 'choker', 'bracelet', 'bracelets', 'bangle', 'anklet',
  'armlet', 'earrings', 'earring', 'brooch', 'cufflinks', 'cufflink', 'belt', 'belts',
  'buckle', 'sash', 'ascot', 'neckerchief', 'cravat', 'jabot', 'scarf', 'shawl', 'mantle', 'cape',
  'capelet', 'cloak', 'poncho', 'ribbon', 'ribbons', 'bow', 'bows', 'tie', 'necktie', 'bowtie', 'gloves',
  'glove', 'mittens', 'mitt', 'gauntlet', 'gauntlets', 'vambraces', 'bracers', 'bracer', 'armband',
  'wristband', 'straps', 'strap', 'harness', 'suspenders', 'epaulettes', 'epaulette', 'pauldrons',
  'pauldron', 'greaves', 'breastplate', 'faulds', 'gorget', 'cuirass', 'chainmail', 'kote', 'sode',
  'muneate',
  // 发饰
  'hairpin', 'hairpins', 'hairclip', 'scrunchie', 'kanzashi', 'hachimaki',
  // 装饰 / 细节
  'trim', 'frills', 'lace', 'buttons', 'button', 'zipper', 'pockets', 'pocket', 'pom_pom', 'cuffs', 'cuff',
  // 日式 / 舞台服饰
  'kimono', 'yukata', 'hakama', 'obi', 'obijime', 'obiage', 'haori', 'furisode', 'happi', 'hanten',
  'jinbei', 'dougi', 'kariginu', 'kappougi', 'hagoromo', 'uchikake', 'kesa', 'tasuki', 'himo',
  'serafuku', 'gakuran',
  // 其他：衣物本身 / 面料类别
  'clothes', 'clothing', 'legwear'
]);

/** 明显不是服饰、但尾词（或去掉括号注释后的尾词）会撞上的 tag —— 逐个核对过词表 */
const OUTFIT_NOT = new Set([
  'drawing_bow', 'bow_(weapon)', 'holding_bow_(weapon)', 'yumi_(bow)', 'bow_(music)',
  'mobile_suit', 'girl_on_top', 'boy_on_top', 'clitoral_hood', 'christmas_stocking',
  'little_red_riding_hood_(grimm)_(cosplay)', 'swim_ring', 'wrestling_ring'
]);

/** 该 tag 是否属于服饰类（服装 / 穿戴 / 配饰）——「无服装」模式额外剔除 */
export function isOutfitTag(tag) {
  const t = String(tag ?? '').trim().toLowerCase();
  if (!t) return false;
  if (OUTFIT_NOT.has(t)) return false;
  if (/\((?:clothes|clothing)\)$/.test(t)) return true;
  const base = t.replace(/\([^)]*\)$/, '').replace(/_+$/, '');
  const last = base.split('_').pop();
  if (OUTFIT_NOUNS.has(last)) return true;
  if (last.endsWith('wear')) return true;
  return false;
}

/**
 * 从 WD14 的 general 列表里挑出最终要输出的 tag。
 * @param {Array<{tag:string,score:number}>} general
 * @param {{threshold?:number, maxTags?:number, dropIdentity?:boolean, dropOutfit?:boolean}} opts
 */
export function selectReverseTags(general, { threshold = 0.35, maxTags = 55, dropIdentity = true, dropOutfit = false } = {}) {
  const list = (Array.isArray(general) ? general : [])
    .filter((x) => x && typeof x.tag === 'string' && Number.isFinite(Number(x.score)))
    .map((x) => ({ tag: x.tag.trim().toLowerCase(), score: Number(x.score) }))
    .filter((x) => x.tag && x.score >= threshold)
    .sort((a, b) => b.score - a.score);
  const seen = new Set();
  const out = [];
  for (const { tag } of list) {
    if (seen.has(tag)) continue;
    if (dropIdentity && isCharacterIdentityTag(tag)) continue;
    if (dropOutfit && isOutfitTag(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  const limit = Number(maxTags);
  return Number.isFinite(limit) && limit > 0 ? out.slice(0, limit) : out;
}

/** tag 数组 → 一行英文 tag */
export function formatReverseTags(tags) {
  return (Array.isArray(tags) ? tags : []).filter(Boolean).join(', ');
}

// ─────────────────────────── WD14 子进程 ───────────────────────────
const EXT_BY_MIME = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp',
  'image/gif': '.gif', 'image/bmp': '.bmp'
};

/**
 * @param {{python:string, script:string, modelDir:string, threshold?:number, charThreshold?:number, timeoutMs?:number}} opts
 */
export function createReverseTagger({ python, script, modelDir, threshold = 0.35, charThreshold = 0.85, timeoutMs = 120000 } = {}) {
  if (!python || !script || !modelDir) throw new Error('反推打标配置不完整（python / script / modelDir）');

  function tagBuffer(buffer, mimeType = 'image/png') {
    const ext = EXT_BY_MIME[String(mimeType).toLowerCase()] || '.png';
    const tmp = path.join(os.tmpdir(), `image-studio-reverse-${crypto.randomBytes(6).toString('hex')}${ext}`);
    fs.writeFileSync(tmp, buffer);
    const args = [script, tmp, '--model-dir', modelDir, '--threshold', String(threshold), '--char-threshold', String(charThreshold)];
    return new Promise((resolve, reject) => {
      execFile(python, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
        try { fs.unlinkSync(tmp); } catch {}
        if (error) {
          const code = error.killed ? 'timeout' : (error.code ?? 'error');
          // ⚠ 不把 stderr 拼进错误：wd14_tag.py 的 stderr 会打印整串 tag
          return reject(new Error(`WD14 打标失败（${code}）`));
        }
        try {
          const json = JSON.parse(String(stdout));
          if (!json || !Array.isArray(json.general)) throw new Error('bad shape');
          resolve(json);
        } catch {
          reject(new Error('WD14 输出解析失败'));
        }
      });
    });
  }
  return { tagBuffer };
}

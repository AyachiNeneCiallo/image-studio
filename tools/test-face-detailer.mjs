// 脸部修复接线回归（不占 GPU）：node tools/test-face-detailer.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFaceDetailerNode } from '../server/gal-image-core.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0; let fail = 0;
const check = (name, ok, detail = '') => { if (ok) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name} ${detail}`); } };

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'server', 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
const fd = cfg.image?.faceDetailer || {};
check('config: 默认开启脸部修复', fd.enabled === true);
check('config: WAI / NoobAI denoise 0.30、Anima 0.20', fd.models?.wai?.denoise === 0.30 && fd.models?.noobai?.denoise === 0.30 && fd.models?.anima?.denoise === 0.20, JSON.stringify(fd.models));
check('config: 三套底模都锐化 0.6 + 4x-UltraSharp + 768', fd.models?.wai?.sharpenAmount === 0.6 && fd.models?.noobai?.sharpenAmount === 0.6 && fd.models?.anima?.sharpenAmount === 0.6 && fd.upscaleModel === '4x-UltraSharp.pth' && fd.guideSize === 768, JSON.stringify(fd));
check('config: 24 步 / 最多 4 张脸 / 置信度 0.45', fd.steps === 24 && fd.maxFaces === 4 && fd.confidence === 0.45, JSON.stringify(fd));

const wf = {};
const r = buildFaceDetailerNode(wf, 42, {
  image: ['40', 0], model: ['3', 0], vae: ['1', 2], positive: ['4', 0], negative: ['5', 0],
  settings: { detector: 'face_yolov8m.pt', steps: 24, cfg: 5.2, sampler: 'euler', scheduler: 'normal', denoise: 0.30, guideSize: 768, sharpenAmount: 0.6, sharpenSigma: 1.0 },
  seed: 123456, upscaleModel: ['9', 0]
});
const n = wf['42']; const i = n?.inputs || {};
check('构图: 节点类型 ImageStudioFaceDetailer', n?.class_type === 'ImageStudioFaceDetailer', JSON.stringify(n));
check('构图: 返回节点输出，编号递增', r.ref?.[0] === '42' && r.ref?.[1] === 0 && r.nodeIdx === 43, JSON.stringify(r));
check('连线: image 接最终解码；model 接已挂 LoRA 的模型', JSON.stringify(i.image) === JSON.stringify(['40', 0]) && JSON.stringify(i.model) === JSON.stringify(['3', 0]));
check('连线: vae / 正负条件复用当前底模', JSON.stringify(i.vae) === JSON.stringify(['1', 2]) && JSON.stringify(i.positive) === JSON.stringify(['4', 0]) && JSON.stringify(i.negative) === JSON.stringify(['5', 0]));
check('参数: denoise / 锐化 / seed / 预放大透传', i.denoise === 0.30 && i.sharpen_amount === 0.6 && i.sharpen_sigma === 1.0 && i.seed === 123456 && JSON.stringify(i.upscale_model) === JSON.stringify(['9', 0]), JSON.stringify(i));
check('安全: 不把提示词文本写进节点，只传已编码条件', !Object.keys(i).some((k) => /prompt|^text$/i.test(k)), Object.keys(i).join(','));

const wf2 = {};
buildFaceDetailerNode(wf2, 7, { image: ['6', 0], model: ['1', 0], vae: ['1', 0], positive: ['3', 0], negative: ['4', 0], settings: { sampler: 'er_sde', scheduler: 'simple', cfg: 4, denoise: 0.20, sharpenAmount: 0.6, guideSize: 768 }, seed: 9 });
const j = wf2['7'].inputs;
check('Anima: er_sde + simple / CFG 4 / denoise 0.20 原样透传', j.sampler_name === 'er_sde' && j.scheduler === 'simple' && j.cfg === 4 && j.denoise === 0.20, JSON.stringify(j));
check('未传预放大模型时不写 upscale_model', !('upscale_model' in j), JSON.stringify(j));

const core = fs.readFileSync(path.join(root, 'server', 'gal-image-core.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
const nodeSrc = fs.readFileSync(path.join(root, 'server', 'comfy_nodes', 'image_studio_face_detailer', '__init__.py'), 'utf8');
check('core: 最终输出前接脸部节点（普通档/高清档都经过）', /VAEDecode → \[可选 ImageStudioFaceDetailer\] → SaveImage/.test(core) && /faceDetailer\?\.enabled === true/.test(core));
check('backend: 启动自动同步节点 + /api/generate 解析 faceDetailer', /ensureFaceDetailerNodeInstalled\(\);/.test(index) && /resolveFaceDetailer\(model, opts, body\.faceDetailer\)/.test(index));
check('backend: 旧配置无 faceDetailer 段时兜底 Anima 0.20 / 其余 0.30 + 预放大', /fallbackDenoise = \(model\?\.key === 'anima' \|\| model\?\.family === 'anima'\) \? 0\.20 : 0\.30/.test(index) && /fallbackUpscale = cfg\.image\.hiresUpscaleModel \|\| '4x-UltraSharp\.pth'/.test(index));
check('backend: /api/defaults 返回脸部修复默认值', /faceDetailer: fd\s*\?/.test(index));
check('frontend: 有默认勾选的开关并随请求发送', /id="faceDetailer" checked/.test(html) && /faceDetailer: document\.getElementById\('faceDetailer'\)\.checked/.test(html));
check('node: 自建节点类与映射存在', /class ImageStudioFaceDetailer/.test(nodeSrc) && /NODE_CLASS_MAPPINGS = \{"ImageStudioFaceDetailer"/.test(nodeSrc));

console.log(`\n合计: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);

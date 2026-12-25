# WD14 tagger (SmilingWolf v3, ONNX) — 离线打标测试
# 用法: python tag.py <image> --model-dir <dir> [--threshold 0.35] [--char-threshold 0.85] [--min-count 0]
import argparse, csv, json, os, sys, time
import numpy as np
import onnxruntime as rt
from PIL import Image

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('image')
    ap.add_argument('--model-dir', required=True)
    ap.add_argument('--threshold', type=float, default=0.35)
    ap.add_argument('--char-threshold', type=float, default=0.85)
    ap.add_argument('--top', type=int, default=0)
    ap.add_argument('--dump', default='')
    args = ap.parse_args()

    model_path = os.path.join(args.model_dir, 'model.onnx')
    csv_path = os.path.join(args.model_dir, 'selected_tags.csv')
    t0 = time.time()
    so = rt.SessionOptions()
    so.intra_op_num_threads = 8
    sess = rt.InferenceSession(model_path, so, providers=['CPUExecutionProvider'])
    _, h, w, _ = sess.get_inputs()[0].shape
    target = h

    names, cats, counts = [], [], []
    with open(csv_path, newline='', encoding='utf-8') as f:
        for row in csv.DictReader(f):
            names.append(row['name']); cats.append(int(row['category'])); counts.append(int(row.get('count') or 0))

    img = Image.open(args.image)
    if img.mode != 'RGBA':
        img = img.convert('RGBA')
    canvas = Image.new('RGBA', img.size, (255, 255, 255))
    canvas.alpha_composite(img)
    img = canvas.convert('RGB')
    max_dim = max(img.size)
    padded = Image.new('RGB', (max_dim, max_dim), (255, 255, 255))
    padded.paste(img, ((max_dim - img.size[0]) // 2, (max_dim - img.size[1]) // 2))
    if max_dim != target:
        padded = padded.resize((target, target), Image.BICUBIC)
    arr = np.asarray(padded, dtype=np.float32)[:, :, ::-1]  # RGB -> BGR, 0..255
    arr = np.expand_dims(arr, axis=0)

    in_name = sess.get_inputs()[0].name
    out_name = sess.get_outputs()[0].name
    preds = sess.run([out_name], {in_name: arr})[0][0].astype(float)

    ratings = sorted([(names[i], float(preds[i])) for i in range(len(names)) if cats[i] == 9], key=lambda x: -x[1])
    general = sorted([(names[i], float(preds[i]), counts[i]) for i in range(len(names)) if cats[i] == 0 and preds[i] >= args.threshold], key=lambda x: -x[1])
    chars = sorted([(names[i], float(preds[i]), counts[i]) for i in range(len(names)) if cats[i] == 4 and preds[i] >= args.char_threshold], key=lambda x: -x[1])

    out = {
        'elapsedMs': int((time.time() - t0) * 1000),
        'model': os.path.basename(args.model_dir),
        'input': f'{w}x{h}',
        'threshold': args.threshold,
        'ratings': [{'tag': t, 'score': round(s, 3)} for t, s in ratings],
        'general': [{'tag': t, 'score': round(s, 3), 'count': c} for t, s, c in general],
        'characters': [{'tag': t, 'score': round(s, 3), 'count': c} for t, s, c in chars],
    }
    if args.dump:
        with open(args.dump, 'w', encoding='utf-8') as f:
            json.dump({'general': {names[i]: float(preds[i]) for i in range(len(names)) if cats[i] == 0},
                       'character': {names[i]: float(preds[i]) for i in range(len(names)) if cats[i] == 4}}, f, ensure_ascii=False)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    print('\nTAGS(' + str(len(general)) + '): ' + ', '.join(t for t, s, c in general), file=sys.stderr)

if __name__ == '__main__':
    main()

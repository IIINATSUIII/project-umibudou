"""150種モデルの最終テスト（1回だけ）。final_test.py と同じ前処理・同じ指標で、内訳も出す。"""
import json, pathlib
from collections import Counter
import numpy as np, onnxruntime as ort
from PIL import Image

ROOT = pathlib.Path(__file__).parent
tag, size = "s150_efficientnet_b0_256_a0.7", 256
species = json.loads((ROOT / "species150.json").read_text(encoding="utf-8"))
classes = [s["scientific_name"] for s in species]
ja = {s["scientific_name"]: s["ja_name"] for s in species}
test_meta = json.loads((ROOT / "test_meta.json").read_text(encoding="utf-8"))
sess = ort.InferenceSession(str(ROOT / f"{tag}.onnx"), providers=["CPUExecutionProvider"])
MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32); STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

def prep(path):
    img = Image.open(path).convert("RGB")
    short = int(size * 256 / 224); w, h = img.size; scale = short / min(w, h)
    img = img.resize((max(short, round(w * scale)), max(short, round(h * scale))), Image.BILINEAR)
    w, h = img.size; left, top = (w - size) // 2, (h - size) // 2
    img = img.crop((left, top, left + size, top + size))
    return ((np.asarray(img, dtype=np.float32) / 255.0 - MEAN) / STD).transpose(2, 0, 1)[None].astype(np.float32)

rows = []
for i, name in enumerate(classes):
    for p in sorted((ROOT / "images_new" / name.replace(" ", "_")).glob("*.jpg")):
        probs = sess.run(None, {"input": prep(p)})[0][0]
        order = np.argsort(-probs)
        region = test_meta.get(f"{name}/{p.stem}", {}).get("region", "?")
        rows.append(dict(i=i, name=name, ok1=bool(order[0] == i), ok3=bool(i in order[:3]), conf=float(probs[order[0]]),
                         pred=classes[order[0]], region=region))

def rate(sel, key): return f"{np.mean([r[key] for r in sel]) * 100:.1f}% ({len(sel)}枚)"
print(f"[{tag}] 最終テスト（新しい写真 {len(rows)}枚）: 1位 {rate(rows,'ok1')} / 上位3 {rate(rows,'ok3')}")
for th in (0.5, 0.7, 0.9):
    sel = [r for r in rows if r["conf"] >= th]
    if sel: print(f"  自信{th:.0%}以上だけ答える: 回答 {len(sel)}/{len(rows)}（{len(sel)/len(rows):.0%}）, 正解率 {np.mean([r['ok1'] for r in sel])*100:.1f}%")
for label, lo, hi in (("最初の75種", 0, 75), ("76〜125種目(50種)", 75, 125), ("126〜150種目(追加25種)", 125, 150), ("先頭125種(前回の測定と同じ魚)", 0, 125)):
    sel = [r for r in rows if lo <= r["i"] < hi]
    print(f"  {label}: 1位 {rate(sel,'ok1')} / 上位3 {rate(sel,'ok3')}")
for reg in ("okinawa", "world"):
    sel = [r for r in rows if r["region"] == reg]
    if sel: print(f"  テスト写真の撮影地 {reg}: 1位 {rate(sel,'ok1')}")
per = {}
for r in rows: per.setdefault(ja[r["name"]], []).append(r["ok1"])
worst = sorted(((np.mean(v), k) for k, v in per.items()))[:8]
print("  正解が少ない魚:", ", ".join(f"{k}({v*100:.0f}%)" for v, k in worst))
print("  0%の魚の数:", sum(1 for v in per.values() if not any(v)), "/ 150")
wrong = Counter((ja[r["name"]], ja[r["pred"]]) for r in rows if not r["ok1"])
print("  よく間違える組み合わせ:", ", ".join(f"{a}→{b} {c}回" for (a, b), c in wrong.most_common(6)))
(ROOT / "final_test150_result.json").write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")

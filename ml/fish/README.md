# おさかな図鑑AI: モデルの作り方

「おさかな図鑑」（`/line-menu/fish`）の魚判定モデルを作ったときのスクリプト。
モデルの仕組み・精度・**学習データのライセンス（非商用）**は、[docs/10_おさかな図鑑AI.md](../../docs/10_おさかな図鑑AI.md) を先に読むこと。

アプリ本体（Next.js）の実行には、このフォルダは**不要**。モデルを作り直したいときだけ使う。

## 準備

- Python 3.13、PyTorch（CUDA 対応の GPU を推奨）、`torchvision`、`open_clip_torch`、`onnx`、`onnxruntime`、`pillow`、`requests`、`numpy`
- 先生モデル BioCLIP 2 は、初回に Hugging Face から自動でダウンロードされる（約1.7GB）
- 作業は、**このフォルダとは別の場所**（写真と中間ファイルが大きいため）にコピーして行う。Windows では、データの読み込みに複数プロセスを使うので、各スクリプトは `if __name__ == "__main__":` の中で動く形になっている

## 手順

```
# 1) 学習用の写真（2025年6月以前、各種 約250枚、同じ撮影者は最大6枚）。続きから再開できる
python collect_train.py

# 2) 最終テスト用の写真（2025年7月以降、各種 8枚）。学習用と日付で分けてあり、混ざらない
python collect_test.py 8

# 3) 先生（BioCLIP 2）が、全写真に75種の近さを付ける（学習用 約2万枚で、10〜15分）
python soft_labels.py

# 4) 学習（EfficientNet-B0、先生を真似る蒸留つき、約25分）。検証用は撮影者ごとに分ける
python train2.py --arch efficientnet_b0 --size 256 --alpha 0.7 --epochs 15

# 5) ONNX に変換して、変換の前後で答えが一致することを確かめる
python export_onnx.py

# 6) 最終テスト（モデルを選び終えたあとに、1回だけ）
python final_test.py s75_efficientnet_b0_256_a0.7 256
```

できた `.onnx` を、`public/models/fish/` に、**新しいバージョン名**（例: `fish-s75-v2.onnx`）で置き、`src/lib/fish/classify.ts` の `MODEL_URL` を変える（ブラウザが1年間キャッシュするため）。
種のリストを変えたときは、`species75.json` と `src/lib/fish/speciesData.json` の並び（番号）を、モデルの出力の並びと必ず一致させること。

## 150種版（`fish-s150-v1.onnx`）の手順

75種のあとに、50種、さらに25種を追加したときの手順。番号 0〜74 は変えず、75番以降に追加する（端末に保存したコレクションを、そのまま使い続けるため）。

```
# 1) 種のリスト: species150.json（先頭75種は species75.json と同じ）
# 2) 写真を集める。応答待ちが長いので、3つに分けて同時に動かせる（問い合わせは1秒に1回を大きく下回る）
SPECIES_FILE=species150.json python collect150.py 0 3     # 0 3 / 1 3 / 2 3 を同時に。
#    終わったら train_meta2.part*.json / test_meta.part*.json を、train_meta2.json / test_meta.json に1つにまとめる
#    集め済みの種は飛ばされるので、種を足したときは、新しい種の分だけ集まる
# 3) 先生のラベル付け（約36,000枚で、約25分）
SPECIES_FILE=species150.json TEACHER_FILE=teacher_logits150.npz python soft_labels.py
# 4) 学習（約35分。RTX 5060 Laptop で確認）
SPECIES_FILE=species150.json TEACHER_FILE=teacher_logits150.npz TAG_PREFIX=s150_ python train2.py --arch efficientnet_b0 --size 256 --alpha 0.7 --epochs 15
# 5) ONNX に変換
python export_onnx150.py
# 6) 最終テスト（モデルを選び終えたあとに、1回だけ）
python final_test150.py
```

- `collect150.py` は、通信の名乗りに、個人の連絡先を入れない。
- 最終テスト用は、沖縄の写真が足りない魚だけ、世界各地の写真で補う（`test_meta.json` の `region` で分かる）。
- `collect_train.py` / `collect_test.py` は、最初の75種のときのスクリプト。通信の名乗りに連絡先が入っているので、使うときは、一般的な名前に直すこと。

## 注意

- iNaturalist の API は、**連絡先つきの名前を付けて、1秒に1回程度の控えめな間隔**で呼ぶこと（スクリプトは、そうなっている）。
- 集めた写真の撮影者・ライセンスは、`train_meta2.json` などに記録される。写真は、このリポジトリに入れない。
- 学習用の写真には、非商用限定（CC BY-NC 系）と、改変禁止（ND）のものが含まれる。**営利目的に使うなら、ライセンスが明確な写真だけで学習し直す**こと。

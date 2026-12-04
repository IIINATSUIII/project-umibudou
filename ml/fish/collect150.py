"""
魚150種の写真を、iNaturalist の公開API（読み取りのみ）から集める。学習スクリプトが期待するフォルダの形で保存する。
- 学習用 images_train2/<学名>/<観察ID>_<写真ID>.jpg : 世界各地の研究グレード、2025-06-30 以前、各種 最大250枚、
  1観察につき最大2枚、同じ撮影者は1種につき最大6枚。撮影者のIDを train_meta2.json に残す（検証用の分け方に使う）
- テスト用 images_new/<学名>/<観察ID>.jpg : 2025-07-01 以降。沖縄を優先し、足りない種は世界各地から補う（合計8枚まで）
- 許諾（license_code）がある写真だけ。APIは1秒に1回程度。続きから再開できる。通信の名乗りに個人の連絡先は入れない。
"""
import json
import os
import pathlib
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import requests

UA = {"User-Agent": "okidive-fish-research/0.2 (school project)"}
API = "https://api.inaturalist.org/v1"
PLACE_OKINAWA = 13082
TRAIN_N, TEST_N, MAX_PER_USER = 250, 8, 6

ROOT = pathlib.Path(__file__).parent
# 使い方: python collect150.py <分担の番号> <分担の数>  （例: 0 3 / 1 3 / 2 3 を同時に動かす）。
# 応答待ちの時間が長いので、複数に分けても、サイトへの問い合わせは1秒に1回を大きく下回る。
SHARD, SHARDS = (int(sys.argv[1]), int(sys.argv[2])) if len(sys.argv) > 2 else (0, 1)
species = json.loads((ROOT / os.environ.get("SPECIES_FILE", "species150.json")).read_text(encoding="utf-8"))
meta_file = ROOT / f"train_meta2.part{SHARD}.json"
meta = json.loads(meta_file.read_text(encoding="utf-8")) if meta_file.exists() else {}
test_meta_file = ROOT / f"test_meta.part{SHARD}.json"
test_meta = json.loads(test_meta_file.read_text(encoding="utf-8")) if test_meta_file.exists() else {}


def api(path, **params):
    for attempt in range(6):
        time.sleep(1.1 + attempt * 5)
        try:
            r = requests.get(f"{API}{path}", params=params, headers=UA, timeout=60)
            if r.status_code in (429, 500, 502, 503, 504):
                continue
            r.raise_for_status()
            return r.json()
        except requests.exceptions.ConnectionError:
            continue
    raise RuntimeError("iNaturalist API に接続できませんでした")


def download(job):
    url, dest = job
    if dest.exists():
        return True
    try:
        time.sleep(0.05)
        r = requests.get(url, headers=UA, timeout=60)
        r.raise_for_status()
        dest.write_bytes(r.content)
        return True
    except (requests.exceptions.RequestException, OSError) as e:
        # 失敗した写真は飛ばす（集め直すと続きから取り直す）。理由が分かるよう、URLと例外の種類だけを出す
        print(f"  ダウンロード失敗: {url} ({type(e).__name__})", flush=True)
        return False


def fetch_all(jobs):
    with ThreadPoolExecutor(max_workers=8) as pool:
        return list(pool.map(download, jobs))


def collect_train(sp):
    name = sp["scientific_name"]
    folder = ROOT / "images_train2" / name.replace(" ", "_")
    folder.mkdir(parents=True, exist_ok=True)
    have = len(list(folder.glob("*.jpg")))
    if have >= TRAIN_N * 0.8:
        return have
    picks, per_user = [], Counter()
    for page in (1, 2, 3, 4, 5):
        j = api("/observations", taxon_id=sp["taxon_id"], quality_grade="research", photos="true", license="any",
                photo_license="any", d2="2025-06-30", per_page=200, page=page, order_by="id", order="desc", locale="ja")
        for ob in j["results"]:
            user = (ob.get("user") or {}).get("id")
            for ph in (ob.get("photos") or [])[:2]:
                if not ph.get("license_code") or per_user[user] >= MAX_PER_USER:
                    continue
                per_user[user] += 1
                picks.append((ob, ph, user))
        if len(picks) >= TRAIN_N * 1.3 or len(j["results"]) < 200:
            break
    picks = picks[:TRAIN_N]
    jobs = [(ph["url"].replace("square", "medium"), folder / f"{ob['id']}_{ph['id']}.jpg") for ob, ph, _ in picks]
    ok = fetch_all(jobs)
    for (ob, ph, user), good in zip(picks, ok):
        if good:
            meta[f"{name}/{ob['id']}_{ph['id']}"] = {
                "user": user, "license": ph.get("license_code"), "attribution": ph.get("attribution"),
                "observation": f"https://www.inaturalist.org/observations/{ob['id']}",
            }
    meta_file.write_text(json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")
    return sum(ok)


def collect_test(sp):
    name = sp["scientific_name"]
    folder = ROOT / "images_new" / name.replace(" ", "_")
    folder.mkdir(parents=True, exist_ok=True)
    have = len(list(folder.glob("*.jpg")))
    if have >= TEST_N:
        return have, 0
    got, world = have, 0
    for region in ("okinawa", "world"):
        if got >= TEST_N:
            break
        extra = dict(place_id=PLACE_OKINAWA) if region == "okinawa" else {}
        j = api("/observations", taxon_id=sp["taxon_id"], quality_grade="research", photos="true", license="any",
                photo_license="any", per_page=60, d1="2025-07-01", order_by="observed_on", order="desc", locale="ja", **extra)
        jobs, infos = [], []
        for ob in j["results"]:
            if got + len(jobs) >= TEST_N:
                break
            ph = (ob.get("photos") or [None])[0]
            dest = folder / f"{ob['id']}.jpg"
            if not ph or not ph.get("license_code") or dest.exists():
                continue
            jobs.append((ph["url"].replace("square", "medium"), dest))
            infos.append((ob, ph))
        ok = fetch_all(jobs)
        for (ob, ph), good in zip(infos, ok):
            if good:
                got += 1
                world += region == "world"
                test_meta[f"{name}/{ob['id']}"] = {"region": region, "license": ph.get("license_code"),
                    "attribution": ph.get("attribution"), "observation": f"https://www.inaturalist.org/observations/{ob['id']}"}
    test_meta_file.write_text(json.dumps(test_meta, ensure_ascii=False, indent=1), encoding="utf-8")
    return got, world


if __name__ == "__main__":
    for i, sp in enumerate(species, 1):
        if (i - 1) % SHARDS != SHARD:
            continue
        t, w = collect_test(sp)
        n = collect_train(sp)
        print(f"[{i}/{len(species)}] {sp['ja_name']} 学習用={n} テスト用={t}(うち沖縄外 {w})", flush=True)
    print("DONE", flush=True)

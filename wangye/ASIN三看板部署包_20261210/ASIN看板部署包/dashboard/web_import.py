#!/usr/bin/env python3
"""把 SIF 网页下载的 competePattern_*.xlsx 解析并合并进看板缓存。

这是替代 SIF MCP 接口的取数路径：用户在 Chrome 打开 SIF 网页，选择关键词和月份，
下载「竞争格局」Excel，本脚本把 Excel 解析成与 MCP 返回一致的记录格式写入缓存。

字段映射（Excel 列 → 缓存字段）：
  A # → rank
  B ASIN → asin
  C 图片 → 提取内嵌图片保存到 product_images/<asin>.jpg
  D 标题 → asins[asin].title，并从中提取品牌
  E 价格 → price
  F 评论 → reviews
  G 评分 → rating
  H 子体月订单量 → orders
  I 自然流量 → organic（百分比转小数，保留 3 位）
  J SP(常规)流量 → sp
  K SP(推荐)流量 → brand（SB常规）之前口径：见下方说明
  L SB(常规)流量 → brand
  M SBV流量 → video
  N AC推荐流量 → 计入 total

缓存里 sp/brand/video 口径核对（以 under sink organizer 2026-10 为例）：
  缓存 rank1: organic=0.104 sp=0.052 brand=0 video=0 total=0.801
  Excel rank1: 自然=10.42% SP常规=5.1952% SP推荐=0.6589% SB常规=0 SBV=0 AC=64.5161%
  → organic = 自然/100 = 0.104 ✓
  → sp = SP常规/100 ≈ 0.052 ✓
  → brand = SB常规/100 = 0 ✓
  → video = SBV/100 = 0 ✓
  → total = (自然+SP常规+SP推荐+SB常规+SBV+AC)/100 = 0.808 ≈ 0.801（口径接近）
  因此映射：sp=J列, brand=L列, video=M列, total=全部流量列之和/100。

用法：
  python web_import.py import <xlsx路径> [关键词] [月份YYYY-MM]
  python web_import.py import <xlsx路径> --all          # 解析该词 × 该月 Top20 全量替换
  python web_import.py scan                             # 扫描下载目录，按 manifest 自动入库
  python web_import.py manifest                         # 查看已登记但未入库的下载
  python web_import.py register <xlsx路径> <关键词> <月份>   # 登记一次下载对应词/月
"""
import glob
import json
import os
import re
import sys
import warnings
from datetime import datetime, timedelta, timezone
from io import BytesIO

warnings.filterwarnings('ignore')

DASH = os.path.dirname(os.path.abspath(__file__))           # 脚本所在的 dashboard 目录
ROOT = os.path.dirname(DASH)                                # 上级工作区根目录
DATA_FILE = os.path.join(DASH, 'dashboard_data.json')
IMG_DIR = os.path.join(DASH, 'product_images')
MANIFEST = os.path.join(DASH, 'web_downloads.json')
DOWNLOAD_DIR = os.path.join(os.path.expanduser('~'), 'Downloads')
if not os.path.isdir(DOWNLOAD_DIR):
    # 兜底：优先用户主目录，再退到系统临时目录。
    # 不要写死某个人的绝对路径，否则换台电脑就失效，还会泄露用户名。
    import tempfile
    DOWNLOAD_DIR = os.path.join(tempfile.gettempdir(), 'asin_dashboard_downloads')
    os.makedirs(DOWNLOAD_DIR, exist_ok=True)

try:
    import openpyxl
    from PIL import Image as PILImage
except ImportError as e:
    print('缺少依赖:', e)
    raise

HEADERS = {'User-Agent': 'Mozilla/5.0'}
BRAND_STOP = {'the', 'and', 'for', 'with', '2', 'set', 'pack', 'pcs', 'piece', 'new'}


def now_str():
    return datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')


def load():
    """读取缓存；文件缺失或结构不全时自动补成空骨架，保证首次安装不崩。"""
    try:
        with open(DATA_FILE, encoding='utf-8') as f:
            data = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        data = {}
    meta = data.setdefault('meta', {})
    meta.setdefault('updated_at', '')
    meta.setdefault('timezone', 'Asia/Shanghai')
    meta.setdefault('keywords', [])
    meta.setdefault('months', [])
    meta.setdefault('monitor_groups', [])
    data.setdefault('records', [])
    data.setdefault('asins', {})
    return data


def save(data):
    data['meta']['updated_at'] = now_str()
    data['meta']['record_count'] = len(data['records'])
    data['meta']['asin_count'] = len(data['asins'])
    with open(DATA_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))


def pct(v):
    """'10.42%' → 0.104；空或异常 → 0.0"""
    if v is None:
        return 0.0
    s = str(v).strip().replace('%', '').replace(',', '')
    if not s or s in ('-', '--'):
        return 0.0
    try:
        return round(float(s) / 100, 4)
    except ValueError:
        return 0.0


def num(v):
    if v is None:
        return 0.0
    try:
        return float(str(v).replace(',', '').replace('$', '').strip())
    except ValueError:
        return 0.0


def guess_brand(title):
    """从标题猜测品牌：取第一个非通用词。"""
    if not title:
        return ''
    words = re.findall(r"[A-Za-z][A-Za-z0-9'-]*", str(title))
    for w in words:
        if w.lower() not in BRAND_STOP and len(w) > 1:
            return w
    return words[0] if words else ''


def classify_mode(organic, sp, brand, video):
    ad = sp + brand + video
    if ad > organic * 1.2 and ad > 0.01:
        return 'ad_dominant'
    if organic > ad * 1.2:
        return 'natural_dominant'
    return 'mixed'


def asin_from_filename(path):
    """competePattern_under+sink+organizer_1796020990954.xlsx → under sink organizer"""
    base = os.path.basename(path)
    m = re.match(r'competePattern_(.+?)_\d+\.xlsx$', base, re.I)
    if not m:
        return ''
    return m.group(1).replace('+', ' ').strip()


def extract_images(ws):
    """按 drawing anchor 行号把内嵌图片映射到 ASIN。"""
    result = {}
    for img in getattr(ws, '_images', []):
        try:
            row = img.anchor._from.row + 1  # openpyxl 0-based → Excel 1-based
            asin = ws.cell(row, 2).value
            if not asin or not str(asin).startswith('B0'):
                continue
            data = img._data()
            pil = PILImage.open(BytesIO(data)).convert('RGB')
            pil.thumbnail((160, 160))
            result[str(asin).strip().upper()] = pil
        except Exception:
            continue
    return result


def parse_xlsx(path):
    """解析 SIF 网页下载的 Excel，返回 (keyword, rows, images)。"""
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb.active
    # 标题行：竞争格局 <keyword>
    title_cell = str(ws.cell(1, 1).value or '')
    m = re.match(r'竞争格局\s*(.+)', title_cell)
    keyword = (m.group(1).strip() if m else '') or asin_from_filename(path)

    rows = []
    for r in range(3, ws.max_row + 1):
        asin = ws.cell(r, 2).value
        if not asin or not str(asin).startswith('B0'):
            continue
        organic = pct(ws.cell(r, 9).value)   # 自然流量
        sp = pct(ws.cell(r, 10).value)       # SP(常规)
        brand = pct(ws.cell(r, 12).value)    # SB(常规)
        video = pct(ws.cell(r, 13).value)    # SBV
        sp_rec = pct(ws.cell(r, 11).value)   # SP(推荐)
        ac = pct(ws.cell(r, 14).value)       # AC推荐
        total = round(organic + sp + sp_rec + brand + video + ac, 4)
        reviews_raw = ws.cell(r, 6).value
        order_raw = ws.cell(r, 8).value
        rows.append({
            'rank': int(num(ws.cell(r, 1).value)),
            'asin': str(asin).strip().upper(),
            'title': str(ws.cell(r, 4).value or '').strip(),
            'price': num(ws.cell(r, 5).value),
            'reviews': int(num(reviews_raw)),
            'rating': num(ws.cell(r, 7).value),
            'orders': str(order_raw).strip() if order_raw is not None else '',
            'organic': organic,
            'sp': sp,
            'brand': brand,
            'video': video,
            'total': total,
            'mode': classify_mode(organic, sp, brand, video),
        })
    rows.sort(key=lambda x: x['rank'])
    images = extract_images(ws)
    return keyword, rows, images


def save_images(images, data):
    """保存图片到本地目录，并更新产品档案的 title/brand/img。"""
    os.makedirs(IMG_DIR, exist_ok=True)
    saved = 0
    for asin, pil in images.items():
        p = os.path.join(IMG_DIR, asin + '.jpg')
        try:
            pil.save(p, 'JPEG', quality=85)
            saved += 1
        except Exception:
            continue
    return saved


def apply_rows(keyword, month, rows, images, topn=None):
    """把解析结果写入缓存：同关键词同月份全量替换（避免重复）。"""
    data = load()
    if topn:
        rows = [r for r in rows if r['rank'] <= topn]

    # 移除旧记录（同 kw + month）
    before = len(data['records'])
    data['records'] = [r for r in data['records']
                       if not (r['kw'] == keyword and r['month'] == month)]
    removed = before - len(data['records'])

    for r in rows:
        data['records'].append({
            'kw': keyword, 'month': month, 'rank': r['rank'], 'asin': r['asin'],
            'organic': r['organic'], 'sp': r['sp'], 'brand': r['brand'],
            'video': r['video'], 'total': r['total'], 'price': r['price'],
            'rating': r['rating'], 'reviews': r['reviews'], 'orders': r['orders'],
            'mode': r['mode'],
        })

    # 更新产品档案（title/brand/img）
    for r in rows:
        a = r['asin']
        prof = data['asins'].setdefault(a, {})
        if r['title'] and not prof.get('title'):
            prof['title'] = r['title']
        if not prof.get('brand'):
            prof['brand'] = guess_brand(r['title'])
        # 图片优先用本地（若已提取）
        if a in images:
            prof['img'] = 'product_images/' + a + '.jpg'

    # 维护 meta
    if keyword not in data['meta']['keywords']:
        data['meta']['keywords'].append(keyword)
    if month not in data['meta']['months']:
        data['meta']['months'].append(month)
        data['meta']['months'].sort()
    data['meta']['source'] = 'SIF 网页竞争格局 Excel（web_import.py）'
    save_images(images, data)
    save(data)
    return {
        'keyword': keyword, 'month': month, 'rows': len(rows),
        'replaced': removed, 'images': len(images),
        'total_records': len(data['records']),
    }


def apply_api_rows(keyword, month, rows, topn=20):
    """从自动取数接口返回的 rows 写入缓存（字段与 parse_xlsx 一致，图片用远程 URL）。"""
    data = load()
    rows = [r for r in rows if (r.get('rank') or 999) <= topn]

    before = len(data['records'])
    # 继承已有月度价：monthly_price 来自时间机器接口的历史日价众数，
    # 重新拉取竞争数据时不能丢（新 ASIN 无历史月度价，暂用实时 price，可跑 backfill 补齐）
    monthly_map = {}
    for old in data['records']:
        mp = old.get('monthly_price')
        if mp and old.get('asin') and old.get('month'):
            monthly_map[(old['asin'].upper(), old['month'])] = mp
    data['records'] = [r for r in data['records']
                       if not (r['kw'] == keyword and r['month'] == month)]
    removed = before - len(data['records'])

    for r in rows:
        rec = {
            'kw': keyword, 'month': month, 'rank': int(r['rank']), 'asin': r['asin'],
            'organic': r.get('organic', 0), 'sp': r.get('sp', 0), 'brand': r.get('brand', 0),
            'video': r.get('video', 0), 'total': r.get('total', 0), 'price': r.get('price', 0),
            'rating': r.get('rating', 0), 'reviews': r.get('reviews', 0),
            'orders': r.get('orders', ''), 'mode': r.get('mode', 'mixed'),
        }
        mp = monthly_map.get((str(r['asin']).upper(), month))
        if mp: rec['monthly_price'] = mp
        data['records'].append(rec)

    for r in rows:
        a = r['asin']
        prof = data['asins'].setdefault(a, {})
        if r.get('title') and not prof.get('title'):
            prof['title'] = r['title']
        if not prof.get('brand'):
            prof['brand'] = guess_brand(r.get('title', ''))
        if r.get('img') and not prof.get('img'):
            prof['img'] = r['img']   # 远程亚马逊图片 URL

    if keyword not in data['meta']['keywords']:
        data['meta']['keywords'].append(keyword)
    if month not in data['meta']['months']:
        data['meta']['months'].append(month)
        data['meta']['months'].sort()
    data['meta']['source'] = 'SIF 网页接口自动取数（auto_fetch.js）'
    data['meta']['updated_at'] = datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
    save(data)
    return {
        'keyword': keyword, 'month': month, 'rows': len(rows),
        'replaced': removed, 'images': 0, 'total_records': len(data['records']),
    }


def load_manifest():
    if os.path.exists(MANIFEST):
        with open(MANIFEST, encoding='utf-8') as f:
            return json.load(f)
    return []


def save_manifest(m):
    with open(MANIFEST, 'w', encoding='utf-8') as f:
        json.dump(m, f, ensure_ascii=False, indent=2)


def cmd_import(args):
    if not args:
        print('用法: python web_import.py import <xlsx> [关键词] [月份YYYY-MM]')
        return
    path = args[0]
    if not os.path.exists(path):
        # 尝试在下载目录按文件名查找
        base = os.path.basename(path)
        hits = glob.glob(os.path.join(DOWNLOAD_DIR, base))
        if hits:
            path = hits[0]
        else:
            print('文件不存在:', path)
            return
    keyword = args[1] if len(args) > 1 and not args[1].startswith('--') else ''
    month = args[2] if len(args) > 2 and re.match(r'\d{4}-\d{2}', args[2]) else ''
    if '--all' in args:
        topn = None
    else:
        topn = 20
    kw, rows, images = parse_xlsx(path)
    if not keyword:
        keyword = kw
    if not month:
        # 从 manifest 里找该词登记的月份
        for item in load_manifest():
            if item.get('keyword') == keyword and not item.get('imported'):
                month = item.get('month', '')
                break
    if not keyword or not month:
        print('无法确定关键词或月份。用法: python web_import.py import <xlsx> "关键词" YYYY-MM')
        print('解析到的关键词:', keyword or '(空)')
        return
    res = apply_rows(keyword, month, rows, images, topn=topn)
    # 标记 manifest 已入库
    man = load_manifest()
    for item in man:
        if item.get('keyword') == keyword and item.get('month') == month:
            item['imported'] = True
            item['imported_at'] = now_str()
    save_manifest(man)
    print(json.dumps({'ok': True, **res}, ensure_ascii=False, indent=2))


def cmd_register(args):
    if len(args) < 3:
        print('用法: python web_import.py register <xlsx路径> <关键词> <月份YYYY-MM>')
        return
    path, keyword, month = args[0], args[1], args[2]
    man = load_manifest()
    man.append({
        'file': os.path.basename(path),
        'path': path,
        'keyword': keyword,
        'month': month,
        'registered_at': now_str(),
        'imported': False,
    })
    save_manifest(man)
    print('已登记:', keyword, month, os.path.basename(path))


def cmd_scan(args):
    """扫描下载目录里的 competePattern 文件，按文件名关键词匹配 manifest 自动入库。"""
    man = load_manifest()
    pending = [x for x in man if not x.get('imported')]
    if not pending:
        print('没有待入库的下载登记。先用 register 登记下载对应的词与月份。')
        return
    done = []
    for item in pending:
        path = item.get('path') or os.path.join(DOWNLOAD_DIR, item['file'])
        if not os.path.exists(path):
            print('跳过（文件不存在）:', item['file'])
            continue
        keyword, rows, images = parse_xlsx(path)
        res = apply_rows(item['keyword'], item['month'], rows, images, topn=20)
        item['imported'] = True
        item['imported_at'] = now_str()
        done.append(res)
    save_manifest(man)
    print(json.dumps({'ok': True, 'imported': done}, ensure_ascii=False, indent=2))


def cmd_manifest(args):
    print(json.dumps(load_manifest(), ensure_ascii=False, indent=2))


def scan_and_import():
    """扫描下载目录，把所有已登记且未入库的下载导入缓存，返回结构化结果。"""
    man = load_manifest()
    pending = [x for x in man if not x.get('imported')]
    imported = []
    for item in pending:
        path = item.get('path') or os.path.join(DOWNLOAD_DIR, item['file'])
        if not os.path.exists(path):
            continue
        try:
            keyword, rows, images = parse_xlsx(path)
            res = apply_rows(item['keyword'], item['month'], rows, images, topn=20)
            item['imported'] = True
            item['imported_at'] = now_str()
            imported.append(res)
        except Exception:
            continue
    if imported:
        save_manifest(man)
    return imported


def import_latest_for(keyword, month):
    """在下载目录找到该关键词最新下载的 competePattern Excel，导入到指定月份。
    网页下载文件名形如 competePattern_<keyword用+连接>_<时间戳>.xlsx，不含月份，
    因此月份由用户在任务行显式指定。"""
    token = str(keyword).strip().replace(' ', '+')
    pattern = os.path.join(DOWNLOAD_DIR, 'competePattern_' + token + '_*.xlsx')
    hits = glob.glob(pattern)
    # 兼容空格/加号混用
    if not hits:
        hits = glob.glob(os.path.join(DOWNLOAD_DIR, 'competePattern_*' + token.replace('+', '*') + '*.xlsx'))
    if not hits:
        return None
    hits.sort(key=lambda p: os.path.getmtime(p), reverse=True)
    path = hits[0]
    kw2, rows, images = parse_xlsx(path)
    res = apply_rows(keyword, month, rows, images, topn=20)
    # 登记为已入库
    man = load_manifest()
    man.append({
        'file': os.path.basename(path), 'path': path, 'keyword': keyword,
        'month': month, 'registered_at': now_str(), 'imported': True,
        'imported_at': now_str(),
    })
    save_manifest(man)
    res['file'] = os.path.basename(path)
    return res


def import_by_name(name, size=None):
    """按文件名在下载目录定位 Excel，从 manifest 或文件名推断词/月并入库。"""
    man = load_manifest()
    target = None
    for item in man:
        if not item.get('imported') and item.get('file') == name:
            target = item
            break
    path = os.path.join(DOWNLOAD_DIR, name)
    if not os.path.exists(path):
        return None
    keyword = target['keyword'] if target else asin_from_filename(name)
    month = target['month'] if target else ''
    if not month:
        for it in man:
            if it.get('keyword') == keyword:
                month = it.get('month', '')
                break
    if not keyword or not month:
        return None
    keyword2, rows, images = parse_xlsx(path)
    res = apply_rows(keyword, month, rows, images, topn=20)
    if target:
        target['imported'] = True
        target['imported_at'] = now_str()
        save_manifest(man)
    return res


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    cmd = sys.argv[1]
    args = sys.argv[2:]
    if cmd == 'import':
        cmd_import(args)
    elif cmd == 'register':
        cmd_register(args)
    elif cmd == 'scan':
        cmd_scan(args)
    elif cmd == 'manifest':
        cmd_manifest(args)
    else:
        print(__doc__)


if __name__ == '__main__':
    main()

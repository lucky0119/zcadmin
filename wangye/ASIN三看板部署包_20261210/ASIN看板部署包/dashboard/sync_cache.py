#!/usr/bin/env python3
"""更新看板缓存：合并 SIF 接口数据 + 产品档案。

用法：
  # 1) 合并竞争格局数据（每个 JSON 为 market_get_keyword_competition 的完整返回）
  python sync_cache.py competition file1.json file2.json ...

  # 2) 合并产品档案（market_get_asin_profile 的完整返回，含 img/title）
  python sync_cache.py profile profile1.json profile2.json ...

  # 3) 从 sif_data/api/ 全量重建缓存
  python sync_cache.py rebuild

  # 4) 查看当前缓存状态
  python sync_cache.py status

  # 5) 清除同步请求标记（WorkBuddy 处理后调用）
  python sync_cache.py ack

  # 6) 缓存预检：哪些已缓存、哪些需要拉取（避免重复消耗额度）
  python sync_cache.py plan B0XXXXXXXX "some keyword"

  # 7) 刷新计划：只列出缓存缺失的最新月份
  python sync_cache.py refreshplan [YYYY-MM]

  # 8) 新建监控组（命名 + 批量项目）
  python sync_cache.py group "组名" B0XXXXXXXX "some keyword"
"""
import glob
import json
import os
import shutil
import sys
from datetime import datetime, timedelta, timezone

DASH = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(DASH)
SIF = os.path.join(ROOT, 'sif_data')
DATA_FILE = os.path.join(DASH, 'dashboard_data.json')
SYNC_REQ = os.path.join(DASH, 'sync_request.json')

KEYWORDS = [
    'under sink organizer', 'under kitchen sink organizer',
    'under sink organizer bathroom', 'bathroom organizer',
    'bathroom organizers and storage', 'pull out cabinet organizer',
    'cabinet organizer',
]
MONTHS = [f'2026-{m:02d}' for m in range(4, 11)]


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


def classify(item):
    s = str(item).strip().upper()
    return 'asin' if s.startswith('B0') and len(s) == 10 else 'keyword'


def check_items(items):
    """检查一批 ASIN/关键词的缓存命中情况，返回需要拉取的部分。"""
    data = load()
    records = data['records']
    all_months = set(data['meta']['months'])
    cached_asins = set(data['asins'])
    result = []
    for raw in items:
        val = str(raw).strip()
        if not val:
            continue
        kind = classify(val)
        key = val.upper() if kind == 'asin' else val.lower()
        if kind == 'asin':
            prof_cached = key in cached_asins
            rows = [r for r in records if r['asin'] == key]
            covered = sorted(set(r['month'] for r in rows))
            kws = sorted(set(r['kw'] for r in rows))
            cached = prof_cached and len(covered) > 0
            detail = f"档案{'已' if prof_cached else '未'}缓存；份额覆盖 {len(covered)} 个月"
            if covered:
                detail += f"（{covered[0]} ~ {covered[-1]}）"
            if kws:
                detail += f"；关联 {len(kws)} 个关键词"
            fetch = {
                'asin': key,
                'need_profile': not prof_cached,
                'need_competition': not bool(covered),
                'keywords': kws,
            }
        else:
            rows = [r for r in records if r['kw'].lower() == key]
            covered = sorted(set(r['month'] for r in rows))
            cached = len(covered) > 0
            detail = f"覆盖 {len(covered)}/{len(all_months)} 个月"
            if covered:
                detail += f"（{covered[0]} ~ {covered[-1]}）"
            fetch = {
                'keyword': val,
                'missing_months': [m for m in sorted(all_months) if m not in covered],
            }
        result.append({
            'value': val, 'type': kind, 'cached': cached, 'detail': detail,
            'fetch': fetch,
        })
    return {
        'total': len(result),
        'cached_count': sum(1 for r in result if r['cached']),
        'need_count': sum(1 for r in result if not r['cached']),
        'items': result,
    }


def refresh_plan(latest_month=None):
    """刷新计划：只返回缓存中缺失的最新月份，避免重复拉取。"""
    data = load()
    cached = set(data['meta']['months'])
    if latest_month is None:
        latest_month = datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m')
    missing = [m for m in [latest_month] if m not in cached]
    kws = data['meta']['keywords']
    return {
        'latest_month': latest_month,
        'cached_months': sorted(cached),
        'need_months': missing,
        'need_calls': len(kws) * len(missing),
        'tasks': [{'keyword': k, 'month': m} for m in missing for k in kws],
        'skipped': f'已缓存 {len(cached)} 个月，已跳过重复拉取' if cached else '',
    }


def add_group(name, items):
    data = load()
    groups = data['meta'].setdefault('monitor_groups', [])
    now = datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
    for g in groups:
        if g.get('name') == name:
            g['items'] = items
            g['created_at'] = g.get('created_at') or now
            save(data)
            print(f'group updated: {name} ({len(items)} items)')
            return
    groups.append({'name': name, 'items': items, 'created_at': now, 'last_refresh': None})
    save(data)
    print(f'group added: {name} ({len(items)} items)')


def parse_items(text):
    import re
    return [x.strip() for x in re.split(r'[\n\r,，;；]+', str(text or '')) if x.strip()]


def save(data):
    data['meta']['updated_at'] = datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
    data['meta']['record_count'] = len(data['records'])
    data['meta']['asin_count'] = len(data['asins'])
    with open(DATA_FILE, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))


def competition(files):
    data = load()
    added = updated = 0
    for path in files:
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        kw = d.get('query_context', {}).get('keyword') or d.get('keyword')
        month = (d.get('query_context', {}).get('time_value') or d.get('month') or '')[:7]
        rows = d.get('top_competitors') or d.get('rows') or []
        if not kw or not month:
            print('SKIP', path, 'missing kw/month'); continue
        # 移除该组合旧记录
        data['records'] = [r for r in data['records'] if not (r['kw'] == kw and r['month'] == month)]
        for r in rows:
            data['records'].append({
                'kw': kw, 'month': month, 'rank': r.get('rank'), 'asin': r.get('asin'),
                'organic': r.get('organic_share'), 'sp': r.get('sp_share'),
                'brand': r.get('brand_share'), 'video': r.get('video_share'),
                'total': r.get('total_share'), 'price': r.get('price'),
                'rating': r.get('rating'), 'reviews': r.get('review_count'),
                'orders': r.get('monthly_orders'), 'mode': r.get('competition_mode'),
            })
            added += 1
        # 维护关键词/月份列表
        if kw not in data['meta']['keywords']: data['meta']['keywords'].append(kw)
        if month not in data['meta']['months']: data['meta']['months'].append(month)
        data['meta']['months'] = sorted(set(data['meta']['months']))
        updated += 1
    save(data)
    print(f'competition: {updated} groups, {added} rows. total={len(data["records"])}')


def profile(files):
    data = load()
    added = 0
    for path in files:
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        items = d if isinstance(d, list) else d.get('list', [])
        for p in items:
            a = p.get('asin')
            if not a: continue
            data['asins'][a] = {
                'title': p.get('title', ''), 'img': p.get('img', ''), 'brand': p.get('brand', '')
            }
            added += 1
    save(data)
    print(f'profile: {added} asins. total={len(data["asins"])}')


def rebuild():
    # 复制图片
    src = os.path.join(SIF, 'product_images')
    dst = os.path.join(DASH, 'product_images')
    if os.path.isdir(src):
        if os.path.isdir(dst): shutil.rmtree(dst)
        shutil.copytree(src, dst)
    sys.path.insert(0, DASH)
    import build_cache
    build_cache.main()


def status():
    data = load()
    pending = os.path.exists(SYNC_REQ)
    print(json.dumps({'meta': data['meta'], 'monitor_groups': data['meta'].get('monitor_groups', []), 'pending_sync': pending}, ensure_ascii=False, indent=2))
    if pending:
        print('sync_request:', open(SYNC_REQ, encoding='utf-8').read())


def ack():
    if os.path.exists(SYNC_REQ):
        os.remove(SYNC_REQ)
        print('sync request cleared')


def main():
    if len(sys.argv) < 2:
        print(__doc__); return
    cmd = sys.argv[1]
    args = sys.argv[2:]
    if cmd == 'competition': competition(args)
    elif cmd == 'profile': profile(args)
    elif cmd == 'rebuild': rebuild()
    elif cmd == 'status': status()
    elif cmd == 'ack': ack()
    elif cmd == 'plan': print(json.dumps(check_items(args), ensure_ascii=False, indent=2))
    elif cmd == 'refreshplan': print(json.dumps(refresh_plan(args[0] if args else None), ensure_ascii=False, indent=2))
    elif cmd == 'group':
        if len(args) >= 2: add_group(args[0], args[1:])
        else: print(json.dumps(load()['meta'].get('monitor_groups', []), ensure_ascii=False, indent=2))
    else: print(__doc__)


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""整合 SIF 数据为看板缓存 dashboard_data.json。"""
import glob
import json
import os
import shutil
from datetime import datetime, timedelta, timezone

DASH = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(DASH)
SIF = os.path.join(ROOT, 'sif_data')

KEYWORDS = [
    'under sink organizer',
    'under kitchen sink organizer',
    'under sink organizer bathroom',
    'bathroom organizer',
    'bathroom organizers and storage',
    'pull out cabinet organizer',
    'cabinet organizer',
]
MONTHS = [f'2026-{m:02d}' for m in range(4, 11)]


def main():
    os.makedirs(DASH, exist_ok=True)
    img_src = os.path.join(SIF, 'product_images')
    img_dst = os.path.join(DASH, 'product_images')
    if os.path.exists(img_src):
        if os.path.exists(img_dst):
            shutil.rmtree(img_dst)
        shutil.copytree(img_src, img_dst)

    prof = json.load(open(os.path.join(SIF, 'profiles_all.json'), encoding='utf-8'))
    asins = {}
    for a, p in prof.items():
        asins[a] = {
            'title': p.get('title', ''),
            'img': p.get('img', ''),
            'brand': p.get('brand', ''),
        }

    records = []
    for f in sorted(glob.glob(os.path.join(SIF, 'api', '*.json'))):
        d = json.load(open(f, encoding='utf-8'))
        for r in d['rows']:
            records.append({
                'kw': d['keyword'],
                'month': d['month'],
                'rank': r.get('rank'),
                'asin': r.get('asin'),
                'organic': r.get('organic_share'),
                'sp': r.get('sp_share'),
                'brand': r.get('brand_share'),
                'video': r.get('video_share'),
                'total': r.get('total_share'),
                'price': r.get('price'),
                'rating': r.get('rating'),
                'reviews': r.get('review_count'),
                'orders': r.get('monthly_orders'),
                'mode': r.get('competition_mode'),
            })

    now = datetime.now(timezone(timedelta(hours=8)))
    data = {
        'meta': {
            'updated_at': now.strftime('%Y-%m-%d %H:%M:%S'),
            'timezone': 'Asia/Shanghai',
            'keywords': KEYWORDS,
            'months': MONTHS,
            'source': 'SIF market_get_keyword_competition',
            'record_count': len(records),
            'asin_count': len(asins),
        },
        'records': records,
        'asins': asins,
    }
    out = os.path.join(DASH, 'dashboard_data.json')
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print('saved', out, os.path.getsize(out), 'records', len(records), 'asins', len(asins))


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""SIF 看板本地服务：静态文件 + 数据缓存接口 + 同步请求队列。

启动：python server.py  →  http://127.0.0.1:8788
"""
import base64
import csv
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ROOT)
import sync_cache
import web_import
DATA_FILE = os.path.join(ROOT, 'dashboard_data.json')
SYNC_REQ = os.path.join(ROOT, 'sync_request.json')
WEB_REQ = os.path.join(ROOT, 'webfetch_request.json')
# 自动取数（CDP + SIF 网页接口）
AF_TASKS = os.path.join(ROOT, 'autofetch_tasks.json')
AF_STATUS = os.path.join(ROOT, 'autofetch_status.json')
AF_RESULT = os.path.join(ROOT, 'autofetch_result.json')
AF_QUEUE = os.path.join(ROOT, 'autofetch_queue.json')  # 待补队列：拉取进行中新加的词，完成后自动接续
AUTO_FETCH_JS = os.path.join(os.path.dirname(ROOT), 'auto_fetch.js')  # 上级目录的 node 脚本
PORT = 8788
_af_lock = threading.Lock()   # 自动取数防并发

SIF_URL = ('https://www.sif.com/compete?country=US&keyword={kw}'
           '&piece=month&date={month}')


def sif_url(keyword, month):
    """构造 SIF 网页直达链接（关键词 URL 编码 + 月份）。"""
    return SIF_URL.format(kw=urllib.parse.quote(keyword), month=month)


def parse_keyword_excel(filename, content_b64):
    """解析上传的关键词 Excel/CSV：第1列=关键词，第2列=分类。
    返回 [{'keyword':..., 'category':...}]，自动跳过表头/空行/重复词（保留最后分类）。"""
    rows = []
    ext = os.path.splitext(str(filename or ''))[1].lower()
    raw = base64.b64decode(content_b64)
    if ext in ('.xlsx', '.xlsm'):
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True, read_only=True)
        ws = wb[wb.sheetnames[0]]
        for r in ws.iter_rows(values_only=True):
            rows.append([('' if c is None else str(c).strip()) for c in r[:2]])
        wb.close()
    elif ext == '.xls':
        raise ValueError('不支持旧版 .xls，请另存为 .xlsx 或 .csv')
    else:  # csv / txt
        text = None
        for enc in ('utf-8-sig', 'gbk', 'gb18030', 'utf-8'):
            try:
                text = raw.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            raise ValueError('CSV 编码无法识别')
        for r in csv.reader(io.StringIO(text)):
            rows.append([str(c).strip() for c in r[:2]])
    # 过滤表头与空行，去重（保留最后出现的分类）
    header_words = {'keyword', '关键词', '关键字', '词', 'keywords', 'search term'}
    out = {}
    for r in rows:
        kw = r[0] if len(r) > 0 else ''
        cat = r[1] if len(r) > 1 else ''
        if not kw or kw.lower() in header_words:
            continue
        out[kw] = cat
    return [{'keyword': k, 'category': v} for k, v in out.items()]


def webfetch_plan(items):
    """按缓存缺口生成网页取数任务：每个缺失关键词×月份一条 SIF 链接。"""
    data = sync_cache.load()
    covered = {}
    for r in data['records']:
        covered.setdefault(r['kw'].lower(), set()).add(r['month'])
    all_months = sorted(data['meta']['months'])
    tasks = []
    for raw in items:
        val = str(raw).strip()
        if not val or sync_cache.classify(val) != 'keyword':
            continue  # 网页竞争格局按关键词下载，ASIN 走档案补齐
        key = val.lower()
        have = covered.get(key, set())
        missing = [m for m in all_months if m not in have]
        if not missing:
            continue
        for m in missing:
            tasks.append({'keyword': val, 'month': m, 'url': sif_url(val, m)})
    return tasks


def af_write_status(status, done=0, total=0, current='', log=None, error=''):
    """写入自动取数进度状态。"""
    obj = {
        'status': status, 'done': done, 'total': total, 'current': current,
        'log': log or [], 'error': error,
        'updated_at': datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S'),
    }
    try:
        with open(AF_STATUS, 'w', encoding='utf-8') as f:
            json.dump(obj, f, ensure_ascii=False, indent=2)
    except Exception:
        pass


def af_read_status():
    try:
        with open(AF_STATUS, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {'status': 'idle', 'done': 0, 'total': 0, 'current': '', 'log': [], 'error': ''}


def af_queue_add(pairs):
    """把新缺口词追加到待补队列（按 keyword+month 去重），供当前批次完成后接续。"""
    try:
        q = json.load(open(AF_QUEUE, encoding='utf-8')) if os.path.exists(AF_QUEUE) else []
    except Exception:
        q = []
    seen = {(x.get('keyword', '').lower(), x.get('month')) for x in q}
    added = 0
    for p in pairs:
        key = (p['keyword'].lower(), p['month'])
        if key in seen:
            continue
        seen.add(key)
        q.append(p)
        added += 1
    if added:
        with open(AF_QUEUE, 'w', encoding='utf-8') as f:
            json.dump(q, f, ensure_ascii=False, indent=2)
    return added


def af_queue_take():
    """取出并清空待补队列。"""
    try:
        q = json.load(open(AF_QUEUE, encoding='utf-8')) if os.path.exists(AF_QUEUE) else []
    except Exception:
        q = []
    try:
        if os.path.exists(AF_QUEUE):
            os.remove(AF_QUEUE)
    except Exception:
        pass
    return q


def af_missing_pairs(items):
    """计算缺口：关键词 × 月份（已缓存的跳过）。"""
    data = sync_cache.load()
    covered = {}
    for r in data['records']:
        covered.setdefault(r['kw'].lower(), set()).add(r['month'])
    all_months = sorted(data['meta']['months'])
    pairs = []
    seen = set()
    for raw in items:
        val = str(raw).strip()
        if not val or sync_cache.classify(val) != 'keyword':
            continue
        key = val.lower()
        have = covered.get(key, set())
        for m in all_months:
            if m in have:
                continue
            pair = (key, m)
            if pair in seen:
                continue
            seen.add(pair)
            pairs.append({'keyword': val, 'month': m})
    return pairs


def af_run_worker(tasks):
    """后台线程：调 node 自动取数 → 读进度 → 入库 → 更新状态。"""
    try:
        with open(AF_TASKS, 'w', encoding='utf-8') as f:
            json.dump(tasks, f, ensure_ascii=False, indent=2)
        # 清理旧结果
        for p in (AF_RESULT, AF_STATUS):
            if os.path.exists(p):
                os.remove(p)
        af_write_status('running', 0, len(tasks), tasks[0]['keyword'] + ' · ' + tasks[0]['month'] if tasks else '')
        node = os.environ.get('NODE_BIN', 'node')
        proc = subprocess.run([node, AUTO_FETCH_JS, AF_TASKS, AF_STATUS, AF_RESULT],
                              capture_output=True, text=True, timeout=1800)
        # node 脚本自己写进度；这里读最终进度补状态
        st = af_read_status()
        if st.get('status') == 'error':
            return
        # 入库
        results = []
        try:
            with open(AF_RESULT, encoding='utf-8') as f:
                results = json.load(f)
        except Exception:
            pass
        ok = fail = 0
        log = st.get('log', [])[:]
        for r in results:
            if r.get('ok') and r.get('rows'):
                try:
                    web_import.apply_api_rows(r['keyword'], r['month'], r['rows'], topn=20)
                    ok += 1
                except Exception as e:
                    fail += 1
                    log.append('入库失败 ' + r['keyword'] + ' ' + r['month'] + ': ' + str(e))
            else:
                fail += 1
        # 清除已完成的网页取数任务标记
        for r in results:
            if r.get('ok'):
                try:
                    if os.path.exists(WEB_REQ):
                        with open(WEB_REQ, encoding='utf-8') as f:
                            w = json.load(f)
                        w['tasks'] = [t for t in w.get('tasks', [])
                                      if not (t['keyword'] == r['keyword'] and t['month'] == r['month'])]
                        w['count'] = len(w['tasks'])
                        if w['tasks']:
                            with open(WEB_REQ, 'w', encoding='utf-8') as f:
                                json.dump(w, f, ensure_ascii=False, indent=2)
                        else:
                            os.remove(WEB_REQ)
                except Exception:
                    pass
        log.append('完成：成功 %d，失败 %d' % (ok, fail))
        # 自动补齐新 ASIN 的月度价：backfill 用断点进度，只处理尚未成功的历史价，
        # 避免新拉取的产品仍显示"实时价跨月相同"。异步执行，不阻塞本次拉取状态。
        if ok > 0:
            try:
                backfill_js = os.path.join(os.path.dirname(ROOT), 'backfill_monthly_price.js')
                if os.path.exists(backfill_js):
                    subprocess.Popen([node, backfill_js], cwd=os.path.dirname(ROOT),
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                     creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                    log.append('已启动月度价补齐（历史日价聚合）')
            except Exception as e:
                log.append('月度价补齐启动失败: ' + str(e))
        af_write_status('done', st.get('done', len(tasks)), len(tasks), '', log)
        if proc.returncode != 0 and proc.stderr:
            af_write_status('done', st.get('done', 0), len(tasks), '', log + [proc.stderr[:300]])
        # 接续待补队列：拉取期间新加的词在队列里，重新计算仍缺的项后自动拉下一批
        queued = af_queue_take()  # 取出并清空，只能调用一次
        valid_keys = {(x['keyword'].lower(), x['month']) for x in af_missing_pairs([p['keyword'] for p in queued])} if queued else set()
        next_pairs = [p for p in queued if (p['keyword'].lower(), p['month']) in valid_keys]
        if next_pairs:
            log.append('自动接续待补队列：%d 项' % len(next_pairs))
            af_write_status('running', 0, len(next_pairs),
                            next_pairs[0]['keyword'] + ' · ' + next_pairs[0]['month'], log)
            af_run_worker(next_pairs)  # 递归接续；状态保持 running，前端轮询不中断
    except Exception as e:
        af_write_status('error', error=str(e))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):
        pass

    def end_headers(self):
        # 所有响应（含静态 index.html）禁用缓存，避免 iframe/浏览器缓存旧版页面
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get('Content-Length', 0))
        if not length:
            return {}
        try:
            return json.loads(self.rfile.read(length))
        except Exception:
            return {}

    def _remove_finished_tasks(self, keyword, month):
        """从网页取数请求里移除已完成的一对 keyword×month。"""
        if not os.path.exists(WEB_REQ):
            return
        try:
            with open(WEB_REQ, encoding='utf-8') as f:
                w = json.load(f)
            w['tasks'] = [t for t in w.get('tasks', [])
                          if not (t['keyword'] == keyword and t['month'] == month)]
            w['count'] = len(w['tasks'])
            if w['tasks']:
                with open(WEB_REQ, 'w', encoding='utf-8') as f:
                    json.dump(w, f, ensure_ascii=False, indent=2)
            else:
                os.remove(WEB_REQ)
        except Exception:
            pass

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/api/data':
            try:
                with open(DATA_FILE, encoding='utf-8') as f:
                    data = json.load(f)
                return self._json(data)
            except Exception as e:
                return self._json({'ok': False, 'error': str(e)}, 500)
        if path == '/api/status':
            pending = os.path.exists(SYNC_REQ) or os.path.exists(WEB_REQ)
            meta = {}
            try:
                with open(DATA_FILE, encoding='utf-8') as f:
                    meta = json.load(f)['meta']
            except Exception:
                pass
            web = {}
            try:
                with open(WEB_REQ, encoding='utf-8') as f:
                    w = json.load(f)
                web = {'count': len(w.get('tasks', [])), 'tasks': w.get('tasks', []),
                       'requested_at': w.get('requested_at')}
            except Exception:
                pass
            return self._json({'ok': True, 'pending_sync': pending, 'meta': meta,
                               'monitor_groups': meta.get('monitor_groups', []),
                               'webfetch': web})
        if path == '/api/webfetch/status':
            web = {}
            try:
                with open(WEB_REQ, encoding='utf-8') as f:
                    web = json.load(f)
            except Exception:
                pass
            return self._json({'ok': True, 'webfetch': web})
        if path == '/api/autofetch/status':
            st = af_read_status()
            return self._json({'ok': True, 'autofetch': st,
                               'updated_at': st.get('updated_at', '')})
        return super().do_GET()

    def do_POST(self):
        path = self.path.split('?')[0]
        if path == '/api/import_kw_excel':
            try:
                payload = self._read_json()
                pairs = parse_keyword_excel(payload.get('name', ''), payload.get('data', ''))
                return self._json({'ok': True, 'pairs': pairs, 'count': len(pairs)})
            except Exception as e:
                return self._json({'ok': False, 'error': str(e)}, 400)
        if path == '/api/plan':
            payload = self._read_json()
            items = payload.get('items', [])
            if isinstance(items, str):
                items = sync_cache.parse_items(items)
            return self._json({'ok': True, **sync_cache.check_items(items)})
        if path == '/api/sync':
            payload = self._read_json()
            mode = payload.get('mode', 'refresh')
            name = payload.get('name', '')
            items = payload.get('items', [])
            if isinstance(items, str):
                items = sync_cache.parse_items(items)
            req = {
                'mode': mode,
                'name': name,
                'items': items,
                'requested_at': datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S'),
                'months': payload.get('months', []),
                'keywords': payload.get('keywords', []),
                'asins': payload.get('asins', []),
            }
            with open(SYNC_REQ, 'w', encoding='utf-8') as f:
                json.dump(req, f, ensure_ascii=False, indent=2)
            if mode == 'monitor' and name:
                sync_cache.add_group(name, items)
                return self._json({'ok': True, 'message': f'监控组「{name}」已保存；将按缓存检查结果补齐缺失数据'})
            return self._json({'ok': True, 'message': '刷新任务已提交，将按缓存检查结果增量拉取'})

        if path == '/api/webfetch':
            payload = self._read_json()
            items = payload.get('items', [])
            if isinstance(items, str):
                items = sync_cache.parse_items(items)
            name = payload.get('name', '')
            if not items:
                # 刷新全部：用当前缓存中的所有关键词，只补缺失月份
                items = list(sync_cache.load()['meta']['keywords'])
            if name:
                sync_cache.add_group(name, items)
            tasks = webfetch_plan(items)
            req = {
                'tasks': tasks,
                'count': len(tasks),
                'name': name,
                'requested_at': datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S'),
            }
            with open(WEB_REQ, 'w', encoding='utf-8') as f:
                json.dump(req, f, ensure_ascii=False, indent=2)
            return self._json({'ok': True, 'count': len(tasks), 'tasks': tasks,
                               'message': ('已生成 %d 条网页取数链接；在 SIF 网页打开并下载 Excel 后自动入库' % len(tasks)) if tasks else '缓存已全部命中，无需取数'})

        if path == '/api/webimport':
            payload = self._read_json()
            kw = payload.get('keyword', '')
            month = payload.get('month', '')
            fpath = payload.get('path', '')
            if not fpath:
                return self._json({'ok': False, 'error': '缺少 Excel 路径'}, 400)
            kw, rows, images = web_import.parse_xlsx(fpath)
            month = month or (payload.get('date', '') or '')[:7]
            if not month:
                # 从下载登记里找对应月份
                for it in web_import.load_manifest():
                    if it.get('keyword') == kw and not it.get('imported'):
                        month = it.get('month', '')
                        break
            if not kw or not month:
                return self._json({'ok': False, 'error': '无法确定关键词或月份，请重新下载并指定'}, 400)
            res = web_import.apply_rows(kw, month, rows, images, topn=20)
            self._remove_finished_tasks(kw, month)
            return self._json({'ok': True, **res})

        if path == '/api/scanimport':
            imported = web_import.scan_and_import()
            # 清除已完成的取数任务
            if imported and os.path.exists(WEB_REQ):
                try:
                    done = {(x['keyword'], x['month']) for x in imported}
                    with open(WEB_REQ, encoding='utf-8') as f:
                        w = json.load(f)
                    w['tasks'] = [t for t in w.get('tasks', [])
                                  if (t['keyword'], t['month']) not in done]
                    w['count'] = len(w['tasks'])
                    if w['tasks']:
                        with open(WEB_REQ, 'w', encoding='utf-8') as f:
                            json.dump(w, f, ensure_ascii=False, indent=2)
                    else:
                        os.remove(WEB_REQ)
                except Exception:
                    pass
            return self._json({'ok': True, 'imported': imported})

        if path == '/api/importfile':
            payload = self._read_json()
            name = payload.get('name', '')
            keyword = payload.get('keyword', '')
            month = payload.get('month', '')
            # 若指定词+月，按该词最新下载文件导入（网页文件名不含月份）
            if keyword and month:
                res = web_import.import_latest_for(keyword, month)
                if not res:
                    return self._json({'ok': False, 'error': '下载目录中未找到「%s」的 Excel' % keyword})
                self._remove_finished_tasks(keyword, month)
                return self._json({'ok': True, **res})
            if not name:
                return self._json({'ok': False, 'error': '缺少文件名'}, 400)
            res = web_import.import_by_name(name)
            if not res:
                return self._json({'ok': False, 'error': '未找到该文件的下载登记或无法解析'})
            return self._json({'ok': True, **res})

        if path == '/api/importlatest':
            payload = self._read_json()
            keyword = payload.get('keyword', '')
            month = payload.get('month', '')
            if not keyword or not month:
                return self._json({'ok': False, 'error': '缺少关键词或月份'}, 400)
            res = web_import.import_latest_for(keyword, month)
            if not res:
                return self._json({'ok': False, 'error': '下载目录中未找到「%s」的 Excel，请先在 SIF 网页下载' % keyword})
            self._remove_finished_tasks(keyword, month)
            return self._json({'ok': True, **res})

        if path == '/api/webfetch/clear':
            if os.path.exists(WEB_REQ):
                os.remove(WEB_REQ)
            return self._json({'ok': True})

        if path == '/api/autofetch':
            global _af_lock
            payload = self._read_json()
            items = payload.get('items', [])
            if isinstance(items, str):
                items = sync_cache.parse_items(items)
            if not items:
                items = list(sync_cache.load()['meta']['keywords'])
            pairs = af_missing_pairs(items)
            if not pairs:
                af_write_status('done', 0, 0, '', ['缓存已全部命中，无需取数'])
                return self._json({'ok': True, 'count': 0, 'message': '缓存已全部命中，无需取数'})
            # 若已有任务在跑：把新缺口词写入待补队列，当前批次完成后自动接续，不再丢弃
            st = af_read_status()
            if st.get('status') == 'running':
                queued = af_queue_add(pairs)
                return self._json({'ok': True, 'count': len(pairs), 'already_running': True,
                                   'queued': queued,
                                   'message': '自动取数进行中，新词已排队（%d 项），完成后自动接续' % queued})
            with _af_lock:
                st = af_read_status()
                if st.get('status') != 'running':
                    t = threading.Thread(target=af_run_worker, args=(pairs,), daemon=True)
                    t.start()
            return self._json({'ok': True, 'count': len(pairs), 'message': '已启动自动取数', 'pairs': pairs})

        return self._json({'ok': False, 'error': 'not found'}, 404)


if __name__ == '__main__':
    print(f'SIF dashboard running at http://0.0.0.0:{PORT} (LAN accessible)')
    srv = ThreadingHTTPServer(('0.0.0.0', PORT), Handler)
    srv.serve_forever()

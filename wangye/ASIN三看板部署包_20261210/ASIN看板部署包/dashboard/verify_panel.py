from playwright.sync_api import sync_playwright

CHROME = r"D:\Program Files\Chrome\chrome.exe"
URL = "http://127.0.0.1:8788/"

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, executable_path=CHROME)
    pg = b.new_page(viewport={"width": 1440, "height": 1000})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    pg.goto(URL, wait_until="networkidle")
    pg.wait_for_timeout(1000)

    print("title:", pg.title())
    print("product panel:", pg.locator("#productPanel").count())
    print("select options:", pg.locator("#selProduct option").count())
    print("default chips:", pg.locator("#productChips .chip").all_text_contents())
    print("chart canvas:", pg.locator("#productChart").count())
    print("table rows:", pg.locator("#productTable tbody tr").count())
    print("stats:", pg.locator("#productStats").inner_text()[:160].replace("\n", " | "))
    pg.locator("#productPanel").screenshot(path=r"D:\aiWork\2026-11-26-10-29-16\product_panel_default.png")

    # 选择产品并加入对比
    pg.select_option("#selProduct", "B0DNTQ2YNT")
    pg.wait_for_timeout(300)
    pg.click("#btnAddProduct")
    pg.wait_for_timeout(300)
    pg.select_option("#selProduct", "B0CHNL1JYB")
    pg.click("#btnAddProduct")
    pg.wait_for_timeout(500)
    print("--- after adding products ---")
    print("chips:", pg.locator("#productChips .chip").all_text_contents())
    print("table rows:", pg.locator("#productTable tbody tr").count())
    print("head:", pg.locator("#productTableHead").inner_text())
    print("row sample:", pg.locator("#productTable tbody tr").first.inner_text()[:200])
    pg.locator("#productPanel").screenshot(path=r"D:\aiWork\2026-11-26-10-29-16\product_panel_multi.png")

    # 移除一个产品
    pg.locator("#productChips .x").first.click()
    pg.wait_for_timeout(300)
    print("--- after remove ---")
    print("chips:", pg.locator("#productChips .chip").all_text_contents())

    print("errors:", errs[:6])
    b.close()

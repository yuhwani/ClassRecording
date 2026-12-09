"""Drive the real UI in Edge (headless) with a fake microphone that plays a WAV file.

Walks the whole flow and saves screenshots: create course -> load a deck -> record -> turn pages ->
pause/resume -> hide the transcript panel -> pop-out window -> stop -> session page (tabs, hidden lines,
templates) -> collapsed sidebar.

Usage: python ui_check.py <16 kHz wav> <deck .pdf/.pptx> <screenshot dir> [base_url]
Needs: pip install playwright (uses the installed Microsoft Edge, no browser download).
"""
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

WAV, DECK, OUT = sys.argv[1], sys.argv[2], Path(sys.argv[3])
BASE = sys.argv[4] if len(sys.argv) > 4 else "http://localhost:8282"
OUT.mkdir(parents=True, exist_ok=True)


def shot(page, name):
    page.screenshot(path=str(OUT / f"{name}.png"))
    print("screenshot", name, flush=True)


with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True, args=[
        "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-audio-capture={WAV}%noloop", "--autoplay-policy=no-user-gesture-required"])
    ctx = browser.new_context(viewport={"width": 1440, "height": 900}, permissions=["microphone"])
    page = ctx.new_page()
    page.on("console", lambda m: m.type == "error" and print("console error:", m.text, flush=True))
    page.on("pageerror", lambda e: print("page error:", e, flush=True))

    page.goto(BASE)
    page.get_by_placeholder("과목 이름").fill("UI 점검")
    page.get_by_role("button", name="추가").click()
    page.locator('input[type="file"]').set_input_files(DECK)
    shot(page, "01_start")
    page.get_by_role("button", name="● 실시간 녹음 시작").click()
    page.wait_for_url("**/live/*", timeout=60000)
    page.wait_for_selector(".pdf-stage canvas", timeout=60000)
    page.wait_for_selector(".seg:not(.partial)", timeout=90000)   # first final caption
    shot(page, "02_live_page1")

    time.sleep(15)
    page.keyboard.press("ArrowRight")                             # -> page 2
    time.sleep(25)
    shot(page, "03_live_page2")
    page.keyboard.press("ArrowLeft")                              # back to page 1
    time.sleep(10)

    page.get_by_role("button", name="⏸ 일시정지").click()
    time.sleep(3)
    shot(page, "04_paused")
    page.get_by_role("button", name="▶ 재개").click()

    page.get_by_role("button", name="자막 패널 닫기 ▸").click()
    time.sleep(1)
    shot(page, "05_transcript_hidden")
    page.get_by_role("button", name="◂ 자막 패널 열기").click()

    with ctx.expect_page() as pop:
        page.get_by_role("button", name="⧉ 새 창으로 열기").click()
    popup = pop.value
    popup.set_viewport_size({"width": 1440, "height": 900})
    popup.wait_for_selector(".pdf-stage canvas", timeout=30000)
    time.sleep(8)
    popup.keyboard.press("ArrowRight")                            # page turn inside the popup
    time.sleep(12)
    shot(popup, "06_popup")
    shot(page, "07_main_while_popup")
    popup.close()
    time.sleep(2)

    time.sleep(20)
    page.once("dialog", lambda d: d.accept())
    page.get_by_role("button", name="■ 녹음 끝").click()
    page.wait_for_url("**/sessions/*", timeout=60000)
    shot(page, "08_session_refining")
    page.wait_for_selector("text=✨ 구체화 시작", timeout=60000)
    for _ in range(120):                                          # wait for the refine pass
        if page.locator(".status-done").count():
            break
        time.sleep(5)
    page.reload()
    page.wait_for_selector(".seg")
    shot(page, "09_session_original")
    if page.locator("text=숨긴 문장 보기").count():
        page.get_by_text("숨긴 문장 보기").click()
        time.sleep(1)
        shot(page, "10_hidden_lines")
    page.get_by_role("button", name="요약 노트").click()
    shot(page, "11_summary_template")
    page.get_by_role("button", name="정리 노트").click()
    shot(page, "12_notes_template")
    page.get_by_title("메뉴 닫기").click()
    time.sleep(1)
    shot(page, "13_sidebar_collapsed")
    print("session url", page.url)
    browser.close()

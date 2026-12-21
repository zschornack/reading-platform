# End-to-end: student flow in headless Chrome against the local stand-in API.
import json, re, sys, time
from playwright.sync_api import sync_playwright, expect

APP = "http://localhost:8080"
CDN = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm"
HERE = __import__("pathlib").Path(__file__).resolve().parent
SHOTS = str(HERE / "shots")
errors = []

# Lets the test move the reader's clock forward instead of really waiting.
CLOCK = """
(() => { const real = performance.now.bind(performance); let off = 0;
  performance.now = () => real() + off; window.__advance = (ms) => { off += ms; }; })();
"""

def setup(ctx):
    ctx.route(CDN, lambda r: r.fulfill(path=str(HERE / "supabase-esm.js"), content_type="text/javascript"))
    ctx.route("**/js/config.js", lambda r: r.fulfill(content_type="text/javascript",
        body='export const SUPABASE_URL="http://localhost:54321"; export const SUPABASE_ANON_KEY="anon";'))
    ctx.route(re.compile(r"https://fonts\.(googleapis|gstatic)\.com/.*"), lambda r: r.abort())
    ctx.add_init_script(CLOCK)

def watch(page, tag):
    page.on("console", lambda m: m.type == "error" and "ERR_FAILED" not in m.text and errors.append(f"[{tag}] console: {m.text}"))
    page.on("pageerror", lambda e: errors.append(f"[{tag}] pageerror: {e}"))
    def resp(r):
        if r.url.startswith("http://localhost:54321") and r.status >= 400:
            errors.append(f"[{tag}] HTTP {r.status} {r.request.method} {r.url.split('?')[0]}")
    page.on("response", resp)

def read_seconds(page, secs):
    page.evaluate(f"window.__advance({int(secs*1000)})")

def answer(page, key):
    page.keyboard.press(key); page.keyboard.press("Enter")
    expect(page.locator(".fb-text strong")).to_be_visible()
    page.keyboard.press("Enter")

def next_btn(page):
    page.locator(".next-btn").click()

def psql(q):
    return __import__("subprocess").run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c", q],
                                        capture_output=True, text=True, check=True).stdout.strip()

def current_line(page):
    return page.locator(".sentence").evaluate_all("els => els.findIndex(e => e.classList.contains('current'))")

def read_rest_of_chapter(page, secs=3.0, ways=("button",)):
    """Reads every remaining sentence of the chapter on screen, cycling input methods."""
    expect(page.locator(".sentence.current")).to_be_visible()
    total = page.locator(".sentence").count()
    k = 0
    for i in range(current_line(page), total):
        read_seconds(page, secs)
        way = ways[k % len(ways)]; k += 1
        if way == "button": next_btn(page)
        elif way == "key": page.keyboard.press("ArrowDown")
        elif way == "wheel":
            page.mouse.move(640, 380); page.mouse.wheel(0, 120); page.wait_for_timeout(420)
        if i < total - 1:
            expect(page.locator(".sentence.current")).to_have_text(page.locator(".sentence").nth(i + 1).inner_text())
    pass_quiz_card(page)

def pass_quiz_card(page):
    """A quiz opens with a short card ("Quiz · 2 questions"); Start goes to the first question."""
    page.wait_for_selector(".quiz-intro, .summary-title", timeout=5000)
    if page.locator(".quiz-intro").count():
        expect(page.locator(".next-btn")).to_contain_text("Start")
        page.keyboard.press("Enter")

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=__import__("os").environ.get("CHROME", "/usr/bin/google-chrome"), args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 860})
    setup(ctx)
    page = ctx.new_page(); watch(page, "student")
    try:
        # --- sign up: invite-only ---
        page.goto(APP + "/index.html")
        expect(page.get_by_role("heading", name="Welcome back")).to_be_visible()
        page.get_by_role("link", name="Create your account").click()
        page.get_by_role("button", name="Create account").click()
        expect(page.locator(".form-error")).to_have_text("Enter a valid email address.")
        page.fill("input[name=full_name]", "Ana Souza")
        page.fill("input[name=email]", "ana@test.com")
        page.fill("input[name=password]", "short")
        page.get_by_role("button", name="Create account").click()
        expect(page.locator(".form-error")).to_contain_text("at least 8")
        page.fill("input[name=password]", "password123")
        page.get_by_role("button", name="Create account").click()
        expect(page.locator(".form-error")).to_contain_text("hasn't been authorized")
        errors[:] = [e for e in errors if "500" not in e]                       # refused on purpose
        psql("insert into public.student_invites (email) values ('ana@test.com')")
        page.get_by_role("button", name="Create account").click()

        # --- home: name + streak only ---
        expect(page.locator(".student-name")).to_have_text("Ana")
        expect(page.locator(".streak")).to_have_text("0")
        assert page.locator("text=WPM").count() == 0, "no stats on home"
        expect(page.locator(".book-card")).to_have_count(1)
        expect(page.locator(".book-card .book-age")).to_have_text("Ages 6–8")
        page.screenshot(path=f"{SHOTS}/01_home.png")
        page.get_by_role("link", name="Library").click()
        assert page.locator("button.filter", has_text="All ages").count() == 0, "no age filter"
        # filter button opens search + status; the flag switches the library language
        assert page.locator(".filter-pop").count() == 0
        page.get_by_role("button", name="Filter").click()
        expect(page.locator(".filter-pop .search")).to_be_focused()
        page.keyboard.type("zzz")
        expect(page.locator(".empty-filter")).to_have_text("No books found.")
        page.fill(".filter-pop .search", "")
        page.keyboard.press("Escape")
        expect(page.locator(".filter-pop")).to_have_count(0)
        assert page.evaluate("document.documentElement.dataset.lang") == "en"
        expect(page.locator(".lang-btn .flag")).to_have_attribute("title", "English")
        page.locator(".lang-btn").click()
        expect(page.locator(".lang-btn .flag")).to_have_attribute("title", "Português")
        assert page.evaluate("document.documentElement.dataset.lang") == "pt"
        expect(page.locator(".book-card")).to_have_count(0)                 # Snow White is in English
        expect(page.locator(".state-view").get_by_role("button", name="English")).to_be_visible()
        bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
        page.screenshot(path=f"{SHOTS}/01b_library_pt.png")
        page.reload()
        expect(page.locator(".lang-btn .flag")).to_have_attribute("title", "Português")   # remembered
        page.locator(".lang-btn").click()
        expect(page.locator(".book-card")).to_have_count(1)
        assert page.evaluate("getComputedStyle(document.body).backgroundColor") != bg, "colours change with the language"
        page.locator(".book-card").first.click()
        expect(page.locator(".book-modal")).to_be_visible()
        page.screenshot(path=f"{SHOTS}/02_overlay.png")
        page.get_by_role("button", name="Read", exact=True).click()

        # --- chapter 1: intro, then the text line by line with blur ---
        expect(page.locator(".intro-title")).to_have_text("The Beautiful Queen")
        assert page.locator("text=WPM").count() == 0, "no visible speed or clock while reading"
        next_btn(page)
        expect(page.locator(".sentence.current")).to_contain_text("Once upon a time")
        blur = page.locator(".sentence.upcoming").first.evaluate("e => getComputedStyle(e).filter")
        assert "blur" in blur, blur
        page.screenshot(path=f"{SHOTS}/03_reading.png")
        read_seconds(page, 4); next_btn(page)
        read_seconds(page, 4); page.keyboard.press("ArrowDown")
        expect(page.locator(".sentence.read")).to_have_count(2)
        read_seconds(page, 300)                               # mouse wheel up: back one sentence (not timed again)
        page.mouse.move(640, 380); page.mouse.wheel(0, -120); page.wait_for_timeout(420)
        expect(page.locator(".sentence.read")).to_have_count(1)
        page.mouse.wheel(0, 120); page.wait_for_timeout(420)
        expect(page.locator(".sentence.read")).to_have_count(2)
        read_rest_of_chapter(page, 3, ways=("button", "key", "wheel"))
        expect(page.locator(".quiz-q")).to_have_text("What did the queen name her daughter?")
        answer(page, "2")
        expect(page.locator(".quiz-q")).to_have_text("What did the new queen have on her wall?")
        page.keyboard.press("1"); page.keyboard.press("Enter")
        expect(page.locator(".fb-text strong")).to_have_text("Not quite")
        expect(page.locator(".fb-text span")).to_have_text("Answer: A magic mirror")
        page.keyboard.press("Enter")
        expect(page.locator(".summary-title")).to_have_text("Chapter 1 complete")
        expect(page.locator(".summary-stat")).to_contain_text("words per minute")
        page.screenshot(path=f"{SHOTS}/04_chapter_done.png")
        assert psql("select count(*) from page_reads") == "1"

        # --- chapter 2: refresh in the middle resumes on the same sentence ---
        next_btn(page)
        expect(page.locator(".intro-title")).to_have_text("Into the Forest")
        next_btn(page)
        for _ in range(3):
            read_seconds(page, 3); next_btn(page)
        before = page.locator(".sentence.current").inner_text()
        page.reload()
        expect(page.locator(".sentence.current")).to_have_text(before)
        assert current_line(page) == 3, current_line(page)
        read_rest_of_chapter(page, 3)
        answer(page, "2"); answer(page, "3")
        expect(page.locator(".summary-title")).to_have_text("Chapter 2 complete")
        ch2 = psql("select measured_words || '/' || words from page_reads order by id desc limit 1")
        mw, w = map(int, ch2.split("/"))
        assert mw == w, f"refresh kept the sentences already read ({ch2})"

        # --- chapter 3: an accidental double tap and a long break are left out ---
        next_btn(page); next_btn(page)
        page.evaluate("window.__advance(120)"); next_btn(page)          # too fast
        read_seconds(page, 3600); next_btn(page)                         # walked away
        read_rest_of_chapter(page, 3)
        answer(page, "3"); answer(page, "1")
        expect(page.locator(".summary-title")).to_have_text("Chapter 3 complete")
        r = psql("select measured_words || '/' || words || '/' || is_valid || '/' || active_ms from page_reads order by id desc limit 1")
        mw, w, valid, active = r.split("/")
        assert int(mw) < int(w) and valid == "true" and int(active) < 600000, r

        # --- chapter 4 and the end ---
        next_btn(page); next_btn(page)
        read_rest_of_chapter(page, 3, ways=("key",))
        answer(page, "2")
        expect(page.locator(".summary-title")).to_have_text("Chapter 4 complete")
        next_btn(page)
        expect(page.locator(".summary-title")).to_have_text("You finished Snow White")
        expect(page.locator(".summary-tiles")).to_contain_text("6/7")
        expect(page.get_by_role("button", name="Read again")).to_be_visible(timeout=10000)
        page.screenshot(path=f"{SHOTS}/05_book_end.png")
        assert psql("select count(*) || '/' || count(distinct page_id) from page_reads") == "4/4", "one record per chapter"
        assert psql("select status from book_progress") == "completed"
        next_btn(page)                                                   # Library
        expect(page.locator(".status-read")).to_have_count(1)

        # --- stats ---
        page.get_by_role("link", name="Stats").click()
        expect(page.locator(".tiles .tile").first).to_be_visible()
        tiles = page.locator(".tiles .tile").all_inner_texts()
        print("TILES:", [t.replace("\n", " | ") for t in tiles])
        words = psql("select sum(word_count) from pages")
        assert words in tiles[1].replace(",", ""), (words, tiles[1])
        assert "6 of 7" in tiles[3], tiles[3]
        # streak: chapters read today with most of their questions right -> the flame is on
        page.get_by_role("link", name="Home").click()
        expect(page.locator(".streak")).to_have_text("1")
        expect(page.locator(".streak")).to_have_class(re.compile(r"\bon\b"))
        page.get_by_role("link", name="Stats").click()
        expect(page.locator(".tiles .tile").first).to_be_visible()
        page.screenshot(path=f"{SHOTS}/06_stats.png", full_page=True)
        page.get_by_role("button", name="Review", exact=True).first.click()
        expect(page.locator(".review-list li")).to_have_count(7)
        page.keyboard.press("Escape")

        # --- quiz retake ---
        page.get_by_role("link", name="Library").click()
        page.locator(".book-card").first.click()
        page.get_by_role("link", name="Quiz").click()
        expect(page.locator("#q-count")).to_have_text("1 / 7")
        for i in range(7):
            page.keyboard.press("1"); page.keyboard.press("Enter")
            expect(page.locator(".fb-text strong")).to_be_visible()
            page.keyboard.press("Enter")
        expect(page.locator(".summary-title")).to_contain_text("of 7 correct")
        page.get_by_role("button", name="Back to library").click()

        # --- profile ---
        page.locator(".account-btn").click()
        page.get_by_role("menuitem", name="Profile").click()
        page.fill("input[name=full_name]", "Ana Paula Souza")
        page.select_option("select[name=timezone]", "America/Sao_Paulo")
        page.get_by_role("button", name="Save", exact=True).click()
        expect(page.locator(".toast")).to_contain_text("saved")
        assert page.locator(".menu-item:has-text('Admin')").count() == 0

        # --- students can't use the admin dashboard ---
        page.goto(APP + "/admin.html")
        expect(page.get_by_role("heading", name="No access")).to_be_visible()

        # --- mobile: swipe up / down moves one sentence ---
        m = browser.new_context(viewport={"width": 390, "height": 800}, is_mobile=True, has_touch=True)
        setup(m)
        mp = m.new_page(); watch(mp, "mobile")
        mp.goto(APP + "/index.html#/login")
        mp.fill("input[name=email]", "ana@test.com"); mp.fill("input[name=password]", "password123")
        mp.get_by_role("button", name="Sign in").click()
        expect(mp.locator(".student-name")).to_be_visible()
        mp.screenshot(path=f"{SHOTS}/07_mobile_home.png")
        mp.locator(".book-card").first.click()
        mp.get_by_role("button", name="Read again", exact=True).click()
        expect(mp.locator(".intro-title")).to_be_visible()
        mp.locator(".next-btn").click()
        swipe = """(dy) => { const el = document.querySelector('.reader-stage');
          const t = (y) => new Touch({ identifier: 1, target: el, clientX: 200, clientY: y });
          el.dispatchEvent(new TouchEvent('touchstart', { touches: [t(400)], changedTouches: [t(400)], bubbles: true }));
          el.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(400 - dy)], bubbles: true })); }"""
        mp.evaluate(swipe, 120)
        expect(mp.locator(".sentence.read")).to_have_count(1)
        mp.evaluate(swipe, 120)
        expect(mp.locator(".sentence.read")).to_have_count(2)
        mp.evaluate(swipe, -120)
        expect(mp.locator(".sentence.read")).to_have_count(1)
        assert mp.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no horizontal scroll"
        mp.wait_for_timeout(600); mp.screenshot(path=f"{SHOTS}/08_mobile_reader.png")
        for route in ["stats", "library"]:
            mp.goto(APP + f"/index.html#/{route}"); mp.wait_for_timeout(600)
            assert mp.evaluate("document.documentElement.scrollWidth <= innerWidth"), f"overflow on {route}"
        print("OK student flow")
    except Exception:
        page.screenshot(path=f"{SHOTS}/FAIL.png")
        print("FAIL URL", page.url); print("BODY", page.inner_text("body")[:500]); print("ERRS", errors)
        raise
    browser.close()

print("ERRORS:" if errors else "NO ERRORS", *errors, sep="\n  ")

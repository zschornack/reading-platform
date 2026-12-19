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

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=__import__("os").environ.get("CHROME", "/usr/bin/google-chrome"), args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 860})
    setup(ctx)
    page = ctx.new_page(); watch(page, "student")
    try:

        # --- sign up ---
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
        expect(page.locator(".form-error")).to_contain_text("hasn't been authorized")   # invite-only
        errors[:] = [e for e in errors if "500" not in e]                                  # refused on purpose
        __import__("subprocess").run(["sudo", "-u", "postgres", "psql", "-q", "-d", "rp_e2e", "-c",
            "insert into public.student_invites (email) values ('ana@test.com')"], check=True)
        page.get_by_role("button", name="Create account").click()
        expect(page.locator(".student-name")).to_have_text("Ana")
        expect(page.locator(".book-card")).to_have_count(1)
        page.screenshot(path=f"{SHOTS}/01_home.png")

        # --- open book, start reading ---
        page.locator(".book-card").first.click()
        expect(page.locator(".book-modal")).to_be_visible()
        page.screenshot(path=f"{SHOTS}/02_overlay.png")
        page.get_by_role("button", name="READ", exact=True).click()
        expect(page.locator(".intro-title")).to_have_text("The Beautiful Queen")
        assert page.locator("text=WPM").count() == 0, "no live speed/stopwatch in the reader"
        next_btn(page)                                   # Start
        expect(page.locator(".page-text")).to_contain_text("Once upon a time")
        expect(page.locator("#rt-page")).to_have_text("1 / 7")
        page.screenshot(path=f"{SHOTS}/03_page.png")
        read_seconds(page, 40)                           # ~110 WPM for 73 words
        next_btn(page)                                   # Next page -> quick check
        expect(page.locator(".quiz-q")).to_have_text("What did the queen name her daughter?")
        expect(page.locator(".next-btn")).to_be_disabled()
        page.keyboard.press("2")
        page.locator(".next-btn").click()                # Check
        expect(page.locator(".fb-text strong")).to_have_text("Correct!")
        page.screenshot(path=f"{SHOTS}/04_quiz_correct.png")
        next_btn(page)                                   # Continue -> page 2
        expect(page.locator("#rt-page")).to_have_text("2 / 7")

        # Back to page 1 then forward again: page 1 must not be timed twice
        page.locator(".back-btn").click()
        expect(page.locator("#rt-page")).to_have_text("1 / 7")
        read_seconds(page, 300)                          # long re-read: ignored
        next_btn(page)                                   # page 1 again -> question (already answered)
        expect(page.locator(".fb-text strong")).to_have_text("Correct!")
        next_btn(page)
        expect(page.locator("#rt-page")).to_have_text("2 / 7")

        # page 2 in Focus mode (one sentence at a time)
        page.locator("[data-r=pause]").first.click()
        expect(page.locator(".pause")).to_be_visible()
        page.get_by_role("button", name="Display", exact=True).click()
        page.get_by_role("button", name="One sentence").click()
        page.screenshot(path=f"{SHOTS}/05_display_menu.png")
        page.get_by_role("button", name="Back", exact=True).click()
        page.get_by_role("button", name="Continue").first.click()
        expect(page.locator(".sentence.current")).to_have_text("Sadly, the kind queen died.")
        page.screenshot(path=f"{SHOTS}/06_focus.png")
        n = page.locator(".sentence").count()
        for i in range(n):
            read_seconds(page, 3)
            next_btn(page)
        expect(page.locator(".quiz-q")).to_have_text("What did the new queen have on her wall?")
        page.keyboard.press("1"); page.keyboard.press("Enter")   # wrong on purpose
        expect(page.locator(".fb-text strong")).to_have_text("Not quite")
        expect(page.locator(".fb-text span")).to_have_text("Answer: A magic mirror")
        page.keyboard.press("Enter")
        expect(page.locator(".summary-title")).to_have_text("Chapter 1 complete!")
        page.screenshot(path=f"{SHOTS}/07_chapter_summary.png")

        # switch back to page mode
        page.keyboard.press("Escape")
        page.get_by_role("button", name="Display", exact=True).click()
        page.get_by_role("button", name="Whole page").click()
        page.keyboard.press("Escape"); page.keyboard.press("Escape")
        next_btn(page)                                   # -> chapter 2 intro
        expect(page.locator(".intro-title")).to_have_text("Into the Forest")
        next_btn(page)
        read_seconds(page, 45); next_btn(page)           # page 3
        answer(page, "2")

        # --- refresh in the middle of the book: resumes at page 4, nothing duplicated ---
        page.reload()
        expect(page.locator("#rt-page")).to_have_text("4 / 7")
        expect(page.locator(".page-text")).to_contain_text("Snow White ran through the dark forest")

        # an accidental double tap (too fast) and a walk-away page
        page.evaluate("window.__advance(150)"); next_btn(page)             # page 4: way too fast
        answer(page, "3")
        expect(page.locator(".summary-title")).to_have_text("Chapter 2 complete!")
        next_btn(page); next_btn(page)
        read_seconds(page, 3600); next_btn(page)                            # page 5: walked away 1 h
        answer(page, "3")
        read_seconds(page, 40); next_btn(page)                              # page 6
        answer(page, "1")
        expect(page.locator(".summary-title")).to_have_text("Chapter 3 complete!")
        next_btn(page); next_btn(page)
        read_seconds(page, 50); next_btn(page)                              # page 7
        answer(page, "2")
        expect(page.locator(".summary-title")).to_have_text("Chapter 4 complete!")
        next_btn(page)
        expect(page.locator(".summary-title")).to_have_text("You finished Snow White!")
        expect(page.locator(".save-state")).to_have_text("Saved to your stats ✓", timeout=10000)
        page.screenshot(path=f"{SHOTS}/08_book_end.png")
        expect(page.get_by_role("button", name="Read again")).to_be_visible()
        next_btn(page)                                   # Back to library
        expect(page.locator(".status-read")).to_have_count(1)

        # --- stats ---
        page.get_by_role("link", name="Stats").click()
        expect(page.locator(".tile").first).to_be_visible()
        tiles = page.locator(".tiles .tile").all_inner_texts()
        print("TILES:", [t.replace("\n", " | ") for t in tiles])
        assert "500" in tiles[1], tiles[1]
        assert "1" in tiles[5]
        assert "6 of 7" in tiles[3], tiles[3]
        page.screenshot(path=f"{SHOTS}/09_stats.png", full_page=True)
        page.get_by_role("button", name="Review", exact=True).first.click()
        expect(page.locator(".review-list li")).to_have_count(7)
        page.keyboard.press("Escape")

        # --- quiz retake ---
        page.get_by_role("link", name="Library").click()
        page.locator(".book-card").first.click()
        page.get_by_role("link", name="Take the quiz again").click()
        expect(page.locator("#q-count")).to_have_text("1 / 7")
        for i in range(7):
            page.keyboard.press("1"); page.keyboard.press("Enter")
            expect(page.locator(".fb-text strong")).to_be_visible()
            page.keyboard.press("Enter")
        expect(page.locator(".summary-title")).to_contain_text("of 7 correct")
        page.screenshot(path=f"{SHOTS}/10_retake_done.png")
        page.get_by_role("button", name="Back to library").click()

        # --- profile ---
        page.locator(".account-btn").click()
        page.get_by_role("menuitem", name="Profile").click()
        page.fill("input[name=full_name]", "Ana Paula Souza")
        page.select_option("select[name=timezone]", "America/Sao_Paulo")
        page.get_by_role("button", name="Save changes").click()
        expect(page.locator(".account-name")).to_have_text("Ana")
        assert page.locator(".menu-item:has-text('Admin')").count() == 0

        # --- students can't use the admin dashboard ---
        page.goto(APP + "/admin.html")
        expect(page.get_by_role("heading", name="No access")).to_be_visible()

        # --- mobile layout ---
        m = browser.new_context(viewport={"width": 390, "height": 800}, is_mobile=True, has_touch=True)
        setup(m)
        mp = m.new_page(); watch(mp, "mobile")
        mp.goto(APP + "/index.html#/login")
        mp.fill("input[name=email]", "ana@test.com"); mp.fill("input[name=password]", "password123")
        mp.get_by_role("button", name="Sign in").click()
        expect(mp.locator(".student-name")).to_be_visible()
        mp.screenshot(path=f"{SHOTS}/11_mobile_home.png")
        mp.goto(APP + "/index.html#/stats")
        expect(mp.locator(".tiles")).to_be_visible()
        mp.screenshot(path=f"{SHOTS}/12_mobile_stats.png", full_page=True)
    except Exception as ex:
        page.screenshot(path=f"{SHOTS}/FAIL.png")
        print("FAIL URL", page.url); print("BODY", page.inner_text("body")[:500]); print("ERRS", errors)
        raise
    browser.close()

print("ERRORS:" if errors else "NO ERRORS", *errors, sep="\n  ")

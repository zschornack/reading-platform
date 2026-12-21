# End-to-end regressions from the pre-launch QA pass (run after e2e_admin.py on the same database).
import re, json, subprocess, urllib.request
from playwright.sync_api import sync_playwright, expect
exec(open(__import__("pathlib").Path(__file__).resolve().parent / "e2e_student.py").read().split("with sync_playwright()")[0])

def psql(q):
    return subprocess.run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c", q],
                          check=True, capture_output=True, text=True).stdout.strip()

psql("insert into public.student_invites (email) values ('kim@test.com') on conflict do nothing")
req = urllib.request.Request("http://localhost:54321/auth/v1/signup", method="POST",
    data=json.dumps({"email": "kim@test.com", "password": "kimpass123", "data": {"full_name": "Kim"}}).encode(),
    headers={"content-type": "application/json"})
urllib.request.urlopen(req).read()

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=__import__("os").environ.get("CHROME", "/usr/bin/google-chrome"), args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 860})
    setup(ctx)
    page = ctx.new_page(); watch(page, "regress")
    try:
        page.goto(APP + "/index.html#/login")
        page.fill("input[name=email]", "kim@test.com"); page.fill("input[name=password]", "kimpass123")
        page.get_by_role("button", name="Sign in").click()
        expect(page.locator(".student-name")).to_have_text("Kim")

        # --- keyboard: the book card opens a dialog that takes focus; Escape gives it back ---
        page.locator(".book-card", has_text="Snow White").focus()
        page.keyboard.press("Enter")
        expect(page.locator(".book-modal")).to_be_visible()
        assert page.evaluate("document.activeElement.dataset.action") == "read-book", "focus moves into the book dialog"
        page.keyboard.press("Escape")
        expect(page.locator(".book-modal")).to_have_count(0)
        assert page.evaluate("document.activeElement.classList.contains('book-card')"), "focus returns to the card"
        page.get_by_role("link", name="Library").click()
        page.get_by_role("button", name="Filter").click()
        page.locator(".filter", has_text="Reading").focus(); page.keyboard.press("Enter")
        assert page.evaluate("document.activeElement.textContent.trim()") == "Reading", "filter keeps focus"
        page.locator(".filter", has_text="All").click()

        # --- reader: Enter on a focused button does what that button says ---
        page.locator(".book-card", has_text="Snow White").click()
        page.get_by_role("button", name="Read", exact=True).click()
        expect(page.locator(".intro-title")).to_be_visible()
        page.keyboard.press("Enter")                                 # nothing focused: Enter = Next
        expect(page.locator(".sentence.current")).to_be_visible()
        n = page.locator(".sentence").count()
        for _ in range(n):
            read_seconds(page, 3); page.keyboard.press("Enter")
        pass_quiz_card(page)                                        # the quiz opens with a card
        expect(page.locator(".quiz-q")).to_be_visible()             # questions after the chapter
        page.keyboard.press("2")
        assert page.locator(".option").nth(1).get_attribute("aria-checked") == "true", "aria-checked follows the selection"
        assert page.locator(".option").nth(0).get_attribute("aria-checked") == "false"
        page.keyboard.press("Enter")
        expect(page.locator(".fb-text strong")).to_have_text("Correct!")
        page.keyboard.press("Enter")
        expect(page.locator(".quiz-q")).to_be_visible()
        page.keyboard.press("2"); page.keyboard.press("Enter")
        expect(page.locator(".fb-text strong")).to_be_visible()
        page.keyboard.press("Enter")
        expect(page.locator(".summary-title")).to_have_text("Chapter 1 complete")
        assert psql("select count(*) from page_reads r join profiles p on p.id = r.student_id where p.email = 'kim@test.com'") == "1"
        # the chapter just read shows up right away, even when leaving with the browser's Back
        page.go_back()
        expect(page.locator(".book-card", has_text="Snow White")).to_contain_text("Ages")
        page.get_by_role("link", name="Stats").click()
        expect(page.locator(".tile").nth(1)).not_to_contain_text(re.compile(r"\b0\b"))
        page.get_by_role("link", name="Library").click()
        page.locator(".book-card", has_text="Snow White").click()
        page.get_by_role("button", name="Continue", exact=True).click()
        expect(page.locator(".intro-title")).to_be_visible()
        page.keyboard.press("Enter")
        expect(page.locator(".sentence.current")).to_be_visible()
        # a trackpad flick (one gesture with ~1 s of inertia) moves exactly one sentence
        page.mouse.move(640, 380)
        read_seconds(page, 3)
        for i in range(60):
            page.mouse.wheel(0, 40 if i < 10 else 8); page.wait_for_timeout(16)
        page.wait_for_timeout(300)
        expect(page.locator(".sentence.read")).to_have_count(1)
        # holding ↓ down (auto-repeat) also moves one sentence
        read_seconds(page, 3)
        page.keyboard.down("ArrowDown")
        for _ in range(10): page.keyboard.down("ArrowDown")
        page.keyboard.up("ArrowDown")
        expect(page.locator(".sentence.read")).to_have_count(2)
        page.keyboard.press("ArrowUp")
        expect(page.locator(".sentence.read")).to_have_count(1)
        page.locator(".back-btn").focus()
        page.keyboard.press("Enter")                                 # focused Back: goes back, not forward
        expect(page.locator(".sentence.read")).to_have_count(0)

        # --- pause menu takes focus and gives it back ---
        page.keyboard.press("Escape")
        expect(page.locator(".pause")).to_be_visible()
        assert page.evaluate("document.activeElement.dataset.r") == "resume", "focus on Continue"
        for _ in range(8): page.keyboard.press("Tab")
        assert page.evaluate("!!document.activeElement.closest('.pause')"), "Tab stays inside the pause menu"
        page.keyboard.press("Escape")
        expect(page.locator(".pause")).to_have_count(0)
        assert page.evaluate("document.activeElement.dataset.r") == "primary", "focus back on the reader's Next button"
        page.keyboard.press("Enter")                                 # Enter still means Next
        expect(page.locator(".sentence.read")).to_have_count(1)
        page.get_by_role("button", name="Menu").first.click()
        page.get_by_role("button", name="Library").click()

        # --- a cover image that fails to load falls back to the title ---
        psql("update books set cover_path = 'missing/nope.jpg' where title = 'Snow White'")
        page.goto(APP + "/index.html#/library"); page.reload()
        card = page.locator(".book-card", has_text="Snow White")
        expect(card.locator(".cover img")).to_have_count(0)
        expect(card.locator(".cover-title")).to_be_visible()
        psql("update books set cover_path = null where title = 'Snow White'")

        # --- long titles don't break the reader header ---
        psql("update books set title = 'The Extraordinary and Unbelievably Long Adventures of Snow White in the Forest' where title = 'Snow White'")
        page.set_viewport_size({"width": 375, "height": 740})
        page.goto(APP + "/index.html#/library"); page.reload()
        page.locator(".book-card").filter(has_text="Extraordinary").click()
        page.get_by_role("button", name="Continue", exact=True).click()
        expect(page.locator(".sentence.current")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "no horizontal scroll"
        box = page.locator(".rt-text strong").bounding_box()
        assert box["height"] < 40, f"title on one line ({box})"
        psql("update books set title = 'Snow White' where title like 'The Extraordinary%'")
        page.set_viewport_size({"width": 1280, "height": 860})
        page.goto(APP + "/index.html#/home")
        print("OK student regressions")

        # --- admin: tables are reachable from the keyboard; theme toggle keeps unsaved edits ---
        page.locator(".account-btn").click(); page.get_by_role("menuitem", name="Log out").click()
        expect(page.get_by_role("heading", name="Welcome back")).to_be_visible()
        page.goto(APP + "/admin.html")
        page.fill("input[name=email]", "owner@test.com"); page.fill("input[name=password]", "ownerpass1")
        page.get_by_role("button", name="Sign in").click()
        page.goto(APP + "/admin.html#/books")
        link = page.locator("a.row-title", has_text="Snow White")
        link.focus(); page.keyboard.press("Enter")
        expect(page.locator("form[data-form=book]")).to_be_visible()
        page.fill("input[name=author]", "Unsaved author")
        page.locator("[data-a=theme]").click()
        expect(page.locator("input[name=author]")).to_have_value("Unsaved author")
        page.locator("[data-a=theme]").click()
        # the cover upload control can be reached with Tab
        page.locator("input[name=cover_color]").focus()
        for _ in range(4):
            page.keyboard.press("Tab")
            if page.evaluate("document.activeElement.dataset.input") == "cover": break
        assert page.evaluate("document.activeElement.dataset.input") == "cover", "cover upload focusable"
        page.get_by_role("button", name="Save", exact=True).click()
        expect(page.locator(".toast")).to_contain_text("Saved")
        print("OK admin regressions")

        # --- the layout doesn't move when a page gains or loses its scrollbar ---
        # (a long Portuguese library vs a short English one; a dialog that locks scrolling)
        psql("""do $$ declare b uuid; c uuid; begin for i in 1..12 loop
              insert into books (title, language) values ('Livro ' || i, 'pt') returning id into b;
              insert into chapters (book_id, title) values (b, 'Um') returning id into c;
              insert into pages (chapter_id, content) values (c, 'Era uma vez.');
              update books set status = 'published' where id = b; end loop; end $$""")
        sb = p.chromium.launch(executable_path=__import__("os").environ.get("CHROME", "/usr/bin/google-chrome"),
                               args=["--no-sandbox"], ignore_default_args=["--hide-scrollbars"])  # real scrollbars
        sctx = sb.new_context(viewport={"width": 1366, "height": 1000}); setup(sctx)
        sp = sctx.new_page(); watch(sp, "scrollbar")
        sp.goto(APP + "/index.html#/login")
        sp.fill("input[name=email]", "kim@test.com"); sp.fill("input[name=password]", "kimpass123")
        sp.get_by_role("button", name="Sign in").click()
        expect(sp.locator(".student-name")).to_be_visible()
        sp.goto(APP + "/index.html#/library"); expect(sp.locator(".lib-head")).to_be_visible()
        geom = "() => ({ scrolls: document.documentElement.scrollHeight > innerHeight, brand: document.querySelector('.topbar .brand').getBoundingClientRect().left, h1: document.querySelector('main h1').getBoundingClientRect().left, nav: document.querySelector('.topbar .nav').getBoundingClientRect().right })"
        if sp.locator("[data-action=toggle-lang] .flag").get_attribute("title") != "English":
            sp.locator("[data-action=toggle-lang]").click()
        en = sp.evaluate(geom)
        sp.locator("[data-action=toggle-lang]").click(); sp.wait_for_timeout(200)
        pt = sp.evaluate(geom)
        assert pt["scrolls"] and not en["scrolls"], ("need one page with and one without a scrollbar", en, pt)
        assert (en["brand"], en["h1"], en["nav"]) == (pt["brand"], pt["h1"], pt["nav"]), ("layout moved", en, pt)
        sp.locator(".book-card").first.click(); expect(sp.locator(".book-modal")).to_be_visible()
        assert sp.evaluate(geom)["nav"] == pt["nav"], "opening a book doesn't move the header"
        sb.close()
        print("OK layout stays put with and without a scrollbar")
    except Exception:
        page.screenshot(path=f"{SHOTS}/FAIL_regress.png")
        print("FAIL URL", page.url); print("BODY", page.inner_text("body")[:600]); print("ERRS", errors)
        raise
    browser.close()
print("ERRORS:" if errors else "NO ERRORS", *errors, sep="\n  ")

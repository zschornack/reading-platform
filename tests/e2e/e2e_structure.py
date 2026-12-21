# End-to-end: import a book from pasted text, quizzes after pages, the reader's
# page rule and quiz card, and the Structure tab on a phone.
# Run after e2e_admin.py on the same database (uses the owner account).
import subprocess
from playwright.sync_api import sync_playwright, expect
exec(open(__import__("pathlib").Path(__file__).resolve().parent / "e2e_student.py").read().split("with sync_playwright()")[0])

BOOK = """Capítulo 1: The Garden
Página 1
Lily has a small garden.
She waters it every morning.
Quiz: What does Lily have?
* A small garden ✔ (marked)
* A big dog
Página 2
One day, a red flower opens.
Fim do capítulo
Quiz: What colour is the flower?
* Blue
* Red ✔
Capítulo 2 - The Bee
Página 1
A bee visits the flower.
Página 2
Lily smiles.
Fim do livro
Novo quiz: Final check
Quiz: Who visits the flower?
* A bee ✔
* A bird
Quiz: Is this incomplete?
* Only one answer
"""

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=__import__("os").environ.get("CHROME", "/usr/bin/google-chrome"), args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    setup(ctx)
    page = ctx.new_page(); watch(page, "structure")
    try:
        page.goto(APP + "/admin.html")
        page.fill("input[name=email]", "owner@test.com"); page.fill("input[name=password]", "ownerpass1")
        page.get_by_role("button", name="Sign in").click()
        expect(page.get_by_role("heading", name="Dashboard")).to_be_visible()

        # --- import a whole book from the Books page ---
        page.goto(APP + "/admin.html#/books")
        page.get_by_role("button", name="Import book").click()
        page.fill(".modal input[name=title]", "Lily's Garden")
        page.fill("textarea[name=text]", BOOK)
        expect(page.locator(".import-counts")).to_have_text("2 chapters · 4 pages · 3 quizzes · 4 questions")
        expect(page.locator(".import-msgs")).to_contain_text("needs at least two answers")
        page.screenshot(path=f"{SHOTS}/30_import.png")
        page.locator(".modal").get_by_role("button", name="Import", exact=True).click()
        expect(page.get_by_role("heading", name="Lily's Garden")).to_be_visible()
        expect(page.locator(".st-chapter")).to_have_count(2)
        expect(page.locator(".st-page")).to_have_count(4)
        expect(page.locator(".st-quiz")).to_have_count(3)
        expect(page.locator(".st-chapter").nth(1)).to_contain_text("The Bee")
        expect(page.locator(".st-quiz.is-hidden")).to_have_count(1)            # the incomplete one stays hidden
        expect(page.locator(".st-quiz.is-hidden")).to_contain_text("Incomplete")
        page.screenshot(path=f"{SHOTS}/31_imported.png", full_page=True)

        # fix the hidden quiz: drop the incomplete question, then make it visible
        page.locator(".st-quiz.is-hidden .st-main").click()
        expect(page.locator(".st-q")).to_have_count(2)
        page.locator(".st-q").nth(1).get_by_role("button", name="Delete question").click()
        page.get_by_role("button", name="Delete", exact=True).click()
        expect(page.locator(".st-save")).to_have_text("Saved")
        page.locator(".st-switch").click()
        expect(page.locator(".st-quiz.is-hidden")).to_have_count(0)
        page.get_by_role("button", name="Publish").click()
        expect(page.locator(".editor-meta")).to_contain_text("Published")
        book_id = page.url.split("/books/")[1].split("/")[0]

        # --- the reader: a quiz right after page 1, a thin rule between pages ---
        page.goto(APP + f"/index.html#/preview/{book_id}")
        expect(page.locator(".intro-title")).to_have_text("The Garden")
        page.locator(".next-btn").click()
        expect(page.locator(".sentence.current")).to_have_text("Lily has a small garden.")
        page.locator(".next-btn").click()
        page.locator(".next-btn").click()
        expect(page.locator(".quiz-intro")).to_contain_text("Quiz · 1 question")
        expect(page.locator(".next-btn")).to_contain_text("Start")
        page.screenshot(path=f"{SHOTS}/32_quiz_card.png")
        page.locator(".next-btn").click()
        expect(page.locator(".quiz-q")).to_have_text("What does Lily have?")
        page.keyboard.press("1"); page.keyboard.press("Enter")
        expect(page.locator(".fb-text strong")).to_have_text("Correct!")
        page.keyboard.press("Enter")
        expect(page.locator(".sentence.current")).to_have_text("One day, a red flower opens.")
        expect(page.locator(".sentence.page-break")).to_have_count(1)
        assert page.locator(".sentence").nth(2).get_attribute("class").find("page-break") >= 0, "rule before page 2"
        page.screenshot(path=f"{SHOTS}/33_page_rule.png")
        page.locator(".next-btn").click()
        expect(page.locator(".quiz-intro")).to_be_visible()                  # end of chapter quiz
        page.locator(".next-btn").click()
        expect(page.locator(".quiz-q")).to_have_text("What colour is the flower?")

        # --- the Structure tab on a phone: the editor is a sheet from the bottom ---
        mctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        setup(mctx)
        m = mctx.new_page(); watch(m, "structure-mobile")
        m.goto(APP + "/admin.html")
        m.fill("input[name=email]", "owner@test.com"); m.fill("input[name=password]", "ownerpass1")
        m.get_by_role("button", name="Sign in").click()
        expect(m.get_by_role("heading", name="Dashboard")).to_be_visible()
        m.goto(APP + f"/admin.html#/books/{book_id}/structure")
        expect(m.locator(".st-chapter")).to_have_count(2)
        expect(m.locator(".st-panel")).to_be_hidden()
        m.screenshot(path=f"{SHOTS}/34_mobile_structure.png", full_page=True)
        m.locator(".st-page").nth(1).locator(".st-main").tap()
        expect(m.locator(".st-panel")).to_be_visible()
        expect(m.locator("[data-input=st-page-text]")).to_have_value("One day, a red flower opens.")
        m.wait_for_timeout(500)
        m.screenshot(path=f"{SHOTS}/35a_mobile_sheet_open.png")
        m.locator("#st-panel").get_by_role("button", name="Move up").tap()
        expect(m.locator(".st-page").nth(0)).to_contain_text("One day, a red flower opens.")
        m.screenshot(path=f"{SHOTS}/35_mobile_sheet.png")
        m.get_by_role("button", name="Close").tap()
        expect(m.locator(".st-panel")).to_be_hidden()
        assert m.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), "no sideways scroll on a phone"
        print("OK structure flow")
    except Exception:
        page.screenshot(path=f"{SHOTS}/FAIL_structure.png", full_page=True)
        raise
    finally:
        browser.close()
    if errors:
        print("ERRORS:"); [print(" ", e) for e in errors]; raise SystemExit(1)
    print("NO ERRORS")

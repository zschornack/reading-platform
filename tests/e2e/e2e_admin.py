# End-to-end: admin dashboard (run after e2e_student.py on the same database).
import json, re, subprocess, urllib.request
from playwright.sync_api import sync_playwright, expect
exec(open(__import__("pathlib").Path(__file__).resolve().parent / "e2e_student.py").read().split("with sync_playwright()")[0])

# authorize, create and promote the owner account (the documented one-time SQL steps)
subprocess.run(["sudo", "-u", "postgres", "psql", "-q", "-d", "rp_e2e", "-c",
                "insert into public.student_invites (email) values ('owner@test.com') on conflict do nothing"], check=True)
req = urllib.request.Request("http://localhost:54321/auth/v1/signup", method="POST",
    data=json.dumps({"email": "owner@test.com", "password": "ownerpass1", "data": {"full_name": "Owner"}}).encode(),
    headers={"content-type": "application/json"})
urllib.request.urlopen(req).read()
subprocess.run(["sudo", "-u", "postgres", "psql", "-q", "-d", "rp_e2e", "-c",
                "update public.profiles set role = 'admin' where email = 'owner@test.com'"], check=True)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=__import__("os").environ.get("CHROME", "/usr/bin/google-chrome"), args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    setup(ctx)
    page = ctx.new_page(); watch(page, "admin")
    page.on("dialog", lambda d: d.accept())
    try:
        page.goto(APP + "/admin.html")
        page.fill("input[name=email]", "owner@test.com"); page.fill("input[name=password]", "ownerpass1")
        page.get_by_role("button", name="Sign in").click()
        expect(page.get_by_role("heading", name="Dashboard")).to_be_visible()
        expect(page.locator(".tile").first).to_contain_text("1")          # 1 student (Ana)
        for t in ["Only these emails", "Students read one page", "Questions placed"]:
            assert page.locator(f"text={t}").count() == 0
        page.screenshot(path=f"{SHOTS}/20_admin_dashboard.png", full_page=True)

        # --- create a book: everything on the first screen, only the title required ---
        page.get_by_role("link", name="New book").first.click()
        expect(page.locator("input[data-input=cover]")).to_have_count(1)          # cover already here
        # language switch on top: starts in the teacher's language, colours follow it
        expect(page.locator(".lang-switch")).to_have_attribute("data-value", "en")
        assert page.evaluate("document.documentElement.dataset.lang") == "en"
        page.locator("[data-lang-pick=pt]").click()
        expect(page.locator(".lang-switch")).to_have_attribute("data-value", "pt")
        expect(page.locator("[data-lang-pick=pt]")).to_have_attribute("aria-checked", "true")
        assert page.evaluate("document.documentElement.dataset.lang") == "pt"
        page.screenshot(path=f"{SHOTS}/21b_admin_new_book_pt.png", full_page=True)
        page.locator("[data-lang-pick=en]").click()
        assert page.evaluate("document.documentElement.dataset.lang") == "en"
        page.get_by_role("button", name="Create book").click()
        expect(page.locator(".form-error")).to_have_text("Title is required.")
        page.fill("input[name=title]", "The Lighthouse Cat")
        page.fill("input[name=author]", "Test Author")
        page.fill("textarea[name=description]", "Every night, a small orange cat climbs the lighthouse stairs.")
        page.fill("input[name=age_min]", "8"); page.fill("input[name=age_max]", "6")
        page.set_input_files("input[data-input=cover]", str(HERE / "cover.png"))
        expect(page.locator(".cover-preview img")).to_be_visible()
        page.get_by_role("button", name="Create book").click()
        expect(page.locator(".form-error")).to_contain_text("can't be higher")
        page.fill("input[name=age_min]", "6"); page.fill("input[name=age_max]", "8")
        page.screenshot(path=f"{SHOTS}/21_admin_new_book.png", full_page=True)
        page.get_by_role("button", name="Create book").click()
        expect(page.get_by_role("heading", name="The Lighthouse Cat")).to_be_visible()
        expect(page.locator(".tab.on")).to_contain_text("Chapters & quizzes")
        expect(page.locator(".editor-title .cover img")).to_be_visible()            # cover uploaded with the form
        book_url = page.url
        assert page.locator(".help").count() == 0, "no explanatory text"

        # publishing an empty book is refused by the database
        page.get_by_role("button", name="Publish").click()
        expect(page.locator(".toast")).to_contain_text("Add at least one page")
        errors[:] = [e for e in errors if "PATCH" not in e and "400 (Bad Request)" not in e]   # refused on purpose

        # --- chapters & quizzes: one list, edited in the side panel ---
        def saved():
            expect(page.locator(".st-save")).to_have_text("Saved")
        def psql(q):
            return subprocess.run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c", q], capture_output=True, text=True).stdout.strip()
        def wait_psql(q, want, secs=6):
            """Autosave runs a moment after typing stops: poll the database."""
            got = None
            for _ in range(secs * 5):
                got = psql(q)
                if got == want: return
                page.wait_for_timeout(200)
            raise AssertionError(f"{q!r}: wanted {want!r}, got {got!r}")
        expect(page.locator(".st-empty")).to_contain_text("No chapters yet")
        texts = [("The Stairs", "Every night, Milo the cat climbs the stairs.\nThere are one hundred stairs. At the top, he checks the big lamp."),
                 ("The Storm", "One night, a storm comes. The light goes out!"),
                 ("", "Milo finds a candle. The ships are safe.")]
        for n, (title, text) in enumerate(texts):
            page.get_by_role("button", name="Chapter", exact=True).click()
            page.fill("[data-input=st-new-title]", title)
            page.fill("#st-panel [data-input=st-new-text]", text)
            expect(page.locator("#st-panel .st-count")).to_contain_text("words")
            page.get_by_role("button", name="Create chapter").click()
            expect(page.locator(".st-chapter")).to_have_count(n + 1)
            expect(page.locator("#st-panel h3")).to_have_text(f"Chapter {n + 1}")
        expect(page.locator(".st-chapter")).to_have_count(3)
        expect(page.locator(".st-chapter").nth(2)).to_contain_text("Chapter 3")
        # edit a page: saves by itself
        page.locator(".st-page").nth(1).locator(".st-main").click()
        expect(page.locator("[data-input=st-page-text]")).to_have_value("One night, a storm comes. The light goes out!")
        page.fill("[data-input=st-page-text]", "One night, a big storm comes. The light goes out!")
        saved()
        expect(page.locator(".st-page").nth(1)).to_contain_text("big storm")
        # split page 1 of chapter 1 where the cursor is
        page.locator(".st-page").nth(0).locator(".st-main").click()
        page.evaluate("""() => { const t = document.querySelector('[data-input=st-page-text]'); const i = t.value.indexOf('There are'); t.focus(); t.setSelectionRange(i, i); }""")
        page.get_by_role("button", name="Split at cursor").click()
        expect(page.locator(".st-page")).to_have_count(4)
        wait_psql("select count(*) from pages p join books b on b.id = p.book_id where b.title = 'The Lighthouse Cat'", "4")
        expect(page.locator(".st-page").nth(1)).to_contain_text("There are one hundred stairs")
        page.screenshot(path=f"{SHOTS}/22_admin_structure.png", full_page=True)

        # a quiz right after page 1: the "+ Quiz" line under it
        page.locator(".st-insert").nth(0).get_by_role("button", name="Quiz").click()
        expect(page.locator("#st-panel h3")).to_have_text("Quiz")
        expect(page.locator(".st-q-num")).to_have_text("Question 1")
        expect(page.locator("#st-panel .st-panel-head p")).to_have_text("After page 1 · Chapter 1")
        card = page.locator(".st-q").nth(0)
        card.locator("[data-input=st-q-prompt]").fill("What is the cat's name?")
        card.locator("[data-input=st-q-opt]").nth(0).fill("Max")
        card.locator("[data-input=st-q-opt]").nth(1).fill("Milo")
        card.get_by_role("button", name="Answer", exact=True).click()
        card.locator("[data-input=st-q-opt]").nth(2).fill("Pip")
        saved()
        # turning it visible needs a correct answer
        page.locator(".st-switch").click()
        expect(page.locator("[data-input=st-quiz-visible]")).not_to_be_checked()
        expect(page.locator(".st-warn")).to_contain_text("correct answer")
        errors[:] = []
        card.locator("[data-input=st-q-correct]").nth(1).check()
        saved()
        page.locator(".st-switch").click()
        saved()
        wait_psql("select z.status from quizzes z join books b on b.id = z.book_id where b.title = 'The Lighthouse Cat'", "published")
        # a second question: duplicate, then edit
        card.get_by_role("button", name="Duplicate question").click()
        expect(page.locator(".st-q")).to_have_count(2)
        page.locator(".st-q").nth(1).locator("[data-input=st-q-prompt]").fill("Where does Milo go every night?")
        saved()
        wait_psql("select count(*) from quiz_questions q join books b on b.id = q.book_id where b.title = 'The Lighthouse Cat'", "2")
        page.screenshot(path=f"{SHOTS}/23_admin_quiz.png", full_page=True)
        page.locator(".st-q").nth(1).get_by_role("button", name="Delete question").click()
        page.get_by_role("button", name="Delete", exact=True).click()
        saved()
        wait_psql("select count(*) from quiz_questions q join books b on b.id = q.book_id where b.title = 'The Lighthouse Cat'", "1")

        # a quiz at the end of the book; ↑ moves it to the end of chapter 3, ↓ back
        page.locator(".st-book-end").get_by_role("button", name="Quiz").click()
        expect(page.locator("#st-panel .st-panel-head p")).to_have_text("End of the book")
        expect(page.locator(".st-q-num")).to_have_text("Question 1")
        card = page.locator(".st-q").nth(0)
        card.locator("[data-input=st-q-prompt]").fill("What happens to the light?")
        card.locator("[data-input=st-q-opt]").nth(0).fill("It goes out")
        card.locator("[data-input=st-q-opt]").nth(1).fill("It turns blue")
        card.locator("[data-input=st-q-correct]").nth(0).check()
        page.locator(".st-switch").click()
        saved()
        quiz_row = page.locator(".st-quiz.is-sel")
        expect(page.locator(".st-list > li").last).to_contain_text("What happens to the light?")
        quiz_row.get_by_role("button", name="Move up").click()
        expect(page.locator("#st-panel .st-panel-head p")).to_have_text("End of chapter 3")
        wait_psql("select place from quizzes where title = '' and id in (select quiz_id from quiz_questions where prompt = 'What happens to the light?')", "chapter")
        page.locator(".st-quiz.is-sel .st-main").focus()
        page.keyboard.press("Alt+ArrowDown")
        expect(page.locator("#st-panel .st-panel-head p")).to_have_text("End of the book")
        # drag a page to another chapter: "There are one hundred stairs" to the start of chapter 2
        page.locator(".st-page", has_text="There are one hundred").drag_to(page.locator(".st-chapter").nth(1))
        expect(page.locator(".st-chapter").nth(0)).to_contain_text("1 page ·")
        wait_psql("select c.position from pages p join chapters c on c.id = p.chapter_id where p.content like 'There are one hundred%'", "2")
        # and back with "Chapter" in its panel
        page.locator(".st-page", has_text="There are one hundred").locator(".st-main").click()
        page.select_option("[data-input=st-page-chapter]", label="Chapter 1 · The Stairs")
        expect(page.locator(".st-chapter").nth(0)).to_contain_text("2 pages ·")
        wait_psql("select c.position from pages p join chapters c on c.id = p.chapter_id where p.content like 'There are one hundred%'", "1")
        page.screenshot(path=f"{SHOTS}/23b_admin_structure_moved.png", full_page=True)

        # --- edit details later + publish ---
        page.locator(".tab", has_text="Details").click()
        page.fill("input[name=author]", "Ana Writer")
        page.get_by_role("button", name="Save", exact=True).click()
        expect(page.locator(".toast")).to_contain_text("Saved")
        page.get_by_role("button", name="Publish").click()
        expect(page.locator(".editor-meta")).to_contain_text("Published")

        # --- preview (nothing saved) ---
        book_id = book_url.split("/books/")[1].split("/")[0]
        page.goto(APP + f"/index.html#/preview/{book_id}")
        expect(page.locator(".preview-banner")).to_be_visible()
        page.locator(".next-btn").click()
        expect(page.locator(".sentence.current")).to_contain_text("Milo")
        page.locator(".next-btn").click()
        expect(page.locator(".quiz-intro")).to_contain_text("Quiz · 1 question")    # quiz right after page 1
        page.locator(".next-btn").click()
        expect(page.locator(".quiz-q")).to_have_text("What is the cat's name?")
        page.keyboard.press("2"); page.keyboard.press("Enter")
        expect(page.locator(".fb-text strong")).to_have_text("Correct!")
        page.screenshot(path=f"{SHOTS}/24_preview.png")
        reads = subprocess.run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c",
            f"select count(*) from page_reads where book_id = '{book_id}'"], capture_output=True, text=True).stdout.strip()
        assert reads == "0", f"preview must not record, got {reads}"

        # --- students ---
        page.goto(APP + "/admin.html#/students")
        expect(page.locator("tbody tr.row-link")).to_have_count(1)
        # authorized emails (invite-only accounts)
        expect(page.locator(".invite-panel tbody tr")).to_have_count(2)               # ana + owner, both used
        expect(page.locator(".invite-panel")).to_contain_text("Account created")
        page.context.grant_permissions(["clipboard-read", "clipboard-write"])
        page.fill("textarea[name=emails]", "Nina@Test.com")
        page.fill(".invite-form input[name=full_name]", "Nina Costa")
        page.locator(".invite-form [data-lang-pick=pt]").click()
        expect(page.locator(".role-toggle")).not_to_have_class(re.compile("on"))     # student by default
        page.get_by_role("button", name="Invite", exact=True).click()
        expect(page.locator(".toast")).to_contain_text("1 invited")
        # the message is ready to send, in the invite's language
        expect(page.get_by_role("heading", name="Send the invitation")).to_be_visible()
        msg = page.locator(".invite-msg")
        expect(msg).to_have_value(re.compile(r"^Olá, Nina!"))
        expect(msg).to_have_value(re.compile(r"Use o email nina@test\.com"))
        expect(msg).to_have_value(re.compile(r"#/signup\?email=nina%40test\.com&name=Nina%20Costa&lang=pt"))
        assert "painel do professor" not in msg.input_value()
        wa = page.locator("[data-share=whatsapp]").get_attribute("href")
        assert wa.startswith("https://wa.me/?text=Ol%C3%A1%2C%20Nina!"), wa
        mail = page.locator("[data-share=email]").get_attribute("href")
        assert mail.startswith("mailto:nina%40test.com?subject=Seu%20convite%20para%20o%20Reading%20Platform&body="), mail
        msg.fill(msg.input_value() + "\nAté logo!")
        assert "At%C3%A9%20logo!" in page.locator("[data-share=whatsapp]").get_attribute("href"), "edits reach the share links"
        page.screenshot(path=f"{SHOTS}/28b_invite_message.png")
        page.get_by_role("button", name="Copy message").click()
        expect(page.locator(".toast").last).to_contain_text("Message copied")
        assert page.evaluate("navigator.clipboard.readText()").endswith("Até logo!")
        page.get_by_role("button", name="Copy only the link").click()
        link = page.evaluate("navigator.clipboard.readText()")
        assert link.endswith("#/signup?email=nina%40test.com&name=Nina%20Costa&lang=pt"), link
        page.keyboard.press("Escape")
        expect(page.locator(".modal")).to_have_count(0)
        expect(page.locator(".invite-panel tbody tr")).to_have_count(3)
        page.fill("textarea[name=emails]", "leo@test.com, nina@test.com\nnot-an-email")
        page.get_by_role("button", name="Invite", exact=True).click()
        expect(page.locator(".toast").last).to_contain_text("1 invited · 1 already on the list · not valid: not-an-email")
        page.keyboard.press("Escape")
        expect(page.locator(".invite-panel tbody tr")).to_have_count(4)
        expect(page.locator("textarea[name=emails]")).to_have_value("not-an-email")   # kept to be fixed
        nina = page.locator(".invite-panel tbody tr", has_text="nina@test.com")
        expect(nina).to_contain_text("Waiting to sign up")
        expect(nina).to_contain_text("Nina Costa")
        page.locator(".invite-panel tbody tr", has_text="leo@test.com").get_by_role("button", name="Remove authorization for leo@test.com").click()
        page.get_by_role("button", name="Remove", exact=True).click()
        expect(page.locator(".invite-panel tbody tr")).to_have_count(3)
        nina.get_by_role("button", name="Send invitation").click()
        expect(page.locator(".invite-msg")).to_have_value(re.compile(r"^Olá, Nina!"))
        page.keyboard.press("Escape")

        # a teacher: the switch turns red and warns before inviting
        page.fill("textarea[name=emails]", "")
        page.fill("textarea[name=emails]", "carla@test.com")
        page.fill(".invite-form input[name=full_name]", "Carla Mendes")
        page.locator(".invite-form [data-lang-pick=en]").click()
        page.get_by_role("switch", name="Teacher access").click()
        expect(page.get_by_role("switch", name="Teacher access")).to_have_attribute("aria-checked", "true")
        expect(page.locator(".role-toggle")).to_have_class(re.compile("on"))
        expect(page.locator(".role-toggle")).to_contain_text("Can edit every book")
        btn = page.get_by_role("button", name="Invite teacher")
        expect(btn).to_have_class(re.compile("btn-danger"))
        page.screenshot(path=f"{SHOTS}/28c_invite_teacher.png")
        btn.click()
        expect(page.locator(".toast").last).to_contain_text("1 teacher invited")
        expect(page.locator(".invite-msg")).to_have_value(re.compile(r"^Hi Carla!\n\nYou now have teacher access"))
        expect(page.locator(".invite-msg")).to_have_value(re.compile(r"admin\.html"))
        expect(page.locator(".invite-to")).to_contain_text("Teacher")
        teacher_link = page.locator(".invite-actions").get_attribute("data-link")
        assert teacher_link.endswith("&name=Carla%20Mendes&as=teacher"), teacher_link
        page.keyboard.press("Escape")
        expect(page.locator(".invite-panel tbody tr", has_text="carla@test.com")).to_contain_text("Teacher")
        expect(page.get_by_role("switch", name="Teacher access")).to_have_attribute("aria-checked", "false")   # back to student
        page.screenshot(path=f"{SHOTS}/28_admin_invites.png", full_page=True)

        # the student opens the link: welcome screen in Portuguese, email fixed, account created
        nctx = browser.new_context(viewport={"width": 1280, "height": 860}); setup(nctx)
        npage = nctx.new_page(); watch(npage, "nina")
        npage.goto(link)
        expect(npage.get_by_role("heading", name="Olá, Nina!")).to_be_visible()
        expect(npage.locator("input[name=email]")).to_have_value("nina@test.com")
        expect(npage.locator("input[name=email]")).to_have_attribute("readonly", "")
        expect(npage.locator("input[name=full_name]")).to_have_value("Nina Costa")
        expect(npage.locator("input[name=password]")).to_be_focused()
        npage.get_by_role("button", name="Criar conta").click()
        expect(npage.locator(".form-error")).to_have_text("A senha precisa ter pelo menos 8 caracteres.")
        npage.screenshot(path=f"{SHOTS}/29_signup_invite_pt.png")
        npage.fill("input[name=password]", "ninapass123")
        npage.get_by_role("button", name="Criar conta").click()
        expect(npage.locator(".student-name")).to_have_text("Nina")
        # authorized in Portuguese, but there are no Portuguese books yet: the library
        # opens on the English books instead of an empty page
        expect(npage.locator(".book-card")).not_to_have_count(0)
        expect(npage.locator(".lang-btn .flag")).to_have_attribute("title", "English")
        npage.locator(".lang-btn").click()                                    # her choice: Portuguese
        expect(npage.locator("html")).to_have_attribute("data-lang", "pt")
        expect(npage.locator(".state-view")).to_contain_text("No books yet")
        npage.locator(".state-view").get_by_role("button", name="English").click()   # shortcut back
        expect(npage.locator(".book-card")).not_to_have_count(0)
        assert npage.evaluate("document.documentElement.dataset.lang") == "en"
        nctx.close()

        # the teacher opens hers: teacher wording, lands on the admin dashboard as an admin
        tctx = browser.new_context(viewport={"width": 1280, "height": 860}); setup(tctx)
        tpage = tctx.new_page(); watch(tpage, "carla")
        tpage.goto(teacher_link)
        expect(tpage.get_by_role("heading", name="Hi, Carla!")).to_be_visible()
        expect(tpage.locator(".auth-card")).to_contain_text("Your teacher access is ready")
        tpage.screenshot(path=f"{SHOTS}/29b_signup_invite_teacher.png")
        tpage.fill("input[name=password]", "carlapass123")
        tpage.get_by_role("button", name="Create account").click()
        expect(tpage.get_by_role("heading", name="Dashboard")).to_be_visible()
        assert subprocess.run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c",
            "select role from profiles where email = 'carla@test.com'"], capture_output=True, text=True).stdout.strip() == "admin"
        tctx.close()
        page.reload()
        expect(page.locator(".invite-panel tbody tr", has_text="nina@test.com")).to_contain_text("Account created")
        expect(page.locator("tbody tr.row-link")).to_have_count(2)
        page.fill("input[data-input=student-search]", "zzz")
        expect(page.locator("tbody").last).to_contain_text("No students match")
        page.fill("input[data-input=student-search]", "ana")
        page.locator("tbody tr.row-link").first.click()
        expect(page.get_by_role("heading", name="Ana Paula Souza")).to_be_visible()
        expect(page.locator(".tiles .tile").first).to_contain_text(re.compile(r"\d{2,3}"))
        page.get_by_role("button", name="Review", exact=True).first.click()
        expect(page.locator(".review-list li").first).to_be_visible()
        page.keyboard.press("Escape")
        # the teacher sets the student's language
        expect(page.locator(".student-lang .lang-switch")).to_have_attribute("data-value", "en")
        page.locator(".student-lang [data-lang-pick=pt]").click()
        expect(page.locator(".toast")).to_contain_text("Saved")
        assert subprocess.run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c",
            "select default_language from profiles where email = 'ana@test.com'"], capture_output=True, text=True).stdout.strip() == "pt"
        page.locator(".student-lang [data-lang-pick=en]").click()
        expect(page.locator(".toast").last).to_contain_text("Saved")
        page.screenshot(path=f"{SHOTS}/25_admin_student.png", full_page=True)

        # --- delete a chapter, then delete a whole book ---
        page.goto(book_url.split("/structure")[0] + "/structure")
        page.locator(".st-chapter").nth(2).locator(".st-main").click()
        page.get_by_role("button", name="Delete chapter").click()
        page.get_by_role("button", name="Delete", exact=True).click()
        expect(page.locator(".st-chapter")).to_have_count(2)
        # teacher's own language: new books start in it
        page.goto(APP + "/admin.html#/dashboard")
        page.locator("[data-a=my-lang]").click()
        expect(page.locator(".toast")).to_contain_text("New books start in Português")
        expect(page.locator("[data-a=my-lang] .flag")).to_have_attribute("title", "Português")
        expect(page.locator("html")).to_have_attribute("data-lang", "pt")
        page.goto(APP + "/admin.html#/books/new")
        expect(page.locator(".lang-switch")).to_have_attribute("data-value", "pt")
        page.fill("input[name=title]", "To be deleted")
        page.get_by_role("button", name="Create book").click()
        expect(page.get_by_role("heading", name="To be deleted")).to_be_visible()
        assert subprocess.run(["sudo", "-u", "postgres", "psql", "-tAq", "-d", "rp_e2e", "-c",
            "select language from books where title = 'To be deleted'"], capture_output=True, text=True).stdout.strip() == "pt"
        page.goto(APP + "/admin.html#/books")
        expect(page.locator("tr", has_text="To be deleted").locator(".flag")).to_have_attribute("title", "Português")
        page.screenshot(path=f"{SHOTS}/26b_admin_books_flags.png", full_page=True)
        page.locator("a.row-title", has_text="To be deleted").click()
        page.locator(".tab", has_text="Details").click()
        page.get_by_role("button", name="Delete book").click()
        page.get_by_role("button", name="Delete", exact=True).click()
        expect(page.get_by_role("heading", name="Books")).to_be_visible()
        expect(page.locator("tbody tr")).to_have_count(2)
        page.screenshot(path=f"{SHOTS}/26_admin_books.png", full_page=True)

        # --- the student sees the new book ---
        sctx = browser.new_context(viewport={"width": 1280, "height": 860}); setup(sctx)
        sp = sctx.new_page(); watch(sp, "student2")
        sp.goto(APP + "/index.html#/login")
        sp.fill("input[name=email]", "ana@test.com"); sp.fill("input[name=password]", "password123")
        sp.get_by_role("button", name="Sign in").click()
        expect(sp.locator(".book-card")).to_have_count(2)
        expect(sp.locator(".book-card img")).to_have_count(1)
        sp.wait_for_function("() => { const i = document.querySelector('.book-card img'); return i && i.complete; }")
        assert sp.evaluate("document.querySelector('.book-card img').naturalWidth") == 90, "cover image loads"
        sp.screenshot(path=f"{SHOTS}/27_student_library.png")
        # direct API abuse from the student's browser is refused by RLS
        res = sp.evaluate("""async () => {
          const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
          const tok = JSON.parse(localStorage.getItem(key)).access_token;
          const h = { apikey: 'anon', Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json', Prefer: 'return=representation' };
          const a = await fetch('http://localhost:54321/rest/v1/quiz_answer_keys?select=*', { headers: h }).then(r => r.json());
          const b = await fetch('http://localhost:54321/rest/v1/books', { method: 'POST', headers: h, body: JSON.stringify({ title: 'hack' }) }).then(r => r.status);
          const c = await fetch('http://localhost:54321/rest/v1/profiles?id=neq.00000000-0000-0000-0000-000000000000', { method: 'PATCH', headers: h, body: JSON.stringify({ role: 'admin' }) }).then(r => r.status);
          const d = await fetch('http://localhost:54321/rest/v1/rpc/admin_list_students', { method: 'POST', headers: h, body: '{}' }).then(r => r.status);
          return { keys: a.length, insertBook: b, promote: c, adminRpc: d };
        }""")
        print("OK abuse blocked", res)
        assert res["keys"] == 0 and res["insertBook"] >= 400 and res["promote"] >= 400 and res["adminRpc"] >= 400, res
        errors[:] = [e for e in errors if not e.startswith("[student2]")]   # the abuse calls above fail on purpose
        print("OK admin flow")
    except Exception:
        page.screenshot(path=f"{SHOTS}/FAIL_admin.png")
        print("FAIL URL", page.url); print("BODY", page.inner_text("body")[:600]); print("ERRS", errors)
        raise
    browser.close()
print("ERRORS:" if errors else "NO ERRORS", *errors, sep="\n  ")

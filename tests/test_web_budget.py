"""Бюджет на штатном маршруте и его связь с журналом портфеля."""
from __future__ import annotations

import io
from datetime import datetime

from openpyxl import Workbook
import pytest
from playwright.sync_api import expect

from tests.test_web_smoke import Session, browser, demo, server  # noqa: F401


def _open(demo):
    demo.goto("?demo=1", "#/budget")
    assert demo.visible_panel() == ["panel-budget"]
    return demo.page


def _show_synthetic_example(page):
    page.get_by_role("button", name="Пример заполнения").click()
    expect(page.locator("dialog.budget-dialog")).to_have_count(0)


def _today(page):
    return page.evaluate("""() => {
        const d = new Date();
        return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(x => String(x).padStart(2, '0')).join('-');
    }""")


def _fill_entry(page, kind, category, amount, note=""):
    page.get_by_role("button", name="Добавить операцию", exact=True).click()
    page.locator("#budget-entry-kind").select_option(kind)
    page.locator("#budget-entry-category").fill(category)
    page.locator("#budget-entry-amount").fill(amount)
    page.locator("#budget-entry-note").fill(note)
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator("dialog.budget-dialog")).to_have_count(0)


def test_journal_transfer_and_sample_keep_correct_balances(demo):
    page = _open(demo)
    page.evaluate("""async () => {
        const { store } = await import('./js/portfolio-store.js');
        store.createPortfolio('Тестовый портфель');
    }""")
    _fill_entry(page, "income", "Зарплата", "1000,25")
    _fill_entry(page, "daily", "Транспорт", "100,25", "Проезд")
    _fill_entry(page, "large", "Квартира", "300")
    _fill_entry(page, "transfer", "Карта", "200")
    table = page.get_by_role("table", name="Операции бюджета")
    expect(table.locator("tbody tr")).to_have_count(4)

    page.get_by_role("button", name="В портфель", exact=True).click()
    page.locator("#budget-deposit-amount").fill("1001")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator("dialog [role=alert]")).to_contain_text("не больше дохода")
    page.locator("#budget-deposit-amount").fill("100")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(table.locator("tbody tr")).to_have_count(5)
    expect(page.get_by_label("Итоги месяца", exact=True)).to_contain_text("500 ₽")
    expect(page.get_by_label("Итоги месяца", exact=True)).to_contain_text("400,25 ₽")

    page.get_by_role("button", name="В портфель ✓").click()
    page.locator("#budget-deposit-amount").fill("150")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(table.locator("tbody tr")).to_have_count(5)
    expect(page.get_by_label("Итоги месяца", exact=True)).to_contain_text("450 ₽")
    stored = page.evaluate("() => JSON.parse(localStorage.getItem('finserv.portfolio.v1')).transactions")
    assert len(stored) == 1 and stored[0]["amount"] == 150 and stored[0]["type"] == "DEPOSIT"
    page.reload()
    expect(page.get_by_label("Итоги месяца", exact=True)).to_contain_text("450 ₽")

    _show_synthetic_example(page)
    expect(page.get_by_text("Учебный пример.", exact=False)).to_be_visible()
    expect(page.locator("#budget-coefficient .budget-quotient")).not_to_have_text("—")
    page.get_by_role("button", name="Закрыть пример").click()
    expect(page.get_by_label("Итоги месяца", exact=True)).to_contain_text("450 ₽")
    assert page.evaluate("() => JSON.parse(localStorage.getItem('finserv.budget.v1')).entries.length") == 4
    demo.check_clean()


@pytest.mark.parametrize("format", ["csv", "xlsx"])
def test_bank_statement_preview_and_retry(demo, format):
    page = _open(demo)
    day = _today(page)
    rows = [
        ["Дата", "Сумма", "Описание", "Валюта", "Категория", "ID операции"],
        [day, 54000, "Оклад", "RUB", "Зарплата", "A"],
        [day, -123.45, "Кофейня", "RUB", "", "B"],
        [day, -123.45, "Кофейня", "RUB", "", "C"],
        [day, -3400, "Между своими счетами", "RUB", "", "D"],
        [day, -50, "Другая валюта", "USD", "", "E"],
    ]
    if format == "xlsx":
        book = Workbook()
        for row in rows:
            book.active.append(row)
        book.active["A2"] = datetime.strptime(day, "%Y-%m-%d")
        buffer = io.BytesIO()
        book.save(buffer)
        content = buffer.getvalue()
    else:
        content = "\n".join(";".join(map(str, row)) for row in rows).encode("windows-1251")
    file = {"name": f"statement.{format}", "mimeType": "application/octet-stream", "buffer": content}

    def preview():
        page.get_by_role("button", name="Выписка из банка").click()
        page.locator("#budget-statement-file").set_input_files(file)
        page.get_by_role("button", name="Предпросмотр").click()

    preview()
    expect(page.get_by_role("table", name="Предпросмотр выписки").locator("tbody tr")).to_have_count(3)
    assert page.evaluate("() => !localStorage.getItem('finserv.budget.v1')")
    page.get_by_role("button", name="Добавить операции (3)").click()
    expect(page.get_by_role("table", name="Операции бюджета").locator("tbody tr")).to_have_count(3)
    preview()
    expect(page.get_by_text("Нет новых рублёвых операций.")).to_be_visible()
    expect(page.get_by_text("Пропущено дублей — 3", exact=False)).to_be_visible()
    page.get_by_role("button", name="Отмена", exact=True).click()
    page.once("dialog", lambda d: d.accept())
    page.get_by_role("button", name="Отменить последнюю загрузку").click()
    expect(page.get_by_text("Последняя загрузка отменена.")).to_be_visible()
    assert page.evaluate("() => JSON.parse(localStorage.getItem('finserv.budget.v1')).entries.length") == 0
    demo.check_clean()


def test_plan_and_imputed_rent_in_coefficient(demo):
    page = _open(demo)
    _fill_entry(page, "income", "Зарплата", "10000")
    _fill_entry(page, "daily", "Продукты", "2500")
    page.get_by_role("button", name="План", exact=True).click()
    page.get_by_role("button", name="Добавить лимит", exact=True).click()
    page.locator("#budget-limit-category").fill("Продукты")
    page.locator("#budget-limit-amount").fill("2200")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.get_by_role("table", name="Лимиты и фактические расходы")).to_contain_text("−300 ₽")
    page.get_by_role("button", name="Настроить пропорции").click()
    page.locator("#budget-share-preset").select_option("60,20,20")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator(".budget-allocation")).to_contain_text("60%")
    page.get_by_role("button", name="Обзор", exact=True).click()
    page.get_by_role("button", name="Отчёт о средствах", exact=True).click()
    page.locator("#budget-snapshot-cash").fill("6300")
    page.locator("#budget-snapshot-otherAssets").fill("30000")
    page.locator("#budget-snapshot-payable").fill("1000")
    page.locator("#budget-snapshot-imputedRent").fill("1000")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator("#budget-coefficient .budget-quotient")).to_contain_text("2,43")
    expect(page.locator("#budget-coefficient")).to_contain_text("Предварительно")
    expect(page.get_by_label("Итоги месяца", exact=True)).to_contain_text("2\xa0500 ₽")
    demo.check_clean()


def test_budget_example_fits_mobile_and_home_link(browser, server):  # noqa: F811
    session = Session(browser, server, live=False, width=375)
    try:
        session.goto("?demo=1", "#/")
        page = session.page
        page.locator("#home-covers a[href='#/budget']").click()
        expect(page.locator("#panel-budget")).to_be_visible()
        _show_synthetic_example(page)
        for view in ["Обзор", "Операции", "План"]:
            page.get_by_role("button", name=view, exact=True).click()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), view
        session.check_clean()
    finally:
        session.close()


def test_recurring_expense_requires_booking(demo):
    page = _open(demo)
    page.get_by_role("button", name="План", exact=True).click()
    page.get_by_role("button", name="Добавить регулярный платёж").click()
    page.locator("#budget-schedule-category").fill("Домашний интернет")
    page.locator("#budget-schedule-amount").fill("740")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    payments = page.get_by_role("table", name="Регулярные платежи месяца")
    expect(payments).to_contain_text("В плане")
    expect(page.locator(".budget-expense")).to_contain_text("0 ₽")
    page.get_by_role("button", name="Записать расход").click()
    expect(page.locator("#budget-entry-amount")).to_have_value("740")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    expect(page.locator(".budget-expense")).to_contain_text("740 ₽")
    page.get_by_role("button", name="План", exact=True).click()
    expect(payments).to_contain_text("Записан")
    expect(page.get_by_role("button", name="Записать расход")).to_have_count(0)
    demo.check_clean()


def test_dashboard_shows_workbook_charts_and_full_monthly_statement(demo):
    page = _open(demo)
    _show_synthetic_example(page)
    expect(page.get_by_role("heading", name="Темп повседневных расходов")).to_be_visible()
    expect(page.locator(".budget-lifetime")).to_contain_text("Всего потрачено")
    expect(page.locator(".budget-lifetime")).to_contain_text("Всего заработано")
    ledger = page.get_by_role("table", name="Итоговая таблица по месяцам")
    assert ledger.locator("thead th").all_inner_texts() == [
        "Месяц", "Повседневные", "В день", "Крупные", "Поступления", "Чистый доход", "Совокупный расход", "ДЗ / КЗ",
        "В портфель", "Сальдо", "На начало", "На конец", "Комментарий",
    ]
    expect(ledger.locator("tbody tr")).to_have_count(18)
    expect(ledger.locator("tbody tr").first).to_contain_text("ДЗ")
    canvas = page.locator("#budget-root canvas")
    expect(canvas).to_have_count(6)
    assert canvas.evaluate_all("(els) => els.map(el => Chart.getChart(el).config.type)") == [
        "bar", "line", "bar", "bar", "doughnut", "doughnut",
    ]
    assert canvas.first.evaluate("(el) => Chart.getChart(el).options.scales.y.stacked")
    assert canvas.nth(1).evaluate("(el) => Chart.getChart(el).data.datasets.every(s => s.fill === 'origin')")
    assert canvas.nth(3).evaluate("(el) => Chart.getChart(el).options.indexAxis") == "y"
    weekday = page.get_by_role("table", name="Распределение доходов по дням недели")
    expect(weekday.locator("tbody tr")).to_have_count(7)
    expect(weekday).to_contain_text("К повседневным расходам")

    page.get_by_role("button", name="12 месяцев", exact=True).click()
    assert canvas.first.evaluate("(el) => Chart.getChart(el).data.labels.length") == 12
    page.get_by_role("button", name="Выбранный месяц", exact=True).click()
    assert canvas.first.evaluate("(el) => Chart.getChart(el).data.labels.length") == 1
    expect(ledger.locator("tbody tr")).to_have_count(18)
    expect(page.locator("#budget-root")).not_to_contain_text("эмансипации")
    expect(page.locator("#budget-root")).not_to_contain_text("унитаз")
    demo.check_clean()


def test_dashboard_month_note_is_saved_with_plan(demo):
    page = _open(demo)
    page.get_by_role("button", name="План", exact=True).click()
    page.get_by_role("button", name="Параметры месяца", exact=True).click()
    page.locator("#budget-month-note").fill("Сверены счета и расходы")
    page.get_by_role("button", name="Сохранить", exact=True).click()
    page.get_by_role("button", name="Обзор", exact=True).click()
    expect(page.get_by_role("table", name="Итоговая таблица по месяцам")).to_contain_text("Сверены счета и расходы")
    demo.check_clean()


def test_workbook_example_is_read_only_and_uses_dashboard_columns(demo):
    page = _open(demo)
    _fill_entry(page, "income", "Личный журнал", "20")
    day = datetime.strptime(_today(page), "%Y-%m-%d")
    book = Workbook()
    book.remove(book.active)
    for name, category, amount in [("Доходы", "Оплата", 42000), ("Повседневные", "Еда", 12000), ("Крупные", "Покупка", 4000)]:
        sheet = book.create_sheet(name)
        sheet.append(["Дата", "Категория", "Сумма"])
        sheet.append([day, category, amount])
    assets = book.create_sheet("Отчёт о состоянии ден. средств")
    assets.append(["Дата", "Наличные", "Счёт"])
    assets.append([day, 15000, -2000, 0, 0, 0, 0, 1000, 700, 900000])
    dashboard = book.create_sheet("Дашборд")
    dashboard["F6"] = 900
    dashboard["B10"] = day
    dashboard["I10"] = -800
    dashboard["M10"] = "Закрытие месяца"
    savings = book.create_sheet("Накопления")
    savings.append(["Дата", "Категория", "Сумма"])
    savings.append([day, "Накопления", 640000])
    buffer = io.BytesIO()
    book.save(buffer)

    page.get_by_role("button", name="Пример из Excel", exact=True).click()
    page.locator("#budget-example-file").set_input_files({
        "name": "example.xlsx", "mimeType": "application/octet-stream", "buffer": buffer.getvalue(),
    })
    page.get_by_role("button", name="Открыть мои данные").click()
    expect(page.get_by_text("Пример на ваших данных из Excel.", exact=False)).to_be_visible()
    expect(page.locator(".budget-lifetime")).to_contain_text("42\xa0000 ₽")
    expect(page.locator(".budget-lifetime")).to_contain_text("13\xa0300 ₽")
    expect(page.locator(".budget-lifetime")).not_to_contain_text("640\xa0000 ₽")
    expect(page.locator("#budget-root canvas")).to_have_count(6)
    ledger = page.get_by_role("table", name="Итоговая таблица по месяцам")
    expect(ledger).to_contain_text("Закрытие месяца")
    expect(ledger).to_contain_text("−800 ₽")
    assert page.evaluate("() => JSON.parse(localStorage.getItem('finserv.budget.v1')).entries.length") == 1
    page.get_by_role("button", name="Закрыть пример").click()
    expect(page.get_by_role("table", name="Операции бюджета")).to_contain_text("Личный журнал")

    page.reload()
    page.get_by_role("button", name="Пример заполнения").click()
    expect(page.locator("dialog.budget-dialog")).to_have_count(0)
    expect(page.get_by_text("Копия сохранена в этом браузере.", exact=False)).to_be_visible()
    expect(page.locator(".budget-lifetime")).to_contain_text("42 000 ₽")
    expect(page.get_by_role("table", name="Итоговая таблица по месяцам")).to_contain_text("−800 ₽")
    page.get_by_role("button", name="Закрыть пример").click()

    page.get_by_role("button", name="Пример из Excel", exact=True).click()
    page.once("dialog", lambda d: d.accept())
    page.get_by_role("button", name="Удалить сохранённый пример").click()
    _show_synthetic_example(page)
    expect(page.get_by_text("Учебный пример.", exact=False)).to_be_visible()
    assert page.evaluate("() => JSON.parse(localStorage.getItem('finserv.budget.v1')).entries.length") == 1
    demo.check_clean()

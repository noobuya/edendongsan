"""가게부(장부) — 매출(완료 견적)·인건비(현장 지원 완료)처럼 이미 다른 저장소에
있는 사실과, 사장님이 직접 입력하는 기타 수입/지출(ledger_store.py)을 날짜순으로
한 화면에 합쳐 보여준다. finance.py가 "이번 달 매출 합"처럼 집계만 돌려주는
것과 달리, 여기는 건별로 늘어선 전표를 돌려준다 — 전통적인 장부처럼 한 줄 한
줄을 사장님이 눈으로 확인할 수 있게 하는 게 목적이다.

월 귀속 기준은 finance.py와 맞춘다: 인건비는 FieldJob.job_date, 수동 입력은
사장님이 직접 고른 날짜. 매출은 계약금/잔금을 구분해 기록한 건이면 각각 실제
입금일(deposit_paid_at/balance_paid_at), 구분하지 않은 건은 완료일(서명일, 없으면
생성일) — _quote_transactions 참고."""
from fastapi import APIRouter, Depends, Header, HTTPException

from app import ledger_store as store
from app.database import SessionLocal
from app.models import ApplicationStatus, FieldJob, JobApplication, User
from app.owner_auth import is_owner
from app.quotes_store import delete_quote as _delete_quote_file
from app.quotes_store import list_quotes
from app.routers.finance import _add_months, _parse_month
from app.schemas import LedgerEntry, LedgerEntryRequest, LedgerSummaryResponse, LedgerTransaction


def _require_owner(x_admin_token: str | None = Header(default=None)) -> None:
    if not is_owner(x_admin_token):
        raise HTTPException(status_code=401, detail="사장님 기기에서만 쓸 수 있어요.")


router = APIRouter(prefix="/api/ledger", tags=["ledger"], dependencies=[Depends(_require_owner)])


def _quote_date(quote: dict) -> str:
    """영수증 날짜 칸에 쓸 "YYYY-MM-DD" — 서명일 우선, 없으면 생성일."""
    raw = (quote.get("signature") or {}).get("signed_at") or quote.get("created_at") or ""
    return raw[:10]


def _quote_transactions(month: str) -> list[LedgerTransaction]:
    """완료된 견적의 매출 — 계약금/잔금을 사장님이 구분해 기록했으면(payment_status가
    deposit_paid·balance_paid) 실제 돈이 들어온 날짜 기준으로 "계약금"·"잔금" 두 건으로
    나눠 찍는다(계약금 받은 달과 시공 완료 달이 다르면 가게부 수입이 실제 입금과
    어긋나던 문제의 수정). 아직 계약금/잔금을 구분하지 않은 건(payment_status 기본값
    "대기", 또는 옛날 견적처럼 계약금 정보가 없는 건)은 기존처럼 완료일에 전체 금액을
    한 번에 찍는다 — 하위 호환."""
    rows = []
    for quote in list_quotes():
        if quote.get("status") != "done" or quote.get("kind") == "blog_only":
            continue
        estimate = quote.get("estimate") or {}
        total = estimate.get("total_cost", 0)
        payment_status = quote.get("payment_status") or "pending"
        deposit_amount = (estimate.get("deposit") or {}).get("amount", 0)
        counterparty = quote.get("customer_name") or "고객명 미입력"
        job_id = quote["job_id"]

        if payment_status == "pending" or not deposit_amount:
            date = _quote_date(quote)
            if date[:7] != month:
                continue
            rows.append(
                LedgerTransaction(
                    id=f"quote:{job_id}",
                    date=date,
                    type="income",
                    category="매출",
                    counterparty=counterparty,
                    amount=total,
                    memo="시공 견적",
                    source="quote",
                    job_id=job_id,
                )
            )
            continue

        fallback_date = _quote_date(quote)
        deposit_date = (quote.get("deposit_paid_at") or fallback_date)[:10]
        if deposit_date[:7] == month:
            rows.append(
                LedgerTransaction(
                    id=f"quote:{job_id}:deposit",
                    date=deposit_date,
                    type="income",
                    category="계약금",
                    counterparty=counterparty,
                    amount=deposit_amount,
                    memo="시공 견적(계약금)",
                    source="quote",
                    job_id=job_id,
                )
            )

        if payment_status == "balance_paid":
            balance_amount = total - deposit_amount
            balance_date = (quote.get("balance_paid_at") or fallback_date)[:10]
            if balance_amount > 0 and balance_date[:7] == month:
                rows.append(
                    LedgerTransaction(
                        id=f"quote:{job_id}:balance",
                        date=balance_date,
                        type="income",
                        category="잔금",
                        counterparty=counterparty,
                        amount=balance_amount,
                        memo="시공 견적(잔금)",
                        source="quote",
                        job_id=job_id,
                    )
                )
    return rows


def _labor_transactions(month: str) -> list[LedgerTransaction]:
    month_start = _parse_month(month)
    month_end = _add_months(month_start, 1)

    db = SessionLocal()
    try:
        rows = (
            db.query(FieldJob.job_date, FieldJob.pay, FieldJob.location, User.name)
            .join(JobApplication, JobApplication.job_id == FieldJob.id)
            .join(User, User.id == JobApplication.student_id)
            .filter(
                JobApplication.status == ApplicationStatus.COMPLETED,
                FieldJob.job_date >= month_start,
                FieldJob.job_date < month_end,
            )
            .all()
        )
    finally:
        db.close()

    return [
        LedgerTransaction(
            id=f"labor:{job_date.isoformat()}:{name}:{pay}",
            date=job_date.date().isoformat(),
            type="expense",
            category="인건비",
            counterparty=name,
            amount=pay,
            memo=location,
            source="labor",
        )
        for job_date, pay, location, name in rows
    ]


def _manual_transactions(month: str) -> list[LedgerTransaction]:
    return [
        LedgerTransaction(
            id=f"manual:{e['id']}",
            date=e["date"],
            type=e["type"],
            category=e["category"],
            counterparty=e["counterparty"],
            amount=e["amount"],
            memo=e["memo"],
            source="manual",
        )
        for e in store.list_entries(month)
    ]


@router.get("/summary", response_model=LedgerSummaryResponse)
async def get_summary(month: str):
    _parse_month(month)  # 형식이 잘못되면 422로 거절(finance.py와 같은 검증)

    transactions = [*_quote_transactions(month), *_labor_transactions(month), *_manual_transactions(month)]
    transactions.sort(key=lambda t: t.date, reverse=True)

    income_total = sum(t.amount for t in transactions if t.type == "income")
    expense_total = sum(t.amount for t in transactions if t.type == "expense")

    return LedgerSummaryResponse(
        month=month,
        income_total=income_total,
        expense_total=expense_total,
        net=income_total - expense_total,
        transactions=transactions,
    )


@router.get("/entries", response_model=list[LedgerEntry])
async def list_manual_entries(month: str | None = None):
    return store.list_entries(month)


@router.post("/entries", response_model=LedgerEntry)
async def create_manual_entry(payload: LedgerEntryRequest):
    return store.create_entry(
        payload.date, payload.type, payload.category.strip(), payload.counterparty.strip(), payload.amount,
        payload.memo.strip(),
    )


@router.patch("/entries/{entry_id}", response_model=LedgerEntry)
async def update_manual_entry(entry_id: str, payload: LedgerEntryRequest):
    updated = store.update_entry(
        entry_id, payload.date, payload.type, payload.category.strip(), payload.counterparty.strip(),
        payload.amount, payload.memo.strip(),
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="장부 항목을 찾을 수 없습니다.")
    return updated


@router.delete("/entries/{entry_id}")
async def delete_manual_entry(entry_id: str):
    if not store.delete_entry(entry_id):
        raise HTTPException(status_code=404, detail="장부 항목을 찾을 수 없습니다.")
    return {"ok": True}


@router.delete("/entries")
async def delete_manual_entries_bulk(from_date: str | None = None, to_date: str | None = None, include_quotes: bool = False):
    """지난 기록을 한 번에 정리한다(둘 다 안 주면 수동 항목 전체 삭제). 수동
    입력 항목만 지우는 게 기본이고, include_quotes=true면 "매출"(완료 견적)도
    같은 기간 기준으로 함께 지운다 — 테스트로 만든 견적까지 한 번에 정리할
    때 쓴다. 인건비는 아직 삭제 대상이 없어(완료 처리된 현장 실습 기록 없음)
    다루지 않는다."""
    deleted = store.delete_entries(from_date, to_date)
    deleted_quotes = 0
    if include_quotes:
        for quote in list_quotes():
            if quote.get("status") != "done" or quote.get("kind") == "blog_only":
                continue
            date = _quote_date(quote)
            if from_date and date < from_date:
                continue
            if to_date and date > to_date:
                continue
            if _delete_quote_file(quote["job_id"]):
                deleted_quotes += 1
    return {"deleted": deleted, "deleted_quotes": deleted_quotes}


@router.delete("/quotes/{job_id}")
async def delete_quote_transaction(job_id: str):
    """가게부의 "매출" 거래 한 건을 지운다 — 해당 견적서 전체를 삭제한다
    (사진 파일 자체는 안 지운다, quotes_store.delete_quote 참고). 테스트로
    만든 견적을 한 건씩 정리할 때 쓴다. 되돌릴 수 없다."""
    if not _delete_quote_file(job_id):
        raise HTTPException(status_code=404, detail="견적서를 찾을 수 없습니다.")
    return {"ok": True}

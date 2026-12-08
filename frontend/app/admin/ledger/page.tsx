"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BookText, Calculator, ChevronDown, Loader2, Pencil, Plus, Trash2, TrendingUp, X } from "lucide-react";
import {
  createLedgerEntry,
  deleteLedgerEntriesBulk,
  deleteLedgerEntry,
  deleteLedgerQuote,
  getLedgerSummary,
  updateLedgerEntry,
  type LedgerEntry,
  type LedgerEntryInput,
  type LedgerEntryType,
  type LedgerSummary,
  type LedgerTransaction,
} from "@/lib/api";

const HOLD_MS = 3000;
// 손가락은 가만히 있어도 미세하게 흔들린다 — 이 정도 움직임까지는 "누르고 있는
// 중"으로 본다(BusinessBanner.tsx의 3초 길게 누르기와 같은 값·같은 이유).
const MOVE_TOLERANCE_PX = 12;

const TOKEN_KEY = "eden-admin-token";

function readToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}
function writeToken(value: string) {
  try {
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {}
}
function won(n: number): string {
  return `${n.toLocaleString("ko-KR")}원`;
}
function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function dateLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
  return `${Number(iso.slice(5, 7))}.${Number(iso.slice(8, 10))} (${WEEKDAY[d.getDay()]})`;
}
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const INCOME_CATEGORIES = ["계약금", "잔금", "기타수입", "중고 장비 판매", "환급"];
const EXPENSE_CATEGORIES = ["자재비", "유류비", "공구/장비", "사무용품", "통신비", "세금/보험", "수수료", "기타지출"];

const SOURCE_LABEL: Record<LedgerTransaction["source"], string> = { quote: "매출", labor: "인건비", manual: "수동" };

const input =
  "h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-[15px] text-slate-900 outline-none focus:border-indigo-500";
const label = "mb-1.5 block text-[12.5px] font-semibold text-slate-500";

interface FormState {
  id: string | null;
  date: string;
  type: LedgerEntryType;
  category: string;
  counterparty: string;
  amount: string;
  memo: string;
}

function emptyForm(type: LedgerEntryType = "expense"): FormState {
  return { id: null, date: todayIso(), type, category: "", counterparty: "", amount: "", memo: "" };
}

interface TransactionGroup {
  key: string;
  date: string;
  counterparty: string;
  items: LedgerTransaction[];
  incomeTotal: number;
  expenseTotal: number;
}

/** 거래 내역을 "현장(거래처)·날짜" 단위로 묶는다 — 사장님 요청: 한꺼번에 쭉 나열된
 *  목록 대신, 오늘 현장 정산처럼 같은 날 같은 현장에서 나온 수입/지출(받은 금액·
 *  재료값·기공비·조공비·밥값·기름값 등)을 한 덩어리로 보고 그 안에서 수정·삭제할
 *  수 있게. 거래처를 안 적은 항목(예: 현장과 무관한 사무용품비)은 "현장명 없음"으로
 *  같은 날짜 안에서만 묶인다. summary.transactions가 이미 날짜 내림차순이라
 *  Map 등록 순서를 그대로 쓰면 그룹도 최신 날짜부터 나온다. */
function groupTransactions(transactions: LedgerTransaction[]): TransactionGroup[] {
  const groups = new Map<string, TransactionGroup>();
  for (const t of transactions) {
    const key = `${t.date}__${t.counterparty}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, date: t.date, counterparty: t.counterparty, items: [], incomeTotal: 0, expenseTotal: 0 };
      groups.set(key, g);
    }
    g.items.push(t);
    if (t.type === "income") g.incomeTotal += t.amount;
    else g.expenseTotal += t.amount;
  }
  return Array.from(groups.values());
}

export default function AdminLedgerPage() {
  const [token, setToken] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [month, setMonth] = useState(currentMonth);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // 메인에는 현장·날짜별 합계만 보이고, 눌러야 그 안의 상세 항목이 펼쳐진다
  // (사장님 요청: "현장 및 날짜로 전체 금액만 메인에 보이게 하고 클릭하면 상세
  // 내역 볼 수 있게"). 여러 그룹을 동시에 펼쳐둘 수 있게 Set으로 관리한다.
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  function toggleGroup(key: string) {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function load(t: string, m: string) {
    setBusy(true);
    setError(null);
    try {
      const data = await getLedgerSummary(m, t);
      setSummary(data);
      setToken(t);
      setAuthorized(true);
      writeToken(t);
    } catch (e) {
      setAuthorized(false);
      writeToken("");
      setError(e instanceof Error ? e.message : "불러오지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const saved = readToken();
    if (saved) void load(saved, month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (authorized && token) void load(token, month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const categories = useMemo(() => (form?.type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES), [form?.type]);

  function openCreate(type: LedgerEntryType) {
    setForm(emptyForm(type));
  }
  function openEdit(entry: LedgerTransaction) {
    setForm({
      id: entry.id.replace(/^manual:/, ""),
      date: entry.date,
      type: entry.type,
      category: entry.category,
      counterparty: entry.counterparty,
      amount: String(entry.amount),
      memo: entry.memo,
    });
  }

  async function submitForm() {
    if (!form) return;
    const amount = Math.round(Number(form.amount));
    if (!form.category.trim() || !Number.isFinite(amount) || amount <= 0) {
      setError("분류와 금액(0보다 큰 수)을 입력해주세요.");
      return;
    }
    const payload: LedgerEntryInput = {
      date: form.date,
      type: form.type,
      category: form.category.trim(),
      counterparty: form.counterparty.trim(),
      amount,
      memo: form.memo.trim(),
    };
    setSaving(true);
    setError(null);
    try {
      if (form.id) await updateLedgerEntry(form.id, payload, token);
      else await createLedgerEntry(payload, token);
      setForm(null);
      await load(token, month);
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  // 거래 내역 한 건 삭제 — 수동 입력은 그 항목만, "매출"은 완료 견적 전체를
  // 지운다(인건비는 아직 개별 삭제 대상이 없음). 행을 3초간 눌러서 호출한다
  // (TransactionRow 참고, 사장님 요청: "건수별로 3초를 눌루면 삭제").
  async function removeTransaction(t: LedgerTransaction) {
    if (t.source === "labor") {
      window.alert("인건비 항목은 아직 개별 삭제를 지원하지 않아요.");
      return;
    }
    const what =
      t.source === "quote"
        ? `"${t.counterparty || "고객명 미입력"}" 견적(매출) 전체`
        : `"${t.category}" ${won(t.amount)} 항목`;
    if (!window.confirm(`${what}을 삭제할까요? 되돌릴 수 없어요.`)) return;
    const rawId = t.id.replace(/^(manual|quote):/, "");
    setDeletingId(t.id);
    setError(null);
    try {
      if (t.source === "manual") await deleteLedgerEntry(rawId, token);
      else await deleteLedgerQuote(rawId, token);
      await load(token, month);
    } catch (e) {
      setError(e instanceof Error ? e.message : "삭제하지 못했습니다.");
    } finally {
      setDeletingId(null);
    }
  }

  // ── 지난 기록 한 번에 삭제 ── 수동 입력은 늘 포함되고, "매출(완료 견적)도
  // 함께 삭제" 체크 시 같은 기간 기준으로 완료 견적도 함께 지운다("테스트
  // 데이터라 처음부터 다시 시작해야 한다" 요청 대응). 인건비는 현재 완료
  // 처리된 기록이 없어 다루지 않는다.
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupFrom, setCleanupFrom] = useState("");
  const [cleanupTo, setCleanupTo] = useState("");
  const [cleanupIncludeQuotes, setCleanupIncludeQuotes] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  function cleanupResultMessage(deleted: number, deletedQuotes: number): string {
    return deletedQuotes > 0 ? `직접 입력 ${deleted}건, 매출(견적) ${deletedQuotes}건 삭제했어요.` : `${deleted}건 삭제했어요.`;
  }

  async function handleCleanupRange() {
    const range = cleanupFrom && cleanupTo ? `${cleanupFrom} ~ ${cleanupTo}` : cleanupFrom ? `${cleanupFrom} 이후` : `${cleanupTo} 이전`;
    const scope = cleanupIncludeQuotes ? "직접 입력한 기록과 매출(완료 견적)을" : "직접 입력한 수입/지출 기록을";
    if (!window.confirm(`${range} 기간의 ${scope} 모두 삭제할까요? 되돌릴 수 없어요.`)) return;
    setCleaning(true);
    setError(null);
    try {
      const { deleted, deleted_quotes } = await deleteLedgerEntriesBulk(
        token,
        cleanupFrom || undefined,
        cleanupTo || undefined,
        cleanupIncludeQuotes
      );
      await load(token, month);
      setCleanupOpen(false);
      setCleanupFrom("");
      setCleanupTo("");
      window.alert(cleanupResultMessage(deleted, deleted_quotes));
    } catch (e) {
      setError(e instanceof Error ? e.message : "일괄 삭제에 실패했습니다.");
    } finally {
      setCleaning(false);
    }
  }

  async function handleCleanupAll() {
    const scope = cleanupIncludeQuotes ? "직접 입력한 기록과 매출(완료 견적) 전부를" : "직접 입력한 수입/지출 기록 전부를";
    if (!window.confirm(`${scope} 삭제할까요? ${cleanupIncludeQuotes ? "" : "매출·인건비 자동 집계는 그대로 남고, "}되돌릴 수 없어요.`)) return;
    if (!window.confirm("정말로 전체 삭제할까요? 한 번 더 확인할게요.")) return;
    setCleaning(true);
    setError(null);
    try {
      const { deleted, deleted_quotes } = await deleteLedgerEntriesBulk(token, undefined, undefined, cleanupIncludeQuotes);
      await load(token, month);
      setCleanupOpen(false);
      window.alert(cleanupResultMessage(deleted, deleted_quotes));
    } catch (e) {
      setError(e instanceof Error ? e.message : "일괄 삭제에 실패했습니다.");
    } finally {
      setCleaning(false);
    }
  }

  if (!authorized) {
    return (
      <main className="mx-auto max-w-md space-y-4 px-4 py-10">
        <h1 className="text-xl font-bold text-slate-900">관리자 로그인</h1>
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-sm">
          <p className="text-[14px] text-slate-600">서버에 설정된 관리자 토큰을 입력하세요.</p>
          <input
            type="password"
            className={input}
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="관리자 토큰"
            autoComplete="off"
            onKeyDown={(e) => e.key === "Enter" && tokenInput && load(tokenInput.trim(), month)}
          />
          <button
            disabled={busy || !tokenInput.trim()}
            onClick={() => load(tokenInput.trim(), month)}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-indigo-600 text-[15px] font-bold text-white disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "들어가기"}
          </button>
          {error && <p className="text-[14px] font-semibold text-rose-700">{error}</p>}
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-6 pb-24">
      <header className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
          <BookText className="h-5 w-5" /> 가게부
        </h1>
        <Link href="/admin/finance" className="flex items-center gap-1 text-[14px] text-slate-500 underline">
          <TrendingUp className="h-3.5 w-3.5" /> 수익 대시보드
        </Link>
      </header>

      {error && <p className="px-1 text-[14px] font-semibold text-rose-700">{error}</p>}

      <div className="flex items-center gap-2 rounded-2xl bg-white p-3 shadow-sm">
        <input type="month" className={`${input} h-11`} value={month} onChange={(e) => setMonth(e.target.value)} />
        {busy && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-400" />}
      </div>

      {summary && (
        <>
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-white p-3.5 shadow-sm">
              <p className="text-[12px] text-slate-500">수입</p>
              <p className="mt-1 text-[16px] font-extrabold tabular-nums text-emerald-600">
                {won(summary.income_total)}
              </p>
            </div>
            <div className="rounded-2xl bg-white p-3.5 shadow-sm">
              <p className="text-[12px] text-slate-500">지출</p>
              <p className="mt-1 text-[16px] font-extrabold tabular-nums text-rose-600">{won(summary.expense_total)}</p>
            </div>
            <div className="rounded-2xl bg-white p-3.5 shadow-sm">
              <p className="text-[12px] text-slate-500">순이익</p>
              <p className={`mt-1 text-[16px] font-extrabold tabular-nums ${summary.net >= 0 ? "text-slate-900" : "text-rose-600"}`}>
                {won(summary.net)}
              </p>
            </div>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => openCreate("income")}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-50 text-[14px] font-bold text-emerald-700"
            >
              <Plus className="h-4 w-4" /> 수입 추가
            </button>
            <button
              type="button"
              onClick={() => openCreate("expense")}
              className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-rose-50 text-[14px] font-bold text-rose-700"
            >
              <Plus className="h-4 w-4" /> 지출 추가
            </button>
          </div>

          {/* 작업 견적과 무관하게, 그날 실제로 받은 돈·쓴 돈(재료·인건비·밥값·
              기름값·기타)을 한 번에 입력하는 화면 — 기름값은 차종·연비·거리로
              자동 계산해 준다(사장님 요청). */}
          <Link
            href="/admin/ledger/daily"
            className="flex h-12 w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 text-[14.5px] font-bold text-white"
          >
            <Calculator className="h-4 w-4" /> 오늘 현장 정산 입력하기
          </Link>

          {form && (
            <section className="space-y-3 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-bold text-slate-900">
                  {form.id ? "항목 수정" : form.type === "income" ? "수입 추가" : "지출 추가"}
                </h2>
                <button type="button" onClick={() => setForm(null)} aria-label="닫기" className="text-slate-400">
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className={label}>날짜</span>
                  <input
                    type="date"
                    className={input}
                    value={form.date}
                    onChange={(e) => setForm((f) => (f ? { ...f, date: e.target.value } : f))}
                  />
                </div>
                <div>
                  <span className={label}>금액</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    className={input}
                    value={form.amount}
                    placeholder="0"
                    onChange={(e) => setForm((f) => (f ? { ...f, amount: e.target.value } : f))}
                  />
                </div>
              </div>

              <div>
                <span className={label}>분류</span>
                <input
                  className={input}
                  list="ledger-categories"
                  value={form.category}
                  placeholder="예: 유류비"
                  onChange={(e) => setForm((f) => (f ? { ...f, category: e.target.value } : f))}
                />
                <datalist id="ledger-categories">
                  {categories.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>

              <div>
                <span className={label}>거래처 (선택)</span>
                <input
                  className={input}
                  value={form.counterparty}
                  placeholder="예: OO자재상"
                  onChange={(e) => setForm((f) => (f ? { ...f, counterparty: e.target.value } : f))}
                />
              </div>

              <div>
                <span className={label}>메모 (선택)</span>
                <input
                  className={input}
                  value={form.memo}
                  onChange={(e) => setForm((f) => (f ? { ...f, memo: e.target.value } : f))}
                />
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={submitForm}
                className="flex h-12 w-full items-center justify-center rounded-xl bg-indigo-600 text-[15px] font-bold text-white disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : "저장"}
              </button>
            </section>
          )}

          <section className="rounded-2xl bg-white shadow-sm">
            <h2 className="px-4 pt-4 text-[13px] font-bold uppercase tracking-wider text-slate-500">
              거래 내역 <span className="font-normal normal-case text-slate-400">({summary.transactions.length}건)</span>
            </h2>
            {summary.transactions.length === 0 ? (
              <p className="px-4 py-8 text-center text-[14px] text-slate-400">이 달에는 거래 내역이 없어요.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {groupTransactions(summary.transactions).map((g) => {
                  const open = expandedGroups.has(g.key);
                  return (
                    <div key={g.key}>
                      <button
                        type="button"
                        onClick={() => toggleGroup(g.key)}
                        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
                          <span className="truncate text-[13px] font-bold text-slate-700">
                            {dateLabel(g.date)}
                            <span className="ml-1.5 font-normal text-slate-400">{g.counterparty || "현장명 없음"}</span>
                            <span className="ml-1.5 font-normal text-slate-300">· {g.items.length}건</span>
                          </span>
                        </span>
                        <span className="shrink-0 text-[12px] font-bold tabular-nums">
                          {g.incomeTotal > 0 && <span className="text-emerald-600">+{won(g.incomeTotal)}</span>}
                          {g.incomeTotal > 0 && g.expenseTotal > 0 && <span className="text-slate-300"> / </span>}
                          {g.expenseTotal > 0 && <span className="text-rose-600">-{won(g.expenseTotal)}</span>}
                        </span>
                      </button>
                      {open && (
                        <ul className="divide-y divide-slate-50 bg-slate-50/50">
                          {g.items.map((t) => (
                            <TransactionRow
                              key={t.id}
                              t={t}
                              deleting={deletingId === t.id}
                              onEdit={() => openEdit(t)}
                              onDelete={() => removeTransaction(t)}
                            />
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <p className="px-1 text-[11.5px] leading-relaxed text-slate-400">
            매출은 서명 완료일(없으면 생성일), 인건비는 완료 처리된 현장의 작업일 기준으로 자동 집계돼요. 수동
            입력 항목은 연필 아이콘으로 고칠 수 있고, 휴지통 아이콘을 누르거나 줄을 3초간 꾹 누르면 삭제할 수 있어요
            (매출은 해당 견적 전체가 지워져요 — 되돌릴 수 없으니 신중하게).
          </p>

          {/* 지난 기록 한 번에 삭제 — 매출·인건비 자동 집계는 건드리지 않고
              직접 입력한 항목만 지운다("연습용으로 쓴 기록 초기화" 요청). */}
          <section className="rounded-2xl border border-rose-100 bg-rose-50/40 p-4">
            <button
              type="button"
              onClick={() => setCleanupOpen((v) => !v)}
              className="flex w-full items-center justify-between text-[13.5px] font-bold text-rose-700"
            >
              직접 입력한 기록 정리
              <span className="text-[12px] font-normal text-rose-400">{cleanupOpen ? "접기 ▲" : "펼치기 ▼"}</span>
            </button>
            {cleanupOpen && (
              <div className="mt-3 space-y-3">
                <p className="text-[12px] leading-relaxed text-rose-700/80">
                  날짜를 고르면 그 기간의 직접 입력 항목을 한 번에 지워요. 둘 다 비워두고 "전체 삭제"를 누르면
                  직접 입력한 기록 전부가 지워집니다.
                </p>
                <label className="flex items-center gap-2 text-[12.5px] font-semibold text-rose-700">
                  <input
                    type="checkbox"
                    checked={cleanupIncludeQuotes}
                    onChange={(e) => setCleanupIncludeQuotes(e.target.checked)}
                    className="h-4 w-4 accent-rose-600"
                  />
                  매출(완료 견적)도 같은 기간 기준으로 함께 삭제 (테스트로 만든 견적 정리용)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="mb-1 block text-[11.5px] font-semibold text-rose-600">시작일 (선택)</span>
                    <input
                      type="date"
                      className={`${input} h-11 border-rose-200`}
                      value={cleanupFrom}
                      onChange={(e) => setCleanupFrom(e.target.value)}
                    />
                  </div>
                  <div>
                    <span className="mb-1 block text-[11.5px] font-semibold text-rose-600">종료일 (선택)</span>
                    <input
                      type="date"
                      className={`${input} h-11 border-rose-200`}
                      value={cleanupTo}
                      onChange={(e) => setCleanupTo(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={cleaning || (!cleanupFrom && !cleanupTo)}
                    onClick={handleCleanupRange}
                    className="flex h-11 flex-1 items-center justify-center rounded-xl bg-rose-600 text-[13.5px] font-bold text-white disabled:opacity-40"
                  >
                    {cleaning ? <Loader2 className="h-4 w-4 animate-spin" /> : "선택한 기간 삭제"}
                  </button>
                  <button
                    type="button"
                    disabled={cleaning}
                    onClick={handleCleanupAll}
                    className="flex h-11 flex-1 items-center justify-center rounded-xl border border-rose-300 bg-white text-[13.5px] font-bold text-rose-700 disabled:opacity-40"
                  >
                    전체 삭제
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}

/** 거래 내역 한 줄 — BusinessBanner.tsx의 3초 길게 누르기와 같은 패턴으로,
 *  줄 전체를 3초간 누르고 있으면 삭제를 확인한다(사장님 요청: "건수별로 3초를
 *  눌루면 삭제문구가 뜰 수 있게"). 매출은 "보기" 링크, 수동 입력은 연필(수정)
 *  버튼을 그대로 두고 탭으로 쓸 수 있다 — 3초 미만의 탭은 삭제를 발동하지
 *  않으므로 서로 부딪히지 않는다. */
function TransactionRow({
  t,
  deleting,
  onEdit,
  onDelete,
}: {
  t: LedgerTransaction;
  deleting: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const [holding, setHolding] = useState(false);

  function startHold(e: React.PointerEvent<HTMLLIElement>) {
    startRef.current = { x: e.clientX, y: e.clientY };
    setHolding(true);
    timerRef.current = setTimeout(() => {
      setHolding(false);
      onDelete();
    }, HOLD_MS);
  }
  function cancelHold() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setHolding(false);
  }
  function handleMove(e: React.PointerEvent<HTMLLIElement>) {
    const start = startRef.current;
    if (start && timerRef.current && Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_TOLERANCE_PX) {
      cancelHold();
    }
  }

  return (
    <li
      onPointerDown={startHold}
      onPointerMove={handleMove}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onContextMenu={(e) => e.preventDefault()}
      style={{ WebkitTouchCallout: "none", touchAction: "manipulation" }}
      className="relative flex select-none items-center gap-3 overflow-hidden px-4 py-3.5"
    >
      {/* 누르고 있는 동안 차오르는 삭제 진행 표시 — 뭔가 진행 중이라는 신호. */}
      <span
        className={`pointer-events-none absolute inset-0 bg-rose-500/10 ${holding ? "w-full" : "w-0"}`}
        style={{ transition: holding ? `width ${HOLD_MS}ms linear` : "none" }}
      />
      <div className="relative w-14 shrink-0 text-[12px] text-slate-400">{dateLabel(t.date)}</div>
      <div className="relative min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-bold ${
              t.source === "quote"
                ? "bg-indigo-50 text-indigo-700"
                : t.source === "labor"
                  ? "bg-amber-50 text-amber-700"
                  : t.type === "income"
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-slate-100 text-slate-600"
            }`}
          >
            {SOURCE_LABEL[t.source]}
          </span>
          <p className="min-w-0 truncate text-[14px] font-semibold text-slate-900">{t.category}</p>
        </div>
        <p className="mt-0.5 truncate text-[12.5px] text-slate-400">
          {[t.counterparty, t.memo].filter(Boolean).join(" · ") || "-"}
        </p>
      </div>
      <p
        className={`relative shrink-0 text-[15px] font-bold tabular-nums ${
          t.type === "income" ? "text-emerald-600" : "text-rose-600"
        }`}
      >
        {t.type === "income" ? "+" : "-"}
        {won(t.amount)}
      </p>
      {deleting ? (
        <Loader2 className="relative h-4 w-4 shrink-0 animate-spin text-rose-500" />
      ) : t.source === "quote" && t.job_id ? (
        <Link
          href={`/?job=${t.job_id}`}
          onPointerDown={(e) => e.stopPropagation()}
          className="relative shrink-0 rounded-lg bg-slate-50 px-2 py-1.5 text-[12px] font-semibold text-slate-500"
        >
          보기
        </Link>
      ) : t.source === "manual" ? (
        <button
          type="button"
          aria-label="수정"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onEdit}
          className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-50 text-slate-500"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      ) : null}
      {/* 휴지통 — 3초 누르기를 모르는 사람도 바로 지울 수 있게(사장님 요청:
          "개별로 삭제가 가능한 아이콘"). 인건비는 개별 삭제 대상이 없어 숨긴다. */}
      {!deleting && t.source !== "labor" && (
        <button
          type="button"
          aria-label="삭제"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onDelete}
          className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-500"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}

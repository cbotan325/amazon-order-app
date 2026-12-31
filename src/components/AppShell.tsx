"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { ScrollTopButton } from "@/components/ScrollTopButton";
import { disablePush } from "@/lib/push-client";
import { supabase } from "@/lib/supabase";
import type { Company } from "@/lib/types";

// 会社ごとの色。赤・オレンジは使わない（赤字や警告に見えるため。久留さん指定）。
const COMPANY_COLORS = [
  { bar: "bg-teal-700", select: "border-teal-700! text-teal-800" },
  { bar: "bg-blue-800", select: "border-blue-800! text-blue-900" },
  { bar: "bg-slate-700", select: "border-slate-700! text-slate-800" },
];
type CompanyColor = (typeof COMPANY_COLORS)[number];

type Ctx = { company: Company; companies: Company[]; color: CompanyColor; userId: string };
const CompanyContext = createContext<Ctx | null>(null);

export function useCompany(): Ctx {
  const c = use(CompanyContext);
  if (!c) throw new Error("useCompany は AppShell の中で使う");
  return c;
}

const NAV = [
  { href: "/", label: "発注提案" },
  { href: "/orders", label: "発注・入荷" },
  { href: "/shipments", label: "FBA納品" },
  { href: "/import", label: "CSV取込" },
  { href: "/products", label: "商品" },
  { href: "/settings", label: "仕入れ先・セラー" },
  { href: "/budget", label: "予算" },
  { href: "/cash", label: "資金確認" },
  { href: "/sales", label: "売上分析" },
  { href: "/reminders", label: "やること・通知" },
];

const STORAGE_KEY = "currentCompanyId";

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [companyId, setCompanyId] = useState<string | null>(null);

  // ログイン状態（未ログインならデータを一切取りに行かずログイン画面へ）
  useEffect(() => {
    const sb = supabase();
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (session === null) router.replace("/login");
  }, [session, router]);

  // 所属会社（RLSで自分の所属しか返らない）
  const userId = session?.user.id;
  useEffect(() => {
    if (!userId) return;
    supabase()
      .from("companies")
      .select("id, name")
      .order("name")
      .then(({ data }) => {
        const list = data ?? [];
        setCompanies(list);
        const saved = localStorage.getItem(STORAGE_KEY);
        setCompanyId(list.find((c) => c.id === saved)?.id ?? list[0]?.id ?? null);
      });
  }, [userId]);

  if (!session || companies === null) {
    return <div className="p-10 text-sm text-slate-500">読み込み中…</div>;
  }
  if (companies.length === 0) {
    return (
      <div className="p-10 text-sm text-slate-600">
        所属している会社がありません。管理者に会社への登録を依頼してください。
      </div>
    );
  }
  const company = companies.find((c) => c.id === companyId) ?? companies[0];
  // 会社名を変えても色が入れ替わらないよう、IDの順で決める
  const color = COMPANY_COLORS[companies.map((c) => c.id).sort().indexOf(company.id) % COMPANY_COLORS.length];

  return (
    <CompanyContext value={{ company, companies, color, userId: session.user.id }}>
      <div className="min-h-screen md:flex">
        {/* パソコンでは左のメニューを画面に固定し、下までスクロールしても消えないようにする */}
        <aside className="border-b border-slate-100 bg-white px-4 py-3 md:sticky md:top-0 md:h-screen md:w-52 md:shrink-0 md:overflow-y-auto md:border-r md:border-b-0 md:py-6">
          <div className="mb-2 px-2 text-lg md:mb-6 font-bold text-indigo-700">発注アシスト</div>
          <select
            aria-label="操作する会社"
            className={`input mb-3 w-full md:mb-6 border-2! px-1! text-[13px]! font-bold ${color.select}`}
            value={company.id}
            onChange={(e) => {
              localStorage.setItem(STORAGE_KEY, e.target.value);
              setCompanyId(e.target.value);
            }}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <nav className="flex gap-1 overflow-x-auto md:block md:space-y-1">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                className={`block shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm ${
                  pathname === n.href ? "bg-indigo-50 font-medium text-indigo-700" : "text-slate-600 hover:bg-slate-50"
                }`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <button className="mt-3 px-3 text-xs text-slate-400 hover:text-slate-600 md:mt-8"
            onClick={async () => {
              // ログアウトした端末に、この人の通知が届き続けないようにする
              await disablePush().catch(() => {});
              await supabase().auth.signOut();
            }}
          >
            ログアウト
          </button>
        </aside>
        <div className="min-w-0 flex-1">
          <div className={`sticky top-0 z-10 flex flex-wrap items-baseline gap-x-3 px-4 py-3 text-white md:px-8 ${color.bar}`}>
            <span className="text-xs">操作中の会社</span>
            <span className="text-lg font-bold">{company.name}</span>
          </div>
          <main key={company.id} className="p-4 md:p-8">
            {children}
          </main>
          <ScrollTopButton />
        </div>
      </div>
    </CompanyContext>
  );
}

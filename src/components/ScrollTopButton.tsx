"use client";

import { useEffect, useState } from "react";

/** 下までスクロールしたときだけ右下に出る「一番上へ」ボタン */
export function ScrollTopButton() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const onScroll = () => setShow(window.scrollY > 400);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if (!show) return null;
  return (
    <button
      type="button"
      aria-label="一番上へ戻る"
      className="fixed right-6 bottom-6 z-20 rounded-full bg-indigo-600 px-4 py-3 text-sm font-medium text-white shadow-lg hover:bg-indigo-700 print:hidden"
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
    >
      ↑ 一番上へ
    </button>
  );
}

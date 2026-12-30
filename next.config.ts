import type { NextConfig } from "next";

// 社内用の認証つき管理画面なので、すべて動的に描画する（Cache Components は使わない）。
const nextConfig: NextConfig = {
  cacheComponents: false,
  partialPrefetching: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

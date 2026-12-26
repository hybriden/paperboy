const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  transpilePackages: ["@paperboycms/client", "@paperboycms/preview"],
  // Why: jsdom reads its default stylesheet from disk at runtime, so webpack cannot bundle it.
  serverExternalPackages: ["isomorphic-dompurify", "jsdom"],
  webpack: (config) => {
    // Why: Turbopack cannot map .js imports to .ts sources, so the scripts must keep --webpack while the packages are consumed as source.
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
};
export default nextConfig;

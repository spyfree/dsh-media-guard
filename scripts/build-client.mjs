import { build } from "esbuild";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(root, "dist/client.js");

await mkdir(resolve(root, "dist"), { recursive: true });
await build({
  entryPoints: [resolve(root, "src/client.ts")],
  outfile: output,
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  sourcemap: "external",
  plugins: [
    {
      name: "media-guard-css-modules",
      setup(buildApi) {
        buildApi.onLoad({ filter: /\.module\.css$/ }, async (args) => {
          const source = await readFile(args.path, "utf8");
          const styleId = "dsh-media-guard/client-status";
          const contents = [
            `const css = ${JSON.stringify(source)};`,
            `if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css='${styleId}']") === null) {`,
            "  const tag = document.createElement(\"style\");",
            `  tag.setAttribute("data-plugin-css", ${JSON.stringify(styleId)});`,
            "  tag.textContent = css;",
            "  document.head.appendChild(tag);",
            "}",
            `export default ${JSON.stringify({ root: "dsh-media-guard-status" })};`,
          ].join("\n");
          return { contents, loader: "js", resolveDir: dirname(args.path) };
        });
      },
    },
  ],
  external: [
    "react",
    "react/jsx-runtime",
    "@deepseek-ai/dsh-client-runtime/client",
  ],
  define: {
    "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV ?? "production"),
  },
  banner: {
    js: "window.__ModuleLoader__.load({ id: \"dsh-media-guard\", factory: (require) => {\n"
      + "var module = { exports: {} }; var exports = module.exports;",
  },
  footer: {
    js: "return module.exports; } });",
  },
  legalComments: "none",
});

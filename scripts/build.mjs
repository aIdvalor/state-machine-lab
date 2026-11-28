import { build } from "esbuild";
await build({ entryPoints: ["src/ui.ts"], bundle: true, format: "iife", target: "es2020", outfile: "site/app.js", minify: false, legalComments: "none" });
console.log("built site/app.js");

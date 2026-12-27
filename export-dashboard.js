import { readFileSync, writeFileSync } from "node:fs";
const read = (file) => readFileSync("public/" + file, "utf8");
const css = read("app.css").replace(
  /url\(["']?inter.woff2["']?\)/,
  "url(data:font/woff2;base64," +
    readFileSync("public/inter.woff2").toString("base64") +
    ")",
);
const html = read("index.html")
  .replace(
    /<link rel="stylesheet" href="app.css"\s*\/?>/,
    () => "<style>" + css + "</style>",
  )
  .replace(
    /<script src="([\w.]+)"><\/script>/g,
    (_, file) => "<script>" + read(file) + "</script>",
  )
  .replace(
    "</body>",
    () =>
      '<template id="licenses">' +
      read("inter-license.txt") +
      "\n" +
      read("lucide-license.txt") +
      "</template></body>",
  );
writeFileSync("Tomato-Live.html", html);

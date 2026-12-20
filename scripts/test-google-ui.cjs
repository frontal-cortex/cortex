// From repo root after installing normal dependencies:
// npm install --prefix /tmp/cortex-ui --ignore-scripts jsdom@26
// NODE_PATH=/tmp/cortex-ui/node_modules node scripts/test-google-ui.cjs
// Test the real panel in memory, without a vault, web server, or Google.
const { JSDOM } = require("jsdom");
const { window } = new JSDOM("<main/>", { url: "https://example.test" });
global.window = window;
global.document = window.document;
window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
window.HTMLDialogElement.prototype.close = function (r) {
  this.returnValue = r;
  this.open = false;
  this.onclose();
};
const { outputFiles } = require("esbuild").buildSync({
  entryPoints: ["scripts/google-ui.jsx"],
  bundle: true,
  jsx: "automatic",
  write: false,
  platform: "node",
  loader: { ".css": "empty", ".module.css": "local-css" },
  outfile: "ui.cjs",
});
const mod = new (require("node:module"))(module.filename, module);
mod._compile(outputFiles.find((f) => f.path.endsWith("ui.cjs")).text, module.filename);

const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  LiveLspClient,
  fileUri,
  position,
  positionParams,
} = require("../../spec/helpers/live-lsp-client");

const registerAdapter = () => {
  let adapter;
  const main = lumine.packages.getActivePackage("ide-sass").mainModule;
  const disposable = main.consumeIde({
    registerAdapter(registered) {
      adapter = registered;
      return { dispose() {} };
    },
  });
  return { adapter, disposable };
};

describe("ide-sass bundled server", () => {
  let adapter, client, disposable, rootPath;

  beforeEach(
    async () => {
      await lumine.packages.activatePackage("ide-sass");
      ({ adapter, disposable } = registerAdapter());
      rootPath = fs.mkdtempSync(path.join(os.tmpdir(), "ide-sass-live-"));
      client = new LiveLspClient(adapter, rootPath);
    },
    { timeout: 20000 },
  );

  afterEach(
    async () => {
      await client.stop();
      disposable.dispose();
      fs.rmSync(rootPath, { recursive: true, force: true });
      await lumine.packages.deactivatePackage("ide-sass");
    },
    { timeout: 20000 },
  );

  it(
    "completes native Sass, preserves positions and provides mixin signature help",
    { timeout: 20000 },
    async () => {
      const source = "$brand: #ff0000\n.card\n  disp\n  color: $br\n";
      const uri = fileUri(path.join(rootPath, "fixture.sass"));
      fs.writeFileSync(path.join(rootPath, "fixture.sass"), source);
      const { capabilities } = await client.start();
      client.open(uri, "sass", source);
      assert.equal(capabilities.documentFormattingProvider, undefined);
      assert.equal(capabilities.documentRangeFormattingProvider, undefined);

      const properties = await client.request("textDocument/completion", positionParams(uri, 2, 6));
      const display = properties.items.find(({ label }) => label === "display");
      assert.deepEqual(display.textEdit.range, { start: position(2, 2), end: position(2, 6) });
      assert.equal(display.textEdit.newText, "display: $0");
      assert.equal(display.insertTextFormat, 2);
      assert.equal(display.command.command, "editor.action.triggerSuggest");
      assert.ok(display.documentation.value.includes("MDN Reference"));

      const variables = await client.request("textDocument/completion", positionParams(uri, 3, 12));
      assert.ok(variables.items.map(({ label }) => label).includes("$brand"));

      client.change(uri, "$brand: #ff0000\n.card\n  display: gr\n  color: $brand\n");
      const values = await client.request("textDocument/completion", positionParams(uri, 2, 13));
      const grid = values.items.find(({ label }) => label === "grid");
      assert.equal(grid.textEdit.newText, "grid");
      const definition = await client.request(
        "textDocument/definition",
        positionParams(uri, 3, 12),
      );
      assert.equal(definition.range.start.line, 0);

      client.change(uri, ".card:ho\n  color: red\n", 3);
      const pseudo = await client.request("textDocument/completion", positionParams(uri, 0, 8));
      assert.ok(pseudo.items.map(({ label }) => label).includes(":hover"));

      const mixinSource = [
        "@mixin card($color, $padding: 1rem)",
        "  color: $color",
        ".card",
        "  @include card(red, )",
        "",
      ];
      client.change(uri, mixinSource.join("\n"), 4);
      assert.notEqual(capabilities.signatureHelpProvider, undefined);
      const signature = await client.request(
        "textDocument/signatureHelp",
        positionParams(uri, 3, mixinSource[3].indexOf(")")),
      );
      assert.equal(signature.signatures[0].label, "card($color, $padding: 1rem)");
      assert.equal(signature.activeParameter, 1);
    },
  );

  it(
    "validates Sass at its original ranges and clears resolved problems",
    { timeout: 20000 },
    async () => {
      const uri = fileUri(path.join(rootPath, "invalid.sass"));
      const source = ".card\n  colr: red\n";
      fs.writeFileSync(path.join(rootPath, "invalid.sass"), source);
      await client.start();
      client.open(uri, "sass", source);
      const published = await client.waitFor(
        () =>
          client
            .messages("textDocument/publishDiagnostics")
            .find(({ params }) => params.uri === uri && params.diagnostics.length),
        "Sass diagnostics",
      );
      const unknown = published.params.diagnostics.find(({ code }) => code === "unknownProperties");
      assert.deepEqual(unknown.range, { start: position(1, 2), end: position(1, 6) });
      assert.equal(unknown.source, "sass");

      client.change(uri, source.replace("colr:", "color:"));
      await client.waitFor(
        () =>
          client
            .messages("textDocument/publishDiagnostics")
            .find(({ params }) => params.uri === uri && params.diagnostics.length === 0),
        "Resolved Sass diagnostics",
      );
    },
  );

  it(
    "completes an unsaved Sass document with an untitled URI and no file on disk",
    { timeout: 20000 },
    async () => {
      const uri = "untitled:lumine-sass.sass";
      await client.start();
      client.open(uri, "sass", ".card\n  disp\n");

      const properties = await client.request("textDocument/completion", positionParams(uri, 1, 6));
      assert.ok((properties?.items?.map(({ label }) => label) || []).includes("display"));

      client.change(uri, ".card\n  display: gr\n");
      const values = await client.request("textDocument/completion", positionParams(uri, 1, 13));
      assert.ok((values?.items?.map(({ label }) => label) || []).includes("grid"));
      assert.deepEqual(fs.readdirSync(rootPath), []);
    },
  );
});

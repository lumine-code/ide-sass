const { describe, afterEach, it, beforeEach, mock } = require("node:test");
const assert = require("node:assert/strict");
const specDirectory = require("node:path").resolve(__dirname, "../../spec");
const { resolveAdapterServer, serverContext } = require("../../spec/helpers/server-context");
const fs = require("fs");
const path = require("path");
const { stdioServer, managedServer } = require("../../lib/server");
const resolveServerWithContext = (context, configuredPath) => {
  lumine.config.set(stdioServer.configuredPathKey, configuredPath);
  return resolveAdapterServer({ stdioServer }, context);
};
const resolveServer = (configuredPath, managedServer = null) =>
  resolveServerWithContext(
    serverContext({ rootPath: specDirectory, managedServer }),
    configuredPath,
  );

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

describe("ide-sass server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("prefers the configured executable", async () => {
    const launch = await resolveServer(process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.deepEqual(launch.args, ["--stdio"]);
  });

  it("launches the bundled public CLI despite the broken upstream package export", async () => {
    const launch = await resolveServer("");
    assert.equal(launch.command, process.execPath);
    assert.equal(fs.existsSync(launch.args[0]), true);
    assert.match(
      launch.args[0],
      /some-sass-language-server[/\\]bin[/\\]some-sass-language-server$/,
    );
    assert.equal(launch.args[1], "--stdio");
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, "1");
  });

  it("prefers a managed upgrade and preserves the configured-path override", async () => {
    const managed = { modulePath: (await resolveServer("")).args[0], version: "9.9.9" };
    const launch = await resolveServer("", managed);
    assert.equal(launch.args[0], managed.modulePath);
    assert.equal(launch.version, managed.version);
    assert.equal((await resolveServer(process.execPath, managed)).command, process.execPath);
    assert.equal(managedServer.source, "npm");
    assert.equal(managedServer.bundled, true);
    assert.deepEqual(managedServer.packages, ["some-sass-language-server"]);
  });
});

describe("ide-sass adapter", () => {
  let adapter, disposable;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-sass");
    ({ adapter, disposable } = registerAdapter());
  });

  afterEach(async () => {
    lumine.config.unset(stdioServer.configuredPathKey);
    disposable.dispose();
    await lumine.packages.deactivatePackage("ide-sass");
  });

  it("registers only indented Sass with its own settings and managed-server identity", async () => {
    assert.equal(adapter.id, "ide-sass");
    assert.deepEqual(adapter.grammarScopes, ["source.sass"]);
    assert.equal(adapter.languageId, "sass");
    assert.equal(adapter.sessionScope, "project-root");
    assert.deepEqual(adapter.settingsKeyPaths, ["ide-sass"]);
    assert.equal(adapter.stdioServer, stdioServer);
    assert.equal(adapter.stdioServer.configuredPathKey, "ide-sass.serverPath");
    assert.equal(adapter.restartKeyPaths, undefined);
    assert.deepEqual(adapter.managedServer.packages, ["some-sass-language-server"]);
    const launch = await resolveAdapterServer(adapter, serverContext({ rootPath: specDirectory }));
    assert.equal(launch.cwd, specDirectory);
    assert.equal(launch.transport, "stdio");
  });

  it("forwards validation, completion, lint and documentation settings", () => {
    lumine.config.set("ide-sass.completion.triggerPropertyValueCompletion", false);
    lumine.config.set("ide-sass.hover.references", false);
    lumine.config.set("ide-sass.lint.unknownProperties", "error");
    lumine.config.set("ide-sass.lint.validProperties", ["custom-prop"]);
    const settings = adapter.getWorkspaceConfiguration("somesass").sass;
    assert.equal(settings.diagnostics.enabled, true);
    assert.equal(settings.diagnostics.lint.enabled, true);
    assert.equal(settings.diagnostics.lint.unknownProperties, "error");
    assert.deepEqual(settings.diagnostics.lint.validProperties, ["custom-prop"]);
    assert.equal(settings.completion.triggerPropertyValueCompletion, false);
    assert.equal(settings.hover.references, false);
    assert.deepEqual(adapter.getSettings().somesass.sass, settings);
    assert.deepEqual(adapter.getWorkspaceConfiguration(), adapter.getSettings());
    assert.deepEqual(adapter.getWorkspaceConfiguration("editor"), {});
    assert.equal(adapter.getWorkspaceConfiguration("unknown"), undefined);
  });

  it("preserves grammar-scoped diagnostic overrides", () => {
    lumine.config.set("ide-sass.features.diagnostics", false);
    assert.equal(adapter.getSettings().somesass.sass.diagnostics.enabled, false);
    lumine.config.set("ide-sass.features.diagnostics", true, { scopeSelector: ".source.sass" });
    assert.equal(adapter.getSettings().somesass.sass.diagnostics.enabled, true);
  });

  it("returns the single adapter registration's disposable", () => {
    const main = lumine.packages.getActivePackage("ide-sass").mainModule;
    const registration = { dispose: mock.fn() };
    const service = {
      registerAdapter: mock.fn(() => registration),
    };
    const result = main.consumeIde(service);
    assert.equal(service.registerAdapter.mock.callCount(), 1);
    assert.equal(result, registration);
    result.dispose();
    assert.equal(registration.dispose.mock.callCount(), 1);
  });

  it("offers only the editor capabilities supported by the Sass server", () => {
    const { configSchema } = require("../../package.json");
    assert.deepEqual(Object.keys(configSchema.features.properties), [
      "diagnostics",
      "autocomplete",
      "hover",
      "signature",
      "definition",
      "references",
      "symbols",
      "rename",
      "codeActions",
    ]);
    assert.equal(configSchema.customData, undefined);
    assert.equal(configSchema.languages, undefined);
    assert.equal(configSchema.completion.properties.completePropertyWithSemicolon, undefined);
  });

  it("describes every setting and ships its exact declared server version", async () => {
    const pkg = require("../../package.json");
    const missing = [];
    const visit = (value, keyPath = "") => {
      if (value?.title && !value.description) missing.push(keyPath);
      for (const [key, child] of Object.entries(value?.properties || {}))
        visit(child, keyPath ? `${keyPath}.${key}` : key);
    };
    visit({ properties: pkg.configSchema });
    assert.deepEqual(missing, []);
    assert.equal(pkg.description, "Indented Sass language-server adapter.");
    assert.deepEqual(Object.keys(pkg.dependencies), ["some-sass-language-server"]);
    const serverVersion = pkg.dependencies["some-sass-language-server"];
    assert.match(serverVersion, /^\d+\.\d+\.\d+$/);
    const launch = await resolveServer("");
    const serverManifest = JSON.parse(
      fs.readFileSync(
        path.join(path.dirname(path.dirname(launch.args[0])), "package.json"),
        "utf8",
      ),
    );
    assert.equal(serverManifest.name, "some-sass-language-server");
    assert.equal(serverManifest.version, serverVersion);
    assert.equal(
      pkg.keywords.some((keyword) => pkg.name.includes(keyword)),
      false,
    );
  });
});

describe("ide-sass feature contracts", () => {
  const features = [
    "diagnostics",
    "autocomplete",
    "hover",
    "signature",
    "definition",
    "references",
    "symbols",
    "rename",
    "codeActions",
  ];
  const definitions = require("../../package.json").configSchema.features.properties;

  beforeEach(async () => {
    await lumine.packages.activatePackage("ide-sass");
  });

  afterEach(async () => {
    for (const feature of features) lumine.config.unset(`ide-sass.features.${feature}`);
    await lumine.packages.deactivatePackage("ide-sass");
  });

  for (const feature of features) {
    it(`exposes ${feature} as an independent enabled-by-default switch`, () => {
      assert.equal(definitions[feature].type, "boolean");
      assert.equal(definitions[feature].default, true);
      const keyPath = `ide-sass.features.${feature}`;
      assert.equal(lumine.config.get(keyPath), true);
      lumine.config.set(keyPath, false);
      assert.equal(lumine.config.get(keyPath), false);
    });
  }
});

describe("ide-sass shared server resolution", () => {
  afterEach(() => lumine.config.unset(stdioServer.configuredPathKey));

  it("uses the configured server without reading an invalid managed installation", async (t) => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    const bundledModule = t.mock.method(stdioServer, "bundledModule");
    const launch = await resolveServerWithContext(context, process.execPath);
    assert.equal(launch.command, process.execPath);
    assert.equal(launch.version, undefined);
    assert.equal(getManagedServer.mock.callCount(), 0);
    assert.equal(bundledModule.mock.callCount(), 0);
  });

  it("reports an invalid managed installation before considering the bundled server", async (t) => {
    const getManagedServer = mock.fn(() => {
      throw new Error("The managed installation is corrupt.");
    });
    const context = serverContext({ rootPath: specDirectory, getManagedServer });
    const bundledModule = t.mock.method(stdioServer, "bundledModule");
    await assert.rejects(resolveServerWithContext(context, ""), {
      message: "The managed installation is corrupt.",
    });
    assert.deepEqual(
      getManagedServer.mock.calls.map((call) => call.arguments),
      [[]],
    );
    assert.equal(bundledModule.mock.callCount(), 0);
  });

  it("preserves an unavailable selection as null", async () => {
    const resolver = { select: mock.fn(async () => null) };
    assert.equal(await resolveServerWithContext({ rootPath: specDirectory, resolver }, ""), null);
  });
});

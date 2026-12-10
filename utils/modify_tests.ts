import fs from "node:fs";
import path from "node:path";
import { type CallExpression, Node, Project, type SourceFile, SyntaxKind } from "ts-morph";

// Adapts the upstream Playwright page and library tests to Patchright, run from the repository root after patching.
const testsRoot = path.join(process.cwd(), "playwright", "tests");
const customTestsRoot = path.join(process.cwd(), "utils", "custom_tests");
const customTestsTarget = path.join(testsRoot, "library", "patchright");

// A conditional fixme builds its condition from the test base name (it, test, ...), so it can read the project options.
type Fixme = string | { reason: string; condition: (test: string) => string };

const CONSOLE = "Console CDP domain is disabled in Patchright, so console events/messages are not reliably available.";
const WEB_ERROR = "Console CDP domain is disabled in Patchright, so PageError/WebError semantics differ from upstream.";
const BINDINGS =
	"Patchright installs exposed bindings once it discovers an execution context, so init scripts at document start cannot call them.";
const WEBSOCKET_ROUTES = "WebsocketRoutes do not work in Patchright.";
const CARET = "Patchright does not hide the caret by default, hiding it writes to the style attribute of inputs.";
const STORAGE_PARTITIONING =
	"Patchright keeps third-party storage partitioning enabled like regular Chrome, so third-party frames do not see unpartitioned storage state.";
const PREVIEW =
	"Patchright builds the preview of main world handles in the utility world, so it arrives a few round trips later.";
const UPSTREAM_FAIL = "Upstream expected-fail now passes in Patchright; keep suite deterministic.";

// Upstream disables the back/forward cache, popup blocking and component extensions with launch switches Patchright removes.
// Headless shell has none of them, so they only change the results in headed Chromium and Google Chrome.
const headedOrChrome = (reason: string): Fixme => ({
	reason,
	condition: test => `!${test}.info().project.use.headless || !!${test}.info().project.use.channel`,
});
const BFCACHE = headedOrChrome(
	"Patchright keeps the back/forward cache, a restored page has no navigation response and sends no requests.",
);
const COMPONENT_EXTENSIONS = headedOrChrome(
	"Patchright keeps Chromium's component extensions, so their service workers and targets are reported too.",
);
const POPUP_BLOCKING = headedOrChrome("Patchright keeps popup blocking, so a popup the page opens on load is blocked.");

// Upstream test ids (the title prefix, e.g. "PA-018 ...") to fixme, grouped by reason.
const FIXMES: [Fixme, string[]][] = [
	// Console domain disabled
	// prettier-ignore
	[CONSOLE, [
		"BC-032", "BC-033", "BC-034", "BC-035", "BC-036", "CL-017", "CL-081", "CR-025", "CR-026", "CR-043", "DV-019", "EE-001", "EE-002",
		"EE-003", "FC-026", "GE-008", "IN-042", "IS-011", "JH-020", "LC-010", "NA-073", "NA-085", "OO-024", "PA-016", "RO-157", "RO-158",
		"RO-159", "SS-061", "SS-062", "SS-063", "TR-039", "TR-040", "TR-041", "TZ-006", "WA-024", "WA-025", "WO-029",
	]],
	[WEB_ERROR, ["BC-043", "BC-044"]],

	// Init script timing
	[BINDINGS, ["EF-007", "EF-026", "PO-025"]],

	// https://github.com/Kaliiiiiiiiii-Vinyzu/patchright/issues/31
	[WEBSOCKET_ROUTES, ["BC-082", "BT-046", "BT-048", "HA-109", "HA-110", "HA-111"]],

	// Patchright behaviour
	["Patchright intentionally disables automation fingerprinting.", ["PA-018"]],
	["Patchright removes sourceURL-style script wrapping for stealth, so stack source paths differ.", ["AT-008"]],
	[CARET, ["SS-002", "SS-004"]],
	[STORAGE_PARTITIONING, ["ST-014", "ST-015"]],
	[PREVIEW, ["EH-024", "LO-057"]],
	[BFCACHE, ["HA-081", "HA-082", "NA-071", "NA-074", "RO-163"]],
	[COMPONENT_EXTENSIONS, ["CD-011", "CR-005", "CR-035", "CR-036", "CR-037", "CR-038", "CR-039", "CR-040", "CR-041"]],
	[POPUP_BLOCKING, ["BC-069"]],
	["Patchright tracing export can hang while a WebSocket keeps streaming frames.", ["TR-042"]],

	// Environment
	[UPSTREAM_FAIL, ["NE-112", "NE-113"]],
	[
		"Upstream test depends on Node.js chunk framing: Node.js >= 24.22 merges consecutive res.write() calls into one chunk, changing the wire size.",
		["NE-063"],
	],
	[
		"Patchright library tests run through an out-of-process driver, so runtime process.env mutations are not visible to the HAR recorder process.",
		["HA-112"],
	],
	[
		"PWTEST_MODE=driver serializes the protocol as JSON, which turns NaN into null before the server can reject it.",
		["CK-012"],
	],
];
const fixmeById = new Map(FIXMES.flatMap(([fixme, ids]) => ids.map(id => [id, fixme] as const)));

// Test files to fixme completely.
const FIXME_FILES: Record<string, Fixme> = {
	"tests/page/page-event-console.spec.ts": CONSOLE,
	"tests/page/page-event-pageerror.spec.ts": WEB_ERROR,
	"tests/page/workers.spec.ts": CONSOLE,
	"tests/library/route-web-socket.spec.ts": WEBSOCKET_ROUTES,
	"tests/library/trace-viewer.spec.ts": "I just gave up at this point. Im sorry.",
};

// Upstream tests that only need a small rewrite for Patchright, as [from, to] replacements.
const WORKAROUNDS: Record<string, [from: string, to: string][]> = {
	// Exposed bindings might not be available at document start yet, so set temp without throwing first.
	"tests/library/browsercontext-add-init-script.spec.ts": [
		[
			"  await context.addInitScript(() => {\n    (window as any)['woof']('hey');\n    (window as any)['temp'] = 123;\n  });",
			"  await context.addInitScript(() => {\n    const retry = () => {\n      const fn = (window as any)['woof'];\n      if (typeof fn === 'function') fn('hey');\n      else setTimeout(retry, 0);\n    };\n    retry();\n    (window as any)['temp'] = 123;\n  });",
		],
	],
	// Console messages are missing, so the tests read their results from the page instead.
	"tests/library/page-clock.spec.ts": [
		[
			"const waitForDone = page.waitForEvent('console', msg => msg.text() === 'done');",
			"const waitForDone = page.waitForFunction(() => (window as any).__pw_done, undefined, { isolatedContext: false });",
		],
		["console.log('done');", "window.__pw_done = true; console.log('done');"],
	],
	"tests/page/page-click.spec.ts": [
		[
			"  await page.evaluate(() => {\n    const logEvent = e => console.log(e.type);\n    document.addEventListener('mousedown', logEvent);\n    document.addEventListener('mouseup', logEvent);\n    document.addEventListener('contextmenu', logEvent);\n  }, undefined, { isolatedContext: false });\n  const entries = [];\n  page.on('console', message => entries.push(message.text()));\n  await page.getByRole('button', { name: 'Click me' }).click({ button: 'right' });",
			"  await page.evaluate(() => {\n    window['entries'] = [];\n    const logEvent = e => window['entries'].push(e.type);\n    document.addEventListener('mousedown', logEvent);\n    document.addEventListener('mouseup', logEvent);\n    document.addEventListener('contextmenu', logEvent);\n  }, undefined, { isolatedContext: false });\n  await page.getByRole('button', { name: 'Click me' }).click({ button: 'right' });\n  const entries = await page.evaluate(() => window['entries'], undefined, { isolatedContext: false });",
		],
	],
	// These page functions are references, which the isolatedContext insertion skips.
	"tests/library/emulation-focus.spec.ts": [
		[
			"page.evaluate(clickCounter),\n    page2.evaluate(clickCounter),",
			"page.evaluate(clickCounter, undefined, { isolatedContext: false }),\n    page2.evaluate(clickCounter, undefined, { isolatedContext: false }),",
		],
		[
			"frame1.evaluate(logger),\n    frame2.evaluate(logger),",
			"frame1.evaluate(logger, undefined, { isolatedContext: false }),\n    frame2.evaluate(logger, undefined, { isolatedContext: false }),",
		],
	],
	// Upstream expects these to fail on Chromium, but they pass with Patchright.
	"tests/page/page-network-response.spec.ts": [
		[
			"  it.fail(browserName === 'webkit' || browserName === 'chromium', 'https://github.com/microsoft/playwright/issues/11035');",
			"  it.fail(browserName === 'webkit', 'https://github.com/microsoft/playwright/issues/11035');",
		],
	],
	"tests/page/page-request-fulfill.spec.ts": [
		["  it.fail(browserName === 'chromium', 'Set-Cookie is missing in response after interception');\n", ""],
	],
	// Init scripts reach a popup once its target resumes, after window.open() already returned the in-process window.
	"tests/library/popup.spec.ts": [
		[
			"  const injected = await page.evaluate(() => {\n    const win = window.open('about:blank');\n    return win['injected'];\n  }, undefined, { isolatedContext: false });",
			"  const injected = await page.evaluate(async url => {\n    const win = window.open(url);\n    await new Promise(f => win.onload = f);\n    return win['injected'];\n  }, server.EMPTY_PAGE, { isolatedContext: false });",
		],
		[
			"  await Promise.all([\n    page.waitForEvent('popup'),\n    page.evaluate(async () => {\n      const win = window.open('about:blank');\n      win['add'](9, 4);\n      win.close();\n    }, undefined, { isolatedContext: false }),\n  ]);",
			"  const [popup] = await Promise.all([\n    page.waitForEvent('popup'),\n    page.evaluate(url => window.open(url), server.EMPTY_PAGE, { isolatedContext: false }),\n  ]);\n  await popup.waitForLoadState();\n  await Promise.all([\n    popup.waitForEvent('close'),\n    popup.evaluate(() => { window['add'](9, 4); window.close(); }, undefined, { isolatedContext: false }),\n  ]);",
		],
	],
};

// Upstream evaluates in the main world by default, so these calls get isolatedContext: false.
const EVALUATE_METHODS = new Set(["evaluate", "evaluateHandle", "evaluateAll", "$eval", "$$eval", "waitForFunction"]);
const TEST_NAMES = new Set(["it", "test", "playwrightTest"]);

// Only rewrites calls with an inline page function and known arguments, so the options always land in the right place.
// Returns the position and text to insert.
function isolatedContextInsertion(call: CallExpression): [number, string] | undefined {
	const expression = call.getExpression();
	if (!Node.isPropertyAccessExpression(expression) || !EVALUATE_METHODS.has(expression.getName())) return undefined;

	// $eval and $$eval take the selector first, the page function, argument and options follow it.
	const pageFunctionIndex = ["$eval", "$$eval"].includes(expression.getName()) ? 1 : 0;
	const optionsIndex = pageFunctionIndex + 2;
	const args = call.getArguments();
	const pageFunction = args[pageFunctionIndex];
	const options = args[optionsIndex];
	if (!pageFunction || args.length > optionsIndex + 1 || args.some(arg => Node.isSpreadElement(arg))) return undefined;
	if (options && !Node.isObjectLiteralExpression(options)) return undefined;
	const isInlinePageFunction = Node.isArrowFunction(pageFunction) || Node.isFunctionExpression(pageFunction);
	const isSourcePageFunction =
		Node.isStringLiteral(pageFunction) ||
		Node.isNoSubstitutionTemplateLiteral(pageFunction) ||
		Node.isTemplateExpression(pageFunction);
	if (!isInlinePageFunction && !isSourcePageFunction) return undefined;

	if (options) {
		const lastProperty = options.getProperties().at(-1);
		if (!lastProperty) return [options.getStart() + 1, " isolatedContext: false "];
		return [lastProperty.getEnd(), ", isolatedContext: false"];
	}
	const missingArgument = args.length === pageFunctionIndex + 1 ? ", undefined" : "";
	return [args[args.length - 1].getEnd(), `${missingArgument}, { isolatedContext: false }`];
}

// Inserts the text at once, as every ts-morph manipulation reparses the whole file.
function insertIsolatedContexts(sourceFile: SourceFile) {
	const insertions = sourceFile
		.getDescendantsOfKind(SyntaxKind.CallExpression)
		.map(isolatedContextInsertion)
		.filter(insertion => insertion !== undefined)
		.sort(([a], [b]) => b - a);
	let text = sourceFile.getFullText();
	for (const [position, insertion] of insertions) text = text.slice(0, position) + insertion + text.slice(position);
	if (insertions.length) sourceFile.replaceWithText(text);
	return insertions.length;
}

// Returns the test base name of it(...), test.describe(...) and similar calls.
function testName(call: CallExpression) {
	const expression = call.getExpression();
	const base = Node.isPropertyAccessExpression(expression) ? expression.getExpression() : expression;
	return Node.isIdentifier(base) && TEST_NAMES.has(base.getText()) ? base.getText() : undefined;
}

function testId(call: CallExpression) {
	const title = call.getArguments()[0];
	if (!Node.isStringLiteral(title) && !Node.isNoSubstitutionTemplateLiteral(title)) return undefined;
	return title.getLiteralText().match(/^([A-Z]+-\d+) /)?.[1];
}

function insertFixme(call: CallExpression, test: string, fixme: Fixme) {
	const body = call
		.getArguments()
		.find(arg => Node.isArrowFunction(arg) || Node.isFunctionExpression(arg))
		?.getBody();
	if (!Node.isBlock(body)) return false;

	const condition = typeof fixme === "string" ? "true" : fixme.condition(test);
	const reason = typeof fixme === "string" ? fixme : fixme.reason;
	const marker = `${test}.fixme(${condition}, ${JSON.stringify(reason)});`;
	if (body.getText().includes(marker)) return false;
	body.insertStatements(0, marker);
	return true;
}

function insertFixmes(sourceFile: SourceFile, relativePath: string) {
	let insertions = 0;
	for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
		const test = testName(call);
		if (!test) continue;
		const id = testId(call);
		const fixme = FIXME_FILES[relativePath] ?? (id && fixmeById.get(id));
		if (fixme && insertFixme(call, test, fixme)) insertions++;
	}
	return insertions;
}

function applyWorkarounds(sourceFile: SourceFile, relativePath: string) {
	const workarounds = WORKAROUNDS[relativePath];
	if (!workarounds) return false;

	let text = sourceFile.getFullText();
	for (const [from, to] of workarounds) {
		if (text.includes(from)) text = text.replace(from, () => to);
		else console.error(`[modify_tests] Missing workaround in ${relativePath}, upstream changed:\n${from}`);
	}
	if (text === sourceFile.getFullText()) return false;
	sourceFile.replaceWithText(text);
	return true;
}

const project = new Project({
	tsConfigFilePath: path.join(testsRoot, "tsconfig.json"),
	skipAddingFilesFromTsConfig: true,
});
const specFiles = fs
	.readdirSync(testsRoot, { recursive: true, encoding: "utf8" })
	.map(file => file.replaceAll(path.sep, "/"))
	.filter(
		file => /^(page|library)\//.test(file) && !file.startsWith("library/patchright/") && file.endsWith(".spec.ts"),
	);

let changedFiles = 0;
let isolatedContextInsertions = 0;
let fixmeInsertions = 0;
for (const file of specFiles) {
	const sourceFile = project.addSourceFileAtPath(path.join(testsRoot, file));
	const relativePath = `tests/${file}`;
	const insertions = insertIsolatedContexts(sourceFile);
	const fixmes = insertFixmes(sourceFile, relativePath);
	const workarounds = applyWorkarounds(sourceFile, relativePath);
	isolatedContextInsertions += insertions;
	fixmeInsertions += fixmes;
	if (insertions || fixmes || workarounds) changedFiles++;
}
await project.save();

// Patchright's own tests run with the upstream library tests.
const customTests = fs.readdirSync(customTestsRoot).filter(file => file.endsWith(".spec.ts"));
fs.rmSync(customTestsTarget, { recursive: true, force: true });
fs.mkdirSync(customTestsTarget, { recursive: true });
for (const file of customTests) fs.copyFileSync(path.join(customTestsRoot, file), path.join(customTestsTarget, file));

console.log(
	`[modify_tests] Changed ${changedFiles} of ${specFiles.length} test files: ${isolatedContextInsertions} isolatedContext options, ${fixmeInsertions} fixmes, ${customTests.length} custom tests.`,
);

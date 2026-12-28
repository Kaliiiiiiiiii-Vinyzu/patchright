import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

const CONSOLE_NOTE =
	"Patchright only reports browser messages such as failed resource loads, not the console calls and uncaught errors of the page";
const MAIN_WORLD_SCHEMA =
	"z.boolean().optional().describe('Evaluate in the main world of the page to access its JavaScript variables. The page can detect this, so only use it when needed. Defaults to false.')";

// ------------------------
// Patchright MCP/CLI Tools
// ------------------------
export function patchTools(project: Project) {
	// -------------------
	// tools/mcp/config.ts
	// -------------------
	const configSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/tools/mcp/config.ts");

	// ------- resolveCLIConfigForCLI Function -------
	// Headless Chrome is detectable, so run the CLI headed by default like the MCP server.
	assertDefined(
		configSourceFile
			.getFunctionOrThrow("resolveCLIConfigForCLI")
			.getDescendantsOfKind(SyntaxKind.BinaryExpression)
			.find(expression => expression.getText() === "result.browser.launchOptions.headless = true"),
	)
		.getRight()
		.replaceWithText("os.platform() === 'linux' && !process.env.DISPLAY");

	// -------------------------
	// tools/backend/evaluate.ts
	// -------------------------
	const evaluateSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/tools/backend/evaluate.ts");

	// -- evaluateSchema Variable --
	evaluateSourceFile
		.getVariableDeclarationOrThrow("evaluateSchema")
		.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectLiteralExpression)
		.addPropertyAssignment({ name: "mainWorld", initializer: MAIN_WORLD_SCHEMA });

	// -- evaluate Variable --
	const evaluateCalls = evaluateSourceFile
		.getVariableDeclarationOrThrow("evaluate")
		.getDescendantsOfKind(SyntaxKind.CallExpression);
	for (const call of evaluateCalls.filter(call => call.getExpression().getText().endsWith(".evaluate")))
		call.addArgument("{ isolatedContext: !params.mainWorld }");
	// Report the option in the returned code snippet, so that it can be replayed.
	for (const call of evaluateCalls.filter(call => call.getExpression().getText() === "response.addCode")) {
		const snippet = call.getArguments()[0];
		snippet.replaceWithText(
			snippet.getText().replace(");`", "${params.mainWorld ? ', undefined, { isolatedContext: false }' : ''});`"),
		);
	}

	// ------------------------
	// tools/backend/console.ts
	// ------------------------
	const consoleSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/tools/backend/console.ts");

	// -- console Variable --
	const consoleTool = consoleSourceFile.getVariableDeclarationOrThrow("console");
	assertDefined(
		consoleTool
			.getDescendantsOfKind(SyntaxKind.PropertyAssignment)
			.find(property => property.getName() === "description"),
	).setInitializer(`'Returns console messages. ${CONSOLE_NOTE}'`);
	assertDefined(
		consoleTool
			.getDescendantsOfKind(SyntaxKind.VariableDeclaration)
			.find(declaration => declaration.getName() === "header"),
	)
		.getInitializerIfKindOrThrow(SyntaxKind.ArrayLiteralExpression)
		.addElement(`'Note: ${CONSOLE_NOTE}'`);

	// ----------------------------
	// tools/cli-daemon/commands.ts
	// ----------------------------
	const commandsSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/tools/cli-daemon/commands.ts");

	// -- evaluate Variable --
	const evaluateProperties = commandsSourceFile
		.getVariableDeclarationOrThrow("evaluate")
		.getDescendantsOfKind(SyntaxKind.PropertyAssignment);
	assertDefined(evaluateProperties.find(property => property.getName() === "options"))
		.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectLiteralExpression)
		.addPropertyAssignment({ name: "['main-world']", initializer: MAIN_WORLD_SCHEMA });
	const evaluateToolParams = assertDefined(
		evaluateProperties.find(property => property.getName() === "toolParams"),
	).getInitializerIfKindOrThrow(SyntaxKind.ArrowFunction);
	evaluateToolParams
		.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectBindingPattern)
		.replaceWithText("{ func, target, filename, format, ['main-world']: mainWorld }");
	evaluateToolParams
		.getFirstDescendantByKindOrThrow(SyntaxKind.ObjectLiteralExpression)
		.addShorthandPropertyAssignment({ name: "mainWorld" });
}

import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// --------------------
// server/javascript.ts
// --------------------
export function patchJavascript(project: Project) {
	// Add source file to the project
	const javascriptSourceFile = project.addSourceFileAtPath("packages/playwright-core/src/server/javascript.ts");
	const executionContextDelegateInterface = javascriptSourceFile.getInterfaceOrThrow("ExecutionContextDelegate");
	executionContextDelegateInterface.addMethod({
		name: "findFunctions",
		hasQuestionToken: true,
		parameters: [
			{ name: "context", type: "ExecutionContext" },
			{ name: "name", type: "string" },
		],
		returnType: "Promise<JSHandle[]>",
	});

	javascriptSourceFile.getClassOrThrow("ExecutionContext").addMethod({
		name: "findFunctions",
		isAsync: true,
		parameters: [{ name: "name", type: "string" }],
		returnType: "Promise<JSHandle[]>",
		statements: `
			const utilityScript = await this._utilityScript();
			const callback = await utilityScript.evaluateHandle((utilityScript: any, name) => utilityScript.takeFunctionCallback(name), name);
			if (callback._objectId)
				return [callback];
			callback.dispose();
			if (!this.delegate.findFunctions)
				return [];
			return this.raceAgainstContextDestroyed(this.delegate.findFunctions(this, name));
		`,
	});

	// A user gesture activates the page (navigator.userActivation), so only user-requested evaluations pass one down.
	executionContextDelegateInterface
		.getMethodOrThrow("evaluateWithArguments")
		.addParameter({ name: "userGesture", type: "boolean", hasQuestionToken: true });
	const evaluateWithArgumentsMethod = javascriptSourceFile
		.getClassOrThrow("ExecutionContext")
		.getMethodOrThrow("_evaluateWithArguments");
	evaluateWithArgumentsMethod.addParameter({ name: "userGesture", type: "boolean", hasQuestionToken: true });
	assertDefined(
		evaluateWithArgumentsMethod
			.getDescendantsOfKind(SyntaxKind.CallExpression)
			.find(call => call.getExpression().getText() === "this.delegate.evaluateWithArguments"),
	).addArgument("userGesture");
	const evaluateExpressionFunction = javascriptSourceFile.getFunctionOrThrow("evaluateExpression");
	evaluateExpressionFunction
		.getParameterOrThrow("options")
		.setType("{ returnByValue?: boolean, isFunction?: boolean, userGesture?: boolean }");
	assertDefined(
		evaluateExpressionFunction
			.getDescendantsOfKind(SyntaxKind.CallExpression)
			.find(call => call.getExpression().getText() === "context._evaluateWithArguments"),
	).addArgument("options.userGesture");

	// -- _utilityScript Method --
	// Workers have no isolated world, and page code could redefine globalThis there, so use the script's this instead.
	const utilityScriptSource = assertDefined(
		javascriptSourceFile
			.getClassOrThrow("ExecutionContext")
			.getMethodOrThrow("_utilityScript")
			.getFirstDescendantByKind(SyntaxKind.TemplateExpression),
	);
	utilityScriptSource.replaceWithText(
		utilityScriptSource.getText().replace("UtilityScript())(globalThis,", "UtilityScript())(this,"),
	);

	// -------JSHandle Class -------
	const jsHandleClass = javascriptSourceFile.getClassOrThrow("JSHandle");
	// Let user-requested handle evaluations pass their gesture down.
	for (const methodName of [
		"evaluateExpression",
		"evaluateExpressionHandle",
		"internalEvaluateExpression",
		"_evaluateExpressionHandle",
	])
		jsHandleClass
			.getMethodOrThrow(methodName)
			.getParameterOrThrow("options")
			.setType("{ isFunction?: boolean, userGesture?: boolean }");

	// -- evaluateExpression Method --
	const jsHandleEvaluateExpressionMethod = jsHandleClass.getMethodOrThrow("evaluateExpression");
	jsHandleEvaluateExpressionMethod.addParameter({
		name: "isolatedContext",
		type: "boolean",
		hasQuestionToken: true,
	});
	jsHandleEvaluateExpressionMethod.setBodyText(`
		const frame = (this as any)._frame;
		if (frame && isolatedContext !== undefined) {
			const context = isolatedContext ? await frame.utilityContext() : await frame.mainContext();
			if (context !== this._context) {
				const adopted = await frame._page.delegate.adoptElementHandle(this as any, context);
				try {
					return await progress.race(adopted.internalEvaluateExpression(expression, options, arg));
				} finally {
					adopted.dispose();
				}
			}
		}
		// Handles that stay in their own world only get the gesture in the main world.
		const userGesture = options.userGesture && (this._context as any).world === 'main';
		return await progress.race(this.internalEvaluateExpression(expression, { ...options, userGesture }, arg));
	`);

	// -- evaluateExpressionHandle Method --
	const jsHandleEvaluateExpressionHandleMethod = jsHandleClass.getMethodOrThrow("evaluateExpressionHandle");
	jsHandleEvaluateExpressionHandleMethod.addParameter({
		name: "isolatedContext",
		type: "boolean",
		hasQuestionToken: true,
	});
	jsHandleEvaluateExpressionHandleMethod.setBodyText(`
		const frame = (this as any)._frame;
		if (frame && isolatedContext !== undefined) {
			const context = isolatedContext ? await frame.utilityContext() : await frame.mainContext();
			if (context !== this._context) {
				const adopted = await frame._page.delegate.adoptElementHandle(this as any, context);
				try {
					return await progress.race(adopted._evaluateExpressionHandle(expression, options, arg));
				} finally {
					adopted.dispose();
				}
			}
		}
		const userGesture = options.userGesture && (this._context as any).world === 'main';
		return await progress.race(this._evaluateExpressionHandle(expression, { ...options, userGesture }, arg));
	`);
}

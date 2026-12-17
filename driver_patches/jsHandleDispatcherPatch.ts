import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// ----------------------------------------
// server/dispatchers/jsHandleDispatcher.ts
// ----------------------------------------
export function patchJSHandleDispatcher(project: Project) {
	// Add source file to the project
	const jsHandleDispatcherSourceFile = project.addSourceFileAtPath(
		"packages/playwright-core/src/server/dispatchers/jsHandleDispatcher.ts",
	);

	// ------- workerDispatcher Class -------
	const jsHandleDispatcherClass = jsHandleDispatcherSourceFile.getClassOrThrow("JSHandleDispatcher");

	// -- evaluateExpression Method --
	// -- evaluateExpressionHandle Method --
	for (const evaluateMethodName of ["evaluateExpression", "evaluateExpressionHandle"]) {
		const jsHandleDispatcherEvaluateMethod = jsHandleDispatcherClass.getMethodOrThrow(evaluateMethodName);
		// Pass isolatedContext through to evaluateExpression so the dispatcher preserves context state.
		const jsHandleDispatcherEvaluateExpressionCall = assertDefined(
			jsHandleDispatcherEvaluateMethod
				.getDescendantsOfKind(SyntaxKind.CallExpression)
				.find(call => call.getExpression().getText().includes("this._object.evaluateExpression")),
		);
		jsHandleDispatcherEvaluateExpressionCall.addArgument("params.isolatedContext");
		// A user gesture activates the page (navigator.userActivation), so only explicit main world evaluations get one.
		jsHandleDispatcherEvaluateExpressionCall
			.getArguments()[2]
			.asKindOrThrow(SyntaxKind.ObjectLiteralExpression)
			.addPropertyAssignment({ name: "userGesture", initializer: "params.isolatedContext === false" });
	}

	// -- evaluateExpressionHandle Method --
	// Main world previews are built in the utility world, which takes a few round trips longer than upstream's single one.
	// Wait for it, so the handle is returned with its preview instead of losing the race against the next call.
	jsHandleDispatcherClass
		.getMethodOrThrow("evaluateExpressionHandle")
		.insertStatements(1, "if (params.isolatedContext === false)\n\tawait jsHandle.asElement()?._previewPromise;");
}

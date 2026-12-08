import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// -------------------------------------
// server/dispatchers/frameDispatcher.ts
// -------------------------------------
export function patchFrameDispatcher(project: Project) {
	// Add source file to the project
	const frameDispatcherSourceFile = project.addSourceFileAtPath(
		"packages/playwright-core/src/server/dispatchers/frameDispatcher.ts",
	);

	// ------- frameDispatcher Class -------
	const frameDispatcherClass = frameDispatcherSourceFile.getClassOrThrow("FrameDispatcher");

	// -- evaluateExpression Method --
	const frameEvaluateExpressionMethod = frameDispatcherClass.getMethodOrThrow("evaluateExpression");
	frameEvaluateExpressionMethod.setBodyText(`
		return {
			value: serializeResult(
				await this._frame.evaluateExpression(
					progress,
					params.expression,
					{ isFunction: params.isFunction, world: params.isolatedContext ? 'utility': 'main', userGesture: params.isolatedContext === false },
					parseArgument(params.arg)
				)
			)
		};
	`);

	// -- evaluateExpressionHandle Method --
	const frameEvaluateExpressionHandleMethod = frameDispatcherClass.getMethodOrThrow("evaluateExpressionHandle");
	frameEvaluateExpressionHandleMethod.setBodyText(`
		return {
			handle: ElementHandleDispatcher.fromJSOrElementHandle(
				this,
					await progress.race(
						this._frame.evaluateExpressionHandle(
							progress,
							params.expression,
							{ isFunction: params.isFunction, world: params.isolatedContext ? 'utility': 'main', userGesture: params.isolatedContext === false },
							parseArgument(params.arg)
					)
				)
			)
		};
	`);

	// -- evalOnSelector Method --
	const frameEvalOnSelectorMethod = frameDispatcherClass.getMethodOrThrow("evalOnSelector");
	assertDefined(
		frameEvalOnSelectorMethod
			.getDescendantsOfKind(SyntaxKind.CallExpression)
			.find(call => call.getExpression().getText() === "this._frame.evalOnSelector"),
	).addArgument("params.isolatedContext");

	// -- evaluateExpression Method --
	const frameEvalOnSelectorAllExpressionMethod = frameDispatcherClass.getMethodOrThrow("evalOnSelectorAll");
	frameEvalOnSelectorAllExpressionMethod.setBodyText(`
		return {
				value: serializeResult(
					await this._frame.evalOnSelectorAll(
						progress,
						params.selector,
						params.expression,
					params.isFunction,
					parseArgument(params.arg),
					null,
					params.isolatedContext
				)
			)
		};
	`);

	// -- waitForFunction Method --
	const waitForFunctionCalls = frameDispatcherClass
		.getMethodOrThrow("waitForFunction")
		.getDescendantsOfKind(SyntaxKind.CallExpression);
	assertDefined(
		waitForFunctionCalls.find(call => call.getExpression().getText() === "this._frame.waitForFunctionExpression"),
	).addArgument("params.isolatedContext ? 'utility' : 'main'");
	// Locator.waitForFunction polls on the element in the isolated world too.
	assertDefined(
		waitForFunctionCalls.find(
			call => call.getExpression().getText() === "this._frame.waitForFunctionExpressionOnElement",
		),
	).addArgument("params.isolatedContext");
}

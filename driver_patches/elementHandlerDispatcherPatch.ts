import { type Project, SyntaxKind } from "ts-morph";
import { assertDefined } from "./utils.ts";

// ----------------------------------------------
// server/dispatchers/elementHandlerDispatcher.ts
// ----------------------------------------------
export function patchElementHandlerDispatcher(project: Project) {
	// Add source file to the project
	const elementHandlerDispatcherSourceFile = project.addSourceFileAtPath(
		"packages/playwright-core/src/server/dispatchers/elementHandlerDispatcher.ts",
	);

	// ------- ElementHandleDispatcher Class -------
	const elementHandleDispatcherClass = elementHandlerDispatcherSourceFile.getClassOrThrow("ElementHandleDispatcher");

	// -- evalOnSelector Method --
	// -- evalOnSelectorAll Method --
	for (const methodName of ["evalOnSelector", "evalOnSelectorAll"]) {
		assertDefined(
			elementHandleDispatcherClass
				.getMethodOrThrow(methodName)
				.getDescendantsOfKind(SyntaxKind.CallExpression)
				.find(call => call.getExpression().getText() === `this._elementHandle.${methodName}`),
		).addArgument("params.isolatedContext");
	}
}
